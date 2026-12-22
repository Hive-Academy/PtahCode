import { inject, Injectable } from '@angular/core';
import { ConfirmationDialogService } from '@ptah-extension/chat-state';
import { AppStateManager, ClaudeRpcService } from '@ptah-extension/core';
import {
  summarizeVoiceProviders,
  voicePrivacyOf,
  type VoiceProviderReadiness,
} from '@ptah-extension/live-voice';

/**
 * Asks once in each app run before a microphone sends speech to a cloud
 * provider. Live voice in chat and the lane dictate buttons share the answer.
 */
@Injectable({ providedIn: 'root' })
export class CloudSpeechConsentService {
  private readonly dialogs = inject(ConfirmationDialogService);
  private readonly appState = inject(AppStateManager);
  private readonly rpc = inject(ClaudeRpcService);

  private allowed = false;
  private question: Promise<boolean> | null = null;

  public async allows(
    provider: VoiceProviderReadiness | null,
  ): Promise<boolean> {
    const message = provider && voicePrivacyOf(provider).question;
    if (!message || this.allowed) return true;
    this.question ??= this.dialogs
      .confirm({
        title: 'Send your voice to the cloud?',
        message,
        confirmLabel: 'Continue',
        link: {
          label: 'Voice settings',
          open: () => this.appState.setCurrentView('settings'),
        },
      })
      .finally(() => (this.question = null));
    if (await this.question) this.allowed = true;
    return this.allowed;
  }

  /** For a caller that does not know the provider. `unknown`: the setup could not be read. */
  public async check(): Promise<'allowed' | 'declined' | 'unknown'> {
    if (this.allowed) return 'allowed';
    try {
      const response = await this.rpc.call(
        'voice:getProviderConfig',
        {},
        { timeout: 10_000 },
      );
      if (!response.success || !response.data?.ok) return 'unknown';
      return (await this.allows(summarizeVoiceProviders(response.data.config)))
        ? 'allowed'
        : 'declined';
    } catch {
      // degradation-audit: reported — the caller says that dictation could not start
      return 'unknown';
    }
  }
}
