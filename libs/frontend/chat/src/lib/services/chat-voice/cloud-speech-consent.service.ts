import { inject, Injectable } from '@angular/core';
import { ConfirmationDialogService } from '@ptah-extension/chat-state';
import { AppStateManager, ClaudeRpcService } from '@ptah-extension/core';
import {
  type ClipConsent,
  summarizeVoiceProviders,
  voicePrivacyOf,
  type VoiceProviderReadiness,
} from '@ptah-extension/live-voice';

/**
 * Asks before speech goes to a cloud provider: once in each app run for each
 * provider setup, because an answer covers only what its question said. Live voice in chat and the lane dictate buttons share the answer.
 */
@Injectable({ providedIn: 'root' })
export class CloudSpeechConsentService {
  private readonly dialogs = inject(ConfirmationDialogService);
  private readonly appState = inject(AppStateManager);
  private readonly rpc = inject(ClaudeRpcService);

  /** The questions that the user accepted. */
  private readonly accepted = new Set<string>();
  private open: { message: string; answer: Promise<boolean> } | null = null;

  public async allows(
    provider: VoiceProviderReadiness | null,
  ): Promise<boolean> {
    const message = provider && voicePrivacyOf(provider).question;
    if (!message || this.accepted.has(message)) return true;
    if (this.open?.message !== message) {
      const answer = this.dialogs.confirm({
        title: 'Send your voice to the cloud?',
        message,
        confirmLabel: 'Continue',
        link: {
          label: 'Voice settings',
          open: () => this.appState.setCurrentView('settings'),
        },
      });
      this.open = { message, answer };
    }
    const asked = this.open;
    try {
      if (!(await asked.answer)) return false;
      this.accepted.add(message);
      return true;
    } finally {
      if (this.open === asked) this.open = null;
    }
  }

  /** For a caller that does not know the provider. `unknown`: the setup could not be read. */
  public async check(): Promise<ClipConsent> {
    try {
      const response = await this.rpc.call(
        'voice:getProviderConfig',
        {},
        { timeout: 10_000 },
      );
      if (!response.success || !response.data?.ok) return 'unknown';
      const provider = summarizeVoiceProviders(response.data.config);
      if (!provider.stt) return 'unknown';
      return (await this.allows(provider))
        ? { providerId: provider.stt.providerId }
        : 'declined';
    } catch {
      // degradation-audit: reported — the caller says that dictation could not start
      return 'unknown';
    }
  }
}
