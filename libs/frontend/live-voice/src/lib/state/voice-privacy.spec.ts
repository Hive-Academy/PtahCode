import { voicePrivacyOf } from './voice-privacy';
import type {
  VoiceProviderDirection,
  VoiceProviderReadiness,
} from './voice-state.types';

describe('voicePrivacyOf', () => {
  const direction = (cloud: boolean): VoiceProviderDirection => ({
    providerId: cloud ? 'elevenlabs' : 'local',
    providerLabel: cloud ? 'ElevenLabs' : 'Local',
    modelLabel: 'model',
    ready: true,
    status: 'Ready',
  });
  const setup = (stt: boolean, tts: boolean): VoiceProviderReadiness => ({
    transcription: true,
    synthesis: true,
    stt: direction(stt),
    tts: direction(tts),
  });

  it.each([
    [false, false, 'on-device speech', null],
    [false, true, 'replies are sent to ElevenLabs to be spoken', null],
    [
      true,
      false,
      'your voice goes to ElevenLabs',
      'Your voice will be sent to ElevenLabs for transcription. Replies are spoken on this device. Continue?',
    ],
    [
      true,
      true,
      'your voice goes to ElevenLabs and replies are sent to ElevenLabs to be spoken',
      'Your voice will be sent to ElevenLabs for transcription. The text that Ptah speaks, which can come from the written reply, is also sent to ElevenLabs. Continue?',
    ],
  ])(
    'cloud speech-to-text %s, cloud text-to-speech %s',
    (stt, tts, summary, question) => {
      expect(voicePrivacyOf(setup(stt, tts))).toEqual({ summary, question });
    },
  );
});
