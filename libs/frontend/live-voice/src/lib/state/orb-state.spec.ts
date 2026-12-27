import { orbStateOf, orbTooltipOf, type OrbStateInput } from './orb-state';

const base: OrbStateInput = {
  micMode: 'tap',
  micState: 'idle',
  voiceOutputState: 'silent',
  sessionStatus: 'idle',
  draftText: '',
  pendingClips: 0,
  answersQuestion: false,
  sendError: null,
  voiceError: null,
  provider: { transcription: true, synthesis: true },
  followUp: false,
  agents: 0,
};

function orb(patch: Partial<OrbStateInput>) {
  return orbStateOf({ ...base, ...patch });
}

describe('orbStateOf', () => {
  it('idle: ready, neutral ink, tap starts', () => {
    expect(orb({})).toMatchObject({
      state: 'idle',
      ink: 'idle',
      glyph: 'mic',
      word: 'Ready',
      action: 'start',
    });
    expect(orb({}).detail).toMatch(/Shift\+Space to talk/);
  });

  it('idle with a muted voice says so', () => {
    expect(orb({ voiceOutputState: 'muted' }).detail).toMatch(
      /^Ptah's voice is muted\./,
    );
  });

  it('draft ready: idle orb with gold word, tap adds more', () => {
    expect(orb({ draftText: 'hello' })).toMatchObject({
      state: 'idle',
      ink: 'you',
      word: 'Draft ready',
      action: 'start',
    });
  });

  it.each(['narrating', 'narration-paused'] as const)(
    'listening in tap mode (%s) finishes on tap',
    (micState) => {
      expect(orb({ micState })).toMatchObject({
        state: 'listening',
        ink: 'you',
        word: 'Listening',
        action: 'finish',
      });
    },
  );

  it('listening in push-to-talk holds', () => {
    expect(orb({ micMode: 'ptt', micState: 'ptt-held' })).toMatchObject({
      state: 'listening',
      action: 'hold',
    });
  });

  it('hands-free listening, also while a send is admitted, pauses on tap', () => {
    expect(
      orb({ micMode: 'hands-free', micState: 'hands-free-listening' }).action,
    ).toBe('pauseListening');
    expect(orb({ micMode: 'hands-free', micState: 'sending' })).toMatchObject({
      state: 'listening',
      action: 'pauseListening',
    });
  });

  it('transcribing: pending clips or a tap-mode send; busy and inert', () => {
    expect(orb({ pendingClips: 1 })).toMatchObject({
      state: 'transcribing',
      busy: true,
      action: null,
      glyph: 'text-cursor',
    });
    expect(orb({ micState: 'sending' })).toMatchObject({
      state: 'transcribing',
      busy: true,
    });
  });

  it('speaking: blue, tap talks (D3 hold), held freezes', () => {
    expect(orb({ voiceOutputState: 'speaking' })).toMatchObject({
      state: 'speaking',
      ink: 'run',
      word: 'Ptah is speaking',
      action: 'start',
      held: false,
    });
    expect(orb({ voiceOutputState: 'held' })).toMatchObject({
      word: 'Voice paused',
      held: true,
    });
    expect(orb({ voiceOutputState: 'paused' }).held).toBe(true);
  });

  it('speaking while work runs keeps the speaking orb and names the agents', () => {
    expect(
      orb({ voiceOutputState: 'speaking', followUp: true, agents: 3 }),
    ).toMatchObject({
      state: 'speaking',
      detail: '3 agents still working',
    });
  });

  it('working: follow-up dictation, never an abort', () => {
    expect(orb({ sessionStatus: 'running', agents: 1 })).toMatchObject({
      state: 'working',
      ink: 'run',
      word: 'Working',
      detail: '1 agent. Tap to add a follow-up',
      action: 'start',
    });
    expect(orb({ followUp: true }).state).toBe('working');
    expect(orb({ sessionStatus: 'starting' }).state).toBe('working');
  });

  it('push-to-talk idle and working hold instead of a tap', () => {
    expect(orb({ micMode: 'ptt' }).action).toBe('hold');
    expect(orb({ micMode: 'ptt', sessionStatus: 'running' }).action).toBe(
      'hold',
    );
  });

  it('needs you: a pending question or a refused send goes to the request', () => {
    expect(orb({ answersQuestion: true })).toMatchObject({
      state: 'needs',
      ink: 'need',
      glyph: 'question',
      action: 'goToRequest',
    });
    expect(orb({ sendError: 'approval' }).detail).toMatch(/approval/);
  });

  it('listening outranks needs you so a spoken answer can be finished', () => {
    expect(orb({ answersQuestion: true, micState: 'narrating' }).state).toBe(
      'listening',
    );
  });

  it('needs you outranks speaking and working', () => {
    expect(
      orb({
        answersQuestion: true,
        voiceOutputState: 'speaking',
        sessionStatus: 'running',
      }).state,
    ).toBe('needs');
  });

  it('no voice provider: setup, opens settings, outranks listening', () => {
    expect(
      orb({
        provider: { transcription: false, synthesis: true },
        micState: 'narrating',
      }),
    ).toMatchObject({
      state: 'setup',
      ink: 'need',
      action: 'openVoiceSettings',
    });
  });

  it('error outranks everything: blocked mic opens settings, unavailable retries', () => {
    const denied = orb({
      voiceError: { kind: 'mic-denied', message: 'x' },
      provider: { transcription: false, synthesis: false },
    });
    expect(denied).toMatchObject({
      state: 'error',
      ink: 'err',
      word: 'Microphone blocked',
      action: 'openVoiceSettings',
    });
    expect(orb({ voiceError: { kind: 'worklet', message: 'x' } }).action).toBe(
      'start',
    );
    expect(
      orb({ voiceError: { kind: 'tts', message: 'Speech failed.' } }).detail,
    ).toBe('Speech failed. Tap to retry');
  });

  it('a failed send is an error whose tap retries the send', () => {
    expect(orb({ sendError: 'failed' })).toMatchObject({
      state: 'error',
      action: 'retrySend',
    });
  });
});

describe('orbTooltipOf', () => {
  it('carries the shortcut where the action has one', () => {
    expect(orbTooltipOf(orb({}))).toMatch(
      /^Start talking \((Ctrl|Cmd)\+Shift\+Space\)$/,
    );
    expect(orbTooltipOf(orb({ voiceOutputState: 'speaking' }))).toMatch(
      /^Talk over Ptah/,
    );
    expect(orbTooltipOf(orb({ pendingClips: 1 }))).toBe(
      'Transcribing, please wait',
    );
    expect(orbTooltipOf(orb({ answersQuestion: true }))).toBe(
      'Go to the request',
    );
  });
});
