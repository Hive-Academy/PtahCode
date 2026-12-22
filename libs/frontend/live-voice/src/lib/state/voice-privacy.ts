import type { VoiceProviderReadiness } from './voice-state.types';

export interface VoicePrivacy {
  /** One short clause for a tooltip: where speech is processed. */
  readonly summary: string;
  /** What to confirm before the first microphone opening; null while speech-to-text is local. */
  readonly question: string | null;
}

/** What leaves the machine. Speech-to-text and text-to-speech are set independently. */
export function voicePrivacyOf(provider: VoiceProviderReadiness): VoicePrivacy {
  const cloud = (direction: 'stt' | 'tts') => {
    const setup = provider[direction];
    return setup && setup.providerId !== 'local' ? setup.providerLabel : null;
  };
  const stt = cloud('stt');
  const tts = cloud('tts');
  if (!stt)
    return {
      summary: tts
        ? `replies are sent to ${tts} to be spoken`
        : 'on-device speech',
      question: null,
    };
  return {
    summary: tts
      ? `your voice goes to ${stt} and replies are sent to ${tts} to be spoken`
      : `your voice goes to ${stt}`,
    question:
      `Your voice will be sent to ${stt} for transcription. ` +
      (tts
        ? `The text that Ptah speaks, which can come from the written reply, is also sent to ${tts}. `
        : 'Replies are spoken on this device. ') +
      'Continue?',
  };
}
