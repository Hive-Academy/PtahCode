import { inject, Injectable } from '@angular/core';
import { ConfirmationDialogService } from '@ptah-extension/chat-state';
import { AppStateManager, ClaudeRpcService } from '@ptah-extension/core';
import {
  type ClipConsent,
  type SpeechConsent,
  summarizeVoiceProviders,
  voicePrivacyOf,
  type VoiceProviderReadiness,
  type SpeechScope,
} from '@ptah-extension/live-voice';

/**
 * Asks before speech goes to a cloud provider, in either direction: your voice
 * to speech-to-text, or the spoken text to text-to-speech. It asks once in each
 * app run for each provider setup, because an answer covers only what its
 * question said. A different provider set gives a different question and needs
 * its own answer. A refusal sends nothing to the cloud. Live voice in chat and
 * the lane dictate buttons share the answer.
 */
@Injectable({ providedIn: 'root' })
export class CloudSpeechConsentService {
  private readonly dialogs = inject(ConfirmationDialogService);
  private readonly appState = inject(AppStateManager);
  private readonly rpc = inject(ClaudeRpcService);

  /** The questions that the user accepted. */
  private readonly accepted = new Set<string>();
  private open: {
    message: string;
    answer: Promise<boolean>;
    controller: AbortController;
    waiters: Set<SpeechScope>;
    timer: ReturnType<typeof setInterval>;
  } | null = null;

  public async allows(
    provider: VoiceProviderReadiness | null,
    scope: SpeechScope,
  ): Promise<boolean> {
    if (!scope.valid()) return false;
    const privacy = provider ? voicePrivacyOf(provider) : null;
    if (!privacy?.question) return scope.valid();
    const message = privacy.question;
    if (this.accepted.has(message)) return scope.valid();
    if (this.open?.message !== message) {
      this.open?.controller.abort();
      const controller = new AbortController();
      const answer = this.dialogs.confirm({
        title: privacy.title,
        message,
        confirmLabel: 'Continue',
        signal: controller.signal,
        link: {
          label: 'Voice settings',
          open: () => this.appState.setCurrentView('settings'),
        },
      });
      const asked = {
        message,
        answer,
        controller,
        waiters: new Set<SpeechScope>(),
        timer: null as unknown as ReturnType<typeof setInterval>,
      };
      asked.timer = setInterval(() => {
        if (![...asked.waiters].some((waiter) => waiter.valid()))
          asked.controller.abort();
      }, 150);
      this.open = asked;
      void answer.finally(() => {
        clearInterval(asked.timer);
        if (this.open === asked) this.open = null;
      });
    }
    const asked = this.open;
    asked.waiters.add(scope);
    try {
      const accepted = await asked.answer;
      if (accepted && scope.valid()) this.accepted.add(message);
      return accepted && scope.valid();
    } finally {
      asked.waiters.delete(scope);
    }
  }

  public async check(scope: SpeechScope): Promise<ClipConsent> {
    if (!scope.valid()) return 'cancelled';
    const provider = await this.readProvider();
    if (!scope.valid()) return 'cancelled';
    if (!provider?.stt) return 'unknown';
    if (provider.stt.providerId === 'local')
      return { providerId: 'local', valid: () => scope.valid() };
    const allowed = await this.allows(provider, scope);
    if (!scope.valid()) return 'cancelled';
    return allowed
      ? { providerId: provider.stt.providerId, valid: () => scope.valid() }
      : 'declined';
  }

  public async checkSpeech(scope: SpeechScope): Promise<SpeechConsent> {
    if (!scope.valid()) return 'cancelled';
    const provider = await this.readProvider();
    if (!scope.valid()) return 'cancelled';
    if (!provider?.tts) return 'unknown';
    if (provider.tts.providerId === 'local')
      return { providerId: 'local', valid: () => scope.valid() };
    const allowed = await this.allows(provider, scope);
    if (!scope.valid()) return 'cancelled';
    return allowed
      ? { providerId: provider.tts.providerId, valid: () => scope.valid() }
      : 'declined';
  }

  private async readProvider(): Promise<VoiceProviderReadiness | null> {
    try {
      const response = await this.rpc.call(
        'voice:getProviderConfig',
        {},
        { timeout: 10_000 },
      );
      if (!response.success || !response.data?.ok) return null;
      return summarizeVoiceProviders(response.data.config);
    } catch {
      // degradation-audit: reported — the caller says that speech could not start
      return null;
    }
  }
}
