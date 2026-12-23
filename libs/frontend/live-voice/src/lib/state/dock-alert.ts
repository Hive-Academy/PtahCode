import type {
  DraftSendError,
  VoiceError,
  VoiceProviderReadiness,
} from './voice-state.types';

export type DockAlertAction =
  'openVoiceSettings' | 'retryMic' | 'retrySend' | 'goToRequest';

export interface DockAlert {
  readonly tone: 'warning' | 'error';
  readonly message: string;
  readonly actionLabel: string;
  readonly action: DockAlertAction;
}

/** The dock's one alert row: mic error, missing voice provider, send failure or a waiting request. */
export function dockAlertOf(
  voiceError: VoiceError | null,
  provider: VoiceProviderReadiness,
  sendError: DraftSendError,
): DockAlert | null {
  if (sendError === 'failed')
    return {
      tone: 'error',
      message: "Couldn't send your draft. It's still here.",
      actionLabel: 'Retry send',
      action: 'retrySend',
    };
  if (sendError === 'question' || sendError === 'approval') {
    const message =
      sendError === 'question'
        ? 'Answer the pending question on the page. Your draft is kept.'
        : 'Approve or deny the request on the page. Your draft is kept.';
    return {
      tone: 'warning',
      message,
      actionLabel: 'Go to the request',
      action: 'goToRequest',
    };
  }
  if (voiceError?.kind === 'mic-denied' || voiceError?.kind === 'assets')
    return {
      tone: 'error',
      message: voiceError.message,
      actionLabel: 'Open Voice settings',
      action: 'openVoiceSettings',
    };
  if (voiceError?.kind === 'mic-unavailable' || voiceError?.kind === 'worklet')
    return {
      tone: 'error',
      message: voiceError.message,
      actionLabel: 'Retry microphone',
      action: 'retryMic',
    };
  if (!provider.transcription || !provider.synthesis)
    return {
      tone: 'warning',
      message: 'A voice provider is missing.',
      actionLabel: 'Open Voice settings',
      action: 'openVoiceSettings',
    };
  return null;
}
