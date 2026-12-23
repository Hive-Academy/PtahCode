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
    [false, false, 'on-device speech', null, 'Speech stays on this device'],
    [
      false,
      true,
      'replies are sent to ElevenLabs to be spoken',
      'The text that Ptah speaks, which can come from the written reply, will be sent to ElevenLabs to be spoken. Your voice is transcribed on this device. Continue?',
      'Send spoken replies to the cloud?',
    ],
    [
      true,
      false,
      'your voice goes to ElevenLabs',
      'Your voice will be sent to ElevenLabs for transcription. Replies are spoken on this device. Continue?',
      'Send your voice to the cloud?',
    ],
    [
      true,
      true,
      'your voice goes to ElevenLabs and replies are sent to ElevenLabs to be spoken',
      'Your voice will be sent to ElevenLabs for transcription. The text that Ptah speaks, which can come from the written reply, is also sent to ElevenLabs. Continue?',
      'Send your voice and replies to the cloud?',
    ],
  ])(
    'cloud speech-to-text %s, cloud text-to-speech %s',
    (stt, tts, summary, question, title) => {
      expect(voicePrivacyOf(setup(stt, tts))).toEqual({
        summary,
        question,
        title,
      });
    },
  );

  it('asks a different question for each provider setup', () => {
    const questions = [
      voicePrivacyOf(setup(true, false)).question,
      voicePrivacyOf(setup(false, true)).question,
      voicePrivacyOf(setup(true, true)).question,
    ];
    expect(questions.every((question) => question !== null)).toBe(true);
    // An answer covers only what its question said.
    expect(new Set(questions).size).toBe(3);
  });

  it('asks about no direction that stays on the device', () => {
    expect(voicePrivacyOf(setup(false, true)).question).not.toMatch(
      /Your voice will be sent/,
    );
    expect(voicePrivacyOf(setup(true, false)).question).not.toMatch(
      /Ptah speaks/,
    );
  });

  it('asks nothing while a direction is missing and the other one is local', () => {
    expect(
      voicePrivacyOf({
        transcription: false,
        synthesis: false,
        stt: null,
        tts: null,
      }),
    ).toEqual({
      summary: 'on-device speech',
      question: null,
      title: 'Speech stays on this device',
    });
  });
});
