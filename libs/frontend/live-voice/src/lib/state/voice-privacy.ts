import type { VoiceProviderReadiness } from './voice-state.types';

export interface VoicePrivacy {
  /** One short clause for a tooltip: where speech is processed. */
  readonly summary: string;
  /**
   * What to confirm before granting speech access for this provider pair. It is null only when
   * both directions run on this device. It names every cloud provider: the
   * provider of speech-to-text receives the voice, and the provider of
   * text-to-speech receives the text that Ptah speaks, which can come from
   * the written reply.
   */
  readonly question: string | null;
  /** The heading of the question. It names what leaves the machine. */
  readonly title: string;
}

/** What leaves the machine. Speech-to-text and text-to-speech are set independently. */
export function voicePrivacyOf(provider: VoiceProviderReadiness): VoicePrivacy {
  const cloud = (direction: 'stt' | 'tts') => {
    const setup = provider[direction];
    return setup && setup.providerId !== 'local' ? setup.providerLabel : null;
  };
  const stt = cloud('stt');
  const tts = cloud('tts');
  if (!stt && !tts)
    return {
      summary: 'on-device speech',
      question: null,
      title: 'Speech stays on this device',
    };
  if (!stt)
    return {
      summary: `replies are sent to ${tts} to be spoken`,
      title: 'Send spoken replies to the cloud?',
      question:
        `The text that Ptah speaks, which can come from the written reply, will be sent to ${tts} to be spoken. ` +
        'Your voice is transcribed on this device. Continue?',
    };
  return {
    title: tts
      ? 'Send your voice and replies to the cloud?'
      : 'Send your voice to the cloud?',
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
