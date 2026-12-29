import { inject, Injectable } from '@angular/core';
import { ConfirmationDialogService } from '@ptah-extension/chat-state';
import { AppStateManager, ClaudeRpcService } from '@ptah-extension/core';
import {
  type ClipConsent,
  type ClipConsentOptions,
  type SpeechConsent,
  summarizeVoiceProviders,
  voicePrivacyOf,
  type VoiceProviderReadiness,
  type SpeechScope,
} from '@ptah-extension/live-voice';

/** A question can be replaced or outdated this many times before the call gives up. */
const MAX_QUESTIONS = 3;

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
    /** Another question took its place: nobody answered it. */
    superseded: boolean;
  } | null = null;

  public async allows(
    provider: VoiceProviderReadiness | null,
    scope: SpeechScope,
  ): Promise<boolean> {
    return (await this.ask(provider, scope)).accepted;
  }

  /**
   * Asks when the provider set needs a question that was not accepted yet.
   * `superseded`: a different question replaced this one, so nobody refused.
   * `asked`: a question was shown to the user for this call.
   */
  private async ask(
    provider: VoiceProviderReadiness | null,
    scope: SpeechScope,
  ): Promise<{ accepted: boolean; superseded: boolean; asked: boolean }> {
    const result = (accepted: boolean, superseded = false, asked = false) => ({
      accepted,
      superseded,
      asked,
    });
    if (!scope.valid()) return result(false);
    const privacy = provider ? voicePrivacyOf(provider) : null;
    if (!privacy?.question) return result(scope.valid());
    const message = privacy.question;
    if (this.accepted.has(message)) return result(scope.valid());
    if (this.open?.message !== message) {
      if (this.open) {
        this.open.superseded = true;
        this.open.controller.abort();
      }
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
        superseded: false,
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
      return result(
        accepted && scope.valid(),
        !accepted && asked.superseded,
        true,
      );
    } finally {
      asked.waiters.delete(scope);
    }
  }

  public async check(
    scope: SpeechScope,
    options?: ClipConsentOptions,
  ): Promise<ClipConsent> {
    return this.grantFor('stt', scope, options?.askUser !== false);
  }

  public async checkSpeech(scope: SpeechScope): Promise<SpeechConsent> {
    return this.grantFor('tts', scope);
  }

  /**
   * The grant for one direction. The setup is read again when another question
   * replaced this one, and after an answer, because the other direction can
   * change while a question is open and an answer covers only its own question.
   * `askUser` false shows no question: only an answer already given covers the
   * setup, and a setup that would need a question answers `cancelled`.
   */
  private async grantFor(
    direction: 'stt' | 'tts',
    scope: SpeechScope,
    askUser = true,
  ): Promise<SpeechConsent> {
    for (let attempt = 1; attempt <= MAX_QUESTIONS; attempt++) {
      if (!scope.valid()) return 'cancelled';
      const provider = await this.readProvider(scope);
      if (!scope.valid()) return 'cancelled';
      const side = provider?.[direction];
      if (!side) return 'unknown';
      const grant = { providerId: side.providerId, valid: () => scope.valid() };
      if (side.providerId === 'local') return grant;
      if (!askUser) {
        const question = provider ? voicePrivacyOf(provider)?.question : null;
        return !question || this.accepted.has(question) ? grant : 'cancelled';
      }
      const outcome = await this.ask(provider, scope);
      if (!scope.valid()) return 'cancelled';
      if (outcome.superseded) continue;
      if (!outcome.accepted) return 'declined';
      if (outcome.asked) {
        const current = await this.readProvider(scope);
        if (!scope.valid()) return 'cancelled';
        const question = current ? voicePrivacyOf(current)?.question : null;
        if (question && !this.accepted.has(question)) continue;
      }
      return grant;
    }
    // The setup kept changing, so no answer covers it: nothing is sent.
    return 'unknown';
  }

  private async readProvider(
    scope: SpeechScope,
  ): Promise<VoiceProviderReadiness | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!scope.valid()) return null;
      const provider = await this.readProviderOnce();
      if (provider) return provider;
    }
    return null;
  }

  private async readProviderOnce(): Promise<VoiceProviderReadiness | null> {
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
