/**
 * Fake-timer timeline specs driving the real EnergyVad and VoiceSessionLoop
 * across local and cloud snapshot STT, class waits, pause/resume,
 * failure fallback, exit/cancelDraft cleanup, and tap/PTT invariance.
 */
import { VoiceSessionLoop, type SubmitDraftResult } from './voice-session-loop';
import { PcmCapture } from './pcm-capture';
import type { PlaybackHandle } from './tts-playback-queue';
import type { HandsFreePreset } from './turn-end';
import { VoiceSurfaceStore } from '../state/voice-surface.store';
import type { VoiceMicMode } from '../state/voice-state.types';
import type { ClaudeRpcService } from '@ptah-extension/core';

const FRAME_MS = 20;

interface Run {
  loop: VoiceSessionLoop;
  store: VoiceSurfaceStore;
  rpc: { call: jest.Mock };
  sends: { at: number; text: string }[];
  plays: number[];
  stops: number[];
  sttCalls: { at: number; audioBase64?: string; expectedProviderId?: string }[];
  snapshotCalls: number[];
}

function makeProvider(sttProviderId: 'local' | 'elevenlabs') {
  return {
    transcription: true,
    synthesis: true,
    stt: {
      providerId: sttProviderId,
      providerLabel: sttProviderId === 'local' ? 'Local' : 'ElevenLabs',
      modelLabel: 'model',
      ready: true,
      status: 'Ready' as const,
    },
    tts: {
      providerId: 'local' as const,
      providerLabel: 'Local',
      modelLabel: 'voice',
      ready: true,
      status: 'Ready' as const,
    },
  };
}

function wavActiveSamples(audioBase64: string): number {
  const bytes = atob(audioBase64);
  let active = 0;
  for (let i = 44; i + 1 < bytes.length; i += 2) {
    const lo = bytes.charCodeAt(i);
    const hi = bytes.charCodeAt(i + 1);
    const val = (hi << 8) | lo;
    const signed = val >= 0x8000 ? val - 0x10000 : val;
    if (Math.abs(signed) > 100) active++;
  }
  return active;
}

type TranscriptSpec =
  | (string | { fail: true })[]
  | ((audioBase64: string, callIndex: number) => string | { fail: true });

function makeRun(opts: {
  mode?: VoiceMicMode;
  provider?: 'local' | 'elevenlabs';
  preset?: HandsFreePreset;
  endpointMs?: number;
  sttMs: number;
  ttsMs?: number;
  transcripts: TranscriptSpec;
  beforeSendClip?: VoiceSessionLoop['port']['beforeSendClip'];
  isStillOwner?: () => boolean;
  isIndependentSpeech?: VoiceSessionLoop['port']['isIndependentSpeech'];
  onStartSpeech?: () => void;
  audioFactory?: VoiceSessionLoop['port']['audioFactory'];
  onSubmit?: () => void;
}): Run {
  const store = new VoiceSurfaceStore();
  store.setMicMode(opts.mode ?? 'hands-free');
  const providerId = opts.provider ?? 'local';
  store.setProvider(makeProvider(providerId));

  const sends: Run['sends'] = [];
  const plays: number[] = [];
  const stops: number[] = [];
  const sttCalls: Run['sttCalls'] = [];
  const snapshotCalls: number[] = [];
  const transcripts = Array.isArray(opts.transcripts)
    ? [...opts.transcripts]
    : opts.transcripts;

  const rpc = {
    call: jest.fn(
      (
        method: string,
        params: { audioBase64?: string; expectedProviderId?: string },
      ) => {
        if (method === 'voice:transcribe') {
          const audioBase64 = params.audioBase64 ?? '';
          const idx = sttCalls.length;
          sttCalls.push({
            at: Date.now(),
            audioBase64,
            expectedProviderId: params.expectedProviderId,
          });
          const next =
            typeof transcripts === 'function'
              ? transcripts(audioBase64, idx)
              : (transcripts.shift() ?? '');
          return new Promise((resolve) =>
            setTimeout(() => {
              if (typeof next === 'object' && next.fail) {
                resolve({ success: false, error: 'stt failed' });
              } else {
                resolve({
                  success: true,
                  data: { ok: true, transcript: next },
                });
              }
            }, opts.sttMs),
          );
        }
        if (method === 'voice:synthesize') {
          return new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  success: true,
                  data: {
                    ok: true,
                    audioBase64: btoa('x'),
                    mimeType: 'audio/mpeg',
                  },
                }),
              opts.ttsMs ?? 100,
            ),
          );
        }
        return Promise.resolve({ success: false });
      },
    ),
  };

  const loop = new VoiceSessionLoop(
    {
      state: store,
      beforeOpenCapture: async () => true,
      beforeSendClip:
        opts.beforeSendClip ??
        (async (scope) => ({
          providerId,
          valid: () => scope.valid(),
        })),
      beforeSynthesis: async (scope) => ({
        providerId: 'local',
        valid: () => scope.valid(),
      }),
      isStillOwner: opts.isStillOwner ?? (() => true),
      isIndependentSpeech: opts.isIndependentSpeech,
      holdSends: () => undefined,
      releaseSends: () => undefined,
      endpointMs: opts.endpointMs ?? 1000,
      handsFreePreset: opts.preset ?? 'normal',
      submitDraft: async (text): Promise<SubmitDraftResult> => {
        sends.push({ at: Date.now(), text });
        opts.onSubmit?.();
        return 'sent';
      },
      onVoiceSend: () => undefined,
      now: () => Date.now(),
      audioFactory:
        opts.audioFactory ??
        ((): PlaybackHandle => ({
          play: async () => {
            plays.push(Date.now());
          },
          stop: () => {
            stops.push(Date.now());
          },
          onEnded: () => undefined,
        })),
    },
    rpc as unknown as ClaudeRpcService,
  );
  loop['providersReady'] = async () => {
    store.setProvider(makeProvider(providerId));
    return true;
  };
  return { loop, store, rpc, sends, plays, stops, sttCalls, snapshotCalls };
}

async function frames(run: Run, ms: number, level: number): Promise<void> {
  for (let t = 0; t < ms; t += FRAME_MS) {
    const sampleFrame = new Float32Array(128).fill(level);
    run.loop['onFrame'](sampleFrame, Date.now());
    const capture = run.loop['capture'];
    if (capture && run.loop['utteranceOpen']) {
      capture['chunks'].push(sampleFrame);
      capture['sampleCount'] += sampleFrame.length;
    }
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(FRAME_MS);
  }
}

describe('G28 hands-free turn-end timing (real EnergyVad + VoiceSessionLoop)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: 100_000 });
    jest
      .spyOn(PcmCapture.prototype, 'start')
      .mockImplementation(async function (this: PcmCapture) {
        this['context'] = {
          sampleRate: 16000,
          close: async () => undefined,
        } as unknown as AudioContext;
        this['chunks'] = [];
        this['sampleCount'] = 0;
      });
    jest.spyOn(PcmCapture.prototype, 'stop').mockResolvedValue(undefined);
    jest
      .spyOn(PcmCapture.prototype, 'beginUtterance')
      .mockImplementation(function (this: PcmCapture) {
        this['chunks'] = [];
        this['sampleCount'] = 0;
      });
    jest
      .spyOn(PcmCapture.prototype, 'discardUtterance')
      .mockImplementation(function (this: PcmCapture) {
        this['chunks'] = [];
        this['sampleCount'] = 0;
        queueMicrotask(() => this['onClip'](null));
      });
    jest.spyOn(PcmCapture.prototype, 'snapshot');
    jest
      .spyOn(PcmCapture.prototype, 'endUtterance')
      .mockImplementation(function (this: PcmCapture) {
        const clip = this['encodeWavClip']();
        this['chunks'] = [];
        this['sampleCount'] = 0;
        queueMicrotask(() => this['onClip'](clip));
      });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: () => 'blob:voice',
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: jest.fn(),
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('local STT snapshots send by class wait from pause start', () => {
    it.each([
      {
        preset: 'normal' as const,
        kind: 'question (English)',
        transcript: 'Is the build passing?',
        expectedWaitMs: 700,
      },
      {
        preset: 'normal' as const,
        kind: 'question (Arabic ؟)',
        transcript: 'عايز تعمل كده؟',
        expectedWaitMs: 700,
      },
      {
        preset: 'normal' as const,
        kind: 'statement',
        transcript: 'Check the build status.',
        expectedWaitMs: 900,
      },
      {
        preset: 'normal' as const,
        kind: 'none (Arabic without end mark)',
        transcript: 'ابعت الرسالة دلوقتي',
        expectedWaitMs: 1400,
      },
      {
        preset: 'normal' as const,
        kind: 'open clause (holds up to max)',
        transcript: 'أنا شايف إن الـ',
        expectedWaitMs: 2500,
      },
      {
        preset: 'fast' as const,
        kind: 'fast question',
        transcript: 'Can you run tests?',
        expectedWaitMs: 560,
      },
      {
        preset: 'fast' as const,
        kind: 'fast statement',
        transcript: 'Run the tests.',
        expectedWaitMs: 720,
      },
      {
        preset: 'fast' as const,
        kind: 'fast none',
        transcript: 'Run the tests',
        expectedWaitMs: 1120,
      },
      {
        preset: 'fast' as const,
        kind: 'fast open',
        transcript: 'Run the tests and',
        expectedWaitMs: 1500,
      },
      {
        preset: 'patient' as const,
        kind: 'patient question',
        transcript: 'Why did it fail?',
        expectedWaitMs: 1120,
      },
      {
        preset: 'patient' as const,
        kind: 'patient statement',
        transcript: 'Check the logs.',
        expectedWaitMs: 1440,
      },
      {
        preset: 'patient' as const,
        kind: 'patient none',
        transcript: 'Check the logs',
        expectedWaitMs: 2240,
      },
      {
        preset: 'patient' as const,
        kind: 'patient open',
        transcript: 'Check the logs and',
        expectedWaitMs: 4000,
      },
    ])(
      '$preset $kind sends at pause+$expectedWaitMs ms',
      async ({ preset, transcript, expectedWaitMs }) => {
        const run = makeRun({
          provider: 'local',
          preset,
          sttMs: 120,
          transcripts: [transcript],
        });
        await run.loop.start();
        await frames(run, 200, 0);
        await frames(run, 1000, 0.1);
        const pausedAt = Date.now();
        await frames(run, 5000, 0);

        expect(run.sttCalls).toHaveLength(1);
        expect(run.sttCalls[0].at - pausedAt).toBe(350);
        expect(PcmCapture.prototype.snapshot).toHaveBeenCalledTimes(1);
        if (expectedWaitMs < 1000) {
          expect(PcmCapture.prototype.endUtterance).not.toHaveBeenCalled();
        }
        expect(
          wavActiveSamples(run.sttCalls[0].audioBase64 ?? ''),
        ).toBeGreaterThan(0);
        expect(run.sends).toHaveLength(1);
        expect(run.sends[0].text).toBe(transcript);
        expect(run.sends[0].at - pausedAt).toBe(expectedWaitMs);

        // New speech after an early snapshot send starts a fresh utterance cleanly.
        await frames(run, 600, 0.1);
        expect(run.loop['utteranceOpen']).toBe(true);
        await run.loop.exit();
      },
    );
  });

  describe('cloud STT takes the same early snapshot as local STT (D52)', () => {
    it.each([
      {
        kind: 'question',
        transcript: 'Is the build passing?',
        expectedWaitMs: 700,
      },
      {
        kind: 'statement',
        transcript: 'Check the build status.',
        expectedWaitMs: 900,
      },
      {
        kind: 'none',
        transcript: 'ابعت الرسالة دلوقتي',
        expectedWaitMs: 1400,
      },
      {
        kind: 'open clause holds up to max',
        transcript: 'أنا شايف إن الـ',
        expectedWaitMs: 2500,
      },
    ])(
      'cloud $kind sends at pause+$expectedWaitMs ms from one snapshot',
      async ({ transcript, expectedWaitMs }) => {
        const run = makeRun({
          provider: 'elevenlabs',
          preset: 'normal',
          sttMs: 120,
          transcripts: [transcript],
        });
        await run.loop.start();
        await frames(run, 200, 0);
        await frames(run, 1000, 0.1);
        const pausedAt = Date.now();
        await frames(run, 4000, 0);

        expect(PcmCapture.prototype.snapshot).toHaveBeenCalledTimes(1);
        expect(run.sttCalls).toHaveLength(1);
        expect(run.sttCalls[0].at - pausedAt).toBe(350);
        expect(run.sttCalls[0].expectedProviderId).toBe('elevenlabs');
        expect(run.sends).toHaveLength(1);
        expect(run.sends[0].text).toBe(transcript);
        expect(run.sends[0].at - pausedAt).toBe(expectedWaitMs);
        await run.loop.exit();
      },
    );
  });

  it('joins a sentence that continues after a 0.5 s pause and after a 0.8 s pause as ONE message', async () => {
    const run = makeRun({
      provider: 'local',
      preset: 'normal',
      sttMs: 100,
      // Snapshot after 0.5 s pause starts at 350 ms and resolves at 450 ms before resume at 500+120=620 ms;
      // Snapshot after 0.8 s pause starts at 350 ms and resolves at 450 ms before resume at 800+120=920 ms;
      // Final snapshot transcribes the complete utterance.
      transcripts: [
        'Run the tests',
        'Run the tests on live voice',
        'Run the tests on live voice now.',
      ],
    });
    await run.loop.start();
    await frames(run, 200, 0);
    // Clause 1 -> 0.5 s pause -> continues
    await frames(run, 600, 0.1);
    await frames(run, 500, 0);
    // Clause 2 -> 0.8 s pause -> continues
    await frames(run, 600, 0.1);
    await frames(run, 800, 0);
    // Clause 3 -> stops
    await frames(run, 600, 0.1);
    const finalPauseAt = Date.now();
    await frames(run, 2000, 0);

    expect(run.sends).toHaveLength(1);
    expect(run.sends[0].text).toBe('Run the tests on live voice now.');
    expect(run.sends[0].at - finalPauseAt).toBe(900);
    await run.loop.exit();
  });

  it('drops a late snapshot result that arrives after speech resumed', async () => {
    // 500 ms STT means snapshot starts at pause+350 ms and resolves at pause+850 ms;
    // user resumes at pause+400 ms (confirmed at pause+520 ms), before STT resolves!
    const run = makeRun({
      provider: 'local',
      preset: 'normal',
      sttMs: 500,
      transcripts: ['Stale half sentence.', 'Complete full sentence.'],
    });
    await run.loop.start();
    await frames(run, 200, 0);
    await frames(run, 600, 0.1);
    // Pause for 400 ms (snapshot triggers at +350 ms), then resume speaking.
    await frames(run, 400, 0);
    await frames(run, 600, 0.1);
    const finalPauseAt = Date.now();
    await frames(run, 2000, 0);

    // Both snapshots ran, the first late one was dropped, only the full sentence sent.
    expect(run.sttCalls).toHaveLength(2);
    expect(run.sends).toHaveLength(1);
    expect(run.sends[0].text).toBe('Complete full sentence.');
    expect(run.sends[0].at - finalPauseAt).toBe(900);
    await run.loop.exit();
  });

  it('adopts an in-flight snapshot at VAD end instead of making a second STT call', async () => {
    // 1000 ms STT: snapshot starts at pause+350 ms, resolves at pause+1350 ms (after VAD end at +1000 ms).
    const run = makeRun({
      provider: 'local',
      preset: 'normal',
      sttMs: 1000,
      transcripts: ['Is this adopted?'],
    });
    await run.loop.start();
    await frames(run, 200, 0);
    await frames(run, 600, 0.1);
    const pausedAt = Date.now();
    await frames(run, 2000, 0);

    expect(run.sttCalls).toHaveLength(1);
    expect(PcmCapture.prototype.snapshot).toHaveBeenCalledTimes(1);
    expect(PcmCapture.prototype.endUtterance).toHaveBeenCalledTimes(1);
    expect(run.sends).toHaveLength(1);
    expect(run.sends[0].text).toBe('Is this adopted?');
    expect(run.sends[0].at - pausedAt).toBeGreaterThanOrEqual(1350);
    expect(run.sends[0].at - pausedAt).toBeLessThanOrEqual(1360);
    await run.loop.exit();
  });

  it('falls back to the normal clip path at VAD end when the snapshot fails', async () => {
    const run = makeRun({
      provider: 'local',
      preset: 'normal',
      sttMs: 150,
      transcripts: [{ fail: true }, 'Recovered from clip.'],
    });
    await run.loop.start();
    await frames(run, 200, 0);
    await frames(run, 600, 0.1);
    const pausedAt = Date.now();
    await frames(run, 2000, 0);

    expect(run.sttCalls).toHaveLength(2);
    expect(PcmCapture.prototype.snapshot).toHaveBeenCalledTimes(1);
    expect(PcmCapture.prototype.endUtterance).toHaveBeenCalledTimes(1);
    expect(run.sends).toHaveLength(1);
    expect(run.sends[0].text).toBe('Recovered from clip.');
    expect(run.sends[0].at - pausedAt).toBeGreaterThanOrEqual(1150);
    expect(run.sends[0].at - pausedAt).toBeLessThanOrEqual(1160);
    await run.loop.exit();
  });

  it('clears snapshot timers and in-flight snapshots on cancelDraft and exit', async () => {
    // 1) cancelDraft during pending snapshot timer (before 350 ms) and in-flight snapshot
    const cancelRun = makeRun({
      provider: 'local',
      preset: 'normal',
      sttMs: 500,
      transcripts: ['Should not send.'],
    });
    await cancelRun.loop.start();
    await frames(cancelRun, 200, 0);
    await frames(cancelRun, 600, 0.1);
    // Pause 400 ms so snapshot starts at +350 ms and is in flight.
    await frames(cancelRun, 400, 0);
    expect(cancelRun.sttCalls).toHaveLength(1);
    cancelRun.loop.cancelDraft();
    await jest.advanceTimersByTimeAsync(2000);
    expect(cancelRun.sends).toHaveLength(0);
    expect(cancelRun.store.draft().text).toBe('');
    await cancelRun.loop.exit();

    // 2) exit (including keepDraft handover) clears snapshot timer and ignores late result
    const exitRun = makeRun({
      provider: 'local',
      preset: 'normal',
      sttMs: 500,
      transcripts: ['After handover.'],
    });
    await exitRun.loop.start();
    await frames(exitRun, 200, 0);
    await frames(exitRun, 600, 0.1);
    await frames(exitRun, 200, 0);
    // Snapshot timer is armed at +350 ms but not fired yet; exit({ keepDraft: true }) cancels it.
    await exitRun.loop.exit({ keepDraft: true });
    await jest.advanceTimersByTimeAsync(2000);
    expect(exitRun.sttCalls).toHaveLength(0);
    expect(exitRun.sends).toHaveLength(0);
  });

  it('keeps tap and push-to-talk behaviour unchanged (no snapshot, no pause auto-send)', async () => {
    // Tap mode
    const tapRun = makeRun({
      mode: 'tap',
      provider: 'local',
      sttMs: 100,
      transcripts: ['Tap narration.'],
    });
    await tapRun.loop.start();
    await frames(tapRun, 200, 0);
    await frames(tapRun, 600, 0.1);
    await frames(tapRun, 2500, 0);
    // Clip transcribed at endpoint, NOT snapshotted, and NOT auto-sent.
    expect(PcmCapture.prototype.snapshot).not.toHaveBeenCalled();
    expect(tapRun.sttCalls).toHaveLength(1);
    expect(PcmCapture.prototype.endUtterance).toHaveBeenCalledTimes(1);
    expect(tapRun.sends).toHaveLength(0);
    expect(tapRun.store.draft().text).toBe('Tap narration.');
    await tapRun.loop.finishDraft();
    expect(tapRun.sends).toHaveLength(1);
    await tapRun.loop.exit();

    // Push-to-talk mode
    const pttRun = makeRun({
      mode: 'ptt',
      provider: 'local',
      sttMs: 100,
      transcripts: ['PTT message.'],
    });
    await pttRun.loop.startPtt();
    await frames(pttRun, 200, 0);
    await frames(pttRun, 600, 0.1);
    await frames(pttRun, 2500, 0);
    expect(PcmCapture.prototype.snapshot).not.toHaveBeenCalled();
    expect(pttRun.sends).toHaveLength(0);
    await pttRun.loop.releasePtt();
    await jest.advanceTimersByTimeAsync(200);
    expect(pttRun.sends).toHaveLength(1);
    expect(pttRun.sends[0].text).toBe('PTT message.');
    await pttRun.loop.exit();
  });

  describe('snapshot echo, noise and speech-cancel parity', () => {
    it('drops agent echo in a snapshot without sending or cancelling playback', async () => {
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        ttsMs: 50,
        transcripts: ['build finished and all tests'],
      });
      await run.loop.start();
      run.loop['speakStatus'](
        'The build finished and all tests passed. Second sentence.',
        'reply',
      );
      await frames(run, 200, 0);
      expect(run.plays.length).toBeGreaterThanOrEqual(1);

      // Playback onset is 300 ms, so speak for 600 ms then pause.
      await frames(run, 600, 0.1);
      const playsBeforeEnd = run.plays.length;
      await frames(run, 1500, 0);

      expect(run.sttCalls).toHaveLength(1);
      expect(run.sends).toHaveLength(0);
      expect(run.plays.length).toBeGreaterThan(playsBeforeEnd);
      await run.loop.exit();
    });

    it('cancels agent speech and sends when a snapshot has real user words', async () => {
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        ttsMs: 50,
        transcripts: ['Wait, stop the build.'],
      });
      await run.loop.start();
      run.loop['speakStatus'](
        'The build finished and all tests passed. Second sentence.',
        'reply',
      );
      await frames(run, 200, 0);
      await frames(run, 600, 0.1);
      const pausedAt = Date.now();
      await frames(run, 1500, 0);

      expect(run.sttCalls).toHaveLength(1);
      expect(run.stops.length).toBeGreaterThanOrEqual(1);
      expect(run.loop['playback'].hasPending).toBe(false);
      expect(run.sends).toHaveLength(1);
      expect(run.sends[0].text).toBe('Wait, stop the build.');
      expect(run.sends[0].at - pausedAt).toBe(900);
      await run.loop.exit();
    });
  });

  describe('review fixes: sub-onset bursts, handover, multi-segment class, stale provider', () => {
    it('transcribes a 100 ms sub-onset word after a pause without adopting the stale snapshot', async () => {
      const seenActiveSamples: number[] = [];
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        transcripts: (audioBase64) => {
          const active = wavActiveSamples(audioBase64);
          seenActiveSamples.push(active);
          return active > 3500 ? 'Delete it no' : 'Delete it';
        },
      });
      await run.loop.start();
      await frames(run, 200, 0);
      // 600 ms speech -> 400 ms silence (snapshot #1 runs at +350 ms)
      await frames(run, 600, 0.1);
      await frames(run, 400, 0);
      expect(run.sttCalls).toHaveLength(1);

      // 100 ms word (< 120 ms onset) followed by silence
      await frames(run, 100, 0.1);
      const freshPauseAt = Date.now();
      await frames(run, 2000, 0);

      expect(run.sttCalls).toHaveLength(2);
      expect(seenActiveSamples[1]).toBeGreaterThan(seenActiveSamples[0]);
      expect(run.sends).toHaveLength(1);
      expect(run.sends[0].text).toBe('Delete it no');
      expect(run.sends[0].at - freshPauseAt).toBe(1400);
      await run.loop.exit();
    });

    it('transcribes a 280 ms sub-playback-onset word after a pause without adopting the stale snapshot', async () => {
      const seenActiveSamples: number[] = [];
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        ttsMs: 50,
        transcripts: (audioBase64) => {
          const active = wavActiveSamples(audioBase64);
          seenActiveSamples.push(active);
          return active > 3000 ? 'Stop the build please.' : 'Stop the build.';
        },
      });
      await run.loop.start();
      run.loop['speakStatus'](
        'Unrelated status update playing aloud during capture.',
        'reply',
      );
      await frames(run, 200, 0);
      // Playback onset is 300 ms: speak 600 ms, then 400 ms silence (snapshot #1 at +350 ms)
      await frames(run, 600, 0.1);
      await frames(run, 400, 0);
      expect(run.sttCalls).toHaveLength(1);

      // 280 ms word (< 300 ms playback onset) followed by silence
      await frames(run, 280, 0.1);
      const freshPauseAt = Date.now();
      await frames(run, 2000, 0);

      expect(run.sttCalls).toHaveLength(2);
      expect(seenActiveSamples[1]).toBeGreaterThan(seenActiveSamples[0]);
      expect(run.sends).toHaveLength(1);
      expect(run.sends[0].text).toBe('Stop the build please.');
      expect(run.sends[0].at - freshPauseAt).toBe(900);
      await run.loop.exit();
    });

    it('keeps an adopted in-flight snapshot across exit({ keepDraft: true }) handover', async () => {
      let owner = true;
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 1000,
        transcripts: ['Kept across handover.'],
        isStillOwner: () => owner,
      });
      await run.loop.start();
      await frames(run, 200, 0);
      await frames(run, 600, 0.1);
      // Pause 1100 ms: snapshot starts at +350 ms (resolves at +1350 ms),
      // VAD end fires at +1000 ms and adopts the still-in-flight snapshot.
      await frames(run, 1100, 0);
      expect(run.sttCalls).toHaveLength(1);
      expect(run.store.draft().pendingClips).toBe(1);

      // Handover happens while the adopted snapshot RPC is still in flight.
      owner = false;
      await run.loop.exit({ keepDraft: true });
      await jest.advanceTimersByTimeAsync(500);

      expect(run.sttCalls).toHaveLength(1);
      expect(run.store.draft().text).toBe('Kept across handover.');
      expect(run.store.caption()).toBeNull();
      expect(run.sends).toHaveLength(0);
    });

    it('classifies multi-segment draft by the last segment rather than the first question word', async () => {
      const run = makeRun({
        provider: 'elevenlabs',
        preset: 'patient',
        sttMs: 100,
        transcripts: ['Where is the login', 'and also the part about'],
      });
      await run.loop.start();
      await frames(run, 200, 0);
      // First clip
      await frames(run, 600, 0.1);
      await frames(run, 1100, 0);
      expect(run.sends).toHaveLength(0);
      // Second clip before patient question wait (1120 ms) elapses
      await frames(run, 600, 0.1);
      const secondPauseAt = Date.now();
      await frames(run, 3000, 0);

      expect(run.sends).toHaveLength(1);
      expect(run.sends[0].text).toBe(
        'Where is the login and also the part about',
      );
      // Patient 'none' wait is 2240 ms, NOT patient 'question' (1120 ms)
      expect(run.sends[0].at - secondPauseAt).toBe(2240);
      await run.loop.exit();
    });

    it('sends the snapshot to the service that consent approves when cached state is stale', async () => {
      const beforeSendClip = jest.fn(async (scope: { valid(): boolean }) => ({
        providerId: 'elevenlabs' as const,
        valid: () => scope.valid(),
      }));
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        transcripts: ['Cloud snapshot.'],
        beforeSendClip,
      });
      await run.loop.start();
      await frames(run, 200, 0);
      await frames(run, 600, 0.1);
      const pausedAt = Date.now();
      await frames(run, 2000, 0);

      // The snapshot at +350 ms goes out fenced to the approved service, never the stale one.
      expect(beforeSendClip).toHaveBeenCalledWith(expect.anything(), {
        askUser: false,
      });
      expect(run.store.toast()).toBeNull();
      expect(run.sttCalls).toHaveLength(1);
      expect(run.sttCalls[0].at - pausedAt).toBe(350);
      expect(run.sttCalls[0].expectedProviderId).toBe('elevenlabs');
      expect(run.sends).toHaveLength(1);
      expect(run.sends[0].text).toBe('Cloud snapshot.');
      expect(run.sends[0].at - pausedAt).toBe(900);
      await run.loop.exit();
    });

    it('keeps the open utterance when snapshot consent gets cancelled with askUser false, then asks once at VAD end and handles a decline', async () => {
      const beforeSendClip = jest.fn(
        async (_scope, options?: { askUser?: boolean }) =>
          options?.askUser === false
            ? ('cancelled' as const)
            : ('declined' as const),
      );
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        transcripts: ['Never sent.'],
        beforeSendClip,
      });
      await run.loop.start();
      await frames(run, 200, 0);
      await frames(run, 600, 0.1);
      // Past snapshot trigger (+350 ms), before VAD end (+1000 ms):
      // snapshot called with askUser: false, got 'cancelled', kept the utterance open with no toast or mic close.
      await frames(run, 500, 0);
      expect(beforeSendClip).toHaveBeenCalledTimes(1);
      expect(beforeSendClip).toHaveBeenLastCalledWith(expect.anything(), {
        askUser: false,
      });
      expect(run.sttCalls).toHaveLength(0);
      expect(run.loop['utteranceOpen']).toBe(true);
      expect(run.store.captureOpen()).toBe(true);
      expect(run.store.micState()).toBe('hands-free-listening');
      expect(run.store.toast()).toBeNull();
      expect(run.store.draft().failedClip).toBe(false);

      // At VAD end (+1000 ms), the clip asks once; declining closes the mic and leaves a failed clip with Retry.
      await frames(run, 600, 0);
      expect(beforeSendClip).toHaveBeenCalledTimes(2);
      expect(beforeSendClip.mock.calls[1][1]).toBeUndefined();
      expect(run.sttCalls).toHaveLength(0);
      expect(run.loop['utteranceOpen']).toBe(false);
      expect(run.store.captureOpen()).toBe(false);
      expect(run.store.micState()).toBe('hands-free-paused');
      expect(run.store.draft().failedClip).toBe(true);
      expect(run.store.toast()?.tone).toBe('error');
      expect(run.sends).toHaveLength(0);
      await run.loop.exit();
    });
  });

  describe('streamed reply first-audio timing', () => {
    it('speaks first streamed audio before the turn end and records one latency mark', async () => {
      let latestToken: number | undefined;
      const endedCallbacks: (() => void)[] = [];
      const customPlays: number[] = [];
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        ttsMs: 100,
        transcripts: ['Check the build.'],
        onSubmit: () => run.loop.armTypedTurn(undefined, { origin: 'user' }),
        audioFactory: (): PlaybackHandle => ({
          play: async () => {
            customPlays.push(Date.now());
          },
          stop: () => undefined,
          onEnded: (cb) => {
            endedCallbacks.push(cb);
          },
        }),
      });
      const origSend = run.loop['port'].onVoiceSend;
      run.loop['port'].onVoiceSend = (token, minSeq) => {
        origSend?.(token, minSeq);
        latestToken = token;
      };
      await run.loop.start();
      await frames(run, 200, 0);
      await frames(run, 600, 0.1);
      await frames(run, 900, 0);
      expect(run.sends).toHaveLength(1);
      const token = latestToken as number;

      // Model streams a spoken sentence mid-turn before the turn ends.
      await jest.advanceTimersByTimeAsync(200);
      expect(
        run.loop.speakStreamChunk('m1:0', 'Checking the build.', false, token),
      ).toBe('spoken');
      await jest.advanceTimersByTimeAsync(100);
      expect(customPlays).toHaveLength(1);
      const firstAudioAt = customPlays[0];
      endedCallbacks.shift()?.();

      // Turn finishes later and speaks only the unoffered remainder.
      await jest.advanceTimersByTimeAsync(500);
      const turnEndAt = Date.now();
      run.loop.onTurnBoundary(
        '<!-- spoken: Checking the build. All green. -->',
        token,
        true,
        { blocks: ['All green.'], heardAny: true },
      );
      await jest.advanceTimersByTimeAsync(100);
      expect(customPlays).toHaveLength(2);
      expect(firstAudioAt).toBeLessThan(turnEndAt);
      expect(run.loop.getLatencyMarks()).toHaveLength(1);
      await run.loop.exit();
    });
  });

  describe('short words and drop notices (B5)', () => {
    it.each(['no', 'لا'])(
      'transcribes and sends a 120 ms idle word %j',
      async (word) => {
        const run = makeRun({
          provider: 'local',
          preset: 'normal',
          sttMs: 100,
          transcripts: [word],
        });
        await run.loop.start();
        await frames(run, 200, 0);
        await frames(run, 120, 0.1);
        await frames(run, 2500, 0);

        expect(run.sttCalls).toHaveLength(1);
        expect(run.sends).toHaveLength(1);
        expect(run.sends[0].text).toBe(word);
        expect(run.store.toast()).toBeNull();
        await run.loop.exit();
      },
    );

    it.each(['stop', 'وقف'])(
      'stops playback within 0.3 s and transcribes short barge-in word %j',
      async (word) => {
        const run = makeRun({
          provider: 'local',
          preset: 'normal',
          sttMs: 100,
          ttsMs: 50,
          transcripts: [word],
        });
        await run.loop.start();
        run.loop['speakStatus'](
          'The build finished and all tests passed. Second sentence.',
          'reply',
        );
        await frames(run, 200, 0);
        expect(run.plays.length).toBeGreaterThanOrEqual(1);

        const speechStartAt = Date.now();
        await frames(run, 220, 0.1);
        expect(run.stops.length).toBeGreaterThanOrEqual(1);
        expect(run.stops[0] - speechStartAt).toBeLessThan(300);

        await frames(run, 2500, 0);
        expect(run.loop['playback'].hasPending).toBe(false);
        expect(run.sttCalls).toHaveLength(1);
        expect(run.sends).toHaveLength(1);
        expect(run.sends[0].text).toBe(word);
        await run.loop.exit();
      },
    );

    it('does not stop playback on a 180 ms noise', async () => {
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        ttsMs: 50,
        transcripts: ['never called'],
      });
      await run.loop.start();
      run.loop['speakStatus']('The build finished.', 'reply');
      await frames(run, 200, 0);
      await frames(run, 180, 0.1);
      await frames(run, 1500, 0);
      expect(run.stops).toHaveLength(0);
      expect(run.sttCalls).toHaveLength(0);
      await run.loop.exit();
    });

    it.each([
      ['There are no errors. Second sentence.', 'No.', 'No'],
      ['لا توجد أخطاء. الجملة الثانية.', 'لا', 'لا'],
    ])(
      'cuts playback for good on a control word the agent also said (%s)',
      async (spoken, word, shown) => {
        const run = makeRun({
          provider: 'local',
          preset: 'normal',
          sttMs: 100,
          ttsMs: 50,
          transcripts: [word],
        });
        await run.loop.start();
        run.loop['speakStatus'](spoken, 'reply');
        await frames(run, 200, 0);
        const playsBefore = run.plays.length;
        await frames(run, 260, 0.1);
        await frames(run, 2500, 0);
        expect(run.plays).toHaveLength(playsBefore);
        expect(run.loop['playback'].hasPending).toBe(false);
        expect(run.sends).toHaveLength(0);
        expect(run.store.toast()).toEqual({
          message: `Stopped. Say it again to send "${shown}".`,
          tone: 'info',
        });
        await run.loop.exit();
      },
    );

    it.each(['Thank you.', 'Yeah.', 'Okay.', 'شكراً', 'تمام'])(
      'drops a 400 ms %j over playback and resumes the reply',
      async (heard) => {
        const run = makeRun({
          provider: 'local',
          preset: 'normal',
          sttMs: 100,
          ttsMs: 50,
          transcripts: [heard],
        });
        await run.loop.start();
        run.loop['speakStatus']('The build finished. Next step.', 'reply');
        await frames(run, 200, 0);
        const playsBefore = run.plays.length;
        await frames(run, 400, 0.1);
        await frames(run, 2500, 0);
        expect(run.sttCalls).toHaveLength(1);
        expect(run.sends).toHaveLength(0);
        expect(run.plays.length).toBeGreaterThan(playsBefore);
        expect(run.store.toast()?.tone).toBe('info');
        await run.loop.exit();
      },
    );

    it.each(['Yeah.', 'Okay.', 'تمام'])(
      'sends the answer %j while the agent is silent',
      async (answer) => {
        const run = makeRun({
          provider: 'local',
          preset: 'normal',
          sttMs: 100,
          transcripts: [answer],
        });
        await run.loop.start();
        await frames(run, 200, 0);
        await frames(run, 400, 0.1);
        await frames(run, 2500, 0);
        expect(run.sends.map((send) => send.text)).toEqual([answer]);
        await run.loop.exit();
      },
    );

    it('port contract: does not cut playback when isIndependentSpeech rejects onset and shows a notice', async () => {
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        ttsMs: 50,
        isIndependentSpeech: () => false,
        transcripts: ['never called'],
      });
      await run.loop.start();
      run.loop['speakStatus'](
        'The build finished and all tests passed. Second sentence.',
        'reply',
      );
      await frames(run, 200, 0);
      expect(run.plays.length).toBeGreaterThanOrEqual(1);

      await frames(run, 220, 0.1);
      await frames(run, 1500, 0);

      expect(run.stops).toHaveLength(0);
      expect(run.loop['playback'].hasPending).toBe(true);
      expect(run.sttCalls).toHaveLength(0);
      expect(run.sends).toHaveLength(0);
      expect(run.store.toast()).toEqual(
        expect.objectContaining({ tone: 'info' }),
      );
      await run.loop.exit();
    });

    it.each([
      {
        label: '1-word English',
        spoken: 'The build finished and all tests passed. Next step.',
        echo: 'passed',
      },
      {
        label: '2-word English',
        spoken: 'The build finished and all tests passed. Next step.',
        echo: 'tests passed',
      },
      {
        label: '3-word English',
        spoken: 'The build passed. Next step.',
        echo: 'the build passed',
      },
      {
        label: '1-word Arabic',
        spoken: 'اكتمل البناء والاختبارات نجحت. الخطوة التالية.',
        echo: 'الاختبارات',
      },
      {
        label: '2-word Arabic with diacritics and alef',
        spoken: 'اكتمل البناء والاختبارات نجحت. الخطوة التالية.',
        echo: 'الإختبارات نَجَحَتْ',
      },
    ])(
      'resumes playback without cutting and shows a notice on a transcript-matched short echo clip ($label)',
      async ({ spoken, echo }) => {
        const run = makeRun({
          provider: 'local',
          preset: 'normal',
          sttMs: 100,
          ttsMs: 50,
          transcripts: [echo],
        });
        await run.loop.start();
        run.loop['speakStatus'](spoken, 'reply');
        await frames(run, 200, 0);
        const playsBefore = run.plays.length;
        expect(playsBefore).toBeGreaterThanOrEqual(1);
        const invalidate = jest.spyOn(run.loop['playback'], 'invalidate');

        await frames(run, 220, 0.1);
        await frames(run, 1500, 0);

        expect(run.sttCalls).toHaveLength(1);
        expect(run.sends).toHaveLength(0);
        expect(invalidate).not.toHaveBeenCalled();
        expect(run.plays.length).toBeGreaterThan(playsBefore);
        expect(run.loop['playback'].hasPending).toBe(true);
        expect(run.store.toast()).toEqual(
          expect.objectContaining({ tone: 'info' }),
        );
        await run.loop.exit();
      },
    );

    it('drops a click or burst under 100 ms with no STT call and no notice', async () => {
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        transcripts: ['never called'],
      });
      await run.loop.start();
      await frames(run, 200, 0);
      await frames(run, 80, 0.1);
      await frames(run, 2000, 0);

      expect(run.sttCalls).toHaveLength(0);
      expect(run.sends).toHaveLength(0);
      expect(run.store.toast()).toBeNull();
      await run.loop.exit();
    });

    it('shows a notice when a speech-level clip is dropped as noise after passing VAD start', async () => {
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        transcripts: ['[music]'],
      });
      await run.loop.start();
      await frames(run, 200, 0);
      await frames(run, 160, 0.1);
      await frames(run, 2000, 0);

      expect(run.sttCalls).toHaveLength(1);
      expect(run.sends).toHaveLength(0);
      expect(run.store.toast()).toEqual(
        expect.objectContaining({ tone: 'info' }),
      );
      await run.loop.exit();
    });

    it.each(['Thank you.', 'thanks', 'you', 'bye', 'شكراً', 'شكرا لكم'])(
      'drops short (<250 ms) idle hallucination %j with notice and no send',
      async (hallucination) => {
        const run = makeRun({
          provider: 'local',
          preset: 'normal',
          sttMs: 100,
          transcripts: [hallucination],
        });
        await run.loop.start();
        await frames(run, 200, 0);
        await frames(run, 120, 0.1);
        await frames(run, 2000, 0);

        expect(run.sttCalls).toHaveLength(1);
        expect(run.sends).toHaveLength(0);
        expect(run.store.toast()).toEqual(
          expect.objectContaining({ tone: 'info' }),
        );
        await run.loop.exit();
      },
    );

    it.each(['Thank you.', 'thanks', 'شكراً'])(
      'drops short (<250 ms) over-playback hallucination %j without cutting playback',
      async (hallucination) => {
        const run = makeRun({
          provider: 'local',
          preset: 'normal',
          sttMs: 100,
          ttsMs: 50,
          transcripts: [hallucination],
        });
        await run.loop.start();
        run.loop['speakStatus'](
          'The build finished and all tests passed. Second sentence.',
          'reply',
        );
        await frames(run, 200, 0);
        const playsBefore = run.plays.length;
        expect(playsBefore).toBeGreaterThanOrEqual(1);
        const invalidate = jest.spyOn(run.loop['playback'], 'invalidate');

        await frames(run, 220, 0.1);
        await frames(run, 1500, 0);

        expect(run.sttCalls).toHaveLength(1);
        expect(run.sends).toHaveLength(0);
        expect(invalidate).not.toHaveBeenCalled();
        expect(run.plays.length).toBeGreaterThan(playsBefore);
        expect(run.loop['playback'].hasPending).toBe(true);
        expect(run.store.toast()).toEqual(
          expect.objectContaining({ tone: 'info' }),
        );
        await run.loop.exit();
      },
    );

    it.each([
      'no',
      'yes',
      'stop',
      'wait',
      'ok',
      'لا',
      'نعم',
      'وقف',
      'استنى',
      'خلاص',
    ])(
      'keeps short (<250 ms) idle one-word answer %j and sends it',
      async (answer) => {
        const run = makeRun({
          provider: 'local',
          preset: 'normal',
          sttMs: 100,
          transcripts: [answer],
        });
        await run.loop.start();
        await frames(run, 200, 0);
        await frames(run, 120, 0.1);
        await frames(run, 2500, 0);

        expect(run.sttCalls).toHaveLength(1);
        expect(run.sends).toHaveLength(1);
        expect(run.sends[0].text).toBe(answer);
        await run.loop.exit();
      },
    );

    it('keeps "Thank you." when the utterance is >= 250 ms', async () => {
      const run = makeRun({
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        transcripts: ['Thank you.'],
      });
      await run.loop.start();
      await frames(run, 200, 0);
      await frames(run, 300, 0.1);
      await frames(run, 2500, 0);

      expect(run.sttCalls).toHaveLength(1);
      expect(run.sends).toHaveLength(1);
      expect(run.sends[0].text).toBe('Thank you.');
      await run.loop.exit();
    });

    it('keeps push-to-talk legacy thresholds: 100 ms click shows "Hold to talk." without sending', async () => {
      const run = makeRun({
        mode: 'ptt',
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        transcripts: ['never called'],
      });
      expect(await run.loop.startPtt()).toBe(true);
      await frames(run, 120, 0.1);
      const released = run.loop.releasePtt();
      await jest.advanceTimersByTimeAsync(200);
      await released;

      expect(run.sttCalls).toHaveLength(0);
      expect(run.sends).toHaveLength(0);
      expect(run.store.toast()?.message).toBe('Hold to talk.');
      await run.loop.exit();
    });

    it('keeps push-to-talk legacy minUtteranceMs (250 ms): 140 ms utterance is discarded by VAD', async () => {
      const run = makeRun({
        mode: 'ptt',
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        transcripts: ['never called'],
      });
      expect(await run.loop.startPtt()).toBe(true);
      await frames(run, 140, 0.1);
      await frames(run, 1500, 0);
      await run.loop.releasePtt();

      expect(run.sttCalls).toHaveLength(0);
      expect(run.sends).toHaveLength(0);
      await run.loop.exit();
    });

    it('keeps tap mode legacy thresholds: 100 ms click does not start and 140 ms burst discards (<250 ms)', async () => {
      const run = makeRun({
        mode: 'tap',
        provider: 'local',
        preset: 'normal',
        sttMs: 100,
        transcripts: ['never called'],
      });
      await run.loop.start();
      await frames(run, 120, 0.1);
      await frames(run, 1500, 0);
      expect(run.loop['speechDetected']).toBe(false);
      expect(run.sttCalls).toHaveLength(0);

      await frames(run, 140, 0.1);
      await frames(run, 1500, 0);
      expect(run.sttCalls).toHaveLength(0);
      expect(run.store.toast()).toBeNull();
      await run.loop.exit();
    });
  });
});
