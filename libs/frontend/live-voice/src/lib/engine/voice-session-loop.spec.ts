import {
  DEFAULT_CONTINUE_WINDOW_MS,
  VoiceSessionLoop,
  type SubmitDraftResult,
  type VoiceLoopOptions,
  type VoiceSurfacePort,
} from './voice-session-loop';
import { HANDS_FREE_PRESET_WAITS } from './turn-end';
import type {
  ClipConsent,
  ClipConsentOptions,
  SpeechConsent,
  SpeechScope,
} from './voice-surface.port';
import { PcmCapture, type PcmClip } from './pcm-capture';
import { SubmitWindow } from './submit-window';
import type { PlaybackHandle } from './tts-playback-queue';
import type { VadTransition } from './vad';
import { VoiceSurfaceStore } from '../state/voice-surface.store';
import type { VoiceMicMode } from '../state/voice-state.types';
import type { DraftSource } from '../model/narration-draft';
import type { ClaudeRpcService } from '@ptah-extension/core';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}

/** Set while a test runs on Jest's fake timers, so `flush` advances them instead of waiting. */
let timersFaked = false;

/** One timer turn: every due timer and the promise chains behind it have run. */
async function flush(): Promise<void> {
  if (timersFaked) {
    // Node runs a 0 ms timer after 1 ms, so this matches the real-timer turn.
    await jest.advanceTimersByTimeAsync(1);
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function clip(name: string): PcmClip {
  return { audioBase64: name, mimeType: 'audio/wav' };
}

interface Harness {
  readonly loop: VoiceSessionLoop;
  readonly store: VoiceSurfaceStore;
  readonly rpc: { call: jest.Mock };
  readonly coordinator: {
    startVoice: jest.Mock;
    stopVoiceLocally: jest.Mock;
    stop: jest.Mock;
  };
  readonly submitDraft: jest.Mock<
    Promise<SubmitDraftResult>,
    [string, DraftSource]
  >;
  readonly onVoiceSend: jest.Mock;
  readonly audio: { play: jest.Mock; ended: (() => void)[] };
  /** Resolves the pending transcription for a clip name. */
  transcribe(name: string, transcript: string | null): Promise<void>;
  /** Feeds one frame through the loop with the given VAD transition. */
  frame(transition: VadTransition): void;
  advance(ms: number): void;
}

const harnesses: Harness[] = [];

function createHarness(
  mode: VoiceMicMode = 'tap',
  options: Pick<
    VoiceLoopOptions,
    'captureFactories' | 'onCaptureOpened' | 'continueWindowMs'
  > = {},
  ownership: Partial<
    Pick<
      VoiceSurfacePort,
      | 'beforeOpenCapture'
      | 'beforeSendClip'
      | 'beforeSynthesis'
      | 'isStillOwner'
      | 'onStartAbandoned'
    >
  > = {},
): Harness {
  const store = new VoiceSurfaceStore();
  store.setMicMode(mode);
  const pending = new Map<string, Deferred<unknown>>();
  const rpc = {
    call: jest.fn((method: string, params: { audioBase64?: string }) => {
      if (method === 'voice:transcribe') {
        const entry = deferred<unknown>();
        pending.set(params.audioBase64 ?? '', entry);
        return entry.promise;
      }
      if (method === 'voice:synthesize')
        return Promise.resolve({
          success: true,
          data: { ok: true, audioBase64: btoa('x'), mimeType: 'audio/mpeg' },
        });
      return Promise.resolve({ success: false });
    }),
  };
  const coordinator = {
    startVoice: jest.fn(),
    stopVoiceLocally: jest.fn(),
    stop: jest.fn(),
  };
  const submitDraft = jest.fn<
    Promise<SubmitDraftResult>,
    [string, DraftSource]
  >(async () => 'sent');
  const onVoiceSend = jest.fn();
  const audio = {
    play: jest.fn(async () => undefined),
    ended: [] as (() => void)[],
  };
  let clock = 1000;
  const loop = new VoiceSessionLoop(
    {
      state: store,
      beforeOpenCapture: async () => true,
      beforeSendClip: async (scope) => ({
        providerId: 'local',
        valid: () => scope.valid(),
      }),
      beforeSynthesis: async (scope) => ({
        providerId: 'local',
        valid: () => scope.valid(),
      }),
      isStillOwner: () => true,
      holdSends: () => coordinator.startVoice(),
      releaseSends: () => coordinator.stopVoiceLocally(),
      continueWindowMs: 0,
      ...options,
      submitDraft,
      onVoiceSend,
      now: () => clock,
      audioFactory: (): PlaybackHandle => ({
        play: audio.play,
        stop: jest.fn(),
        onEnded: (callback) => {
          audio.ended.push(callback);
        },
      }),
      ...ownership,
    },
    rpc as unknown as ClaudeRpcService,
  );
  loop['providersReady'] = async () => true;
  let frameTime = 0;
  const vad = jest.spyOn(loop['vad'], 'processFrame');
  const harness: Harness = {
    loop,
    store,
    rpc,
    coordinator,
    submitDraft,
    onVoiceSend,
    audio,
    async transcribe(name, transcript) {
      await flush();
      const entry = pending.get(name);
      if (!entry) throw new Error(`no pending transcription for ${name}`);
      pending.delete(name);
      entry.resolve(
        transcript === null
          ? { success: false, error: 'stt failed' }
          : { success: true, data: { ok: true, transcript } },
      );
      await flush();
      // The hands-free send gate checks the draft one timer turn after the transcript.
      await flush();
    },
    frame(transition) {
      vad.mockReturnValueOnce(transition);
      frameTime += 20;
      loop['onFrame'](new Float32Array(128).fill(0.1), frameTime);
    },
    advance(ms) {
      clock += ms;
    },
  };
  harnesses.push(harness);
  return harness;
}

describe('VoiceSessionLoop', () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  let endUtteranceClip: PcmClip | null;

  beforeEach(() => {
    endUtteranceClip = null;
    jest.spyOn(PcmCapture.prototype, 'start').mockResolvedValue(undefined);
    jest.spyOn(PcmCapture.prototype, 'stop').mockResolvedValue(undefined);
    jest
      .spyOn(PcmCapture.prototype, 'beginUtterance')
      .mockReturnValue(undefined);
    jest
      .spyOn(PcmCapture.prototype, 'discardUtterance')
      .mockReturnValue(undefined);
    jest
      .spyOn(PcmCapture.prototype, 'endUtterance')
      .mockImplementation(function (this: PcmCapture) {
        const next = endUtteranceClip;
        endUtteranceClip = null;
        if (next) this['onClip'](next);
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

  afterEach(async () => {
    // No path in the voice loop may abort the agent's work.
    for (const harness of harnesses.splice(0)) {
      expect(
        harness.rpc.call.mock.calls.filter(
          ([method]) => method === 'chat:abort',
        ),
      ).toHaveLength(0);
      expect(harness.coordinator.stop).not.toHaveBeenCalled();
      await harness.loop.exit();
    }
    jest.restoreAllMocks();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: originalCreate,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: originalRevoke,
    });
  });

  it.each(['permission', 'worklet'])(
    'stops tracks when cancelled during %s',
    async (phase) => {
      jest.mocked(PcmCapture.prototype.start).mockRestore();
      jest.mocked(PcmCapture.prototype.stop).mockRestore();
      const permission = deferred<MediaStream>();
      const worklet = deferred<void>();
      const stop = jest.fn();
      const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
      const getUserMedia = jest.fn(() => permission.promise);
      const addModule = jest.fn(() => worklet.promise);
      const onCaptureOpened = jest.fn();
      const h = createHarness('hands-free', {
        onCaptureOpened,
        captureFactories: {
          getUserMedia,
          audioContext: () =>
            ({
              audioWorklet: { addModule },
              close: jest.fn(),
            }) as unknown as AudioContext,
        },
      });
      const starting = h.loop.start();
      if (phase === 'worklet') permission.resolve(stream);
      await flush();
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(addModule).toHaveBeenCalledTimes(phase === 'worklet' ? 1 : 0);
      const stopping = h.loop.exit();
      if (phase === 'permission') {
        permission.resolve(stream);
        await flush();
        expect(addModule).not.toHaveBeenCalled();
      }
      expect(stop).toHaveBeenCalledTimes(1);
      await stopping;
      worklet.resolve();
      expect(await starting).toBe(false);
      expect(onCaptureOpened).not.toHaveBeenCalled();
      expect(h.store.voiceError()).toBeNull();
      expect(h.store.captureOpen()).toBe(false);
    },
  );

  describe('voice ownership', () => {
    const track = () => {
      const stop = jest.fn();
      return {
        stop,
        stream: { getTracks: () => [{ stop }] } as unknown as MediaStream,
      };
    };
    const audioContext = (addModule: jest.Mock) => () =>
      ({
        audioWorklet: { addModule },
        close: jest.fn(),
      }) as unknown as AudioContext;

    it('claims the voice before any microphone access', async () => {
      jest.mocked(PcmCapture.prototype.start).mockRestore();
      jest.mocked(PcmCapture.prototype.stop).mockRestore();
      const claim = deferred<boolean>();
      const getUserMedia = jest.fn(
        () => new Promise<MediaStream>(() => undefined),
      );
      const h = createHarness(
        'tap',
        {
          captureFactories: {
            getUserMedia,
            audioContext: audioContext(jest.fn()),
          },
        },
        { beforeOpenCapture: () => claim.promise },
      );
      void h.loop.start();
      await flush();
      expect(getUserMedia).not.toHaveBeenCalled();
      claim.resolve(true);
      await flush();
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    });

    it('gives the capture scope to the surface before the surface owns the voice', async () => {
      // The surface claims the voice inside this hook, so the scope must not wait for ownership.
      let owner = false;
      let scopeValidBeforeClaim: boolean | null = null;
      const h = createHarness(
        'tap',
        {},
        {
          beforeOpenCapture: async (scope) => {
            scopeValidBeforeClaim = scope.valid();
            owner = true;
            return true;
          },
          isStillOwner: () => owner,
        },
      );
      expect(await h.loop.start()).toBe(true);
      expect(scopeValidBeforeClaim).toBe(true);
      expect(h.store.captureOpen()).toBe(true);
    });

    it.each<VoiceMicMode>(['tap', 'ptt', 'hands-free'])(
      'opens no microphone and changes no state when the claim is lost in %s mode',
      async (mode) => {
        const onCaptureOpened = jest.fn();
        const h = createHarness(
          mode,
          { onCaptureOpened },
          { beforeOpenCapture: async () => false },
        );
        const read = () => ({
          micState: h.store.micState(),
          captureOpen: h.store.captureOpen(),
          active: h.store.voiceActive(),
          error: h.store.voiceError(),
          toast: h.store.toast(),
        });
        const before = read();
        const started = mode === 'ptt' ? h.loop.startPtt() : h.loop.start();
        expect(await started).toBe(false);
        expect(PcmCapture.prototype.start).not.toHaveBeenCalled();
        expect(h.coordinator.startVoice).not.toHaveBeenCalled();
        expect(onCaptureOpened).not.toHaveBeenCalled();
        expect(read()).toEqual(before);
      },
    );

    it.each(['claim', 'permission', 'worklet'])(
      'drops the capture when the voice is lost during %s',
      async (phase) => {
        jest.mocked(PcmCapture.prototype.start).mockRestore();
        jest.mocked(PcmCapture.prototype.stop).mockRestore();
        const claim = deferred<boolean>();
        const permission = deferred<MediaStream>();
        const worklet = deferred<void>();
        const { stop, stream } = track();
        const getUserMedia = jest.fn(() => permission.promise);
        const addModule = jest.fn(() => worklet.promise);
        let owner = true;
        const h = createHarness(
          'tap',
          {
            captureFactories: {
              getUserMedia,
              audioContext: audioContext(addModule),
            },
          },
          {
            beforeOpenCapture: () => claim.promise,
            isStillOwner: () => owner,
          },
        );
        const starting = h.loop.start();
        await flush();
        if (phase === 'claim') owner = false;
        claim.resolve(true);
        await flush();
        expect(getUserMedia).toHaveBeenCalledTimes(phase === 'claim' ? 0 : 1);
        if (phase === 'permission') owner = false;
        permission.resolve(stream);
        await flush();
        expect(addModule).toHaveBeenCalledTimes(phase === 'worklet' ? 1 : 0);
        owner = false;
        // The worklet node cannot be built in jsdom; a rejected load covers the same exit.
        worklet.reject(new Error('worklet'));
        expect(await starting).toBe(false);
        expect(stop).toHaveBeenCalledTimes(phase === 'claim' ? 0 : 1);
        expect(h.store.voiceError()).toBeNull();
        expect(h.store.toast()).toBeNull();
        expect(h.store.captureOpen()).toBe(false);
        expect(h.store.voiceActive()).toBe(false);
      },
    );

    it('closes a capture that finished opening after the voice was lost', async () => {
      let owner = true;
      const h = createHarness('tap', {}, { isStillOwner: () => owner });
      jest.mocked(PcmCapture.prototype.start).mockImplementation(async () => {
        owner = false;
      });
      expect(await h.loop.start()).toBe(false);
      expect(PcmCapture.prototype.stop).toHaveBeenCalledTimes(1);
      expect(h.store.captureOpen()).toBe(false);
      expect(h.store.voiceActive()).toBe(false);
      expect(h.coordinator.startVoice).not.toHaveBeenCalled();
    });

    it.each<VoiceMicMode>(['tap', 'ptt'])(
      'claims again on the next utterance in %s mode and stays closed when it loses',
      async (mode) => {
        let grant = true;
        const beforeOpenCapture = jest.fn(async () => grant);
        const h = createHarness(mode, {}, { beforeOpenCapture });
        const open = () =>
          mode === 'ptt' ? h.loop.startPtt() : h.loop.start();
        expect(await open()).toBe(true);
        h.advance(1000);
        if (mode === 'ptt') await h.loop.releasePtt();
        else await h.loop.finishDraft();
        expect(h.store.captureOpen()).toBe(false);
        grant = false;
        expect(await open()).toBe(false);
        expect(beforeOpenCapture).toHaveBeenCalledTimes(2);
        expect(PcmCapture.prototype.start).toHaveBeenCalledTimes(1);
        expect(h.store.captureOpen()).toBe(false);
      },
    );
  });

  describe('transcript noise (R-P1-1)', () => {
    it('drops a noise-only clip and keeps meaningful speech', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('noise'));
      void h.loop['onClip'](clip('speech'));
      await h.transcribe('noise', '[outro jingle] um, uh');
      await h.transcribe('speech', 'Check the build');
      expect(h.store.draft().text).toBe('Check the build');
      expect(h.store.draft().pendingClips).toBe(0);
      expect(h.store.draft().source).toBe('voice');
    });

    it('sends nothing when a finished draft held only noise', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('noise'));
      const finished = h.loop.finishDraft();
      await h.transcribe('noise', '[music]');
      expect(await finished).toBe('empty');
      expect(h.submitDraft).not.toHaveBeenCalled();
      expect(h.store.toast()?.message).toBe('Nothing to send yet.');
    });
  });

  describe('narration draft (R-P1b-2)', () => {
    it('keeps every clip in capture order when transcripts resolve out of order', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      void h.loop['onClip'](clip('b'));
      void h.loop['onClip'](clip('c'));
      expect(h.store.draft().pendingClips).toBe(3);
      await h.transcribe('c', 'third');
      await h.transcribe('a', 'first');
      await h.transcribe('b', 'second');
      expect(h.store.draft().text).toBe('first second third');
      expect(
        h.rpc.call.mock.calls.filter(([m]) => m === 'voice:transcribe'),
      ).toHaveLength(3);
    });

    it('keeps user edits when a later clip settles', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      await h.transcribe('a', 'first');
      h.loop.editDraft('first, edited');
      void h.loop['onClip'](clip('b'));
      await h.transcribe('b', 'second');
      expect(h.store.draft().text).toBe('first, edited second');
    });

    it('captures a clip at VAD end without sending in tap mode', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      expect(h.store.micState()).toBe('narrating');
      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      expect(h.store.micState()).toBe('narration-paused');
      await h.transcribe('a', 'Look at the logs');
      expect(h.store.draft().text).toBe('Look at the logs');
      expect(h.submitDraft).not.toHaveBeenCalled();
      h.frame('start');
      expect(h.store.micState()).toBe('narrating');
    });
  });

  describe('completion (R-P1b-3)', () => {
    it('Done waits for the open clip, sends once and releases the mic and lock', async () => {
      const h = createHarness();
      await h.loop.start();
      expect(h.coordinator.startVoice).toHaveBeenCalledTimes(1);
      h.frame('start');
      endUtteranceClip = clip('a');
      const finished = h.loop.finishDraft();
      expect(h.store.micState()).toBe('sending');
      await flush();
      await h.transcribe('a', 'Run the tests');
      expect(await finished).toBe('sent');
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests', 'voice');
      expect(h.store.draft().text).toBe('');
      expect(h.store.micState()).toBe('idle');
      expect(h.coordinator.stopVoiceLocally).toHaveBeenCalledTimes(1);
      expect(PcmCapture.prototype.stop).toHaveBeenCalled();
    });

    it('reports justActivated only on the first capture open of a voice session', async () => {
      const onCaptureOpened = jest.fn();
      const h = createHarness('tap', { onCaptureOpened });
      await h.loop.start();
      expect(onCaptureOpened).toHaveBeenNthCalledWith(1, true);
      h.frame('start');
      endUtteranceClip = clip('a');
      const finished = h.loop.finishDraft();
      await flush();
      await h.transcribe('a', 'Run the tests');
      expect(await finished).toBe('sent');
      expect(h.store.micState()).toBe('idle');
      // The device released after the send; the next utterance reopens it
      // while the voice session itself is still active.
      await h.loop.start();
      expect(onCaptureOpened).toHaveBeenNthCalledWith(2, false);
      expect(onCaptureOpened).toHaveBeenCalledTimes(2);
    });

    it('shares one completion between Done and Enter', async () => {
      const h = createHarness();
      h.loop.editDraft('Typed request');
      const [first, second] = await Promise.all([
        h.loop.finishDraft(),
        h.loop.finishDraft(),
      ]);
      expect(first).toBe('sent');
      expect(second).toBe('sent');
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith('Typed request', 'text');
    });

    it('sends the narration when it ends with the end phrase in tap mode', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      await h.transcribe('a', "Check the build, that's all.");
      await flush();
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith('Check the build', 'voice');
    });

    it('does not treat the end phrase as a cue outside tap mode', async () => {
      const h = createHarness('ptt');
      await h.loop.startPtt();
      void h.loop['onClip'](clip('a'));
      await h.transcribe('a', "Check the build, that's all.");
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('cancel discards the draft synchronously, drops late results and offers undo', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      await h.transcribe('a', 'Keep this');
      void h.loop['onClip'](clip('late'));
      await flush();
      h.loop.cancelDraft();
      expect(h.coordinator.stopVoiceLocally).toHaveBeenCalledTimes(1);
      expect(PcmCapture.prototype.stop).toHaveBeenCalledTimes(1);
      expect(h.store.micState()).toBe('idle');
      expect(h.store.draft().text).toBe('');
      expect(h.store.toast()).toMatchObject({
        message: 'Draft discarded.',
        action: 'undo',
      });
      await h.transcribe('late', 'Too late');
      expect(h.store.draft().text).toBe('');
      expect(h.submitDraft).not.toHaveBeenCalled();
      h.loop.undoCancel();
      expect(h.store.draft().text).toBe('Keep this');
      expect(h.store.draft().source).toBe('voice');
    });

    it('ignores undo after the window closes', async () => {
      const h = createHarness();
      h.loop.editDraft('Gone');
      h.loop.cancelDraft();
      h.advance(6001);
      h.loop.undoCancel();
      expect(h.store.draft().text).toBe('');
    });

    it('returns null and sends nothing when cancelled while clips are in flight', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      await flush();
      const finished = h.loop.finishDraft();
      h.loop.cancelDraft();
      await h.transcribe('a', 'Never sent');
      expect(await finished).toBeNull();
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('keeps the draft when the send fails or throws', async () => {
      const h = createHarness();
      h.loop.editDraft('Retry me');
      h.submitDraft.mockResolvedValueOnce('failed');
      expect(await h.loop.finishDraft()).toBe('failed');
      expect(h.store.draft().text).toBe('Retry me');
      h.submitDraft.mockRejectedValueOnce(new Error('no tab'));
      expect(await h.loop.finishDraft()).toBe('failed');
      expect(h.store.draft().text).toBe('Retry me');
      expect(h.store.sendError()).toBe('failed');
      expect(h.store.micState()).toBe('idle');
    });

    it('stops on a failed clip, then retries it and sends', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      const finished = h.loop.finishDraft();
      await h.transcribe('a', null);
      expect(await finished).toBeNull();
      expect(h.submitDraft).not.toHaveBeenCalled();
      expect(h.store.draft().failedClip).toBe(true);
      expect(h.store.voiceError()?.kind).toBe('stt');
      expect(h.store.micState()).toBe('narration-paused');
      const slot = h.store
        .draft()
        .segments.find((segment) => segment.kind === 'clip');
      if (slot?.kind !== 'clip') throw new Error('missing clip slot');
      const retried = h.loop.retryClip(slot.id);
      await h.transcribe('a', 'Second try');
      await retried;
      expect(h.store.draft().text).toBe('Second try');
      expect(await h.loop.finishDraft()).toBe('sent');
      expect(h.submitDraft).toHaveBeenCalledWith('Second try', 'voice');
    });

    it('removes a failed clip and keeps the remaining text', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      void h.loop['onClip'](clip('b'));
      await h.transcribe('a', 'Available');
      await h.transcribe('b', null);
      const slot = h.store
        .draft()
        .segments.find(
          (segment) => segment.kind === 'clip' && segment.state === 'failed',
        );
      if (slot?.kind !== 'clip') throw new Error('missing failed slot');
      h.loop.removeClip(slot.id);
      expect(h.store.draft().failedClip).toBe(false);
      expect(h.store.draft().text).toBe('Available');
    });

    it('parks a hands-free clip that closes mid-submit and never re-sends the sent text (CCV-01)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const firstSend = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => firstSend.promise);
      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      await h.transcribe('a', 'Run the tests');
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests', 'voice');
      expect(h.store.micState()).toBe('sending');

      h.loop['onCaptureClip'](clip('b'), h.loop['captureEpoch']);
      expect(h.store.draft().text).toBe('Run the tests');
      expect(h.store.draft().pendingClips).toBe(0);

      firstSend.resolve('sent');
      await flush();
      // The parked clip waits for the continue window and its transcript, then sends.
      expect(h.store.micState()).toBe('hands-free-listening');
      await h.transcribe('b', 'then lint the lib');
      await flush();
      expect(h.submitDraft.mock.calls.map(([text]) => text)).toEqual([
        'Run the tests',
        'then lint the lib',
      ]);
      expect(h.store.draft().text).toBe('');
      expect(h.store.micState()).toBe('hands-free-listening');
    });

    it('ignores Retry and Remove while a draft is sending (CCV-02)', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      void h.loop['onClip'](clip('b'));
      await h.transcribe('a', 'Keep going');
      await h.transcribe('b', null);
      const slot = h.store
        .draft()
        .segments.find(
          (segment) => segment.kind === 'clip' && segment.state === 'failed',
        );
      if (slot?.kind !== 'clip') throw new Error('missing failed slot');
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      const finished = h.loop.finishDraft();
      await flush();
      expect(h.store.micState()).toBe('sending');
      const transcribeCalls = () =>
        h.rpc.call.mock.calls.filter(
          ([method]) => method === 'voice:transcribe',
        ).length;
      const before = transcribeCalls();
      const revision = h.store.draft().revision;

      await h.loop.retryClip(slot.id);
      h.loop.removeClip(slot.id);
      expect(transcribeCalls()).toBe(before);
      expect(h.store.draft().revision).toBe(revision);
      expect(h.store.draft().failedClip).toBe(true);

      send.resolve('sent');
      expect(await finished).toBe('sent');
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.store.draft().text).toBe('');
    });

    it('leaves sending when the draft generation changes mid-finish (CCV-03)', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      const finished = h.loop.finishDraft();
      expect(h.store.micState()).toBe('sending');
      h.loop['draft'].reset();
      await h.transcribe('a', 'Dropped');
      expect(await finished).toBeNull();
      expect(h.store.micState()).toBe('idle');
      expect(h.submitDraft).not.toHaveBeenCalled();
      // NR-03: the device is released too, so 'idle' and the capture agree.
      expect(h.loop['capture']).toBeNull();
      expect(h.coordinator.stopVoiceLocally).toHaveBeenCalledTimes(1);
    });

    it('ignores Undo while a draft is sending and allows it after (NR-01)', async () => {
      const h = createHarness();
      h.loop.editDraft('Old idea');
      h.loop.cancelDraft();
      h.loop.editDraft('Run the tests');
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      const finished = h.loop.finishDraft();
      await flush();
      expect(h.store.micState()).toBe('sending');
      const { generation, revision } = h.loop['draft'].snapshot();
      h.loop.undoCancel();
      expect(h.loop['draft'].snapshot()).toMatchObject({
        generation,
        revision,
      });
      send.resolve('sent');
      expect(await finished).toBe('sent');
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.store.draft().text).toBe('');
      h.loop.undoCancel();
      expect(h.store.draft().text).toBe('Old idea');
    });

    it('does not auto-send or toast when a parked clip is only noise (NR-02)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      await h.transcribe('a', 'Run the tests');
      h.loop['onCaptureClip'](clip('b'), h.loop['captureEpoch']);
      send.resolve('sent');
      await flush();
      await h.transcribe('b', '');
      await flush();
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.store.toast()?.message).not.toBe('Nothing to send yet.');
      expect(h.store.micState()).toBe('hands-free-listening');
    });

    it('keeps a failed hands-free draft for the user instead of re-sending it (NR-02)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      await h.transcribe('a', 'Run the tests');
      h.loop['onCaptureClip'](clip('b'), h.loop['captureEpoch']);
      send.resolve('failed');
      await flush();
      await h.transcribe('b', 'and lint');
      await flush();
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.store.draft().text).toBe('Run the tests and lint');
    });

    it('ends the submit window on discard so a later clip is not parked (NR-04)', async () => {
      const window = new SubmitWindow();
      window.open();
      expect(window.park(clip('a'))).toBe(true);
      window.discard();
      expect(window.isOpen).toBe(false);
      expect(window.park(clip('late'))).toBe(false);
      await expect(window.settled()).resolves.toBeUndefined();
      expect(window.close()).toEqual([]);
    });
  });

  describe('pending input routing (R-P1b-8)', () => {
    it.each<[SubmitDraftResult, string]>([
      ['answered', ''],
      ['refused', 'Use option two'],
    ])(
      'routes the draft through submitDraft and keeps it unless accepted (%s)',
      async (result, remaining) => {
        const h = createHarness();
        h.loop.editDraft('Use option two');
        h.submitDraft.mockResolvedValueOnce(result);
        expect(await h.loop.finishDraft()).toBe(result);
        expect(h.submitDraft).toHaveBeenCalledWith('Use option two', 'text');
        expect(h.store.draft().text).toBe(remaining);
      },
    );
  });

  describe('modes (R-P1b-1)', () => {
    it('refuses a mode switch while narrating and allows it at rest', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      expect(await h.loop.setMicMode('ptt')).toBe(false);
      h.loop.cancelDraft();
      expect(await h.loop.setMicMode('ptt')).toBe(true);
      expect(h.store.micMode()).toBe('ptt');
      expect(h.store.micState()).toBe('idle');
    });

    it('treats a short push-to-talk tap with no speech as a hint, not a send', async () => {
      const h = createHarness('ptt');
      expect(await h.loop.startPtt()).toBe(true);
      expect(h.store.micState()).toBe('ptt-held');
      h.advance(100);
      await h.loop.releasePtt();
      expect(h.store.micState()).toBe('idle');
      expect(h.store.toast()?.message).toBe('Hold to talk.');
      expect(h.coordinator.stopVoiceLocally).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('sends on push-to-talk release after speech', async () => {
      const h = createHarness('ptt');
      await h.loop.startPtt();
      h.frame('start');
      endUtteranceClip = clip('a');
      h.advance(900);
      const released = h.loop.releasePtt();
      await flush();
      await h.transcribe('a', 'Open the report');
      await released;
      expect(h.submitDraft).toHaveBeenCalledWith('Open the report', 'voice');
      expect(h.store.micState()).toBe('idle');
    });

    it('sends at the hands-free pause and keeps listening', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      expect(h.store.micState()).toBe('hands-free-listening');
      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      // The clip alone does not send: the continue window and the draft check come first.
      expect(h.store.micState()).toBe('hands-free-listening');
      await h.transcribe('a', 'Summarize the diff');
      await flush();
      expect(h.submitDraft).toHaveBeenCalledWith('Summarize the diff', 'voice');
      expect(h.store.micState()).toBe('hands-free-listening');
      expect(h.coordinator.stopVoiceLocally).not.toHaveBeenCalled();
    });

    it('pauses hands-free listening by releasing the device and lock', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.editDraft('Keep me');
      await h.loop.pauseListening();
      expect(h.store.micState()).toBe('hands-free-paused');
      expect(h.coordinator.stopVoiceLocally).toHaveBeenCalledTimes(1);
      expect(PcmCapture.prototype.stop).toHaveBeenCalledTimes(1);
      expect(h.store.draft().text).toBe('Keep me');
    });

    it('keeps the hands-free mic open when a draft is cancelled', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.editDraft('Discard');
      h.loop.cancelDraft();
      expect(h.store.micState()).toBe('hands-free-listening');
      expect(h.coordinator.stopVoiceLocally).not.toHaveBeenCalled();
    });
  });

  describe('hands-free endpointing', () => {
    // The send window, the rechecks and the waits below share one fake clock, so a slow
    // runner cannot change which of them comes first. `h.advance` moves the loop's own now().
    beforeEach(() => {
      jest.useFakeTimers();
      timersFaked = true;
    });

    afterEach(() => {
      timersFaked = false;
      jest.useRealTimers();
    });

    function say(h: Harness, name: string): void {
      h.frame('start');
      endUtteranceClip = clip(name);
      h.frame('end');
    }

    it.each(['cancel', 'timeout'])(
      'drops a stalled clip after %s and accepts the next utterance',
      async (action) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        h.frame('start');
        h.frame('end');
        expect(h.loop.hasUnfinishedSpeech).toBe(true);

        if (action === 'cancel') h.loop.cancelDraft();
        else {
          const finish = h.loop.finishDraft();
          await jest.advanceTimersByTimeAsync(1_500);
          await finish;
        }

        expect(h.loop.hasUnfinishedSpeech).toBe(false);
        // Finish says so when it leaves the last words out; Cancel needs no notice.
        if (action === 'timeout')
          expect(h.store.toast()).toMatchObject({
            message: 'The last words did not arrive in time and were left out.',
            tone: 'info',
          });
        h.loop['onCaptureClip'](clip('late'), h.loop['captureEpoch']);
        await flush();
        expect(
          h.rpc.call.mock.calls.some(
            ([method]) => method === 'voice:transcribe',
          ),
        ).toBe(false);
        say(h, 'next');
        await h.transcribe('next', 'new speech');
      },
    );

    it('counts speech as unfinished while its closing clip is awaited', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.frame('start');
      expect(h.loop.hasUnfinishedSpeech).toBe(true);
      const closing = h.loop['closeUtterance']();
      // The utterance is closed and VAD never ended it: only the waiter is left.
      expect(h.loop['utteranceOpen']).toBe(false);
      expect(h.loop['clipPending']).toBe(false);
      expect(h.loop.hasUnfinishedSpeech).toBe(true);
      await jest.advanceTimersByTimeAsync(1_500);
      await closing;
      expect(h.loop.hasUnfinishedSpeech).toBe(false);
    });

    it('merges speech that starts inside the continue window into one draft', async () => {
      const h = createHarness('hands-free', { continueWindowMs: 60 });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Check the build');
      // The user resumes before the window ends: the first clip must not send alone.
      h.frame('start');
      expect(h.submitDraft).not.toHaveBeenCalled();
      endUtteranceClip = clip('b');
      h.frame('end');
      await h.transcribe('b', 'and then the lint');
      await jest.advanceTimersByTimeAsync(120);
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith(
        'Check the build and then the lint',
        'voice',
      );
    });

    it('holds a draft that ends in an open clause until the thought is finished', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests and');
      await jest.advanceTimersByTimeAsync(100);
      expect(h.submitDraft).not.toHaveBeenCalled();
      say(h, 'b');
      await h.transcribe('b', 'fix what fails');
      await jest.advanceTimersByTimeAsync(100);
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith(
        'Run the tests and fix what fails',
        'voice',
      );
    });

    it('sends an open-clause draft after the hold limit', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests and');
      await jest.advanceTimersByTimeAsync(100);
      expect(h.submitDraft).not.toHaveBeenCalled();
      h.advance(3000);
      await jest.advanceTimersByTimeAsync(500);
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests and', 'voice');
    });

    it('holds a draft whose transcript ends in a comma that noise cleanup removes', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'First update the parser,');
      await jest.advanceTimersByTimeAsync(100);
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('waits for speech the VAD has begun but not yet confirmed', async () => {
      const h = createHarness('hands-free', { continueWindowMs: 20 });
      await h.loop.start();
      say(h, 'a');
      // Set the onset before the transcript's timer turns can expire the window.
      Object.defineProperty(h.loop['vad'], 'isOnsetPending', {
        configurable: true,
        get: () => true,
      });
      await h.transcribe('a', 'Check the build');
      await jest.advanceTimersByTimeAsync(150);
      expect(h.submitDraft).not.toHaveBeenCalled();
      Object.defineProperty(h.loop['vad'], 'isOnsetPending', {
        configurable: true,
        get: () => false,
      });
      await jest.advanceTimersByTimeAsync(200);
      expect(h.submitDraft).toHaveBeenCalledWith('Check the build', 'voice');
    });

    it('stops waiting for an onset the VAD never confirms', async () => {
      const h = createHarness('hands-free', { continueWindowMs: 10 });
      await h.loop.start();
      say(h, 'a');
      // Set the onset before the transcript's timer turns can expire the window.
      Object.defineProperty(h.loop['vad'], 'isOnsetPending', {
        configurable: true,
        get: () => true,
      });
      await h.transcribe('a', 'Check the build');
      await jest.advanceTimersByTimeAsync(100);
      expect(h.submitDraft).not.toHaveBeenCalled();
      // Frames stopped: after the defer limit the draft goes out anyway.
      h.advance(2000);
      await jest.advanceTimersByTimeAsync(200);
      expect(h.submitDraft).toHaveBeenCalledWith('Check the build', 'voice');
    });

    it('does not hold the send for an echo clip that ends in and', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed and');
      await flush();
      say(h, 'a');
      await h.transcribe('a', 'build finished and all tests passed and');
      expect(h.loop['lastClipOpenClause']).toBe(false);
    });

    it('never holds longer than the hold limit', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests and');
      await jest.advanceTimersByTimeAsync(100);
      h.advance(2400);
      const spy = jest.spyOn(h.loop, 'scheduleAutoFinish' as never);
      await jest.advanceTimersByTimeAsync(450);
      // 100 ms of the hold is left, so each recheck asks for exactly that.
      expect(spy).toHaveBeenCalledWith(100);
      expect(spy.mock.calls.every((args) => (args[0] as number) <= 100)).toBe(
        true,
      );
    });

    it('holds the real cutoff phrase and joins the resumed Arabic speech into one draft', async () => {
      // TASK_2026: "أنا شايف إن الـ" ("I think that the") was sent cut off mid-article.
      const h = createHarness('hands-free');
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'أنا شايف إن الـ');
      await jest.advanceTimersByTimeAsync(100);
      expect(h.submitDraft).not.toHaveBeenCalled();
      say(h, 'b');
      await h.transcribe('b', 'مشروع لازم يتغير');
      await jest.advanceTimersByTimeAsync(100);
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith(
        'أنا شايف إن الـ مشروع لازم يتغير',
        'voice',
      );
    });

    it('sends a dangling Arabic clause after the hold limit instead of blocking forever', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'أنا شايف إن الـ');
      await jest.advanceTimersByTimeAsync(100);
      expect(h.submitDraft).not.toHaveBeenCalled();
      h.advance(3000);
      await jest.advanceTimersByTimeAsync(500);
      expect(h.submitDraft).toHaveBeenCalledWith('أنا شايف إن الـ', 'voice');
    });

    it('sends a complete Arabic sentence at the normal pause, without the open-clause hold', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'خلصت الشغل دلوقتي.');
      await flush();
      expect(h.submitDraft).toHaveBeenCalledWith('خلصت الشغل دلوقتي.', 'voice');
    });

    it('uses the Normal class-wait table by default when continueWindowMs is unset', async () => {
      expect(HANDS_FREE_PRESET_WAITS.normal).toEqual({
        question: 700,
        statement: 900,
        none: 1400,
        openHoldMax: 2500,
      });

      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests now');
      await jest.advanceTimersByTimeAsync(1100);
      expect(h.submitDraft).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(400);
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests now', 'voice');
    });

    it('applies a live continue window to the real total wait, replacing the fallback', async () => {
      const h = createHarness('hands-free', { continueWindowMs: 5000 });
      h.loop.setContinueWindowMs(300);
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests now');
      await jest.advanceTimersByTimeAsync(500);
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests now', 'voice');
    });

    it('sends a complete statement at the Normal statement wait when continueWindowMs is unset', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests now.');
      await jest.advanceTimersByTimeAsync(800);
      expect(h.submitDraft).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(200);
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests now.', 'voice');
    });

    it('holds an open clause up to the Normal hold max when continueWindowMs is unset', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests and');
      // Past the 1400 ms 'none' wait: the open clause must still hold until 2500 ms.
      await jest.advanceTimersByTimeAsync(1500);
      expect(h.submitDraft).not.toHaveBeenCalled();
      h.advance(1100);
      await jest.advanceTimersByTimeAsync(1100);
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests and', 'voice');
    });

    it('sends a dangling joiner-plus-full-stop clause after the hold limit, not before', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests and.');
      await jest.advanceTimersByTimeAsync(100);
      expect(h.submitDraft).not.toHaveBeenCalled();
      h.advance(3000);
      await jest.advanceTimersByTimeAsync(500);
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests and.', 'voice');
    });

    it('sends a manual finish immediately, without waiting for the class wait', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests now');
      // A manual finish right after the clip must not wait for the class wait.
      await expect(h.loop.finishDraft()).resolves.toBe('sent');
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests now', 'voice');
    });

    it('still sends after a noise blip that ends in a discard', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Check the build');
      h.frame('start');
      h.frame('discard');
      await jest.advanceTimersByTimeAsync(80);
      expect(h.submitDraft).toHaveBeenCalledWith('Check the build', 'voice');
    });

    it('applies the continue window to speech parked during a send', async () => {
      const h = createHarness('hands-free', { continueWindowMs: 120 });
      await h.loop.start();
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      say(h, 'a');
      await h.transcribe('a', 'Run the tests');
      await jest.advanceTimersByTimeAsync(200);
      h.loop['onCaptureClip'](clip('b'), h.loop['captureEpoch']);
      send.resolve('sent');
      await flush();
      await h.transcribe('b', 'then lint the lib');
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(250);
      expect(h.submitDraft).toHaveBeenCalledTimes(2);
    });

    it('applies the configured endpoint to the detector', async () => {
      const h = createHarness('hands-free');
      h.loop.setEndpointMs(1500);
      expect(h.loop['vad']['options'].silenceHangoverMs).toBe(1500);
      h.loop.setEndpointMs(10);
      expect(h.loop['vad']['options'].silenceHangoverMs).toBe(1000);
    });

    it('uses the raw tail of the last clip in draft order when clips settle out of order', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'first');
      say(h, 'second');
      // Second clip (last in draft order) settles first with a trailing comma (cleaned away).
      await h.transcribe('second', 'and the rest,');
      expect(h.submitDraft).not.toHaveBeenCalled();
      // First clip settles second as a completed statement. Class must come from 'second' ('open').
      await h.transcribe('first', 'First part.');
      // Past Normal 'statement' (900 ms) and 'none' (1400 ms): must still hold for 'open' (2500 ms).
      await jest.advanceTimersByTimeAsync(1500);
      expect(h.submitDraft).not.toHaveBeenCalled();
      h.advance(1100);
      await jest.advanceTimersByTimeAsync(1100);
      expect(h.submitDraft).toHaveBeenCalledWith(
        'First part. and the rest',
        'voice',
      );
    });

    it('preserves the last raw trailing comma across a discarded cough in rearmAutoFinish', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Run the tests,');
      // Cough (< 250 ms) starts and is discarded; rearmAutoFinish must keep the open-clause hold.
      h.frame('start');
      h.frame('discard');
      await jest.advanceTimersByTimeAsync(1500);
      expect(h.submitDraft).not.toHaveBeenCalled();
      h.advance(1100);
      await jest.advanceTimersByTimeAsync(1100);
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests', 'voice');
    });

    it('does not auto-send at once when retryClip succeeds long after the original pause', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', null);
      expect(h.store.draft().failedClip).toBe(true);
      const slot = h.store.draft().segments.find((s) => s.kind === 'clip');
      if (slot?.kind !== 'clip') throw new Error('missing failed clip');

      // 10 seconds pass before the user retries the failed clip.
      h.advance(10_000);
      await jest.advanceTimersByTimeAsync(10_000);
      const retried = h.loop.retryClip(slot.id);
      await h.transcribe('a', 'Recovered after retry.');
      await retried;
      await jest.advanceTimersByTimeAsync(3000);
      expect(h.store.draft().text).toBe('Recovered after retry.');
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('waits for earlier in-flight clips before classifying a finished snapshot', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      h.store.setProvider({
        transcription: true,
        synthesis: true,
        stt: {
          providerId: 'local',
          providerLabel: 'Local',
          modelLabel: 'model',
          ready: true,
          status: 'Ready',
        },
        tts: {
          providerId: 'local',
          providerLabel: 'Local',
          modelLabel: 'voice',
          ready: true,
          status: 'Ready',
        },
      });
      await h.loop.start();
      // Clip 1 is still in flight.
      say(h, 'first');
      // User starts utterance 2 and pauses; snapshot runs while Clip 1 is still in flight.
      h.frame('start');
      jest
        .spyOn(PcmCapture.prototype, 'snapshot')
        .mockReturnValueOnce(clip('snap2'));
      const pauseAt = 1000;
      h.loop['vad']['pausedSince'] = pauseAt;
      h.loop['pauseStartedAt'] = pauseAt;
      h.loop['lastPauseStartedAt'] = pauseAt;
      h.loop['startSnapshot'](pauseAt);
      // Snapshot finishes while 'first' is still in flight: must NOT schedule class wait yet.
      await h.transcribe('snap2', 'and also the part about');
      expect(h.loop['autoFinishTimer']).toBeNull();
      expect(h.submitDraft).not.toHaveBeenCalled();

      // Now 'first' settles as a question ('Where is the login').
      // Combined draft ['Where is the login', 'and also the part about'] -> 'none' (1400 ms), NOT 'question' (700 ms).
      await h.transcribe('first', 'Where is the login');
      await jest.advanceTimersByTimeAsync(800);
      expect(h.submitDraft).not.toHaveBeenCalled();
      h.advance(700);
      await jest.advanceTimersByTimeAsync(700);
      expect(h.submitDraft).toHaveBeenCalledWith(
        'Where is the login and also the part about',
        'voice',
      );
    });

    it('keeps DEFAULT_CONTINUE_WINDOW_MS (2700 ms) as the scheduleAutoFinish fallback', async () => {
      expect(DEFAULT_CONTINUE_WINDOW_MS).toBe(2700);
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', 'Fallback check');
      h.loop['scheduleAutoFinish']();
      await jest.advanceTimersByTimeAsync(2600);
      expect(h.submitDraft).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(150);
      expect(h.submitDraft).toHaveBeenCalledWith('Fallback check', 'voice');
    });

    it('keeps the utterance open when snapshot consent gets cancelled with askUser false, then asks once at VAD end and handles a decline', async () => {
      const beforeSendClip = jest.fn(
        async (
          _scope: SpeechScope,
          options?: ClipConsentOptions,
        ): Promise<ClipConsent> =>
          options?.askUser === false ? 'cancelled' : 'declined',
      );
      const h = createHarness(
        'hands-free',
        { continueWindowMs: undefined },
        { beforeSendClip },
      );
      const cloud = {
        providerId: 'elevenlabs' as const,
        providerLabel: 'ElevenLabs',
        modelLabel: 'model',
        ready: true,
        status: 'Ready' as const,
      };
      h.store.setProvider({
        transcription: true,
        synthesis: true,
        stt: cloud,
        tts: cloud,
      });
      await h.loop.start();
      h.frame('start');
      jest
        .spyOn(PcmCapture.prototype, 'snapshot')
        .mockReturnValue(clip('snap1'));
      const pauseAt = 1000;
      h.loop['vad']['pausedSince'] = pauseAt;
      h.loop['pauseStartedAt'] = pauseAt;
      h.loop['lastPauseStartedAt'] = pauseAt;
      h.loop['startSnapshot'](pauseAt);
      await flush();

      // Snapshot asks silently (askUser: false) and gets 'cancelled':
      // no RPC sent, utterance kept open, no toast, mic still listening.
      expect(beforeSendClip).toHaveBeenCalledTimes(1);
      expect(beforeSendClip).toHaveBeenLastCalledWith(expect.anything(), {
        askUser: false,
      });
      expect(h.rpc.call).not.toHaveBeenCalled();
      expect(PcmCapture.prototype.discardUtterance).not.toHaveBeenCalled();
      expect(h.loop['utteranceOpen']).toBe(true);
      expect(h.store.captureOpen()).toBe(true);
      expect(h.store.micState()).toBe('hands-free-listening');
      expect(h.store.toast()).toBeNull();
      expect(h.store.draft().failedClip).toBe(false);

      // VAD end asks once through the normal clip path; declining closes the mic and keeps the failed clip.
      endUtteranceClip = clip('full1');
      h.frame('end');
      await flush();
      expect(beforeSendClip).toHaveBeenCalledTimes(2);
      expect(beforeSendClip.mock.calls[1][1]).toBeUndefined();
      expect(h.rpc.call).not.toHaveBeenCalled();
      expect(h.store.captureOpen()).toBe(false);
      expect(h.store.micState()).toBe('hands-free-paused');
      expect(h.store.draft().failedClip).toBe(true);
      expect(h.store.toast()?.tone).toBe('error');
    });

    it('asks once at VAD end when a pending snapshot is adopted and its silent consent check then answers cancelled', async () => {
      const snapshotConsent = deferred<ClipConsent>();
      let questions = 0;
      const beforeSendClip = jest.fn(
        (
          scope: SpeechScope,
          options?: ClipConsentOptions,
        ): Promise<ClipConsent> => {
          if (options?.askUser === false) return snapshotConsent.promise;
          questions++;
          return Promise.resolve({
            providerId: 'elevenlabs' as const,
            valid: () => scope.valid(),
          });
        },
      );
      const h = createHarness(
        'hands-free',
        { continueWindowMs: undefined },
        { beforeSendClip },
      );
      const cloud = {
        providerId: 'elevenlabs' as const,
        providerLabel: 'ElevenLabs',
        modelLabel: 'model',
        ready: true,
        status: 'Ready' as const,
      };
      h.store.setProvider({
        transcription: true,
        synthesis: true,
        stt: cloud,
        tts: cloud,
      });
      await h.loop.start();
      h.frame('start');
      jest
        .spyOn(PcmCapture.prototype, 'snapshot')
        .mockReturnValue(clip('snap1'));
      h.loop['vad']['pausedSince'] = 1000;
      h.loop['pauseStartedAt'] = 1000;
      h.loop['lastPauseStartedAt'] = 1000;
      h.loop['startSnapshot'](1000);
      await flush();
      expect(beforeSendClip).toHaveBeenCalledTimes(1);

      // VAD end arrives while the silent snapshot check is still open.
      endUtteranceClip = clip('full1');
      h.frame('end');
      await flush();
      expect(questions).toBe(0);

      // The snapshot check answers 'cancelled': the clip path asks once and sends the full clip once.
      snapshotConsent.resolve('cancelled');
      await flush();
      expect(questions).toBe(1);
      expect(beforeSendClip).toHaveBeenCalledTimes(2);
      expect(beforeSendClip.mock.calls[1][1]).toBeUndefined();
      expect(
        h.rpc.call.mock.calls.filter(([m]) => m === 'voice:transcribe'),
      ).toEqual([
        [
          'voice:transcribe',
          expect.objectContaining({ audioBase64: 'full1' }),
          expect.anything(),
        ],
      ]);
    });

    it('asks nothing from a cloud snapshot before consent; the clip at VAD end asks once, and a later snapshot is sent once consent is given', async () => {
      let granted = false;
      let questions = 0;
      const beforeSendClip = jest.fn(
        async (
          scope: SpeechScope,
          options?: ClipConsentOptions,
        ): Promise<ClipConsent> => {
          const grant = {
            providerId: 'elevenlabs' as const,
            valid: () => scope.valid(),
          };
          if (granted) return grant;
          if (options?.askUser === false) return 'cancelled';
          questions++;
          granted = true;
          return grant;
        },
      );
      const h = createHarness(
        'hands-free',
        { continueWindowMs: undefined },
        { beforeSendClip },
      );
      const cloud = {
        providerId: 'elevenlabs' as const,
        providerLabel: 'ElevenLabs',
        modelLabel: 'model',
        ready: true,
        status: 'Ready' as const,
      };
      h.store.setProvider({
        transcription: true,
        synthesis: true,
        stt: cloud,
        tts: cloud,
      });
      await h.loop.start();
      h.frame('start');
      const snapSpy = jest
        .spyOn(PcmCapture.prototype, 'snapshot')
        .mockReturnValueOnce(clip('snap1'))
        .mockReturnValueOnce(clip('snap2'));
      h.loop['vad']['pausedSince'] = 1000;
      h.loop['pauseStartedAt'] = 1000;
      h.loop['lastPauseStartedAt'] = 1000;
      h.loop['startSnapshot'](1000);
      await flush();

      // The snapshot asked silently: no question, no audio sent.
      expect(snapSpy).toHaveBeenCalledTimes(1);
      expect(beforeSendClip).toHaveBeenCalledTimes(1);
      expect(beforeSendClip).toHaveBeenLastCalledWith(expect.anything(), {
        askUser: false,
      });
      expect(questions).toBe(0);
      expect(h.rpc.call).not.toHaveBeenCalled();

      // The user keeps speaking, then VAD ends: the clip path asks once.
      h.loop['vad']['pausedSince'] = null;
      h.loop['invalidatePauseAndSnapshot']();
      endUtteranceClip = clip('full1');
      h.frame('end');
      await flush();
      expect(questions).toBe(1);
      expect(beforeSendClip).toHaveBeenCalledTimes(2);
      expect(beforeSendClip.mock.calls[1][1]).toBeUndefined();
      expect(
        h.rpc.call.mock.calls.filter(([m]) => m === 'voice:transcribe'),
      ).toEqual([
        [
          'voice:transcribe',
          expect.objectContaining({ audioBase64: 'full1' }),
          expect.anything(),
        ],
      ]);
      await h.transcribe('full1', 'Hello there.');

      // The next utterance's snapshot goes out, still without a question.
      h.frame('start');
      h.loop['vad']['pausedSince'] = 5000;
      h.loop['pauseStartedAt'] = 5000;
      h.loop['lastPauseStartedAt'] = 5000;
      h.loop['startSnapshot'](5000);
      await flush();
      expect(questions).toBe(1);
      expect(
        h.rpc.call.mock.calls.some(
          ([m, p]) =>
            m === 'voice:transcribe' &&
            (p as { audioBase64?: string }).audioBase64 === 'snap2',
        ),
      ).toBe(true);
    });

    it('rearms auto-finish and sends once when the last pending clip is dropped (cancelled) after siblings settled', async () => {
      const consentB = deferred<ClipConsent>();
      let calls = 0;
      const beforeSendClip = jest.fn(async (): Promise<ClipConsent> => {
        calls++;
        if (calls === 1) return { providerId: 'local', valid: () => true };
        return consentB.promise;
      });
      const h = createHarness(
        'hands-free',
        { continueWindowMs: undefined },
        { beforeSendClip },
      );
      await h.loop.start();
      say(h, 'a');
      say(h, 'b');
      await h.transcribe('a', 'First sentence.');
      expect(h.submitDraft).not.toHaveBeenCalled();

      consentB.resolve('cancelled');
      await flush();
      h.advance(1000);
      await jest.advanceTimersByTimeAsync(1000);
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith('First sentence.', 'voice');
    });

    it('rearms auto-finish and sends once when the last pending clip was removed by the user and then fails', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      say(h, 'b');
      await h.transcribe('a', 'First sentence.');
      const slotB = h.store
        .draft()
        .segments.find((s) => s.kind === 'clip' && s.state === 'pending');
      if (slotB?.kind !== 'clip') throw new Error('missing pending slot b');

      h.loop.removeClip(slotB.id);
      await h.transcribe('b', null);
      expect(h.store.toast()).toBeNull();
      expect(h.store.voiceError()).toBeNull();

      h.advance(1000);
      await jest.advanceTimersByTimeAsync(1000);
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith('First sentence.', 'voice');
    });

    it('does not auto-send when a removed pending clip fails while another failed clip remains', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      say(h, 'b');
      say(h, 'c');
      await h.transcribe('a', null);
      await h.transcribe('b', 'Kept part.');
      const pendingC = h.store
        .draft()
        .segments.find((s) => s.kind === 'clip' && s.state === 'pending');
      if (pendingC?.kind !== 'clip') throw new Error('missing pending slot c');

      h.loop.removeClip(pendingC.id);
      await h.transcribe('c', null);
      h.advance(5000);
      await jest.advanceTimersByTimeAsync(5000);
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('does not auto-send retried text when a newer noise clip settles empty during Retry', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', null);
      const slot = h.store.draft().segments.find((s) => s.kind === 'clip');
      if (slot?.kind !== 'clip') throw new Error('missing failed clip');

      h.advance(10_000);
      await jest.advanceTimersByTimeAsync(10_000);
      const retried = h.loop.retryClip(slot.id);

      // Noise clip arrives and settles empty while the retry is in flight.
      const secondPause = 10_500;
      h.loop['pauseStartedAt'] = secondPause;
      h.loop['lastPauseStartedAt'] = secondPause;
      say(h, 'b');
      await h.transcribe('b', '[inaudible]');
      expect(h.submitDraft).not.toHaveBeenCalled();

      // Now the retried clip settles: it must remain in the draft without auto-sending.
      await h.transcribe('a', 'Run the tests.');
      await retried;
      h.advance(5000);
      await jest.advanceTimersByTimeAsync(5000);
      expect(h.submitDraft).not.toHaveBeenCalled();
      expect(h.store.draft().text).toBe('Run the tests.');
    });

    it('schedules the send when a newer clip settled while a retried clip was in flight', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      await h.loop.start();
      say(h, 'a');
      await h.transcribe('a', null);
      const slot = h.store.draft().segments.find((s) => s.kind === 'clip');
      if (slot?.kind !== 'clip') throw new Error('missing failed clip');

      // Long pause passes before Retry is clicked.
      h.advance(10_000);
      await jest.advanceTimersByTimeAsync(10_000);
      const retried = h.loop.retryClip(slot.id);

      // Newer clip arrives and settles first while the retry is still in flight.
      const secondPause = 10_500;
      h.loop['pauseStartedAt'] = secondPause;
      h.loop['lastPauseStartedAt'] = secondPause;
      say(h, 'b');
      await h.transcribe('b', 'then lint the lib.');
      expect(h.submitDraft).not.toHaveBeenCalled();

      // Now the retried clip settles: it must schedule the send with full text in draft order.
      await h.transcribe('a', 'Run the tests');
      await retried;
      h.advance(1000);
      await jest.advanceTimersByTimeAsync(1000);
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith(
        'Run the tests then lint the lib.',
        'voice',
      );
    });

    it('schedules exactly one send when two parked clips with finished adopted snapshots resume in adjacent microtasks', async () => {
      const h = createHarness('hands-free', { continueWindowMs: undefined });
      h.store.setProvider({
        transcription: true,
        synthesis: true,
        stt: {
          providerId: 'local',
          providerLabel: 'Local',
          modelLabel: 'model',
          ready: true,
          status: 'Ready',
        },
        tts: {
          providerId: 'local',
          providerLabel: 'Local',
          modelLabel: 'voice',
          ready: true,
          status: 'Ready',
        },
      });
      await h.loop.start();

      const firstSend = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => firstSend.promise);
      say(h, 'zero');
      await h.transcribe('zero', 'Zero.');
      await jest.advanceTimersByTimeAsync(900);
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.loop['submitWindow'].isOpen).toBe(true);

      // Two utterances finish their snapshots and get parked while firstSend is open.
      const snapSpy = jest.spyOn(PcmCapture.prototype, 'snapshot');
      h.frame('start');
      snapSpy.mockReturnValueOnce(clip('snap1'));
      h.loop['vad']['pausedSince'] = 1000;
      h.loop['pauseStartedAt'] = 1000;
      h.loop['lastPauseStartedAt'] = 1000;
      h.loop['startSnapshot'](1000);
      await h.transcribe('snap1', 'First part.');
      endUtteranceClip = clip('park1');
      h.frame('end');

      h.advance(1100);
      h.frame('start');
      snapSpy.mockReturnValueOnce(clip('snap2'));
      h.loop['vad']['pausedSince'] = 2200;
      h.loop['pauseStartedAt'] = 2200;
      h.loop['lastPauseStartedAt'] = 2200;
      h.loop['startSnapshot'](2200);
      await h.transcribe('snap2', 'Second part.');
      endUtteranceClip = clip('park2');
      h.frame('end');

      // Resolving firstSend releases both parked clips, whose adopted snapshots resume in adjacent microtasks.
      firstSend.resolve('sent');
      await flush();
      h.advance(1000);
      await jest.advanceTimersByTimeAsync(1000);

      expect(h.submitDraft).toHaveBeenCalledTimes(2);
      expect(h.submitDraft).toHaveBeenLastCalledWith(
        'First part. Second part.',
        'voice',
      );
      // Only 'zero', 'snap1', and 'snap2' hit STT; neither parked clip re-transcribed.
      expect(
        h.rpc.call.mock.calls.filter(([m]) => m === 'voice:transcribe'),
      ).toHaveLength(3);
    });
  });

  describe('barge-in', () => {
    function speakOver(h: Harness, name: string): void {
      h.frame('start');
      endUtteranceClip = clip(name);
      h.frame('end');
    }

    it('cancels the agent speech for good when the user says real words', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      speakOver(h, 'a');
      expect(h.loop['playback'].hasPending).toBe(true);
      await h.transcribe('a', 'Wait, run the lint first');
      expect(h.loop['playback'].hasPending).toBe(false);
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.submitDraft).toHaveBeenCalledWith(
        'Wait, run the lint first',
        'voice',
      );
    });

    it('lets the agent resume when the interruption was only noise', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      speakOver(h, 'a');
      await h.transcribe('a', '[music]');
      expect(h.loop['playback'].hasPending).toBe(true);
      expect(h.audio.play.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('drops the agent own voice heard again and keeps its speech', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      speakOver(h, 'a');
      await h.transcribe('a', 'build finished and all tests');
      expect(h.submitDraft).not.toHaveBeenCalled();
      expect(h.store.draft().text).toBe('');
      expect(h.loop['playback'].hasPending).toBe(true);
    });

    it.each([
      ['There are no errors in the build.', 'No.', 'No'],
      ['I will wait for the tests.', 'wait', 'wait'],
      ['I can stop the build.', 'Stop!', 'Stop'],
      ['لا توجد أخطاء في البناء.', 'لا', 'لا'],
      ['يمكنني وقف البناء.', 'وقف', 'وقف'],
      ['قلت استنى حتى ينتهي البناء.', 'استني.', 'استني'],
    ])(
      'over %j, %j cuts the audio, is not sent and shows a notice',
      async (spoken, word, shown) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakReply(h, spoken);
        await flush();
        speakOver(h, 'a');
        await h.transcribe('a', word);
        expect(h.loop['playback'].hasPending).toBe(false);
        expect(h.submitDraft).not.toHaveBeenCalled();
        expect(h.store.draft().text).toBe('');
        expect(h.store.toast()).toEqual({
          message: `Stopped. Say it again to send "${shown}".`,
          tone: 'info',
        });
      },
    );

    it.each(['No.', 'Stop', 'لا', 'استنى'])(
      'cuts the audio and sends %j when the agent did not say it',
      async (word) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakReply(h, 'The build finished and all tests passed.');
        await flush();
        speakOver(h, 'a');
        await h.transcribe('a', word);
        expect(h.loop['playback'].hasPending).toBe(false);
        expect(h.submitDraft).toHaveBeenCalledWith(word, 'voice');
      },
    );

    it('sends the control word when the user says it again right after the notice', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      // The last word is the control word, but this sentence never played to its end.
      await speakReply(h, 'Please answer yes or no.');
      await flush();
      speakOver(h, 'a');
      await h.transcribe('a', 'no');
      expect(h.submitDraft).not.toHaveBeenCalled();
      speakOver(h, 'b');
      await h.transcribe('b', 'no');
      expect(h.submitDraft).toHaveBeenCalledWith('no', 'voice');
    });

    it.each([
      ['Thank you.', 'The build finished and all tests passed.'],
      ['Yeah.', 'The build finished and all tests passed.'],
      ['تمام', 'اكتمل البناء والاختبارات نجحت.'],
    ])(
      'drops %j over playback and lets the agent resume',
      async (heard, spoken) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakReply(h, spoken);
        await flush();
        speakOver(h, 'a');
        await h.transcribe('a', heard);
        expect(h.submitDraft).not.toHaveBeenCalled();
        expect(h.loop['playback'].hasPending).toBe(true);
      },
    );

    it.each(['Okay.', 'تمام'])(
      'says why it dropped the acknowledgement %j',
      async (heard) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakReply(h, 'The build finished and all tests passed.');
        await flush();
        speakOver(h, 'a');
        await h.transcribe('a', heard);
        expect(h.submitDraft).not.toHaveBeenCalled();
        expect(h.store.toast()?.message).toBe(
          'Ignored a short acknowledgement over playback.',
        );
      },
    );

    it.each([
      ['Should I deploy now?', 'Okay.'],
      ['هل أنشر الآن؟', 'تمام'],
    ])('over the question %j, sends %j', async (spoken, answer) => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, spoken);
      await flush();
      speakOver(h, 'a');
      await h.transcribe('a', answer);
      expect(h.submitDraft).toHaveBeenCalledWith(answer, 'voice');
      expect(h.loop['playback'].hasPending).toBe(false);
    });

    it.each([
      [1000, true],
      [10_000, false],
    ])(
      '%i ms into the sentence after a question, "Okay." is sent: %s',
      async (ms, sent) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakReply(h, 'Should I deploy now? The tests have passed.');
        await flush();
        h.audio.ended.shift()?.();
        await flush();
        await flush();
        h.advance(ms);
        speakOver(h, 'a');
        await h.transcribe('a', 'Okay.');
        expect(h.submitDraft).toHaveBeenCalledTimes(sent ? 1 : 0);
      },
    );

    it.each([
      ['I can stop the build.', false],
      ['The build has finished.', true],
    ])(
      '"Stop." after %j also cuts the next reply that is still synthesizing (sent: %s)',
      async (spoken, sent) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        h.loop.armTypedTurn(1, { origin: 'user' });
        const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
        h.loop.armTypedTurn(2, { origin: 'user' });
        h.loop.onTurnBoundary(spoken, tokenA);
        await flush();
        await flush();
        h.audio.ended.shift()?.();
        await flush();
        const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
        const synthesis = deferred<unknown>();
        h.rpc.call.mockImplementationOnce(() => synthesis.promise);
        h.loop.onTurnBoundary('Reply of the next turn.', tokenB);
        await flush();
        expect(h.loop['playback'].hasPending).toBe(true);
        speakOver(h, 'a');
        await h.transcribe('a', 'Stop.');
        expect(h.loop['playback'].hasPending).toBe(false);
        expect(h.submitDraft).toHaveBeenCalledTimes(sent ? 1 : 0);
        expect(h.audio.play).toHaveBeenCalledTimes(1);
      },
    );

    describe('a reply that arrives after the user began to speak', () => {
      const words = [
        ['Stop.', 'The build has finished.'],
        ['No.', 'There are no errors.'],
        ['لا', 'لا توجد أخطاء.'],
        ['Run the lint', 'The build has finished.'],
      ];

      it.each(words)(
        'survives %j over %j when both replies share an epoch',
        async (heard, spoken) => {
          const h = createHarness('hands-free');
          await h.loop.start();
          await speakBackendReply(h, spoken);
          await flush();
          speakOver(h, 'a');
          await speakBackendReply(h, 'Reply of the next turn.');
          await h.transcribe('a', heard);
          await flush();
          expect(h.loop['playback'].isPlaying).toBe(true);
          expect(h.store.caption()?.text).toBe('Reply of the next turn.');
        },
      );

      it.each(words)(
        'survives %j over %j when it opens a new epoch',
        async (heard, spoken) => {
          const h = createHarness('hands-free');
          await h.loop.start();
          h.loop.armTypedTurn(1, { origin: 'user' });
          const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
          h.loop.armTypedTurn(2, { origin: 'user' });
          h.loop.onTurnBoundary(spoken, tokenA);
          await flush();
          await flush();
          const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
          speakOver(h, 'a');
          h.loop.onTurnBoundary('Reply of the next turn.', tokenB);
          await h.transcribe('a', heard);
          await flush();
          expect(h.loop['playback'].isPlaying).toBe(true);
          expect(h.store.caption()?.text).toBe('Reply of the next turn.');
        },
      );

      it.each(['Stop.', 'Run the lint'])(
        'is cut by %j when it was already pending at the onset',
        async (heard) => {
          const h = createHarness('hands-free');
          await h.loop.start();
          await speakBackendReply(h, 'The build has finished.');
          await speakBackendReply(h, 'Reply of the next turn.');
          await flush();
          speakOver(h, 'a');
          await h.transcribe('a', heard);
          expect(h.loop['playback'].hasPending).toBe(false);
        },
      );

      it('is cut when it belongs to the turn the user spoke over', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        h.loop.armTypedTurn(undefined, { origin: 'backend' });
        const token = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
        h.loop.speakStreamChunk('m1:0', 'First block.', true, token);
        await flush();
        await flush();
        speakOver(h, 'a');
        h.loop.speakStreamChunk('m1:1', 'Second block.', false, token);
        h.loop.onTurnBoundary('<!-- spoken: Closing. -->', token, true, {
          blocks: ['Closing.'],
          heardAny: true,
        });
        await h.transcribe('a', 'Run the lint');
        expect(h.loop['playback'].hasPending).toBe(false);
      });

      it('is cut in chat, where the turn gets its token only at its end', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        h.loop.speakStreamChunk('m1:0', 'First block.', true);
        await flush();
        await flush();
        speakOver(h, 'a');
        h.loop.armTypedTurn(undefined, { origin: 'backend' });
        h.loop.onTurnBoundary(
          '<!-- spoken: Closing. -->',
          h.onVoiceSend.mock.calls.at(-1)?.[0] as number,
          true,
          { blocks: ['Closing.'], heardAny: true },
        );
        await h.transcribe('a', 'Run the lint');
        expect(h.loop['playback'].hasPending).toBe(false);
      });
    });

    it('"Stop." cuts the first reply of the session before it is audible', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const synthesis = deferred<unknown>();
      h.rpc.call.mockImplementationOnce(() => synthesis.promise);
      await speakReply(h, 'The build has finished.');
      expect(h.loop['playback'].hasPending).toBe(true);
      speakOver(h, 'a');
      await h.transcribe('a', 'Stop.');
      expect(h.loop['playback'].hasPending).toBe(false);
      expect(h.submitDraft).toHaveBeenCalledWith('Stop.', 'voice');
    });

    it('cuts the next streamed block when the user speaks after a finished retry', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      // The second user turn: its reply epoch (2) differs from the first retry's own count (1).
      await speakReply(h, 'First turn.');
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      const token = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.audio.ended.length = 0;
      h.rpc.call.mockImplementationOnce(async () => ({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      }));
      h.loop.speakStreamChunk('m1:0', 'Failed block.', true, token);
      await flush();
      await flush();
      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(h.loop['lastSpokenGroup']?.key).toBe('reply:retry');
      const synthesis = deferred<unknown>();
      h.rpc.call.mockImplementationOnce(() => synthesis.promise);
      h.loop.speakStreamChunk('m1:1', 'Next block.', false, token);
      h.audio.ended.at(-1)?.();
      await flush();
      expect(h.loop['playback'].hasPending).toBe(true);
      h.advance(2000);
      speakOver(h, 'a');
      await h.transcribe('a', 'Please change the whole plan');
      expect(h.loop['playback'].hasPending).toBe(false);
      expect(h.loop.speakStreamChunk('m1:1', 'Rest of it.', true, token)).toBe(
        'dropped',
      );
    });

    it('sends "Yeah." while the reply is paused by the user, because the agent is silent', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      h.loop.toggleOutputPause();
      speakOver(h, 'a');
      await h.transcribe('a', 'Yeah.');
      expect(h.submitDraft).toHaveBeenCalledWith('Yeah.', 'voice');
    });

    describe('after playback ended', () => {
      async function speakToEnd(h: Harness, text: string): Promise<void> {
        await speakBackendReply(h, text);
        await flush();
        h.audio.ended.shift()?.();
        await flush();
        expect(h.loop['playback'].hasPending).toBe(false);
      }

      it.each([
        ['All tests have passed.', 'passed'],
        ['All tests have passed.', 'have passed.'],
        ['اكتمل البناء والاختبارات نجحت.', 'نجحت'],
        ['هذه هي الحالة النهائية.', 'الحاله النهائيه'],
      ])('drops the last words of %j heard again: %j', async (spoken, tail) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakToEnd(h, spoken);
        h.advance(100);
        speakOver(h, 'a');
        await h.transcribe('a', tail);
        expect(h.submitDraft).not.toHaveBeenCalled();
        expect(h.store.toast()?.message).toBe(
          'Ignored audio matching playback.',
        );
      });

      it.each([
        ['Should I deploy now?', 'yes'],
        ['Should I deploy now?', 'Deploy.'],
        ['There are no errors.', 'No.'],
        ['هل أنشر الآن؟', 'لا'],
        ['هل أنشر الآن؟', 'أيوه'],
      ])('after %j, sends the quick answer %j', async (spoken, answer) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakToEnd(h, spoken);
        h.advance(100);
        speakOver(h, 'a');
        await h.transcribe('a', answer);
        expect(h.submitDraft).toHaveBeenCalledWith(answer, 'voice');
      });

      it.each([
        ['Should I continue, yes or no?', 'No.'],
        ['Should I run the tests or deploy?', 'Deploy.'],
        ['Do you want dark or light?', 'Light.'],
        ['هل أكمل، نعم أم لا؟', 'لا'],
        ['Reply with yes or no.', 'No.'],
      ])(
        'after %j, sends the matching answer %j given 600 ms later',
        async (spoken, answer) => {
          const h = createHarness('hands-free');
          await h.loop.start();
          await speakToEnd(h, spoken);
          h.advance(600);
          speakOver(h, 'a');
          await h.transcribe('a', answer);
          expect(h.submitDraft).toHaveBeenCalledWith(answer, 'voice');
        },
      );

      it('sends an answer that matches a question even inside the echo tail', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakToEnd(h, 'Should I continue, yes or no?');
        h.advance(150);
        speakOver(h, 'a');
        await h.transcribe('a', 'No.');
        expect(h.submitDraft).toHaveBeenCalledWith('No.', 'voice');
      });

      it.each([
        [299, false],
        [310, true],
      ])(
        'confirmed %i ms after the audio ended, a repeated last word is sent: %s',
        async (ms, sent) => {
          const h = createHarness('hands-free');
          await h.loop.start();
          await speakToEnd(h, 'Reply with yes or no.');
          // The onset takes 100 ms to confirm, so speech began 100 ms earlier.
          h.advance(ms);
          speakOver(h, 'a');
          await h.transcribe('a', 'no');
          expect(h.submitDraft).toHaveBeenCalledTimes(sent ? 1 : 0);
        },
      );

      it('sends a matching answer while the next reply is still synthesizing', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakToEnd(h, 'Should I run the tests or deploy?');
        const synthesis = deferred<unknown>();
        h.rpc.call.mockImplementationOnce(() => synthesis.promise);
        await speakBackendReply(h, 'Pulling the latest changes.');
        h.advance(600);
        speakOver(h, 'a');
        await h.transcribe('a', 'Deploy.');
        expect(h.submitDraft).toHaveBeenCalledWith('Deploy.', 'voice');
      });

      it('sends the last word itself once the echo tail is over', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakToEnd(h, 'Do you want dark or light?');
        h.advance(1000);
        speakOver(h, 'a');
        await h.transcribe('a', 'Light.');
        expect(h.submitDraft).toHaveBeenCalledWith('Light.', 'voice');
      });
    });

    describe('push to talk', () => {
      async function press(
        h: Harness,
        name: string,
        heard: string,
      ): Promise<void> {
        expect(await h.loop.startPtt()).toBe(true);
        h.frame('start');
        h.advance(1000);
        endUtteranceClip = clip(name);
        const released = h.loop.releasePtt();
        await h.transcribe(name, heard);
        await released;
      }

      it.each(['Yeah.', 'Thank you.', 'تمام', 'Stop.', 'لا'])(
        'sends %j pressed over the reply',
        async (heard) => {
          const h = createHarness('ptt');
          await press(h, 'a', 'Check the build');
          await speakReply(h, 'The build finished and all tests passed.');
          await flush();
          await press(h, 'b', heard);
          expect(h.submitDraft).toHaveBeenLastCalledWith(heard, 'voice');
        },
      );

      it('sends the last words of a reply that just ended', async () => {
        const h = createHarness('ptt');
        await press(h, 'a', 'Check the build');
        await speakReply(h, 'Do you want dark or light?');
        await flush();
        h.audio.ended.shift()?.();
        await flush();
        await press(h, 'b', 'Light.');
        expect(h.submitDraft).toHaveBeenLastCalledWith('Light.', 'voice');
      });

      it('cuts the reply and shows the notice for a control word the agent also said', async () => {
        const h = createHarness('ptt');
        await press(h, 'a', 'Check the build');
        await speakReply(h, 'There are no errors in the build.');
        await flush();
        await press(h, 'b', 'No.');
        expect(h.submitDraft).toHaveBeenCalledTimes(1);
        expect(h.loop['playback'].hasPending).toBe(false);
        expect(h.store.toast()?.message).toBe(
          'Stopped. Say it again to send "No".',
        );

        // The next press has its own outcome; the old notice must not hide it.
        await press(h, 'c', '[music]');
        expect(h.store.toast()?.message).toBe('Nothing to send yet.');
      });

      it('does not keep the old notice for a next press without speech', async () => {
        const h = createHarness('ptt');
        await press(h, 'a', 'Check the build');
        await speakReply(h, 'There are no errors in the build.');
        await flush();
        await press(h, 'b', 'No.');
        expect(await h.loop.startPtt()).toBe(true);
        h.advance(1000);
        await h.loop.releasePtt();
        expect(h.store.toast()?.message).toBe('Nothing to send yet.');
      });
    });

    it('keeps a reply that began while the clip was transcribed', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      speakOver(h, 'a');
      // A new reply starts before the transcript of the interrupting clip arrives.
      h.loop['lastSpokenGroup'] = { key: 'reply:other', epoch: 0, attempt: 0 };
      await h.transcribe('a', 'Wait, run the lint first');
      // This non-overlapping speech is itself a new confirmed user message:
      // the service's own armTypedTurn call (simulated here) now bumps the
      // shared 'reply' key's epoch (R2) and invalidates the older, unplayed
      // reply — a second, separate mechanism from the
      // `sameGroup(overGroup, lastSpokenGroup)` barge-in check this test is
      // named for, which is unrelated and still passing.
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      expect(h.loop['playback'].hasPending).toBe(false);
    });

    it('does not call the user an echo of older speech that did not overlap the clip', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      // Long over and well outside the clip's own capture window (TASK_2026_2553_03d0
      // CodeRabbit #1961 finding 1 follow-up), not just of an older sequence/group.
      h.loop['recentSpoken'].push({
        id: -1,
        text: 'Run the tests now.',
        group: { key: 'reply:old', epoch: 0, attempt: 0 },
        seq: -1,
        startedAt: -100_000,
        endedAt: -100_000,
        playedToEnd: true,
      });
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      speakOver(h, 'a');
      await h.transcribe('a', 'Run the tests now');
      expect(h.submitDraft).toHaveBeenCalledWith('Run the tests now', 'voice');
    });

    it('drops echo of a reply that began playing after the utterance opened', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      speakOver(h, 'a');
      // A second reply plays while the user's clip is being transcribed.
      h.loop['recentSpoken'].push({
        id: -2,
        text: 'Two lanes are still running now.',
        group: { key: 'reply:new', epoch: 1, attempt: 1 },
        seq: h.loop['spokenSeq']++,
        startedAt: 0,
        endedAt: undefined,
        playedToEnd: false,
      });
      await h.transcribe('a', 'two lanes are still running now');
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('matches echo of the sentence that was already playing when the user began', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      expect(h.loop['spokenSeq']).toBeGreaterThan(0);
      // The group is unknown, so only the played-since match can catch this echo.
      h.loop['utteranceOverGroup'] = undefined;
      speakOver(h, 'a');
      await h.transcribe('a', 'build finished and all tests passed');
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('cancels only the group spoken over, not a newer reply of the same key', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      speakOver(h, 'a');
      const spoken = h.loop['lastSpokenGroup'];
      const invalidate = jest.spyOn(h.loop['playback'], 'invalidate');
      await h.transcribe('a', 'Wait, run the lint first');
      expect(invalidate).toHaveBeenCalledWith(spoken);
    });

    it('does not cancel speech for words said while the agent was silent', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      speakOver(h, 'a');
      await h.transcribe('a', 'Run the tests');
      await speakReply(h, 'Sure.');
      expect(h.loop['playback'].hasPending).toBe(true);
    });

    it('does not call an older finished reply an echo of a newer one sharing its epoch (TASK_2026_2553_03d0 CodeRabbit #1961 finding 2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakBackendReply(h, 'Please cancel the deployment now.');
      await flush();
      // Reply A finishes in full before reply B, of the same key and epoch, begins.
      h.audio.ended.shift()?.();
      await flush();
      await flush();
      expect(h.loop['playback'].hasPending).toBe(false);
      // Well outside the later clip's own capture window, not just an older
      // sequence/group (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up).
      h.advance(5000);
      await speakBackendReply(h, 'Pulling the latest changes.');
      await flush();
      expect(h.loop['playback'].hasPending).toBe(true);
      speakOver(h, 'a');
      await h.transcribe('a', 'Please cancel the deployment now');
      expect(h.submitDraft).toHaveBeenCalledWith(
        'Please cancel the deployment now',
        'voice',
      );
    });

    it('still treats an already-finished sentence of a reply that keeps on playing as an echo candidate', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakBackendReply(
        h,
        'Please cancel the deployment now. Also pause the pipeline.',
      );
      await flush();
      // The reply's first sentence ends while its second sentence, of the
      // same attempt, keeps on playing.
      h.audio.ended.shift()?.();
      await flush();
      await flush();
      expect(h.loop['playback'].hasPending).toBe(true);
      speakOver(h, 'a');
      await h.transcribe('a', 'Please cancel the deployment now');
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('does not re-cancel a reply once a newer attempt of the same key and epoch takes over (TASK_2026_2553_03d0 CodeRabbit #1961 finding 2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      speakOver(h, 'a');
      const spoken = h.loop['lastSpokenGroup'];
      // A newer reply of the same key and epoch takes over before the
      // transcript of the interrupting clip arrives, e.g. a Retry attempt
      // whose own speech starts while the old reply's tail still drains.
      h.loop['lastSpokenGroup'] = {
        key: spoken!.key,
        epoch: spoken!.epoch,
        attempt: spoken!.attempt + 1,
      };
      const invalidate = jest.spyOn(h.loop['playback'], 'invalidate');
      await h.transcribe('a', 'Wait, run the lint first');
      expect(invalidate).not.toHaveBeenCalled();
    });

    it('treats a sentence that ended just before the onset as a possible echo even though it is of a different attempt (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakBackendReply(h, 'Please cancel the deployment now.');
      await flush();
      h.audio.ended.shift()?.();
      await flush();
      await flush();
      // A ended only 100ms before the onset below. B, of a different
      // attempt, is what is actually playing at onset, so neither the
      // sequence test nor sameGroup(attempt) reaches A any more — only the
      // time window can still catch its echo.
      h.advance(100);
      await speakBackendReply(h, 'Pulling the latest changes.');
      await flush();
      speakOver(h, 'a');
      await h.transcribe('a', 'Please cancel the deployment now');
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('treats two very short sentences that both ended inside the window as combined echo candidates (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakBackendReply(h, 'Please run the tests.');
      await flush();
      h.audio.ended.shift()?.();
      await flush();
      await flush();
      await speakBackendReply(h, 'Now deploy the build.');
      await flush();
      h.audio.ended.shift()?.();
      await flush();
      await flush();
      expect(h.loop['playback'].hasPending).toBe(false);
      h.advance(100);
      speakOver(h, 'a');
      // Neither four-word sentence alone contains this five-word run; only
      // the two joined together do, and `isEchoOfSpeech` only joins
      // consecutive entries of the filtered list — so this transcript is
      // recognized as echo only if both sentences passed the time window.
      await h.transcribe('a', 'run the tests now deploy');
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('a sentence stopped mid-way is an echo candidate only while still inside its own capture window (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakBackendReply(h, 'The lint check failed loudly today.');
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      // Stopped mid-sentence, not ended naturally.
      h.loop.interruptSpeech();
      await flush();

      h.advance(100);
      speakOver(h, 'a');
      await h.transcribe('a', 'the lint check failed loudly today');
      expect(h.submitDraft).not.toHaveBeenCalled();

      h.advance(5000);
      speakOver(h, 'b');
      await h.transcribe('b', 'the lint check failed loudly today');
      expect(h.submitDraft).toHaveBeenCalledWith(
        'the lint check failed loudly today',
        'voice',
      );
    });

    it('does not cancel a different, newer reply just because the spoken-over sentence is still within the time window (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      speakOver(h, 'a');
      const spoken = h.loop['lastSpokenGroup'];
      // A newer reply of the same key and epoch takes over before the
      // transcript arrives, with no time gap at all: the spoken-over
      // sentence is as time-fresh as it can be, which is exactly where a
      // leak of the new time rule into this unrelated check would show up.
      h.loop['lastSpokenGroup'] = {
        key: spoken!.key,
        epoch: spoken!.epoch,
        attempt: spoken!.attempt + 1,
      };
      const invalidate = jest.spyOn(h.loop['playback'], 'invalidate');
      await h.transcribe('a', 'Totally different words, not an echo at all');
      expect(invalidate).not.toHaveBeenCalled();
    });

    it("does not erase a retried clip's own genuine transcript just because an unrelated reply said the same words around the same time (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up #2)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      // Recorded with nothing playing or pending: its own onset context
      // (`over`, stored even for this silent case since the follow-up
      // above) is never read because the first transcription fails.
      speakOver(h, 'a');
      await h.transcribe('a', null);
      expect(h.store.draft().failedClip).toBe(true);

      // Starts well after the clip above finished recording: outside its
      // closed capture window on both ends, so only a stale, never-cleared
      // `over` entry for that clip (read again on retry) could ever treat
      // it as this reply's own echo.
      h.advance(5000);
      await speakBackendReply(h, 'Second try please.');
      await flush();

      const slot = h.store
        .draft()
        .segments.find((segment) => segment.kind === 'clip');
      if (slot?.kind !== 'clip') throw new Error('missing clip slot');
      const retried = h.loop.retryClip(slot.id);
      await h.transcribe('a', 'Second try please');
      await retried;

      expect(h.store.draft().text).toBe('Second try please');
    });

    it('a clip recorded while a reply was playing still filters its own echo after a failed transcription and Retry (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up #3)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();
      // Recorded while that reply is still playing: its own onset context
      // must survive the failure below for the retry to still filter it.
      speakOver(h, 'a');
      await h.transcribe('a', null);
      expect(h.store.draft().failedClip).toBe(true);

      const slot = h.store
        .draft()
        .segments.find((segment) => segment.kind === 'clip');
      if (slot?.kind !== 'clip') throw new Error('missing clip slot');
      const retried = h.loop.retryClip(slot.id);
      await h.transcribe('a', 'build finished and all tests');
      await retried;

      expect(h.submitDraft).not.toHaveBeenCalled();
      expect(h.store.draft().text).toBe('');
    });

    it("does not erase a retried clip's own genuine transcript when an unrelated reply starts only shortly after this clip's own capture ended (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up #4)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      // Recorded with nothing playing or pending, same as follow-up #2, but
      // the unrelated reply below starts only just after this clip's own
      // capture ended, well inside `ECHO_TAIL_TOLERANCE_MS`: it could not
      // have contributed audio to this clip, so the closed upper end of the
      // echo window must exclude it regardless of the tolerance pad.
      speakOver(h, 'a');
      await h.transcribe('a', null);
      expect(h.store.draft().failedClip).toBe(true);

      h.advance(100);
      await speakBackendReply(h, 'Second try please.');
      await flush();

      const slot = h.store
        .draft()
        .segments.find((segment) => segment.kind === 'clip');
      if (slot?.kind !== 'clip') throw new Error('missing clip slot');
      const retried = h.loop.retryClip(slot.id);
      await h.transcribe('a', 'Second try please');
      await retried;

      expect(h.store.draft().text).toBe('Second try please');
    });

    it("removes a clip's onset-context entry once its own transcription succeeds, so the map does not keep growing (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up #2)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const theClip = clip('a');
      h.frame('start');
      endUtteranceClip = theClip;
      h.frame('end');
      expect(h.loop['clipOverGroup'].has(theClip)).toBe(true);
      await h.transcribe('a', 'Hello there');
      expect(h.loop['clipOverGroup'].has(theClip)).toBe(false);
    });
  });

  async function speakReply(h: Harness, text: string): Promise<void> {
    h.loop.armTypedTurn(undefined, { origin: 'user' });
    const token = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
    h.loop.onTurnBoundary(text, token);
    await flush();
    await flush();
  }

  /** Same as `speakReply`, but arms as a lane/child/peer completion the user did not start. */
  async function speakBackendReply(h: Harness, text: string): Promise<void> {
    h.loop.armTypedTurn(undefined, { origin: 'backend' });
    const token = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
    h.loop.onTurnBoundary(text, token);
    await flush();
    await flush();
  }

  /** What `retrySpeech()` would act on right now, mirroring its own selection exactly. */
  function retryTargetOf(h: Harness): { text: string; epoch: number } | null {
    const epoch = h.loop['replyEpoch']();
    let target: { failedAt: number; text: string; epoch: number } | null = null;
    for (const [, record] of h.loop['replies']) {
      if (record.epoch !== epoch) continue;
      if (record.status === 'retrying') return null;
      if (
        record.status === 'failed' &&
        (!target || record.failedAt > target.failedAt)
      )
        target = {
          failedAt: record.failedAt,
          text: record.text,
          epoch: record.epoch,
        };
    }
    return target && { text: target.text, epoch: target.epoch };
  }

  describe('output control (R-P1b-4)', () => {
    it('plays every spoken sentence in order', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const sentences = Array.from(
        { length: 12 },
        (_, index) =>
          `Review ${index} is complete and the results are ready for your team.`,
      );
      sentences.push('ومفيش حاجة منعتني.');
      const body = sentences.join(' ');
      await speakReply(
        h,
        `<!-- spoken: ${body} -->\n${'Written details. '.repeat(100)}`,
      );
      for (const sentence of sentences) {
        expect(h.store.caption()?.text).toBe(sentence);
        const ended = h.audio.ended.shift();
        expect(ended).toBeDefined();
        ended?.();
        await flush();
        await flush();
      }
      const requests = h.rpc.call.mock.calls
        .filter(([method]) => method === 'voice:synthesize')
        .map(([, params]) => (params as { text: string }).text);
      expect(requests.join(' ')).toBe(body);
      expect(h.audio.play).toHaveBeenCalledTimes(sentences.length);
    });

    it('says how to repair missing speech files, for speech and for dictation', async () => {
      const missing = {
        success: true,
        data: {
          ok: false,
          error: 'missing',
          remediation: 'Install the files.',
        },
      };
      const h = createHarness('hands-free');
      await h.loop.start();
      h.rpc.call.mockResolvedValueOnce(missing);
      await speakReply(h, 'The build failed.');
      expect(h.store.voiceError()).toEqual({
        kind: 'assets',
        message: 'Install the files.',
      });
      expect(h.store.toast()?.action).toBe('retry-speech');
      h.store.setVoiceError(null);
      h.rpc.call.mockResolvedValueOnce(missing);
      await h.loop['onClip'](clip('a'));
      expect(h.store.voiceError()?.kind).toBe('assets');
      expect(h.store.draft().failedClip).toBe(true);
    });

    it('sends no clip, and no retry of it, that the surface refuses', async () => {
      const beforeSendClip = jest.fn(
        async (): Promise<ClipConsent> => 'declined',
      );
      const h = createHarness('hands-free', {}, { beforeSendClip });
      await h.loop.start();
      await h.loop['onClip'](clip('a'));
      const segment = h.store.draft().segments.find((s) => s.kind === 'clip');
      if (segment?.kind !== 'clip') throw new Error('The clip is not kept.');
      await h.loop.retryClip(segment.id);
      expect(beforeSendClip).toHaveBeenCalledTimes(2);
      expect(h.rpc.call).not.toHaveBeenCalledWith(
        'voice:transcribe',
        expect.anything(),
        expect.anything(),
      );
      expect(h.store.draft().failedClip).toBe(true);
      expect(h.store.voiceError()?.message).toContain('was not sent');

      beforeSendClip.mockResolvedValue({
        providerId: 'local',
        valid: () => true,
      });
      const retried = h.loop.retryClip(segment.id);
      await flush();
      await h.transcribe('a', 'hello');
      await retried;
      expect(h.store.draft().text).toBe('hello');
    });

    it.each([
      ['tap', 'idle'],
      ['hands-free', 'hands-free-paused'],
    ] as const)(
      'closes the %s microphone when the user refuses to send a clip',
      async (mode, resting) => {
        const h = createHarness(
          mode,
          {},
          { beforeSendClip: async () => 'declined' },
        );
        await h.loop.start();
        h.frame('start');
        await h.loop['onClip'](clip('a'));
        expect(h.store.captureOpen()).toBe(false);
        expect(h.store.micState()).toBe(resting);
        expect(h.store.voiceActive()).toBe(true);
        expect(await h.loop.start()).toBe(true);
      },
    );

    it('sends a clip to the approved provider only, and asks again when it changed', async () => {
      const beforeSendClip = jest
        .fn<Promise<ClipConsent>, []>()
        .mockResolvedValueOnce({ providerId: 'local', valid: () => true })
        .mockResolvedValueOnce({ providerId: 'elevenlabs', valid: () => true });
      const h = createHarness('hands-free', {}, { beforeSendClip });
      await h.loop.start();
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: false, code: 'VOICE_PROVIDER_CHANGED', error: 'changed' },
      });
      void h.loop['onClip'](clip('a'));
      await flush();
      await h.transcribe('a', 'hello');
      expect(
        h.rpc.call.mock.calls
          .filter(([method]) => method === 'voice:transcribe')
          .map(([, params]) => params),
      ).toEqual([
        expect.objectContaining({ expectedProviderId: 'local' }),
        expect.objectContaining({ expectedProviderId: 'elevenlabs' }),
      ]);
      expect(h.store.draft().text).toContain('hello');
    });

    describe('text sent to a speech provider', () => {
      const synthesized = (h: Harness) =>
        h.rpc.call.mock.calls.filter(
          ([method]) => method === 'voice:synthesize',
        );

      it('sends a reply only to the provider that the surface approved', async () => {
        const beforeSynthesis = jest.fn(async (): Promise<SpeechConsent> => ({
          providerId: 'elevenlabs',
          valid: () => true,
        }));
        const h = createHarness('hands-free', {}, { beforeSynthesis });
        await h.loop.start();
        await speakReply(h, 'The build passed.');
        expect(synthesized(h).map(([, params]) => params)).toEqual([
          { text: expect.any(String), expectedProviderId: 'elevenlabs' },
        ]);
      });

      it('sends no reply text after a refusal, turns the output off and keeps the text', async () => {
        const beforeSynthesis = jest.fn(
          async (): Promise<SpeechConsent> => 'declined',
        );
        const h = createHarness('hands-free', {}, { beforeSynthesis });
        await h.loop.start();
        await speakReply(h, 'The build passed.');
        expect(synthesized(h)).toHaveLength(0);
        expect(h.store.voiceOutputState()).toBe('muted');
        expect(h.store.toast()?.message).toContain('declined');
        // Turning the sound on again asks again.
        h.loop.toggleOutputMute();
        await speakReply(h, 'The tests passed.');
        expect(beforeSynthesis).toHaveBeenCalledTimes(2);
      });

      it('sends no status text after a refusal', async () => {
        const beforeSynthesis = jest.fn(
          async (): Promise<SpeechConsent> => 'declined',
        );
        const h = createHarness('hands-free', {}, { beforeSynthesis });
        await h.loop.start();
        h.loop.onPendingPrompt('Approve the plan?');
        await flush();
        await flush();
        expect(synthesized(h)).toHaveLength(0);
        expect(h.store.voiceOutputState()).toBe('muted');
      });

      it('does not mute when the voice settings cannot be read, offers Retry, and tries again on the next sentence', async () => {
        const beforeSynthesis = jest
          .fn<Promise<SpeechConsent>, []>()
          .mockResolvedValueOnce('unknown')
          .mockResolvedValueOnce({ providerId: 'local', valid: () => true });
        const h = createHarness('hands-free', {}, { beforeSynthesis });
        await h.loop.start();
        await speakReply(h, 'The build passed.');
        expect(synthesized(h)).toHaveLength(0);
        expect(h.store.voiceOutputState()).toBe('silent');
        expect(h.store.muted()).toBe(false);
        expect(h.store.toast()?.message).toContain('voice settings');
        expect(h.store.toast()?.action).toBe('retry-speech');

        // Without unmuting, the next sentence tries consent again and speaks.
        await speakReply(h, 'The tests passed.');
        expect(beforeSynthesis).toHaveBeenCalledTimes(2);
        expect(synthesized(h)).toHaveLength(1);
      });

      it('mutes on a declined consent without offering retry-speech', async () => {
        const beforeSynthesis = jest.fn(
          async (): Promise<SpeechConsent> => 'declined',
        );
        const h = createHarness('hands-free', {}, { beforeSynthesis });
        await h.loop.start();
        await speakReply(h, 'The build passed.');
        expect(synthesized(h)).toHaveLength(0);
        expect(h.store.voiceOutputState()).toBe('muted');
        expect(h.store.toast()?.action).toBeUndefined();
      });

      it('asks again when the host has another provider by then', async () => {
        const beforeSynthesis = jest
          .fn<Promise<SpeechConsent>, []>()
          .mockResolvedValueOnce({ providerId: 'local', valid: () => true })
          .mockResolvedValueOnce({
            providerId: 'elevenlabs',
            valid: () => true,
          });
        const h = createHarness('hands-free', {}, { beforeSynthesis });
        await h.loop.start();
        h.rpc.call.mockResolvedValueOnce({
          success: true,
          data: { ok: false, code: 'VOICE_PROVIDER_CHANGED', error: 'changed' },
        });
        await speakReply(h, 'The build passed.');
        expect(synthesized(h).map(([, params]) => params)).toEqual([
          expect.objectContaining({ expectedProviderId: 'local' }),
          expect.objectContaining({ expectedProviderId: 'elevenlabs' }),
        ]);
        expect(h.audio.play).toHaveBeenCalled();
      });

      it('does not loop for ever when the provider keeps changing', async () => {
        const beforeSynthesis = jest.fn(async (): Promise<SpeechConsent> => ({
          providerId: 'local',
          valid: () => true,
        }));
        const h = createHarness('hands-free', {}, { beforeSynthesis });
        await h.loop.start();
        h.rpc.call.mockResolvedValue({
          success: true,
          data: { ok: false, code: 'VOICE_PROVIDER_CHANGED', error: 'changed' },
        });
        await speakReply(h, 'The build passed.');
        expect(beforeSynthesis).toHaveBeenCalledTimes(3);
        expect(h.store.voiceError()?.kind).toBe('tts');
      });

      it('sends no text that the queue dropped while the consent check was open', async () => {
        let resolveConsent: (consent: SpeechConsent) => void = () => undefined;
        const beforeSynthesis = jest.fn(
          () =>
            new Promise<SpeechConsent>((resolve) => {
              resolveConsent = resolve;
            }),
        );
        const h = createHarness('hands-free', {}, { beforeSynthesis });
        await h.loop.start();
        await speakReply(h, 'A private reply.');
        expect(beforeSynthesis).toHaveBeenCalledTimes(1);
        // The user turns the sound off while the answer is still open.
        h.loop.toggleOutputMute();
        resolveConsent({ providerId: 'elevenlabs', valid: () => true });
        await flush();
        await flush();
        expect(synthesized(h)).toHaveLength(0);
      });

      it('gives the surface the cancel check, so a dropped text raises no question', async () => {
        let cancelledSeen = false;
        const beforeSynthesis = jest.fn(
          async (scope: SpeechScope): Promise<SpeechConsent> => {
            // The text is dropped while the settings are read.
            h.loop.toggleOutputMute();
            cancelledSeen = !scope.valid();
            return { providerId: 'elevenlabs', valid: () => true };
          },
        );
        const h = createHarness('hands-free', {}, { beforeSynthesis });
        await h.loop.start();
        await speakReply(h, 'A private reply.');
        expect(cancelledSeen).toBe(true);
        expect(synthesized(h)).toHaveLength(0);
      });

      it('sends text without a provider check when the surface has none', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakReply(h, 'The build passed.');
        expect(synthesized(h).map(([, params]) => params)).toEqual([
          { text: expect.any(String), expectedProviderId: 'local' },
        ]);
      });
    });

    it('does not ask again for a clip that the user removed during the upload', async () => {
      const beforeSendClip = jest.fn(async (): Promise<ClipConsent> => ({
        providerId: 'local',
        valid: () => true,
      }));
      const h = createHarness('hands-free', {}, { beforeSendClip });
      await h.loop.start();
      const upload = deferred<unknown>();
      h.rpc.call.mockReturnValueOnce(upload.promise as never);
      const sent = h.loop['onClip'](clip('a'));
      await flush();
      h.loop.cancelDraft();
      upload.resolve({
        success: true,
        data: { ok: false, code: 'VOICE_PROVIDER_CHANGED', error: 'changed' },
      });
      await sent;
      expect(beforeSendClip).toHaveBeenCalledTimes(1);
      expect(h.store.voiceError()).toBeNull();
    });

    it('keeps the clip as failed when the provider never settles', async () => {
      const beforeSendClip = jest.fn(async (): Promise<ClipConsent> => ({
        providerId: 'local',
        valid: () => true,
      }));
      const h = createHarness('hands-free', {}, { beforeSendClip });
      await h.loop.start();
      h.rpc.call.mockResolvedValue({
        success: true,
        data: { ok: false, code: 'VOICE_PROVIDER_CHANGED', error: 'changed' },
      });
      await h.loop['onClip'](clip('a'));
      expect(beforeSendClip).toHaveBeenCalledTimes(3);
      expect(h.store.draft().failedClip).toBe(true);
    });

    it('leaves the microphone closed after a Done whose clip the user refuses', async () => {
      const answer = deferred<ClipConsent>();
      const h = createHarness(
        'tap',
        {},
        { beforeSendClip: () => answer.promise },
      );
      await h.loop.start();
      void h.loop['onClip'](clip('a'));
      const finished = h.loop.finishDraft();
      answer.resolve('declined');
      expect(await finished).toBeNull();
      expect(h.submitDraft).not.toHaveBeenCalled();
      expect(h.store.captureOpen()).toBe(false);
      expect(h.store.micState()).toBe('idle');
    });

    it('cancels a microphone start that runs when the user refuses a retry', async () => {
      const h = createHarness(
        'tap',
        {},
        { beforeSendClip: async () => 'declined' },
      );
      await h.loop.start();
      await h.loop['onClip'](clip('a'));
      const segment = h.store.draft().segments.find((s) => s.kind === 'clip');
      if (segment?.kind !== 'clip') throw new Error('The clip is not kept.');
      const device = deferred<void>();
      jest
        .spyOn(PcmCapture.prototype, 'start')
        .mockReturnValueOnce(device.promise);
      const starting = h.loop.start();
      await flush();
      await h.loop.retryClip(segment.id);
      device.resolve();
      expect(await starting).toBe(false);
      expect(h.store.captureOpen()).toBe(false);
    });

    it.each(['cancel', 'remove'] as const)(
      'never sends a clip after %s, also if the user then accepts the question',
      async (action) => {
        const answer = deferred<ClipConsent>();
        const h = createHarness(
          'tap',
          {},
          { beforeSendClip: () => answer.promise },
        );
        await h.loop.start();
        const sent = h.loop['onClip'](clip('a'));
        const segment = h.store.draft().segments.find((s) => s.kind === 'clip');
        if (segment?.kind !== 'clip') throw new Error('The clip is not kept.');
        if (action === 'cancel') h.loop.cancelDraft();
        else h.loop.removeClip(segment.id);
        answer.resolve({ providerId: 'local', valid: () => true });
        await sent;
        expect(h.rpc.call).not.toHaveBeenCalledWith(
          'voice:transcribe',
          expect.anything(),
          expect.anything(),
        );
        expect(h.store.voiceError()).toBeNull();
      },
    );

    it('lands the words of a clip that is allowed after a handover', async () => {
      const answer = deferred<ClipConsent>();
      const h = createHarness(
        'tap',
        {},
        { beforeSendClip: () => answer.promise },
      );
      await h.loop.start();
      const sent = h.loop['onClip'](clip('a'));
      await h.loop.exit({ keepDraft: true });
      answer.resolve({ providerId: 'local', valid: () => true });
      await sent;
      expect(h.rpc.call).not.toHaveBeenCalledWith(
        'voice:transcribe',
        expect.anything(),
        expect.anything(),
      );
      expect(h.store.draft().text).toBe('');
      expect(h.store.toast()?.message).toContain('recording was dropped');
    });

    it('reports nothing for a removed clip that the user then refuses', async () => {
      const answer = deferred<ClipConsent>();
      const h = createHarness(
        'tap',
        {},
        { beforeSendClip: () => answer.promise },
      );
      await h.loop.start();
      const sent = h.loop['onClip'](clip('a'));
      const segment = h.store.draft().segments.find((s) => s.kind === 'clip');
      if (segment?.kind !== 'clip') throw new Error('The clip is not kept.');
      h.loop.removeClip(segment.id);
      answer.resolve('declined');
      await sent;
      expect(h.store.captureOpen()).toBe(true);
      expect(h.store.voiceError()).toBeNull();
      expect(h.store.toast()).toBeNull();
    });

    it('closes the microphone when the refused clip is of a cancelled draft', async () => {
      const answer = deferred<ClipConsent>();
      const h = createHarness(
        'hands-free',
        {},
        { beforeSendClip: () => answer.promise },
      );
      await h.loop.start();
      const sent = h.loop['onClip'](clip('a'));
      h.loop.cancelDraft();
      answer.resolve('declined');
      await sent;
      expect(h.store.captureOpen()).toBe(true);
      expect(h.store.voiceError()).toBeNull();
    });

    it('keeps the microphone open and names the settings when they cannot be read', async () => {
      const h = createHarness(
        'tap',
        {},
        { beforeSendClip: async () => 'unknown' },
      );
      await h.loop.start();
      await h.loop['onClip'](clip('a'));
      expect(h.store.captureOpen()).toBe(true);
      expect(h.store.voiceError()?.message).toContain('voice settings');
      expect(h.store.draft().failedClip).toBe(true);
    });

    it('ignores Retry once a newer message has superseded the failed reply (TASK_2026_2553_03d0 #2 / R2 review §4)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakReply(h, 'The build failed.');
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).not.toHaveBeenCalled();

      // A newer confirmed send moves past the epoch this reply was valid
      // under: its now-superseded record is swept immediately
      // (TASK_2026_2553_03d0 round 6 finding 3), so Retry has no target at
      // all and must not let a superseded reply start after all.
      const errorBeforeSupersession = h.store.voiceError();
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      expect(h.loop['replies'].size).toBe(0);
      // Nothing is left for Retry to act on, so its toast action must not
      // stay clickable either (TASK_2026_2553_03d0 round 7 finding 2).
      expect(h.store.toast()?.action).toBeUndefined();

      h.loop.retrySpeech();
      await flush();
      await flush();

      // A blocked Retry has no target to act on, so the click is a silent
      // no-op: it must not clear the stale "synthesis failed" error (there
      // is nothing to explain its own absence of effect) or play anything.
      expect(h.store.voiceError()).toBe(errorBeforeSupersession);
      expect(h.audio.play).not.toHaveBeenCalled();
      expect(
        h.rpc.call.mock.calls.filter(
          ([method]) => method === 'voice:synthesize',
        ).length,
      ).toBe(1);
    });

    it("lets the user's reply finish before a backend completion plays (TASK_2026_2553_03d0 defect 2 #1)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'Reply A.');
      expect(h.audio.play).toHaveBeenCalledTimes(1);

      const invalidate = jest.spyOn(h.loop['playback'], 'invalidate');
      await speakBackendReply(h, 'Completion text.');
      // A is still the only thing that has ever played: the completion
      // queues behind it instead of cutting it off.
      expect(invalidate).not.toHaveBeenCalledWith(
        expect.objectContaining({ key: 'reply' }),
      );
      expect(h.audio.play).toHaveBeenCalledTimes(1);

      h.audio.ended.shift()?.();
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(2);
      expect(h.store.caption()?.text).toBe('Completion text.');
    });

    it('plays three backend completions in a row, in order, none lost (TASK_2026_2553_03d0 defect 2 #2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakBackendReply(h, 'Completion one.');
      await speakBackendReply(h, 'Completion two.');
      await speakBackendReply(h, 'Completion three.');
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe('Completion one.');

      h.audio.ended.shift()?.();
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(2);
      expect(h.store.caption()?.text).toBe('Completion two.');

      h.audio.ended.shift()?.();
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(3);
      expect(h.store.caption()?.text).toBe('Completion three.');
    });

    it('a user message stops all waiting audio and plays only the new reply (TASK_2026_2553_03d0 defect 2 #3)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakBackendReply(h, 'Completion one.');
      await speakBackendReply(h, 'Completion two.');
      await speakBackendReply(h, 'Completion three.');
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.loop['playback'].hasPending).toBe(true);

      await speakReply(h, 'A new reply.');

      // Completions two and three never get their turn: they were dropped,
      // not merely deferred behind the new reply.
      expect(h.loop['playback']['pending']).toHaveLength(0);
      expect(h.store.caption()?.text).toBe('A new reply.');
      // Completion one (active) is stopped, not played to its end; the new
      // reply is the only other thing that ever plays. Without the fix,
      // each backend arm would already have cut the one before it, so this
      // count would be 4, not 2.
      expect(h.audio.play).toHaveBeenCalledTimes(2);
    });

    it("a backend completion and its retry never cancel the user's own reply already playing (TASK_2026_2553_03d0 defect 2 #6)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The first reply.');
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      // Still active: never ended. The backend arm below fails synthesis, so
      // it never itself calls play() — a play-count check alone could not
      // tell apart a cut-and-never-replaced active attempt from one that was
      // simply left alone, so compare the active attempt's own identity too.
      const activeBefore = h.loop['playback']['active'];
      expect(activeBefore).not.toBeNull();

      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakBackendReply(h, 'A late backend completion fails.');
      expect(h.store.voiceError()?.kind).toBe('tts');
      // The first reply is still the only thing that has ever played, and
      // its active attempt was never stopped and replaced.
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.loop['playback']['active']).toBe(activeBefore);

      const invalidate = jest.spyOn(h.loop['playback'], 'invalidate');
      const synthesizeCallsBefore = h.rpc.call.mock.calls.filter(
        ([method]) => method === 'voice:synthesize',
      ).length;
      h.loop.retrySpeech();
      await flush();
      await flush();

      expect(invalidate).not.toHaveBeenCalledWith(
        expect.objectContaining({ key: 'reply' }),
      );
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.loop['playback']['active']).toBe(activeBefore);
      expect(
        h.rpc.call.mock.calls.filter(
          ([method]) => method === 'voice:synthesize',
        ).length,
      ).toBe(synthesizeCallsBefore + 1);
    });

    it('lets a sentence of the retried reply already playing finish with no overlap, and ignores a late synthesis result for the sentence Retry discarded (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const secondSentenceSynth = deferred<{
        success: boolean;
        data?: { ok: boolean; audioBase64: string; mimeType: string };
      }>();
      h.rpc.call
        .mockResolvedValueOnce({
          success: true,
          data: { ok: true, audioBase64: btoa('x'), mimeType: 'audio/mpeg' },
        })
        .mockImplementationOnce(() => secondSentenceSynth.promise)
        .mockResolvedValueOnce({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        });
      await speakReply(
        h,
        'Sentence one plays now. Sentence two never finishes synthesizing. Sentence three fails and marks the reply failed.',
      );
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      const activeBefore = h.loop['playback']['active'];
      expect(activeBefore).not.toBeNull();
      const originalAttempt = activeBefore!.entry.sentence.group.attempt;
      // Sentence two is still queued, its synthesis held open.
      expect(h.loop['playback']['pending']).toHaveLength(1);

      h.loop.retrySpeech();
      await flush();
      await flush();

      // Sentence one plays on, untouched; Retry's own full reply is queued
      // behind it (it continues to speak the whole reply), but sentence
      // two's own queued entry of the old attempt is gone.
      expect(h.loop['playback']['active']).toBe(activeBefore);
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(
        h.loop['playback']['pending'].some(
          (entry) => entry.sentence.group.attempt === originalAttempt,
        ),
      ).toBe(false);
      const pendingAfterRetry = h.loop['playback']['pending'].length;
      expect(pendingAfterRetry).toBeGreaterThan(0);

      // Sentence two's synthesis finally resolves after Retry discarded it:
      // this must not play it, fail anything or throw, or add it back.
      secondSentenceSynth.resolve({
        success: true,
        data: { ok: true, audioBase64: btoa('y'), mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.loop['playback']['pending']).toHaveLength(pendingAfterRetry);

      // Sentence one ends on its own; only then does the retry's own
      // speech begin, never overlapping it.
      h.audio.ended.shift()?.();
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(2);
    });

    it('does not discard a queued entry of a different reply when Retry drops its own stale sentences (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakReply(h, 'The build failed.');
      expect(h.store.voiceError()?.kind).toBe('tts');

      // Nothing of the failed reply is active, so this completion plays at
      // once; a second one then queues genuinely behind it.
      await speakBackendReply(h, 'Reply B plays now.');
      await speakBackendReply(h, 'Reply C queues behind B.');
      const otherAttempt =
        h.loop['playback']['pending'].at(-1)?.sentence.group.attempt;
      expect(otherAttempt).toBeDefined();
      expect(h.loop['playback'].hasAttempt(otherAttempt as number)).toBe(true);

      h.loop.retrySpeech();
      await flush();
      await flush();

      expect(h.loop['playback'].hasAttempt(otherAttempt as number)).toBe(true);
    });

    it('lets a sentence of a reply (not yet retried) already playing finish, with no change from before (TASK_2026_2553_03d0 CodeRabbit #1961 finding 2 follow-up)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.rpc.call
        .mockResolvedValueOnce({
          success: true,
          data: { ok: true, audioBase64: btoa('x'), mimeType: 'audio/mpeg' },
        })
        .mockResolvedValueOnce({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        });
      await speakReply(
        h,
        'Sentence one plays now. Sentence two fails and marks the reply failed.',
      );
      expect(h.store.voiceError()?.kind).toBe('tts');
      const activeBefore = h.loop['playback']['active'];
      expect(activeBefore).not.toBeNull();
      expect(activeBefore!.entry.sentence.group.key).toBe('reply');

      const invalidate = jest.spyOn(h.loop['playback'], 'invalidate');
      h.loop.retrySpeech();
      await flush();
      await flush();

      // The target's own key is 'reply', not 'reply:retry': nextGroup's
      // invalidate (key 'reply:retry') can never reach it regardless of the
      // attempt threshold, so this never depended on the fix below either.
      expect(h.loop['playback']['active']).toBe(activeBefore);
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(invalidate).not.toHaveBeenCalledWith(
        expect.objectContaining({ key: 'reply' }),
      );
    });

    it('a second Retry click does not stop a sentence of the retry it is itself retrying, still actively playing (TASK_2026_2553_03d0 CodeRabbit #1961 finding 2 follow-up)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.rpc.call
        .mockResolvedValueOnce({
          success: true,
          data: { ok: true, audioBase64: btoa('x'), mimeType: 'audio/mpeg' },
        })
        .mockResolvedValueOnce({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        });
      await speakReply(
        h,
        'Sentence one plays now. Sentence two fails and marks the reply failed.',
      );
      expect(h.store.voiceError()?.kind).toBe('tts');
      const originalActive = h.loop['playback']['active'];
      expect(originalActive).not.toBeNull();

      // First Retry: 'reply:retry' bumps from epoch 0 to 1, so `nextGroup`
      // never calls `invalidate` for it yet (`epoch > 1` is false the first
      // time) — the original sentence plays on untouched either way.
      h.rpc.call
        .mockResolvedValueOnce({
          success: true,
          data: { ok: true, audioBase64: btoa('y'), mimeType: 'audio/mpeg' },
        })
        .mockResolvedValueOnce({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        });
      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(h.loop['playback']['active']).toBe(originalActive);

      // The original sentence now ends: the retry's own first sentence
      // becomes active. Its sibling (same attempt) already failed
      // synthesis, so the retry's own record is `'failed'` again while one
      // of its sentences is still actively playing.
      h.audio.ended.shift()?.();
      await flush();
      await flush();
      const retryActive = h.loop['playback']['active'];
      expect(retryActive).not.toBeNull();
      expect(retryActive).not.toBe(originalActive);
      expect(retryActive!.entry.sentence.group.key).toBe('reply:retry');
      const retryAttempt = retryActive!.entry.sentence.group.attempt;
      expect(h.loop['replies'].get(retryAttempt)?.status).toBe('failed');

      // Second Retry: 'reply:retry' now bumps from epoch 1 to 2, so
      // `nextGroup` does call `invalidate` this time. Without excluding
      // `target.attempt` from its threshold, this would stop the sentence
      // just confirmed above as still actively playing.
      h.loop.retrySpeech();
      await flush();
      await flush();

      expect(h.loop['playback']['active']).toBe(retryActive);
      expect(h.audio.play).toHaveBeenCalledTimes(2);
    });

    it("speakStatus's own group bump still invalidates the previous status message as before (TASK_2026_2553_03d0 CodeRabbit #1961 finding 2 follow-up)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop['speakStatus']('First status.', 'status:lane');
      await flush();
      const firstActive = h.loop['playback']['active'];
      expect(firstActive).not.toBeNull();

      const invalidate = jest.spyOn(h.loop['playback'], 'invalidate');
      h.loop['speakStatus']('Second status.', 'status:lane');
      await flush();

      expect(invalidate).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'status:lane' }),
      );
      // The first status was actually stopped, not merely queued behind:
      // the second status is active in its place, unlike `retrySpeech`'s
      // own call, which must keep the old one playing (finding 2 follow-up).
      const secondActive = h.loop['playback']['active'];
      expect(secondActive).not.toBeNull();
      expect(secondActive).not.toBe(firstActive);
      expect(secondActive!.entry.sentence.text).toBe('Second status.');
    });

    it('Skip ends only the reply playing now; a later, different backend reply still plays (TASK_2026_2553_03d0 round 5 #1)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakBackendReply(h, 'Reply A.');
      await speakBackendReply(h, 'Reply B.');
      // B is queued behind A, not yet audible.
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.loop['playback']['pending']).toHaveLength(1);

      h.loop.interruptSpeech();
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(2);
      expect(h.store.caption()?.text).toBe('Reply B.');

      // A's own "ended" callback is still first in line (it was skipped,
      // not ended, so it never fired) and is now a no-op; B's is next.
      h.audio.ended.shift()?.();
      h.audio.ended.shift()?.();
      await flush();
      await flush();

      // A later, unrelated backend reply must still play: Skip must not
      // have poisoned the shared baseline epoch for every reply after it.
      await speakBackendReply(h, 'Reply C.');
      expect(h.audio.play).toHaveBeenCalledTimes(3);
      expect(h.store.caption()?.text).toBe('Reply C.');
    });

    it('Stop silences the active reply and everything already queued behind it, but a later backend reply still plays (TASK_2026_2553_03d0 round 5 #1)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakBackendReply(h, 'Reply A.');
      await speakBackendReply(h, 'Reply B.');
      await speakBackendReply(h, 'Reply C.');
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.loop['playback']['pending']).toHaveLength(2);

      h.loop.silenceSpeech();
      // Everything queued at the moment of Stop — not only the active one —
      // is silenced, matching skipAll's own contract.
      expect(h.loop['playback'].hasPending).toBe(false);
      expect(h.loop['playback']['pending']).toHaveLength(0);

      await speakBackendReply(h, 'Reply D.');
      expect(h.audio.play).toHaveBeenCalledTimes(2);
      expect(h.store.caption()?.text).toBe('Reply D.');
    });

    it('Retry resynthesizes the reply that actually failed, even though a different reply played after it (TASK_2026_2553_03d0 round 5 #2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      const synthA = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      h.rpc.call.mockImplementationOnce(() => synthA.promise);
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Reply A.', tokenA);
      await flush();
      expect(h.audio.play).not.toHaveBeenCalled();

      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Reply B.', tokenB);
      await flush();
      await flush();
      // B's synthesis is ready, but it must wait behind A's submission order.
      expect(h.audio.play).not.toHaveBeenCalled();

      // A's synthesis now fails (empty audio): A is dropped, and B — already
      // synthesized and waiting behind it — plays immediately.
      synthA.resolve({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe('Reply B.');

      h.loop.retrySpeech();
      await flush();
      await flush();
      // The retry queues behind B — it must never cut speech already
      // playing, even speech from an unrelated backend reply.
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe('Reply B.');

      h.audio.ended.shift()?.();
      await flush();
      await flush();
      // Retry speaks A, the reply that actually failed — not B, whose
      // later boundary would have overwritten a shared "last reply" pointer.
      expect(h.audio.play).toHaveBeenCalledTimes(2);
      expect(h.store.caption()?.text).toBe('Reply A.');
    });

    it('a later successful reply does not change what a still-showing Retry acts on (TASK_2026_2553_03d0 round 5 #2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakBackendReply(h, 'Reply A.');
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).not.toHaveBeenCalled();

      await speakBackendReply(h, 'Reply C.');
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe('Reply C.');

      h.loop.retrySpeech();
      await flush();
      await flush();
      // Still queued behind C: the retry must never cut a reply already
      // playing.
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe('Reply C.');

      h.audio.ended.shift()?.();
      await flush();
      await flush();
      // Retry still targets A, not C: C's own successful boundary must
      // never silently change what a still-showing Retry error acts on.
      expect(h.audio.play).toHaveBeenCalledTimes(2);
      expect(h.store.caption()?.text).toBe('Reply A.');
    });

    it('a second failed retry still resynthesizes the original reply (TASK_2026_2553_03d0 round 5 #2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakBackendReply(h, 'Reply A.');
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).not.toHaveBeenCalled();

      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).not.toHaveBeenCalled();

      h.loop.retrySpeech();
      await flush();
      await flush();

      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe('Reply A.');
    });

    it('a 7th-or-later backend reply does not evict an earlier one still awaiting synthesis (TASK_2026_2553_03d0 round 5b #1)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      const synthA = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      h.rpc.call.mockImplementationOnce((method: string) =>
        method === 'voice:synthesize'
          ? synthA.promise
          : Promise.resolve({ success: false }),
      );
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Reply A.', tokenA);
      await flush();
      expect(h.audio.play).not.toHaveBeenCalled();

      // 6 more backend replies pile up behind A, each remembered under its
      // own attempt id; none can play while A still blocks the head of the
      // FIFO. Without the fix, the 7th one evicts A's entry (the old
      // fixed-size cap tracked insertion order, not whether a reply was
      // still awaiting its own outcome).
      for (const letter of ['B', 'C', 'D', 'E', 'F', 'G']) {
        await speakBackendReply(h, `Reply ${letter}.`);
      }
      expect(h.audio.play).not.toHaveBeenCalled();

      synthA.resolve({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();
      expect(h.store.voiceError()?.kind).toBe('tts');
      // A's own pin survived despite 6 later replies piling up behind it
      // while its synthesis was still in flight — the old fixed-size cap
      // would have evicted it (oldest-by-insertion), leaving this null.
      expect(retryTargetOf(h)).toEqual({ text: 'Reply A.', epoch: 0 });

      const synthesizeCallsBefore = h.rpc.call.mock.calls.filter(
        ([method]) => method === 'voice:synthesize',
      ).length;
      h.loop.retrySpeech();
      await flush();
      await flush();
      const synthesizeCalls = h.rpc.call.mock.calls.filter(
        ([method]) => method === 'voice:synthesize',
      );
      expect(synthesizeCalls.length).toBe(synthesizeCallsBefore + 1);
      // The retry resynthesizes A's own text, not a fallback or any of the
      // 6 unrelated replies that piled up behind it.
      expect(synthesizeCalls.at(-1)?.[1]).toEqual({
        text: 'Reply A.',
        expectedProviderId: 'local',
      });
    });

    it('a muted Retry click does not consume the pin, so unmuting still resynthesizes the reply that failed (TASK_2026_2553_03d0 round 5b #2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakBackendReply(h, 'Reply A.');
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).not.toHaveBeenCalled();

      await speakBackendReply(h, 'Reply B.');
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe('Reply B.');
      h.audio.ended.shift()?.();
      await flush();
      await flush();
      expect(h.loop['playback'].hasPending).toBe(false);

      h.loop.toggleOutputMute();
      const errorBeforeMutedRetry = h.store.voiceError();
      h.loop.retrySpeech();
      await flush();
      await flush();
      // Muted: enqueueSpoken itself could not have spoken anything, so the
      // pin and error must be left exactly as they were, not consumed.
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.voiceError()).toBe(errorBeforeMutedRetry);

      h.loop.toggleOutputMute();
      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(2);
      expect(h.store.caption()?.text).toBe('Reply A.');
    });

    it('a reply with no spoken content is retriable via its actual fallback text, not a silent no-op (TASK_2026_2553_03d0 round 5b #3)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const token = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('', token);
      await flush();
      await flush();

      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).not.toHaveBeenCalled();

      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe(
        'The turn finished without a spoken reply.',
      );
    });

    it("a failed turn's own status message is independently retriable, not misattributed to an earlier unrelated pin (TASK_2026_2553_03d0 round 5b #3)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      // An unrelated earlier failure pins Retry to "Reply A."
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakBackendReply(h, 'Reply A.');
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).not.toHaveBeenCalled();

      // A second, different backend turn fails outright, and its own status
      // message — which the sentence chunker splits into two sentences —
      // also fails to synthesize, on both sentences.
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.abandonTurn(tokenB, 'failed');
      await flush();
      await flush();

      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).not.toHaveBeenCalled();

      h.loop.retrySpeech();
      await flush();
      await flush();
      // Speaks this turn's own status message — not the stale, unrelated
      // "Reply A." pin still sitting from the earlier failure.
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      // The chunker splits the two-sentence status message; this is its
      // first sentence, not the stale "Reply A." pin.
      expect(h.store.caption()?.text).toBe('The turn could not finish.');
    });

    it('a pin or cached text from a session does not leak into a later one after exit() (TASK_2026_2553_03d0 round 5b #4)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakBackendReply(h, 'Reply A.');
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(retryTargetOf(h)).not.toBeNull();

      await h.loop.exit();
      expect(retryTargetOf(h)).toBeNull();
      expect(h.loop['replies'].size).toBe(0);
    });

    it('a second, later sentence of the same reply can still re-pin Retry after an unrelated reply failed in between (TASK_2026_2553_03d0 round 5c #1)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      const synthA1 = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      const synthA2 = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      const synthB = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      h.rpc.call.mockImplementationOnce((method: string) =>
        method === 'voice:synthesize'
          ? synthA1.promise
          : Promise.resolve({ success: false }),
      );
      h.rpc.call.mockImplementationOnce((method: string) =>
        method === 'voice:synthesize'
          ? synthA2.promise
          : Promise.resolve({ success: false }),
      );
      // A's two sentences both start synthesizing at once (MAX_IN_FLIGHT is
      // 2), so neither resolves yet; B has to wait for a slot.
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Reply A first. Reply A second.', tokenA);
      await flush();
      expect(h.audio.play).not.toHaveBeenCalled();

      h.rpc.call.mockImplementationOnce((method: string) =>
        method === 'voice:synthesize'
          ? synthB.promise
          : Promise.resolve({ success: false }),
      );
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Reply B.', tokenB);
      await flush();

      // A's first sentence fails: the pin now points at A's full text.
      synthA1.resolve({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();
      expect(retryTargetOf(h)).toEqual({
        text: 'Reply A first. Reply A second.',
        epoch: 0,
      });

      // A1's failure freed a slot, so B's synthesis has now started. B fails
      // too: the pin correctly moves to B (the most recent failure owns
      // Retry) — this part is expected, not the regression under test.
      synthB.resolve({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();
      expect(retryTargetOf(h)).toEqual({ text: 'Reply B.', epoch: 0 });

      // A's second sentence fails last. This is the regression: the old
      // code deleted A's pendingReplyText entry the moment A1 failed, so
      // A2's own later failure could no longer find it, leaving the pin on
      // B's unrelated text. The fix leaves A's entry in the map until
      // nothing of A's attempt is left in the queue, so A2's failure can
      // still find and re-pin it.
      synthA2.resolve({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();
      expect(retryTargetOf(h)).toEqual({
        text: 'Reply A first. Reply A second.',
        epoch: 0,
      });

      const synthesizeCallsBefore = h.rpc.call.mock.calls.filter(
        ([method]) => method === 'voice:synthesize',
      ).length;
      h.loop.retrySpeech();
      await flush();
      await flush();
      const synthesizeCalls = h.rpc.call.mock.calls.filter(
        ([method]) => method === 'voice:synthesize',
      );
      // The retry re-chunks A's full saved text into its two sentences
      // again (synthesize receives per-sentence text, not the whole reply).
      expect(synthesizeCalls.length).toBe(synthesizeCallsBefore + 2);
      expect(synthesizeCalls.slice(-2).map(([, params]) => params)).toEqual([
        { text: 'Reply A first.', expectedProviderId: 'local' },
        { text: 'Reply A second.', expectedProviderId: 'local' },
      ]);
    });

    it('a muted or inactive turn never leaks a pendingReplyText entry (TASK_2026_2553_03d0 round 5c #2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.loop.toggleOutputMute();
      await speakBackendReply(h, 'Reply A.');
      await speakBackendReply(h, 'Reply B.');
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const tokenC = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.abandonTurn(tokenC, 'failed');
      await flush();
      await flush();

      // Muted: enqueueSpoken enqueues nothing for any of these, so none of
      // them should ever have created a pendingReplyText entry. Without the
      // fix, onTurnBoundary/abandonTurn saved the text unconditionally,
      // leaking an entry nothing would ever clean up (the queue never
      // reaches the terminal event that would otherwise settle it, because
      // it was never enqueued in the first place).
      expect(h.loop['replies'].size).toBe(0);

      h.loop.toggleOutputMute();
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakBackendReply(h, 'Reply D.');
      // Unmuted: this one really is enqueued and fails, so it is correctly
      // expected to have pinned Retry to it.
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(retryTargetOf(h)).toEqual({ text: 'Reply D.', epoch: 0 });
    });

    it("a second Retry click before the first click's own retry resolves does nothing, even with another failed reply waiting (TASK_2026_2553_03d0 round 6 finding 1)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      const synthA = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      const synthB = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      h.rpc.call.mockImplementationOnce((method: string) =>
        method === 'voice:synthesize'
          ? synthA.promise
          : Promise.resolve({ success: false }),
      );
      await speakBackendReply(h, 'Reply A.');
      h.rpc.call.mockImplementationOnce((method: string) =>
        method === 'voice:synthesize'
          ? synthB.promise
          : Promise.resolve({ success: false }),
      );
      await speakBackendReply(h, 'Reply B.');

      // B fails first, so Retry pins to B.
      synthB.resolve({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();
      expect(retryTargetOf(h)).toEqual({ text: 'Reply B.', epoch: 0 });

      // A fails last, so the most recent failure moves the pin to A. B's own
      // record stays in the map as 'failed' — it has not been retried yet.
      synthA.resolve({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();
      expect(retryTargetOf(h)).toEqual({ text: 'Reply A.', epoch: 0 });

      const retry = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      h.rpc.call.mockImplementationOnce(() => retry.promise);
      h.loop.retrySpeech();
      await flush();

      // Clicked again while A's own retry is still in flight. B's record is
      // still sitting in the map as 'failed', so a selection rule that only
      // skips the 'retrying' record (instead of disabling the action
      // outright) would fall through to B and speak the wrong reply.
      const synthesizeCallsBefore = h.rpc.call.mock.calls.filter(
        ([method]) => method === 'voice:synthesize',
      ).length;
      h.loop.retrySpeech();
      await flush();
      expect(
        h.rpc.call.mock.calls.filter(
          ([method]) => method === 'voice:synthesize',
        ).length,
      ).toBe(synthesizeCallsBefore);

      retry.resolve({
        success: true,
        data: { ok: true, audioBase64: 'AA==', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();

      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe('Reply A.');
    });

    it('a reply whose sentences never actually enqueue never creates a retryable record (TASK_2026_2553_03d0 round 6 finding 2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      // Stands in for a reply whose text sanitizes down to zero sentences
      // (e.g. a markdown line the chunker's own structure handling drops
      // entirely): the trigger is a chunker/markdown interaction, not a
      // loop concern, so this exercises the loop's own contract directly —
      // a record may only ever exist for an attempt that actually enqueued
      // something.
      h.loop['enqueueSpoken'] = jest.fn().mockReturnValue(0);
      await speakBackendReply(h, 'Reply A.');
      expect(h.loop['replies'].size).toBe(0);
    });

    it('a failed prompt never offers a Retry action for an unrelated reply (TASK_2026_2553_03d0 round 6 finding 4)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      // An unrelated earlier reply failure is still showing its own Retry.
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakBackendReply(h, 'Reply A.');
      expect(h.store.toast()?.action).toBe('retry-speech');

      // A pending-prompt status message now also fails to synthesize.
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      h.loop.onPendingPrompt('Approve the plan?');
      await flush();
      await flush();

      // The toast still reports this failure, but there is no reply record
      // behind it for Retry to act on, so it must not borrow the unrelated
      // earlier reply's action.
      expect(h.store.toast()?.message).toContain('Speech synthesis failed');
      expect(h.store.toast()?.action).toBeUndefined();
    });

    it("raises both the retry's and the reply's thresholds before pumping once, so a ready backend reply cannot slip in a stale play (TASK_2026_2553_03d0 round 6 finding 5)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakReply(h, 'The build failed.');
      expect(h.store.voiceError()?.kind).toBe('tts');

      // Retry A under its own 'reply:retry' key; it starts playing.
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: 'AA==', mimeType: 'audio/mpeg' },
      });
      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalledTimes(1);

      // B, a backend reply, finishes synthesizing and waits right behind
      // the active retry under the shared 'reply' key.
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: 'AA==', mimeType: 'audio/mpeg' },
      });
      await speakBackendReply(h, 'Reply B.');
      expect(h.audio.play).toHaveBeenCalledTimes(1);

      const invalidateMany = jest.spyOn(h.loop['playback'], 'invalidateMany');
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      await flush();

      // Both groups are invalidated in the same batched call: B never gets
      // a chance to play() even once before being discarded as stale.
      expect(invalidateMany).toHaveBeenCalledTimes(1);
      // 'reply', 'reply:retry' and the key of an opening block.
      expect(invalidateMany.mock.calls[0][0]).toHaveLength(3);
      expect(h.audio.play).toHaveBeenCalledTimes(1);
    });

    it('a stale failure for an already-replaced reply does not resurrect its Retry action (TASK_2026_2553_03d0 round 7 finding 1)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      const synthA2 = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      h.rpc.call.mockImplementationOnce((method: string) =>
        method === 'voice:synthesize'
          ? synthA2.promise
          : Promise.resolve({ success: false }),
      );
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Reply A first. Reply A second.', tokenA);
      await flush();
      await flush();
      expect(h.store.toast()?.action).toBe('retry-speech');

      // Retry accepted: A's old record is re-keyed under a new attempt, and
      // its original second sentence — still synthesizing under the old
      // attempt id — is left behind in the queue, not cancelled.
      const synthRetry = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      h.rpc.call.mockImplementationOnce(() => synthRetry.promise);
      h.loop.retrySpeech();
      await flush();
      expect(h.store.toast()?.action).toBeUndefined();

      // The original A2 now fails too, long after its own record was
      // replaced. With no record left for its attempt, this is stale
      // information nothing in the UI still refers to: it must not report
      // anything, in particular it must not re-offer a Retry action that
      // would now silently act on a different reply than the one this
      // failure is actually about.
      synthA2.resolve({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();
      expect(h.store.toast()?.action).toBeUndefined();
      expect(h.store.voiceError()).toBeNull();
    });

    it('a failed reply that is fully superseded by a newer one is swept, keeping the map bounded over a long backend-only session (TASK_2026_2553_03d0 round 7 finding 3)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      for (let i = 0; i < 5; i++) {
        h.rpc.call.mockResolvedValueOnce({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        });
        await speakBackendReply(h, `Reply ${i}.`);
      }
      expect(h.store.voiceError()?.kind).toBe('tts');

      // Every one of the five replies failed and was never retried, and no
      // user send ever happened to sweep them by epoch. Only the most
      // recent failure can ever be reached by Retry; the other four are both
      // fully drained and permanently unreachable, so they must not sit in
      // the map forever.
      expect(h.loop['replies'].size).toBe(1);
      expect(retryTargetOf(h)).toEqual({ text: 'Reply 4.', epoch: 0 });
    });

    it('retrySpeech consumes its own toast action on dispatch, not leaving it clickable while the retry plays (TASK_2026_2553_03d0 round 7 finding 2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakReply(h, 'The build failed.');
      expect(h.store.toast()?.action).toBe('retry-speech');

      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: 'AA==', mimeType: 'audio/mpeg' },
      });
      h.loop.retrySpeech();
      expect(h.store.toast()?.action).toBeUndefined();
    });

    it('reports empty synthesis and advances to the next sentence', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakReply(h, 'First sentence fails. Second sentence plays.');
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.store.caption()?.text).toBe('Second sentence plays.');
    });

    it('holds a reply while the user narrates, then drops it once a newer message sends (gap b)', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      await speakReply(h, 'The build passed.');
      expect(h.audio.play).not.toHaveBeenCalled();
      expect(h.store.voiceOutputState()).toBe('held');
      // armTypedTurn's own epoch bump (R2/gap b) invalidates any reply still
      // waiting to play once a newer message is confirmed sent, even one the
      // user narrated over without having heard it yet. The service calls it
      // mid-dispatch, before the mic settles back to idle and the capture
      // hold releases — hooked here on submitDraft so the held reply is
      // already stale by the time that release would otherwise replay it.
      h.submitDraft.mockImplementationOnce(async () => {
        h.loop.armTypedTurn(undefined, { origin: 'user' });
        return 'sent';
      });
      h.loop.editDraft('Thanks');
      await h.loop.finishDraft();
      await flush();
      expect(h.audio.play).not.toHaveBeenCalled();
      expect(h.store.voiceOutputState()).toBe('silent');
    });

    it('reports speaking only once audio plays, not while synthesizing (CCV-05)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      const token = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('All checks passed.', token);
      expect(h.audio.play).not.toHaveBeenCalled();
      expect(h.store.voiceOutputState()).toBe('silent');
      await flush();
      await flush();
      expect(h.audio.play).toHaveBeenCalled();
      expect(h.store.voiceOutputState()).toBe('speaking');
    });

    it('keeps Stop work able to act while a reply is queued but not yet audible (gap c)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      const token = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('All checks passed.', token);
      // Still synthesizing: voiceOutputState is 'silent' here (CCV-05), but
      // something is queued and Stop must still be able to cancel it.
      expect(h.store.voiceOutputState()).toBe('silent');
      expect(h.loop.hasPendingSpeechWork).toBe(true);
      await flush();
      await flush();
      expect(h.store.voiceOutputState()).toBe('speaking');
      expect(h.loop.hasPendingSpeechWork).toBe(true);
      h.loop.silenceSpeech();
      expect(h.loop.hasPendingSpeechWork).toBe(false);
    });

    it('releases the hold when a draft is cancelled', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      await speakReply(h, 'Tests are green.');
      expect(h.store.voiceOutputState()).toBe('held');
      h.loop.cancelDraft();
      await flush();
      expect(h.audio.play).toHaveBeenCalled();
    });

    it('keeps a user pause after the capture hold ends', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      await speakReply(h, 'Deploy is ready.');
      h.loop.toggleOutputPause();
      h.loop.cancelDraft();
      await flush();
      expect(h.audio.play).not.toHaveBeenCalled();
      expect(h.store.voiceOutputState()).toBe('paused');
      h.loop.toggleOutputPause();
      await flush();
      expect(h.audio.play).toHaveBeenCalled();
    });

    it('skips the current speech without clearing the draft or aborting work', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      h.loop.editDraft('Still here');
      const skip = jest.spyOn(h.loop['playback'], 'skipCurrent');
      h.loop.interruptSpeech();
      expect(skip).toHaveBeenCalledTimes(1);
      expect(h.store.draft().text).toBe('Still here');
      expect(h.store.micState()).toBe('narrating');
    });

    it('mutes Ptah output only, keeping the mic, lock and draft', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      h.loop.editDraft('Keep this draft');
      h.loop.toggleOutputMute();
      expect(h.store.voiceOutputState()).toBe('muted');
      expect(h.store.micState()).toBe('narrating');
      expect(h.coordinator.stopVoiceLocally).not.toHaveBeenCalled();
      expect(PcmCapture.prototype.stop).not.toHaveBeenCalled();
      expect(h.store.draft().text).toBe('Keep this draft');
      await speakReply(h, 'Muted reply.');
      expect(
        h.rpc.call.mock.calls.filter(([m]) => m === 'voice:synthesize'),
      ).toHaveLength(0);
      h.loop.toggleOutputMute();
      expect(h.store.voiceOutputState()).toBe('silent');
    });
  });

  it('keeps voice active across device release until exit', async () => {
    const h = createHarness('hands-free');
    await h.loop.start();
    expect(h.store.voiceActive()).toBe(true);
    await h.loop.pauseListening();
    expect(h.store.voiceActive()).toBe(true);
    await h.loop.exit();
    expect(h.store.voiceActive()).toBe(false);
  });

  describe('CodeRabbit review fixes', () => {
    const waiting = <T>(work: Promise<T>) =>
      Promise.race([
        work,
        new Promise<'waiting'>((resolve) =>
          setTimeout(() => resolve('waiting'), 20),
        ),
      ]);

    it('cancels a pending push-to-talk start on an early release (4813752552)', async () => {
      const h = createHarness('ptt');
      const ready = deferred<boolean>();
      h.loop['providersReady'] = () => ready.promise;
      const started = h.loop.startPtt();
      await h.loop.releasePtt();
      ready.resolve(true);
      expect(await started).toBe(false);
      expect(h.store.micState()).toBe('idle');
      expect(h.loop['capture']).toBeNull();
      expect(h.loop['pttPressedAt']).toBeNull();
    });

    it('drops queued turns with the awaited one on Stop (4813752607)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.armTypedTurn(1, { origin: 'user' });
      h.loop.armTypedTurn(2, { origin: 'user' });
      h.loop.abandonAllTurns();
      expect(h.onVoiceSend).toHaveBeenCalledTimes(1);
      expect(h.loop['awaitingTurnToken']).toBeNull();
      h.loop.armTypedTurn(3, { origin: 'user' });
      expect(h.onVoiceSend).toHaveBeenCalledTimes(2);
      expect(h.onVoiceSend.mock.calls[1][1]).toBe(3);
    });

    it('keeps capturing hands-free speech while a send is admitted (4813752609)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      await h.transcribe('a', 'Run the tests');
      expect(h.store.micState()).toBe('sending');
      h.frame('start');
      endUtteranceClip = clip('b');
      h.frame('end');
      expect(h.store.draft().text).toBe('Run the tests');
      send.resolve('sent');
      await flush();
      await h.transcribe('b', 'then lint the lib');
      await flush();
      expect(h.submitDraft.mock.calls.map(([text]) => text)).toEqual([
        'Run the tests',
        'then lint the lib',
      ]);
    });

    it('does not wait for a cancelled draft transcription when sending (4813752612)', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('old'));
      await flush();
      h.loop.cancelDraft();
      h.loop.editDraft('Typed request');
      expect(await waiting(h.loop.finishDraft())).toBe('sent');
      expect(h.submitDraft).toHaveBeenCalledWith('Typed request', 'text');
      await h.transcribe('old', 'late');
      expect(h.store.draft().text).toBe('');
    });

    it('Done waits for a clip VAD already ended before releasing the mic (4813752618)', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      h.frame('start');
      h.frame('end');
      const finished = h.loop.finishDraft();
      await flush();
      expect(h.loop['capture']).not.toBeNull();
      h.loop['onCaptureClip'](clip('a'), h.loop['captureEpoch']);
      await h.transcribe('a', 'Final words');
      expect(await finished).toBe('sent');
      expect(h.submitDraft).toHaveBeenCalledWith('Final words', 'voice');
    });

    it('never auto-sends a hands-free follow-up around a failed clip (4813752624)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      await h.transcribe('a', null);
      await flush();
      expect(h.store.draft().failedClip).toBe(true);
      expect(h.store.micState()).toBe('hands-free-listening');
      h.frame('start');
      endUtteranceClip = clip('b');
      h.frame('end');
      await h.transcribe('b', 'Second part');
      await flush();
      expect(h.submitDraft).not.toHaveBeenCalled();
      expect(h.store.draft().failedClip).toBe(true);
      expect(h.store.draft().text).toBe('Second part');
    });

    it('stops on a newly failed clip even when one already failed (4813752624)', async () => {
      const h = createHarness();
      await h.loop.start();
      void h.loop['onClip'](clip('kept'));
      void h.loop['onClip'](clip('a'));
      await h.transcribe('kept', 'Keep this');
      await h.transcribe('a', null);
      void h.loop['onClip'](clip('b'));
      const finished = h.loop.finishDraft();
      await h.transcribe('b', null);
      expect(await finished).toBeNull();
      expect(h.submitDraft).not.toHaveBeenCalled();
      expect(
        h.store
          .draft()
          .segments.filter((s) => s.kind === 'clip' && s.state === 'failed'),
      ).toHaveLength(2);
    });

    it('a stale send does not reset the next session mic state (4813752632)', async () => {
      const h = createHarness('tap');
      h.loop.editDraft('From session A');
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      const finished = h.loop.finishDraft();
      await flush();
      expect(h.store.micState()).toBe('sending');
      await h.loop.exit();
      expect(await h.loop.start()).toBe(true);
      expect(h.store.micState()).toBe('narrating');
      send.resolve('sent');
      await finished;
      await flush();
      expect(h.store.micState()).toBe('narrating');
      expect(h.loop['capture']).not.toBeNull();
    });
  });

  describe('exit that keeps the draft (handover)', () => {
    it('keeps the text, fills a clip that settles later and sends nothing', async () => {
      const h = createHarness();
      await h.loop.start();
      h.loop.editDraft('First');
      void h.loop['onClip'](clip('late'));
      const finished = h.loop.finishDraft();
      await flush();
      await h.loop.exit({ keepDraft: true });
      expect(h.store.draft().text).toBe('First');
      expect(h.store.micState()).toBe('idle');
      await h.transcribe('late', 'second. Done');
      expect(await finished).toBeNull();
      expect(h.store.draft().text).toContain('First second');
      expect(h.store.caption()).toBeNull();
      expect(h.submitDraft).not.toHaveBeenCalled();
      expect(h.store.micState()).toBe('idle');
    });

    it('lets a send already handed over settle once and then clears the draft', async () => {
      const h = createHarness();
      const sending = deferred<SubmitDraftResult>();
      h.submitDraft.mockReturnValue(sending.promise);
      h.loop.editDraft('Ship it');
      const finished = h.loop.finishDraft();
      await flush();
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      await h.loop.exit({ keepDraft: true });
      expect(h.store.draft().text).toBe('Ship it');
      expect(h.store.micState()).toBe('sending');
      const again = h.loop.finishDraft();
      sending.resolve('sent');
      expect(await finished).toBe('sent');
      expect(await again).toBe('sent');
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.store.draft().text).toBe('');
      expect(h.store.micState()).toBe('idle');
    });

    it('adds a clip parked during a send to the kept draft and does not send it', async () => {
      const h = createHarness('hands-free');
      const sending = deferred<SubmitDraftResult>();
      h.submitDraft.mockReturnValue(sending.promise);
      await h.loop.start();
      h.loop.editDraft('First');
      const finished = h.loop.finishDraft();
      await flush();
      void h.loop['onClip'](clip('parked'));
      await h.loop.exit({ keepDraft: true });
      sending.resolve('sent');
      await finished;
      await flush();
      expect(h.store.draft().text).toBe('');
      expect(h.store.toast()?.message).toContain('recording was dropped');
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
    });

    it.each<[SubmitDraftResult, string]>([
      ['sent', ''],
      ['failed', 'First'],
    ])(
      'locks the draft and refuses a new start until the old send is %s',
      async (result, left) => {
        const h = createHarness('ptt');
        const sending = deferred<SubmitDraftResult>();
        h.submitDraft.mockReturnValueOnce(sending.promise);
        h.loop.editDraft('First');
        const finished = h.loop.finishDraft();
        await flush();
        await h.loop.exit({ keepDraft: true });
        expect(h.store.captureOpen()).toBe(false);
        h.loop.editDraft('Changed');
        expect(await h.loop.setMicMode('hands-free')).toBe(false);
        expect(await h.loop.startPtt()).toBe(false);
        expect(h.store.draft().text).toBe('First');
        sending.resolve(result);
        await finished;
        expect(h.store.micState()).toBe('idle');
        expect(h.store.draft().text).toBe(left);
        expect(h.submitDraft).toHaveBeenCalledTimes(1);

        expect(await h.loop.startPtt()).toBe(true);
        h.advance(1000);
        await h.loop.releasePtt();
        expect(h.store.captureOpen()).toBe(false);
      },
    );

    it('does not send in the next session for a hands-free check from before the handover', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      void h.loop['onClip'](clip('slow'));
      await flush();
      void h.loop['autoFinishCheck']();
      await h.loop.exit({ keepDraft: true });
      expect(await h.loop.start()).toBe(true);
      await h.transcribe('slow', 'Kept words');
      expect(h.store.draft().text).toBe('Kept words');
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it('does not send in the next session for an end phrase from before the handover', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      void h.loop['onClip'](clip('slow'));
      await flush();
      await h.loop.exit({ keepDraft: true });
      expect(await h.loop.start()).toBe(true);
      await h.transcribe('slow', 'Ship it. Done');
      expect(h.store.draft().text).toContain('Ship it');
      expect(h.submitDraft).not.toHaveBeenCalled();
    });

    it("still drops Ptah's own words from a clip that settles after the handover", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.onPendingPrompt('The build passed on every platform.');
      await flush();
      expect(h.audio.play).toHaveBeenCalled();
      h.frame('start');
      endUtteranceClip = clip('echo');
      h.frame('end');
      await flush();
      await h.loop.exit({ keepDraft: true });
      await h.transcribe('echo', 'The build passed on every platform.');
      expect(h.store.draft().text).toBe('');
      expect(h.store.draft().pendingClips).toBe(0);
    });

    it('drops the draft on an ordinary exit', async () => {
      const h = createHarness();
      h.loop.editDraft('Gone');
      await h.loop.exit();
      expect(h.store.draft().text).toBe('');
    });
  });

  describe('PtahReview fixes', () => {
    it('exit clears a stale send error and undo toast (CodeRabbit review: obsolete draft-recovery controls after End voice)', async () => {
      const h = createHarness('tap');
      h.loop.editDraft('Ship it');
      h.submitDraft.mockRejectedValueOnce(new Error('down'));
      expect(await h.loop.finishDraft()).toBe('failed');
      expect(h.store.sendError()).toBe('failed');
      await h.loop.exit();
      expect(h.store.sendError()).toBeNull();
    });

    it('exit clears a dangling undo toast but leaves an unrelated toast alone', async () => {
      const h = createHarness('tap');
      h.loop.editDraft('Discard me');
      h.loop.cancelDraft();
      expect(h.store.toast()?.action).toBe('undo');
      await h.loop.exit();
      expect(h.store.toast()).toBeNull();

      h.store.setToast({ message: 'Unrelated notice', tone: 'info' });
      await h.loop.exit();
      expect(h.store.toast()?.message).toBe('Unrelated notice');
    });

    it('sendSettled only resolves once submitDraft is actually called and settles, not from mic state alone (PtahCode review: End voice discards unsent text while finish waits for transcription)', async () => {
      const h = createHarness('tap');
      h.loop.editDraft('Ship it');
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      let settled = false;
      h.loop.sendSettled().then(() => (settled = true));
      await flush();
      expect(settled).toBe(true); // no send is in flight yet
      const finishing = h.loop.finishDraft();
      await flush();
      expect(h.store.micState()).toBe('sending');
      let settledNow = false;
      void h.loop.sendSettled().then(() => (settledNow = true));
      await flush();
      expect(settledNow).toBe(false); // submitDraft was called and has not settled
      send.resolve('sent');
      expect(await finishing).toBe('sent');
      await flush();
      expect(settledNow).toBe(true);
    });

    it('exit retires a pending finish so the next session can send (4813966810)', async () => {
      const h = createHarness('tap');
      h.loop.editDraft('From session A');
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      const stale = h.loop.finishDraft();
      await flush();
      expect(h.store.micState()).toBe('sending');
      await h.loop.exit();
      h.loop.editDraft('From session B');
      expect(await h.loop.finishDraft()).toBe('sent');
      expect(h.submitDraft.mock.calls.map(([text]) => text)).toEqual([
        'From session A',
        'From session B',
      ]);
      // A newer finish started after the stale one settles is not shadowed by it.
      const next = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => next.promise);
      h.loop.editDraft('Again in B');
      const current = h.loop.finishDraft();
      await flush();
      send.resolve('sent');
      await stale;
      await flush();
      expect(h.store.micState()).toBe('sending');
      expect(h.loop['completion']).toBe(current);
      next.resolve('sent');
      expect(await current).toBe('sent');
      expect(h.store.micState()).toBe('idle');
    });

    it('pauses hands-free during a send; parked clips land unsent (4813966830)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      h.loop.editDraft('Run the tests');
      const finished = h.loop.finishDraft();
      await flush();
      expect(h.store.micState()).toBe('sending');
      h.loop['onCaptureClip'](clip('b'), h.loop['captureEpoch']);
      await h.loop.pauseListening();
      expect(h.store.micState()).toBe('hands-free-paused');
      expect(h.coordinator.stopVoiceLocally).toHaveBeenCalledTimes(1);
      expect(h.loop['capture']).toBeNull();
      send.resolve('sent');
      expect(await finished).toBe('sent');
      await flush();
      expect(h.store.micState()).toBe('hands-free-paused');
      await h.transcribe('b', 'then lint the lib');
      await flush();
      expect(h.store.draft().text).toBe('then lint the lib');
      expect(h.submitDraft).toHaveBeenCalledTimes(1);
      expect(h.store.micState()).toBe('hands-free-paused');
    });

    it('releases the submit window when a mode change retires the draft mid-send (TASK_2026_2553_03d0 #1)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const send = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => send.promise);
      h.loop.editDraft('Run the tests');
      const finished = h.loop.finishDraft();
      await flush();
      expect(h.store.micState()).toBe('sending');
      h.loop['onCaptureClip'](clip('b'), h.loop['captureEpoch']);
      expect(h.loop['submitWindow'].isOpen).toBe(true);

      // Pausing moves the mic state out of 'sending', which unblocks setMicMode
      // while the send is still in flight.
      await h.loop.pauseListening();
      expect(await h.loop.setMicMode('tap')).toBe(true);

      let settled = false;
      void h.loop.sendSettled().then(() => (settled = true));

      send.resolve('sent');
      await finished;
      await flush();

      // Without releasing the window on the generation-change early return,
      // this never settles and every later transcribe() call hangs forever.
      expect(settled).toBe(true);
      expect(h.loop['submitWindow'].isOpen).toBe(false);
      // setMicMode carried the in-flight text into the new generation; the
      // parked clip's transcript lands there instead of hanging forever.
      await h.transcribe('b', 'then lint the lib');
      await flush();
      expect(h.store.draft().text).toBe('Run the tests then lint the lib');
    });

    it("does not close a later send's submit window from a retired send's own release (TASK_2026_2553_03d0 round 3 #1)", async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const sendA = deferred<SubmitDraftResult>();
      h.submitDraft.mockImplementationOnce(() => sendA.promise);
      h.loop.editDraft('Message A');
      const finishedA = h.loop.finishDraft();
      await flush();
      expect(h.store.micState()).toBe('sending');
      expect(h.loop['submitWindow'].isOpen).toBe(true);

      // Exit (tab close) retires A directly: it discards A's own window and
      // resets the draft, without waiting for A's dangling sendNow to settle.
      h.loop['draft'].reset();
      h.loop['submitWindow'].discard();

      // A new send, B, reopens the SAME SubmitWindow instance for its own,
      // newer generation and parks a clip while it is in flight.
      h.loop['submitWindowOwnerGeneration'] =
        h.loop['draft'].snapshot().generation;
      h.loop['submitWindow'].open();
      h.loop['onCaptureClip'](clip('b'), h.loop['captureEpoch']);
      expect(h.loop['submitWindow']['parked']).toHaveLength(1);

      // A's orphaned sendNow call finally resolves. Its own early return must
      // not close B's window: without the owner-generation guard, this would
      // resolve B's sendSettled() early and drain B's parked clip before B's
      // own send has actually finished.
      sendA.resolve('sent');
      await finishedA;
      await flush();

      expect(h.loop['submitWindow'].isOpen).toBe(true);
      expect(h.loop['submitWindow']['parked']).toHaveLength(1);
    });

    it('invalidates an in-flight retry once a newer message is confirmed (TASK_2026_2553_03d0 round 3 #2)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      await speakReply(h, 'The build failed.');
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(h.audio.play).not.toHaveBeenCalled();

      // Retry while still eligible (nothing has superseded it yet): it now
      // lives under its own 'reply:retry' key, with its own synthesis delayed.
      const retrySynth = deferred<{
        success: true;
        data: { ok: true; audioBase64: string; mimeType: string };
      }>();
      h.rpc.call.mockImplementationOnce(() => retrySynth.promise);
      h.loop.retrySpeech();
      await flush();

      // A newer message is confirmed before the retry's synthesis resolves.
      // The shared 'reply' epoch bump alone does not reach 'reply:retry'.
      h.loop.armTypedTurn(undefined, { origin: 'user' });

      retrySynth.resolve({
        success: true,
        data: { ok: true, audioBase64: 'AA==', mimeType: 'audio/mpeg' },
      });
      await flush();
      await flush();

      expect(h.audio.play).not.toHaveBeenCalled();
    });

    it('stop work silences every queued group and cuts the agent line (4813966834)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'First reply.');
      h.loop.onPendingPrompt('Approve the plan?');
      await speakReply(h, 'Second reply.');
      await flush();
      expect(h.loop['playback'].hasPending).toBe(true);
      h.loop.toggleOutputPause();
      h.store.setCaption('agent', 'First reply.');
      h.loop.silenceSpeech();
      expect(h.loop['playback'].hasPending).toBe(false);
      expect(h.store.voiceOutputState()).toBe('silent');
      expect(h.store.caption()).toBeNull();
    });

    it('Undo never overwrites words typed after the cancel (4813966840)', () => {
      const h = createHarness('tap');
      h.loop.editDraft('Old words');
      h.loop.cancelDraft();
      expect(h.store.toast()?.action).toBe('undo');
      h.loop.editDraft('New words');
      const { generation } = h.loop['draft'].snapshot();
      h.loop.undoCancel();
      expect(h.store.draft().text).toBe('New words');
      expect(h.loop['draft'].snapshot().generation).toBe(generation);
      // The offer survives for when the new draft is cleared (NR-01).
      h.loop.editDraft('');
      h.loop.undoCancel();
      expect(h.store.draft().text).toBe('Old words');
    });

    it('Undo never drops a clip narrated after the cancel (4813966840)', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      h.loop.editDraft('Old words');
      h.loop.cancelDraft();
      await h.loop.start();
      void h.loop['onClip'](clip('n'));
      h.loop.undoCancel();
      await h.transcribe('n', 'Fresh words');
      expect(h.store.draft().text).toBe('Fresh words');
    });

    it('clears the send error on edit and on a new capture (4813966846)', async () => {
      const h = createHarness('tap');
      h.loop.editDraft('Ship it');
      h.submitDraft.mockRejectedValueOnce(new Error('down'));
      expect(await h.loop.finishDraft()).toBe('failed');
      expect(h.store.sendError()).toBe('failed');
      h.loop.editDraft('Ship it now');
      expect(h.store.sendError()).toBeNull();
      h.store.setSendError('question');
      expect(await h.loop.start()).toBe(true);
      expect(h.store.sendError()).toBeNull();
    });

    it('Retry microphone in PTT clears the error without opening a held mic (4813966819)', async () => {
      const h = createHarness('ptt');
      h.store.setVoiceError({
        kind: 'mic-unavailable',
        message: 'Microphone is unavailable.',
      });
      h.store.setMicState('error');
      expect(await h.loop.start()).toBe(false);
      expect(PcmCapture.prototype.start).not.toHaveBeenCalled();
      expect(h.store.voiceError()).toBeNull();
      expect(h.store.micState()).toBe('idle');
      expect(await h.loop.startPtt()).toBe(true);
      expect(h.store.micState()).toBe('ptt-held');
    });
  });

  describe('failures of B7', () => {
    it('keeps the draft and offers a retry when the device is lost', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      h.loop.editDraft('Half a thought');
      const capture = h.loop['capture'];
      if (!capture) throw new Error('no capture');
      await h.loop['onCaptureLost'](capture);
      expect(h.store.micState()).toBe('error');
      expect(h.store.voiceError()?.kind).toBe('mic-unavailable');
      expect(h.store.captureOpen()).toBe(false);
      expect(h.store.draft().text).toBe('Half a thought');
      expect(await h.loop.start()).toBe(true);
      expect(h.store.voiceError()).toBeNull();
      // A late event of the old device does not close the new one.
      await h.loop['onCaptureLost'](capture);
      expect(h.store.captureOpen()).toBe(true);
    });
  });

  describe('turns and exit', () => {
    it('queues a second armed turn behind the first boundary', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.armTypedTurn(1, { origin: 'user' });
      h.loop.armTypedTurn(2, { origin: 'user' });
      expect(h.onVoiceSend).toHaveBeenCalledTimes(1);
      h.loop.onTurnBoundary('First.', h.onVoiceSend.mock.calls[0][0]);
      expect(h.onVoiceSend).toHaveBeenCalledTimes(2);
      expect(h.onVoiceSend.mock.calls[1][1]).toBe(2);
    });

    it('clears a stale chat error on the next successful turn', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.armTypedTurn(1, { origin: 'user' });
      h.loop.abandonTurn(h.onVoiceSend.mock.calls[0][0], 'failed');
      expect(h.store.voiceError()?.kind).toBe('chat');
      h.loop.armTypedTurn(2, { origin: 'user' });
      h.loop.onTurnBoundary('Done.', h.onVoiceSend.mock.calls[1][0]);
      expect(h.store.voiceError()).toBeNull();
    });

    it('leaves an unrelated voice error in place on a successful turn', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.store.setVoiceError({
        kind: 'mic-unavailable',
        message: 'Microphone is unavailable.',
      });
      h.loop.armTypedTurn(1, { origin: 'user' });
      h.loop.onTurnBoundary('Done.', h.onVoiceSend.mock.calls[0][0]);
      expect(h.store.voiceError()?.kind).toBe('mic-unavailable');
    });

    it('records cold-worker then warm latency from the capture end', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      h.submitDraft.mockImplementationOnce(async () => {
        h.loop.armTypedTurn(undefined, { origin: 'user' });
        return 'sent';
      });
      await h.transcribe('a', 'Status');
      await flush();
      h.advance(400);
      h.loop.onTurnBoundary('All good.', h.onVoiceSend.mock.calls[0][0]);
      await flush();
      await flush();
      expect(h.loop.getLatencyMarks()).toEqual([
        { kind: 'cold-worker', ms: 400 },
      ]);
    });

    it('exit clears the draft, output, turns and output mute', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      h.loop.editDraft('Bye');
      h.loop.toggleOutputMute();
      await h.loop.exit();
      expect(h.store.draft().text).toBe('');
      expect(h.store.micState()).toBe('idle');
      expect(h.store.voiceOutputState()).toBe('silent');
      expect(h.store.muted()).toBe(false);
      expect(h.coordinator.stopVoiceLocally).toHaveBeenCalledTimes(1);
      expect(await h.loop.start()).toBe(true);
    });
  });

  describe('opening block before the work (answer first)', () => {
    const synthesizedTexts = (h: Harness): string[] =>
      h.rpc.call.mock.calls
        .filter(([method]) => method === 'voice:synthesize')
        .map(([, params]) => (params as { text: string }).text);

    const armUserTurn = (h: Harness): number => {
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      return h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
    };

    it('speaks the opening while the turn is still awaited, then only the closing block', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);

      expect(h.loop.speakOpening('I will check the build.', token)).toBe(
        'spoken',
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['I will check the build.']);
      // The turn is not finished: the token is still awaited and no next turn began.
      expect(h.loop['awaitingTurnToken']).toBe(token);
      expect(h.loop['awaitingBoundary']).toBe(true);

      h.loop.onTurnBoundary(
        '<!-- spoken: I will check the build. -->\nWork.\n<!-- spoken: The build passed. -->',
        token,
        true,
        { blocks: ['The build passed.'], heardAny: true },
      );
      await flush();
      await flush();
      expect(h.loop['awaitingTurnToken']).toBeNull();
      expect(synthesizedTexts(h)).toEqual([
        'I will check the build.',
        'The build passed.',
      ]);
    });

    it('speaks nothing more when the opening was the only block', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakOpening('I will look.', token);
      await flush();
      h.loop.onTurnBoundary(
        '<!-- spoken: I will look. --> Text.',
        token,
        true,
        { blocks: [], heardAny: true },
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['I will look.']);
    });

    it('speaks the closing block alone when the final text lacks the opening block', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakOpening('I will look.', token);
      await flush();
      h.loop.onTurnBoundary('<!-- spoken: All done. -->', token, true, {
        blocks: ['All done.'],
        heardAny: true,
      });
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['I will look.', 'All done.']);
    });

    it('speaks only the last block when nothing was heard early', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.onTurnBoundary(
        '<!-- spoken: Opening. -->\nx\n<!-- spoken: Result. -->',
        token,
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Result.']);
    });

    it('never lets a quoted marker after the result replace it when nothing was heard early', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.onTurnBoundary(
        [
          '<!-- spoken: Opening. -->',
          'x',
          '<!-- spoken: Result. -->',
          'Write `<!-- spoken: Inline. -->` or quote it:',
          '> <!-- spoken: Quoted. -->',
          'The format is <!-- spoken: Prose. --> here.',
        ].join('\n'),
        token,
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Result.']);
    });

    it('keeps the present behaviour for one block and for no block', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, '<!-- spoken: Only one. --> Text.');
      await speakReply(h, 'Plain prose reply.');
      expect(synthesizedTexts(h)).toEqual(['Only one.', 'Plain prose reply.']);
    });

    it('reads what an unclosed block held when the reply has nothing else', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, '<!-- spoken: I will start and');
      // No prose and no other block: the block is the whole answer. Saying
      // that the turn had no spoken reply would be wrong.
      expect(synthesizedTexts(h)).toEqual(['I will start and']);
    });

    it('drops the opening of a turn that is not the awaited one', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      expect(h.loop.speakOpening('Stale.', token + 1)).toBe('dropped');
      h.loop.onTurnBoundary('Done.', token);
      expect(h.loop.speakOpening('Late.', token)).toBe('dropped');
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Done.']);
    });

    it('drops the opening once a newer user send superseded the turn', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      const first = armUserTurn(h);
      armUserTurn(h);
      expect(h.loop.speakOpening('Old plan.', first)).toBe('dropped');
      await flush();
      expect(synthesizedTexts(h)).toEqual([]);
    });

    it('silences a playing opening on a new user send and on Stop', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      const first = armUserTurn(h);
      h.loop.speakOpening('One.', first);
      await flush();
      await flush();
      expect(h.loop['playback'].hasPending).toBe(true);
      armUserTurn(h);
      expect(h.loop['playback'].hasPending).toBe(false);

      const second = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Free.', second);
      const third = armUserTurn(h);
      h.loop.speakOpening('Two.', third);
      await flush();
      h.loop.silenceSpeech();
      expect(h.loop['playback'].hasPending).toBe(false);
    });

    it('drops the opening while muted and never speaks it late', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.toggleOutputMute();
      expect(h.loop.speakOpening('Muted plan.', token)).toBe('dropped');
      h.loop.toggleOutputMute();
      h.loop.onTurnBoundary('Done.', token, true, {
        blocks: [],
        heardAny: false,
      });
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Done.']);
    });

    it('ends an awaited turn with an opening through abandonTurn without speaking the rest', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakOpening('I will try.', token);
      await flush();
      h.loop.abandonTurn(token, 'aborted');
      expect(h.loop['awaitingTurnToken']).toBeNull();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['I will try.']);
    });

    it('speaks the failure status after an opening on a failed turn', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakOpening('I will try.', token);
      await flush();
      h.loop.abandonTurn(token, 'failed');
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual([
        'I will try.',
        'The turn could not finish.',
        'Please try again.',
      ]);
    });

    it('does not move the microphone or the queued turn when the opening speaks', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.armTypedTurn(1, { origin: 'user' });
      const token = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user' });
      const mic = h.store.micState();
      h.loop.speakOpening('Plan.', token);
      await flush();
      await flush();
      // Only the first send began waiting; the second stays queued behind the boundary.
      expect(h.onVoiceSend).toHaveBeenCalledTimes(1);
      expect(h.store.micState()).toBe(mic);
      h.loop.onTurnBoundary('Result.', token, true, {
        blocks: [],
        heardAny: true,
      });
      expect(h.onVoiceSend).toHaveBeenCalledTimes(2);
    });

    it('keeps the closing block after the user muted and unmuted during the opening', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakOpening('I will check.', token);
      await flush();
      h.loop.toggleOutputMute();
      expect(h.loop['playback'].hasPending).toBe(false);
      h.loop.toggleOutputMute();
      h.loop.onTurnBoundary(
        '<!-- spoken: I will check. -->\nx\n<!-- spoken: Done. -->',
        token,
        true,
        { blocks: ['Done.'], heardAny: true },
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['I will check.', 'Done.']);
    });

    it('lets the opening play on when a backend turn is armed behind it', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakOpening('I will check.', token);
      await flush();
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      expect(h.loop['playback'].hasPending).toBe(true);
      // The first turn is still the awaited one; the second waits behind it.
      expect(h.onVoiceSend).toHaveBeenCalledTimes(1);
      h.loop.onTurnBoundary('Done.', token, true, {
        blocks: [],
        heardAny: true,
      });
      expect(h.onVoiceSend).toHaveBeenCalledTimes(2);
    });

    it('speaks an opening and the closing block in order, one after the other', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakOpening('First.', token);
      h.loop.onTurnBoundary(
        '<!-- spoken: First. -->\nx\n<!-- spoken: Second. -->',
        token,
        true,
        { blocks: ['Second.'], heardAny: true },
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['First.', 'Second.']);
    });

    it('lets Retry replay a failed opening only until the turn ends', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.rpc.call.mockImplementationOnce(async () => ({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      }));
      h.loop.speakOpening('I will check.', token);
      await flush();
      await flush();
      expect(retryTargetOf(h)?.text).toBe('I will check.');
      h.loop.onTurnBoundary('Done.', token, true, {
        blocks: [],
        heardAny: true,
      });
      expect(retryTargetOf(h)).toBeNull();
    });

    it('still speaks the closing block after Skip or barge-in on the opening', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakOpening('I will check.', token);
      await flush();
      h.loop.interruptSpeech();
      h.loop.onTurnBoundary(
        '<!-- spoken: I will check. -->\nx\n<!-- spoken: Done. -->',
        token,
        true,
        { blocks: ['Done.'], heardAny: true },
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['I will check.', 'Done.']);
      expect(h.loop['playback'].hasPending).toBe(true);
    });

    it('keeps a retried opening stale-able and ends its Retry with the turn', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.rpc.call.mockImplementationOnce(async () => ({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      }));
      h.loop.speakOpening('I will check.', token);
      await flush();
      await flush();
      expect(retryTargetOf(h)?.text).toBe('I will check.');
      // The retry fails again: the new record is still an opening.
      h.rpc.call.mockImplementationOnce(async () => ({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      }));
      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(retryTargetOf(h)?.text).toBe('I will check.');
      h.loop.onTurnBoundary('Done.', token, true, {
        blocks: [],
        heardAny: true,
      });
      expect(retryTargetOf(h)).toBeNull();
    });

    it('speaks a queued backend reply after Skip on the opening of the awaited turn', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      h.loop.speakOpening('I will check.', token);
      await flush();
      h.loop.interruptSpeech();
      h.loop.onTurnBoundary('Done.', token);
      const second = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Lane finished.', second);
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual([
        'I will check.',
        'Done.',
        'Lane finished.',
      ]);
    });

    it('lets a chat turn speak an opening without an awaited turn', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      expect(h.loop.speakOpening('Looking now.')).toBe('spoken');
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Looking now.']);
      expect(h.loop['awaitingTurnToken']).toBeNull();
    });

    it('records one latency mark for the send, not a second one for the closing block', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      h.submitDraft.mockImplementationOnce(async () => {
        h.loop.armTypedTurn(undefined, { origin: 'user' });
        return 'sent';
      });
      await h.transcribe('a', 'Status');
      await flush();
      const token = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.advance(300);
      h.loop.speakOpening('On it.', token);
      await flush();
      await flush();
      h.advance(900);
      h.loop.onTurnBoundary('Done.', token, true, {
        blocks: [],
        heardAny: true,
      });
      await flush();
      await flush();
      expect(h.loop.getLatencyMarks()).toHaveLength(1);
    });
  });

  describe('streamed speech per block (speakStreamChunk)', () => {
    const synthesizedTexts = (h: Harness): string[] =>
      h.rpc.call.mock.calls
        .filter(([method]) => method === 'voice:synthesize')
        .map(([, params]) => (params as { text: string }).text);

    const armUserTurn = (h: Harness): number => {
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      return h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
    };

    it('speaks sentences of one block as they arrive and treats an empty closesBlock as close-only', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);

      expect(
        h.loop.speakStreamChunk('m1:0', 'Sentence one.', false, token),
      ).toBe('spoken');
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Sentence one.']);
      expect(h.loop['awaitingTurnToken']).toBe(token);

      expect(
        h.loop.speakStreamChunk('m1:0', 'Sentence two.', false, token),
      ).toBe('spoken');
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Sentence one.', 'Sentence two.']);

      expect(h.loop.speakStreamChunk('m1:0', '', true, token)).toBe('dropped');
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Sentence one.', 'Sentence two.']);

      // Further chunks on a closed block are dropped.
      expect(h.loop.speakStreamChunk('m1:0', 'Late extra.', false, token)).toBe(
        'dropped',
      );
    });

    describe('a block that never closes', () => {
      const WRITTEN = 'Written summary of the deployment.';
      const UNCLOSED = `${WRITTEN}\n\n<!-- spoken: The deployment succeeded. All checks passed. More details follow.`;

      it('is not read again from the visible text after it played', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk(
          'm1:0',
          'The deployment succeeded.',
          false,
          token,
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toEqual(['The deployment succeeded.']);
        h.loop.onTurnBoundary(UNCLOSED, token, true, {
          blocks: [],
          heardAny: true,
        });
        await flush();
        await flush();
        // What the stream held back is spoken; the visible paragraph is not.
        expect(synthesizedTexts(h)).toEqual([
          'The deployment succeeded.',
          'All checks passed.',
          'More details follow.',
        ]);
      });

      it('speaks the rest of the unclosed block that the stream still held back', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk('m1:0', 'The build passed.', false, token);
        await flush();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The build passed. Two tests need a look`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toEqual([
          'The build passed.',
          'Two tests need a look',
        ]);
      });

      it('reads the visible text when the speech of the block failed', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        // Empty audio: the synthesis of this sentence fails.
        h.rpc.call.mockImplementationOnce(async () => ({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        }));
        h.loop.speakStreamChunk(
          'm1:0',
          'The deployment succeeded.',
          false,
          token,
        );
        await flush();
        await flush();
        h.loop.onTurnBoundary(UNCLOSED, token, true, {
          blocks: [],
          heardAny: true,
        });
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toContain(WRITTEN);
      });

      it('reads the visible text when one sentence of the block failed and a later one still waits', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        // The first sentence fails (empty audio); the second one is not done yet.
        h.rpc.call.mockImplementationOnce(async () => ({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        }));
        const pending = deferred<unknown>();
        h.rpc.call.mockImplementationOnce(() => pending.promise);
        h.loop.speakStreamChunk(
          'm1:0',
          'The deployment succeeded. All checks passed.',
          false,
          token,
        );
        await flush();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The deployment succeeded. All checks passed. More details follow.`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toContain(WRITTEN);
      });

      describe('sentences that already ended when the turn ends', () => {
        const BLOCK =
          'The deployment succeeded. All checks passed. More details follow.';
        const TEXT = `${WRITTEN}\n\n<!-- spoken: ${BLOCK}`;

        it('does not read the visible text when every streamed sentence ended', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          await flush();
          await flush();
          h.audio.ended.shift()?.();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(synthesizedTexts(h)).toEqual([
            'The deployment succeeded.',
            'All checks passed.',
            'More details follow.',
          ]);
        });

        it('keeps the match when the first sentence ended and the second plays', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded. All checks passed.',
            false,
            token,
          );
          await flush();
          await flush();
          h.audio.ended.shift()?.();
          await flush();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(synthesizedTexts(h)).toEqual([
            'The deployment succeeded.',
            'All checks passed.',
            'More details follow.',
          ]);
        });

        it('keeps the match when an earlier chunk ended and a later one waits', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          await flush();
          await flush();
          h.audio.ended.shift()?.();
          await flush();
          h.loop.speakStreamChunk('m1:0', 'All checks passed.', false, token);
          await flush();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(synthesizedTexts(h)).toEqual([
            'The deployment succeeded.',
            'All checks passed.',
            'More details follow.',
          ]);
        });

        it('reads the visible text when Retry of the failed sentence fails again', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          const failing = async () => ({
            success: true,
            data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
          });
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          await flush();
          await flush();
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.retrySpeech();
          await flush();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(synthesizedTexts(h)).toContain(WRITTEN);
        });

        it('reads nothing twice when a failed sentence was played to its end by Retry', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.rpc.call.mockImplementationOnce(async () => ({
            success: true,
            data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
          }));
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          await flush();
          await flush();
          h.loop.retrySpeech();
          await flush();
          await flush();
          h.audio.ended.shift()?.();
          await flush();
          h.loop.onTurnBoundary(
            'The deployment succeeded.\n\n<!-- spoken: The deployment succeeded. More details follow.',
            token,
            true,
            { blocks: [], heardAny: true },
          );
          await flush();
          await flush();
          const spoken = synthesizedTexts(h);
          // One failed try and the Retry; the visible paragraph must not add a third.
          expect(
            spoken.filter((text) => text === 'The deployment succeeded.'),
          ).toHaveLength(2);
        });
      });

      describe('cut before it played', () => {
        const startBlock = async (): Promise<{
          h: Harness;
          token: number;
        }> => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          // Same tick: the sentence has not started yet.
          return { h, token };
        };
        const endTurn = async (h: Harness, token: number): Promise<void> => {
          await flush();
          h.loop.onTurnBoundary(UNCLOSED, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
        };

        it('stays silent after Stop', async () => {
          const { h, token } = await startBlock();
          h.loop.silenceSpeech();
          await endTurn(h, token);
          expect(synthesizedTexts(h)).toEqual([]);
        });

        it('stays silent after Skip, and a later reply still speaks', async () => {
          const { h, token } = await startBlock();
          h.loop.interruptSpeech();
          await endTurn(h, token);
          expect(synthesizedTexts(h)).toEqual([]);
          const next = armUserTurn(h);
          expect(
            h.loop.speakStreamChunk('m2:0', 'A later reply.', true, next),
          ).toBe('spoken');
          await flush();
          await flush();
          expect(synthesizedTexts(h)).toEqual(['A later reply.']);
        });

        it('stays silent after mute, even when the listener unmutes before the turn ends', async () => {
          const { h, token } = await startBlock();
          h.loop.toggleOutputMute();
          h.loop.toggleOutputMute();
          await endTurn(h, token);
          expect(synthesizedTexts(h)).toEqual([]);
        });

        it('stays silent when the listener mutes before the block streams', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.loop.toggleOutputMute();
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          h.loop.toggleOutputMute();
          await flush();
          h.loop.onTurnBoundary(UNCLOSED, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(synthesizedTexts(h)).toEqual([]);
        });

        it('stays silent after a spoken Stop over the queued sentence', async () => {
          const { h, token } = await startBlock();
          h.frame('start');
          endUtteranceClip = clip('a');
          h.frame('end');
          await h.transcribe('a', 'Stop');
          expect(h.loop['playback'].hasPending).toBe(false);
          await endTurn(h, token);
          // Its sentence was already being made; nothing else, no visible text.
          expect(synthesizedTexts(h)).toEqual(['The deployment succeeded.']);
        });

        it('reads the visible text when something other than the listener dropped it', async () => {
          const { h, token } = await startBlock();
          h.loop['playback'].discardGroups(() => true);
          await endTurn(h, token);
          expect(synthesizedTexts(h)).toContain(WRITTEN);
        });
      });

      it('stays silent when the block was heard and then cut by Skip', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk(
          'm1:0',
          'The deployment succeeded.',
          false,
          token,
        );
        await flush();
        await flush();
        // The sentence is playing: the listener heard it, then cut the rest.
        h.loop.silenceSpeech();
        await flush();
        h.loop.onTurnBoundary(UNCLOSED, token, true, {
          blocks: [],
          heardAny: true,
        });
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toEqual(['The deployment succeeded.']);
      });

      it('stays silent when a sentence failed and Skip then cut the block', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.rpc.call.mockImplementationOnce(async () => ({
          success: true,
          data: { ok: true, audioBase64: 'AAAA', mimeType: 'audio/mpeg' },
        }));
        h.rpc.call.mockImplementationOnce(async () => ({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        }));
        h.loop.speakStreamChunk(
          'm1:0',
          'The deployment succeeded. All checks passed.',
          false,
          token,
        );
        await flush();
        await flush();
        h.loop.silenceSpeech();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The deployment succeeded. All checks passed. More details follow.`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).not.toContain(WRITTEN);
      });

      it('stays silent when a sentence failed and the listener then spoke over the block', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.rpc.call.mockImplementationOnce(async () => ({
          success: true,
          data: { ok: true, audioBase64: 'AAAA', mimeType: 'audio/mpeg' },
        }));
        h.rpc.call.mockImplementationOnce(async () => ({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        }));
        h.loop.speakStreamChunk(
          'm1:0',
          'The deployment succeeded. All checks passed.',
          false,
          token,
        );
        await flush();
        await flush();
        h.frame('start');
        endUtteranceClip = clip('over');
        h.frame('end');
        await h.transcribe('over', 'Wait, run the lint first');
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The deployment succeeded. All checks passed. More details follow.`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).not.toContain(WRITTEN);
      });

      it('speaks the rest of a later message block after the listener skipped an earlier one', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk('m1:0', 'The first one.', false, token);
        h.loop.interruptSpeech();
        await flush();
        h.loop.speakStreamChunk('m2:0', 'The build passed.', false, token);
        await flush();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The build passed. Two tests need a look`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toContain('Two tests need a look');
        expect(synthesizedTexts(h)).not.toContain(WRITTEN);
      });

      it('reads the text of a later message after the listener muted and unmuted during an earlier block', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.toggleOutputMute();
        h.loop.speakStreamChunk('m1:0', 'The first one.', false, token);
        h.loop.toggleOutputMute();
        h.loop.onTurnBoundary(
          'Plain answer of the last message.',
          token,
          true,
          {
            blocks: [],
            heardAny: false,
          },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toContain(
          'Plain answer of the last message.',
        );
      });

      it('speaks the rest of a later message block after the listener muted before an earlier one streamed', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.toggleOutputMute();
        h.loop.speakStreamChunk('m1:0', 'The first one.', false, token);
        h.loop.toggleOutputMute();
        h.loop.speakStreamChunk('m2:0', 'The build passed.', false, token);
        await flush();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The build passed. Two tests need a look`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toContain('Two tests need a look');
        expect(synthesizedTexts(h)).not.toContain(WRITTEN);
      });

      it('stays silent for the unclosed block that the listener muted before its first sentence', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.toggleOutputMute();
        h.loop.speakStreamChunk('m1:0', 'The build passed.', false, token);
        h.loop.toggleOutputMute();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The build passed. Two tests need a look`,
          token,
          true,
          { blocks: [], heardAny: false },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toEqual([]);
      });

      it('speaks the rest of a later block that starts like a block the listener skipped', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk('m1:0', 'The build passed.', false, token);
        h.loop.interruptSpeech();
        await flush();
        h.loop.speakStreamChunk('m2:0', 'The build passed.', false, token);
        await flush();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The build passed. Two tests need a look`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toContain('Two tests need a look');
        expect(synthesizedTexts(h)).not.toContain(WRITTEN);
      });

      it('reads the visible text when a later block failed after the listener muted an earlier one', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.toggleOutputMute();
        h.loop.speakStreamChunk('m1:0', 'The first one.', false, token);
        h.loop.toggleOutputMute();
        // Empty audio: the synthesis of this sentence fails.
        h.rpc.call.mockImplementationOnce(async () => ({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        }));
        h.loop.speakStreamChunk('m2:0', 'The build passed.', false, token);
        await flush();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The build passed. Two tests need a look`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toContain(WRITTEN);
      });

      it('reads the visible text of a later block when the muted block of an earlier message closed after the unmute', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.toggleOutputMute();
        h.loop.speakStreamChunk('m1:0', 'The first one.', false, token);
        h.loop.toggleOutputMute();
        h.loop.speakStreamChunk('m1:0', '', true, token);
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The build passed. Two tests need a look`,
          token,
          true,
          { blocks: [], heardAny: false },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toContain(WRITTEN);
      });

      it('reads the block itself when a reply holds only a block that never closed', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.onTurnBoundary(
          '<!-- spoken: The deployment succeeded. All checks passed.',
          token,
          true,
          { blocks: [], heardAny: false },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h).join(' ')).toBe(
          'The deployment succeeded. All checks passed.',
        );
      });

      it('stays silent when Skip cut a queued sentence behind the heard one', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        // The second sentence is still being made when the listener skips.
        const pending = deferred<unknown>();
        h.rpc.call.mockImplementationOnce(async () => ({
          success: true,
          data: { ok: true, audioBase64: 'AAAA', mimeType: 'audio/mpeg' },
        }));
        h.rpc.call.mockImplementationOnce(() => pending.promise);
        h.loop.speakStreamChunk(
          'm1:0',
          'The deployment succeeded. All checks passed.',
          false,
          token,
        );
        await flush();
        await flush();
        h.loop.silenceSpeech();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: The deployment succeeded. All checks passed. More details follow.`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(
          synthesizedTexts(h).filter(
            (text) => text.includes(WRITTEN) || text.includes('More details'),
          ),
        ).toEqual([]);
      });

      describe('when Retry speaks the block again', () => {
        const BLOCK =
          'The deployment succeeded. All checks passed. More details follow.';
        const TEXT = `${WRITTEN}\n\n<!-- spoken: ${BLOCK}`;
        const failing = async () => ({
          success: true,
          data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
        });

        it('reads the visible text when the failed Retry was dropped by a newer failure', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          await flush();
          await flush();
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.retrySpeech();
          await flush();
          await flush();
          // Another sentence fails afterwards and takes over Retry.
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.speakStreamChunk('m2:0', 'Something else.', false, token);
          await flush();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(synthesizedTexts(h)).toContain(WRITTEN);
        });

        it('reads nothing twice when one Retry sentence failed and a later one played', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.rpc.call.mockImplementationOnce(failing);
          const pending = deferred<unknown>();
          h.rpc.call.mockImplementationOnce(() => pending.promise);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded. All checks passed.',
            false,
            token,
          );
          await flush();
          await flush();
          // The first Retry sentence fails again, the second one plays.
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.retrySpeech();
          await flush();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(
            synthesizedTexts(h).filter((text) => text.includes(WRITTEN)),
          ).toEqual([]);
        });

        it('honours Skip during a Retry: the block is not spoken on', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          await flush();
          await flush();
          h.loop.retrySpeech();
          await flush();
          await flush();
          h.loop.interruptSpeech();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(
            synthesizedTexts(h).filter(
              (text) =>
                text.includes(WRITTEN) || text.includes('All checks passed'),
            ),
          ).toEqual([]);
        });

        it('honours Stop during a Retry: the block is not spoken on', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          await flush();
          await flush();
          h.loop.retrySpeech();
          await flush();
          await flush();
          h.loop.silenceSpeech();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(
            synthesizedTexts(h).filter(
              (text) =>
                text.includes(WRITTEN) || text.includes('All checks passed'),
            ),
          ).toEqual([]);
        });

        it('reads nothing twice when a second Retry played the block to its end', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token,
          );
          await flush();
          await flush();
          h.rpc.call.mockImplementationOnce(failing);
          h.loop.retrySpeech();
          await flush();
          await flush();
          h.loop.retrySpeech();
          await flush();
          await flush();
          h.audio.ended.shift()?.();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(
            synthesizedTexts(h).filter((text) => text.includes(WRITTEN)),
          ).toEqual([]);
        });

        it('reads nothing twice when a sentence still waited behind the failed one', async () => {
          const h = createHarness('hands-free');
          await h.loop.start();
          const token = armUserTurn(h);
          h.rpc.call.mockImplementationOnce(failing);
          const pending = deferred<unknown>();
          h.rpc.call.mockImplementationOnce(() => pending.promise);
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded. All checks passed.',
            false,
            token,
          );
          await flush();
          await flush();
          h.loop.retrySpeech();
          await flush();
          await flush();
          h.audio.ended.shift()?.();
          await flush();
          h.audio.ended.shift()?.();
          await flush();
          h.loop.onTurnBoundary(TEXT, token, true, {
            blocks: [],
            heardAny: true,
          });
          await flush();
          await flush();
          expect(
            synthesizedTexts(h).filter((text) => text.includes(WRITTEN)),
          ).toEqual([]);
        });
      });

      it('still reads the visible text when the chunk never reached playback', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        // An offered chunk of another turn is dropped, so nothing played.
        expect(
          h.loop.speakStreamChunk(
            'm1:0',
            'The deployment succeeded.',
            false,
            token + 100,
          ),
        ).toBe('dropped');
        h.loop.onTurnBoundary(UNCLOSED, token, true, {
          blocks: [],
          heardAny: true,
        });
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toEqual([WRITTEN]);
      });

      it('is not read again when one chunk joined two sentences with a closing quote', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        const first = 'The page now says "Deployment done."';
        const second = 'All checks passed on it.';
        // The ledger can hand the chunk over with a space inside the quote.
        h.loop.speakStreamChunk(
          'm1:0',
          'The page now says "Deployment done. " All checks passed on it.',
          false,
          token,
        );
        await flush();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: ${first} ${second} More details follow.`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(
          synthesizedTexts(h).filter((text) => text.includes(WRITTEN)),
        ).toEqual([]);
      });

      it('still reads the visible text when the played block was a finished opening of an earlier message', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk('m1:0', 'I will check the build.', true, token);
        await flush();
        await flush();
        h.loop.onTurnBoundary('All checks passed.', token, true, {
          blocks: [],
          heardAny: true,
        });
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toEqual([
          'I will check the build.',
          'All checks passed.',
        ]);
      });

      it('still reads the visible text when a closed block only starts like the unclosed one', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk('m1:0', 'I will check the build.', true, token);
        await flush();
        await flush();
        h.loop.onTurnBoundary(
          `${WRITTEN}\n\n<!-- spoken: I will check the build. Then the tests run.`,
          token,
          true,
          { blocks: [], heardAny: true },
        );
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toContain(WRITTEN);
      });

      it('still reads the visible text when the played chunk came from another block', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk(
          'm1:0',
          'Something else entirely.',
          false,
          token,
        );
        await flush();
        await flush();
        h.loop.onTurnBoundary(UNCLOSED, token, true, {
          blocks: [],
          heardAny: true,
        });
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toEqual([
          'Something else entirely.',
          WRITTEN,
        ]);
      });

      it('still reads a reply that has no block at all', async () => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.onTurnBoundary(WRITTEN, token, true, {
          blocks: [],
          heardAny: false,
        });
        await flush();
        await flush();
        expect(synthesizedTexts(h)).toEqual([WRITTEN]);
      });
    });

    it('shows, and does not read aloud, a result written after prose on one line', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakStreamChunk('m1:0', 'I will check the build.', true, token);
      await flush();
      await flush();
      h.loop.onTurnBoundary(
        '<!-- spoken: I will check the build. -->\n\nRunning it.\n\nAll checks passed. <!-- spoken: The build is green. -->',
        token,
        true,
        { blocks: [], heardAny: true },
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['I will check the build.']);
      expect(h.store.caption()?.text).toBe('The build is green.');
    });

    it('drops sentences 3+ and later chunks of a block after barge-in during sentence 2', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);

      h.loop.speakStreamChunk('m1:0', 'Sentence one.', false, token);
      await flush();
      await flush();
      // Finish sentence 1 so sentence 2 starts playing.
      h.audio.ended.shift()?.();
      await flush();

      h.loop.speakStreamChunk('m1:0', 'Sentence two.', false, token);
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Sentence one.', 'Sentence two.']);

      // User barges in during sentence 2.
      h.frame('start');
      endUtteranceClip = clip('barge');
      h.frame('end');
      await h.transcribe('barge', 'Wait a second');

      expect(
        h.loop.speakStreamChunk(
          'm1:0',
          'Sentence three. Sentence four.',
          true,
          token,
        ),
      ).toBe('dropped');
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Sentence one.', 'Sentence two.']);
    });

    /** The user says real words over the sentence that plays now. */
    const bargeIn = async (h: Harness): Promise<void> => {
      h.frame('start');
      endUtteranceClip = clip('stop');
      h.frame('end');
      await h.transcribe('stop', 'Wait a second');
    };

    it('cuts every queued block of the turn on barge-in and still speaks a later turn', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakStreamChunk('m1:0', 'First block.', false, token);
      h.loop.speakStreamChunk('m1:1', 'Second block.', false, token);
      await flush();
      await flush();
      expect(h.loop['playback'].isPlaying).toBe(true);

      await bargeIn(h);

      expect(h.loop['playback'].hasPending).toBe(false);
      expect(h.loop.speakStreamChunk('m1:0', 'More one.', true, token)).toBe(
        'dropped',
      );
      expect(h.loop.speakStreamChunk('m1:1', 'More two.', true, token)).toBe(
        'dropped',
      );
      h.loop.onTurnBoundary('Done.', token, false);
      const next = armUserTurn(h);
      expect(h.loop.speakStreamChunk('m2:0', 'New turn.', true, next)).toBe(
        'spoken',
      );
      await flush();
      await flush();
      expect(h.loop['playback'].isPlaying).toBe(true);
    });

    it('cuts the queued closing reply of the turn on barge-in over its streamed block', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakStreamChunk('m1:0', 'First block.', true, token);
      h.loop.onTurnBoundary(
        '<!-- spoken: First block. -->\n<!-- spoken: Closing. -->',
        token,
        true,
        { blocks: ['Closing.'], heardAny: true },
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['First block.', 'Closing.']);

      await bargeIn(h);
      expect(h.loop['playback'].hasPending).toBe(false);
    });

    it('keeps a queued status of another speech key on barge-in', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);
      h.loop.speakStreamChunk('m1:0', 'First block.', false, token);
      const status = { key: 'prompt', epoch: 1, attempt: 1 };
      h.loop['enqueueSpoken']('Approval needed.', status, null);
      await flush();
      await flush();

      await bargeIn(h);
      expect(h.loop['playback'].hasAttempt(1)).toBe(true);
    });

    it('cuts only the streamed blocks of an aborted turn, not those of an earlier turn', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const first = armUserTurn(h);
      h.loop.speakStreamChunk('m1:0', 'Earlier turn.', true, first);
      h.loop.onTurnBoundary('<!-- spoken: Earlier turn. -->', first, true, {
        blocks: [],
        heardAny: true,
      });
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      const second = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.speakStreamChunk('m2:0', 'Block one.', false, second);
      h.loop.speakStreamChunk('m2:1', 'Block two.', false, second);
      const attempts = ['m2:0', 'm2:1'].map(
        (key) => h.loop['streamBlocks'].get(key)?.group.attempt as number,
      );
      await flush();
      await flush();

      h.loop.abandonTurn(second, 'aborted');

      const playback = h.loop['playback'];
      expect(attempts.map((id) => playback.hasAttempt(id))).toEqual([
        false,
        false,
      ]);
      expect(playback.isPlaying).toBe(true);
      expect(h.store.caption()?.text).toBe('Earlier turn.');
      h.audio.ended.shift()?.();
      await flush();
      expect(playback.hasPending).toBe(false);
    });

    it('keeps both streamed sentences of a finished turn when the next turn is aborted', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const first = armUserTurn(h);
      h.loop.speakStreamChunk('m1:0', 'One. Two.', false, first);
      h.loop.speakStreamChunk('m1:0', 'Three is here.', true, first);
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      h.loop.onTurnBoundary(
        '<!-- spoken: One. Two. Three is here. -->',
        first,
        true,
        { blocks: [], heardAny: true },
      );
      await flush();
      await flush();
      h.loop.abandonTurn(
        h.onVoiceSend.mock.calls.at(-1)?.[0] as number,
        'aborted',
      );
      expect(h.loop['playback'].isPlaying).toBe(true);
      expect(h.loop['playback']['pending']).toHaveLength(1);
    });

    it('silences a finished chat block, streamed without a token, when its turn is aborted', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.speakStreamChunk('m1:0', 'Finished block. More of it.', true);
      await flush();
      await flush();
      expect(h.loop['playback'].isPlaying).toBe(true);
      // Chat arms a turn only once it has ended.
      h.loop.armTypedTurn(undefined, { origin: 'backend' });
      h.loop.abandonTurn(
        h.onVoiceSend.mock.calls.at(-1)?.[0] as number,
        'aborted',
      );
      expect(h.loop['playback'].hasPending).toBe(false);
    });

    it('silences the playing block of an aborted turn and keeps that of a failed one', async () => {
      for (const outcome of ['aborted', 'failed'] as const) {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk('m1:0', 'One. Two.', false, token);
        await flush();
        await flush();
        expect(h.store.caption()?.role).toBe('agent');

        h.loop.abandonTurn(token, outcome);
        expect(h.loop['playback'].isPlaying).toBe(outcome === 'failed');
        expect(h.store.caption()?.role).toBe(
          outcome === 'failed' ? 'agent' : undefined,
        );
      }
    });

    it('cuts the active block on Skip while keeping a later block valid', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);

      h.loop.speakStreamChunk('m1:0', 'First part.', false, token);
      await flush();
      await flush();
      h.loop.interruptSpeech();

      expect(
        h.loop.speakStreamChunk('m1:0', 'Rest of first block.', true, token),
      ).toBe('dropped');
      expect(
        h.loop.speakStreamChunk('m1:1', 'Second block.', true, token),
      ).toBe('spoken');
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['First part.', 'Second block.']);
    });

    it('cuts an open block when a newer user send bumps the epoch', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      const first = armUserTurn(h);

      expect(h.loop.speakStreamChunk('m1:0', 'Old first.', false, first)).toBe(
        'spoken',
      );
      await flush();
      armUserTurn(h);

      expect(h.loop.speakStreamChunk('m1:0', 'Old second.', true, first)).toBe(
        'dropped',
      );
      expect(synthesizedTexts(h)).toEqual(['Old first.']);
    });

    it('drops chunks while muted and speaks a mid-turn block between tools when unmuted', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);

      h.loop.toggleOutputMute();
      expect(
        h.loop.speakStreamChunk('m1:0', 'Muted first.', false, token),
      ).toBe('dropped');
      h.loop.toggleOutputMute();
      // The block started while muted remains cut so it does not resume mid-block.
      expect(
        h.loop.speakStreamChunk('m1:0', 'Muted second.', true, token),
      ).toBe('dropped');

      // A new mid-turn block between tools speaks immediately.
      expect(
        h.loop.speakStreamChunk('m1:1', 'Checking tests next.', true, token),
      ).toBe('spoken');
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Checking tests next.']);
    });

    it('speaks only the remainder at turn end across full, partial, none-offered, and skipCurrent cases', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      // 1) Full reply already offered live: nothing more at turn end.
      const t1 = armUserTurn(h);
      h.loop.speakStreamChunk('m1:0', 'All done.', true, t1);
      h.loop.onTurnBoundary('<!-- spoken: All done. -->', t1, true, {
        blocks: [],
        heardAny: true,
      });
      await flush();
      await flush();

      // 2) Partial reply offered live: speaks only the remaining sentences/blocks.
      const t2 = armUserTurn(h);
      h.loop.speakStreamChunk('m2:0', 'First part.', false, t2);
      h.loop.onTurnBoundary(
        '<!-- spoken: First part. Second part. -->\n<!-- spoken: Final block. -->',
        t2,
        true,
        { blocks: ['Second part.', 'Final block.'], heardAny: true },
      );
      await flush();
      await flush();

      // 3) Nothing offered live with multiple authored blocks: speaks only the last block.
      const t3 = armUserTurn(h);
      h.loop.onTurnBoundary(
        '<!-- spoken: Opening. -->\n<!-- spoken: Closing. -->',
        t3,
        true,
        { blocks: ['Opening.', 'Closing.'], heardAny: false },
      );
      await flush();
      await flush();

      // 4) skipCurrent consumed all authored blocks (blocks=[], heardAny=false): no fallback line.
      const t4 = armUserTurn(h);
      h.loop.onTurnBoundary('<!-- spoken: Already skipped. -->', t4, true, {
        blocks: [],
        heardAny: false,
      });
      await flush();
      await flush();

      expect(synthesizedTexts(h)).toEqual([
        'All done.',
        'First part.',
        'Second part.',
        'Final block.',
        'Closing.',
      ]);
    });

    it('applies a promoted queued turn pending bump on its first non-empty streamed chunk and records one latency mark', async () => {
      const stops: jest.Mock[] = [];
      const h = createHarness(
        'hands-free',
        {},
        {
          audioFactory: (): PlaybackHandle => {
            const stop = jest.fn();
            stops.push(stop);
            return {
              play: async () => undefined,
              stop,
              onEnded: () => undefined,
            };
          },
        },
      );
      await h.loop.start();

      h.frame('start');
      endUtteranceClip = clip('a');
      h.frame('end');
      h.submitDraft.mockImplementationOnce(async () => {
        h.loop.armTypedTurn(1, { origin: 'user' });
        return 'sent';
      });
      await h.transcribe('a', 'First');
      await flush();
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      h.frame('start');
      endUtteranceClip = clip('b');
      h.frame('end');
      h.submitDraft.mockImplementationOnce(async () => {
        h.loop.armTypedTurn(2, { origin: 'user' });
        return 'sent';
      });
      await h.transcribe('b', 'Second');
      await flush();

      h.loop.onTurnBoundary('Reply A.', tokenA);
      await flush();
      await flush();
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      expect(stops[0]).not.toHaveBeenCalled();

      // An empty closesBlock chunk must not trigger the pending bump.
      expect(h.loop.speakStreamChunk('m2:0', '', true, tokenB)).toBe('dropped');
      expect(stops[0]).not.toHaveBeenCalled();

      // First non-empty streamed chunk applies the pending bump and captures latency once.
      h.advance(250);
      expect(
        h.loop.speakStreamChunk('m2:1', 'Streaming B.', false, tokenB),
      ).toBe('spoken');
      expect(stops[0]).toHaveBeenCalledTimes(1);
      await flush();
      await flush();

      h.advance(400);
      h.loop.speakStreamChunk('m2:1', 'More B.', true, tokenB);
      h.loop.onTurnBoundary(
        '<!-- spoken: Streaming B. More B. -->',
        tokenB,
        true,
        { blocks: [], heardAny: true },
      );
      await flush();
      await flush();
      expect(h.loop.getLatencyMarks()).toHaveLength(2);
    });

    it('drops a cut block tail at turn end after Skip or barge-in even when closing delta landed without pending()', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      // 1) Skip cuts m1:0, then closing tail arrives directly at turn end without pending().
      const t1 = armUserTurn(h);
      h.loop.speakStreamChunk('m1:0', 'First sentence.', false, t1);
      await flush();
      await flush();
      h.loop.interruptSpeech();

      h.loop.onTurnBoundary(
        '<!-- spoken: First sentence. Held tail. -->',
        t1,
        true,
        {
          blocks: ['Held tail.'],
          heardAny: true,
          entries: [{ blockKey: 'm1:0', text: 'Held tail.' }],
        },
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['First sentence.']);

      // 2) Barge-in cuts m2:0; closing tail of m2:0 is dropped while unseen block m2:1 still speaks.
      const t2 = armUserTurn(h);
      h.loop.speakStreamChunk('m2:0', 'Before barge-in.', false, t2);
      await flush();
      await flush();
      h.frame('start');
      endUtteranceClip = clip('barge-tail');
      h.frame('end');
      await h.transcribe('barge-tail', 'Hold on');

      h.loop.onTurnBoundary(
        '<!-- spoken: Before barge-in. Cut tail. -->\n<!-- spoken: Second block. -->',
        t2,
        true,
        {
          blocks: ['Cut tail.', 'Second block.'],
          heardAny: true,
          entries: [
            { blockKey: 'm2:0', text: 'Cut tail.' },
            { blockKey: 'm2:1', text: 'Second block.' },
          ],
        },
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual([
        'First sentence.',
        'Before barge-in.',
        'Second block.',
      ]);
    });

    describe('a closed block the listener cut before it played', () => {
      const actions: ReadonlyArray<
        readonly [string, (h: Harness) => Promise<void>]
      > = [
        ['Stop', async (h) => h.loop.silenceSpeech()],
        ['Skip', async (h) => h.loop.interruptSpeech()],
        [
          'mute',
          async (h) => {
            h.loop.toggleOutputMute();
            h.loop.toggleOutputMute();
          },
        ],
        [
          'a spoken Stop',
          async (h) => {
            h.frame('start');
            endUtteranceClip = clip('a');
            h.frame('end');
            await h.transcribe('a', 'Stop');
          },
        ],
      ];
      it.each(actions)('stays silent after %s', async (_name, act) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        const token = armUserTurn(h);
        h.loop.speakStreamChunk('m1:0', 'Sentence one.', false, token);
        await act(h);
        await flush();
        h.loop.onTurnBoundary(
          'Visible text.\n\n<!-- spoken: Sentence one. Held tail. -->',
          token,
          true,
          {
            blocks: ['Held tail.'],
            heardAny: true,
            entries: [{ blockKey: 'm1:0', text: 'Held tail.' }],
          },
        );
        await flush();
        await flush();
        const spoken = synthesizedTexts(h);
        expect(spoken).not.toContain('Held tail.');
        expect(spoken).not.toContain('Visible text.');
      });
    });

    it('retains only unplayed sentences for Retry when a later streamed sentence fails TTS', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);

      h.loop.speakStreamChunk('m1:0', 'First heard.', false, token);
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: 'AA==', mimeType: 'audio/mpeg' },
      });
      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      h.loop.speakStreamChunk('m1:0', 'Second failed.', true, token);
      await flush();
      await flush();

      // Finish playing the first sentence; the second sentence fails synthesis.
      h.audio.ended.shift()?.();
      await flush();
      await flush();
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(retryTargetOf(h)?.text).toBe('Second failed.');

      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual([
        'First heard.',
        'Second failed.',
        'Second failed.',
      ]);
    });

    it('does not cut a block on TTS synthesis failure: later chunks play, Retry stays available at turn end, and user Skip still cuts', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      const token = armUserTurn(h);

      h.rpc.call.mockResolvedValueOnce({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      });
      expect(
        h.loop.speakStreamChunk('m1:0', 'Sentence one.', false, token),
      ).toBe('spoken');
      await flush();
      await flush();
      expect(h.store.voiceError()?.kind).toBe('tts');
      expect(retryTargetOf(h)?.text).toBe('Sentence one.');

      expect(
        h.loop.speakStreamChunk('m1:0', 'Sentence two.', true, token),
      ).toBe('spoken');
      await flush();
      await flush();
      h.audio.ended.shift()?.();
      await flush();

      h.loop.onTurnBoundary(
        '<!-- spoken: Sentence one. Sentence two. -->',
        token,
        true,
        { blocks: [], heardAny: true, entries: [] },
      );
      await flush();
      await flush();

      expect(synthesizedTexts(h)).toEqual(['Sentence one.', 'Sentence two.']);
      expect(retryTargetOf(h)?.text).toBe('Sentence one.');
      expect(h.store.toast()?.action).toBe('retry-speech');

      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual([
        'Sentence one.',
        'Sentence two.',
        'Sentence one.',
      ]);

      // A user Skip still cuts the block and drops later chunks + turn-end tail.
      const token2 = armUserTurn(h);
      h.loop.speakStreamChunk('m2:0', 'Skip first.', false, token2);
      await flush();
      await flush();
      h.loop.interruptSpeech();
      expect(
        h.loop.speakStreamChunk('m2:0', 'Skip second.', false, token2),
      ).toBe('dropped');
      h.loop.onTurnBoundary(
        '<!-- spoken: Skip first. Skip tail. -->',
        token2,
        true,
        {
          blocks: ['Skip tail.'],
          heardAny: true,
          entries: [{ blockKey: 'm2:0', text: 'Skip tail.' }],
        },
      );
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual([
        'Sentence one.',
        'Sentence two.',
        'Sentence one.',
        'Skip first.',
      ]);
    });

    it('does not cut a block on playback failure: turn-end tail plays and Retry stays available for the failed sentence', async () => {
      let playCall = 0;
      const h = createHarness(
        'hands-free',
        {},
        {
          audioFactory: (): PlaybackHandle => ({
            play: () => {
              playCall++;
              return playCall === 1
                ? Promise.reject(new Error('audio blocked'))
                : Promise.resolve();
            },
            stop: jest.fn(),
            onEnded: () => undefined,
          }),
        },
      );
      await h.loop.start();
      const token = armUserTurn(h);

      expect(
        h.loop.speakStreamChunk('m1:0', 'Sentence one.', false, token),
      ).toBe('spoken');
      await flush();
      await flush();
      expect(h.store.voiceError()?.kind).toBe('playback');
      expect(retryTargetOf(h)?.text).toBe('Sentence one.');

      h.loop.onTurnBoundary(
        '<!-- spoken: Sentence one. Sentence two. -->',
        token,
        true,
        {
          blocks: ['Sentence two.'],
          heardAny: true,
          entries: [{ blockKey: 'm1:0', text: 'Sentence two.' }],
        },
      );
      await flush();
      await flush();

      expect(synthesizedTexts(h)).toEqual(['Sentence one.', 'Sentence two.']);
      expect(retryTargetOf(h)?.text).toBe('Sentence one.');

      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual([
        'Sentence one.',
        'Sentence two.',
        'Sentence one.',
      ]);
    });
  });

  describe('reply coalescing (TASK_2026_2553_03d0)', () => {
    it('sends a manual message immediately, with no idle wait', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      h.loop.editDraft('Typed now');
      await h.loop.finishDraft();
      expect(h.submitDraft).toHaveBeenCalledWith('Typed now', 'text');
    });

    it('invalidates an unplayed reply once a newer message is sent (R2)', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      await speakReply(h, 'Reply A is not played yet.');
      expect(h.loop['playback'].hasPending).toBe(true);
      // The service calls armTypedTurn mid-dispatch, once the send is
      // actually confirmed — hooked here on submitDraft, since that is
      // where R2's own invalidation lives.
      h.submitDraft.mockImplementationOnce(async () => {
        h.loop.armTypedTurn(undefined, { origin: 'user' });
        return 'sent';
      });
      h.loop.editDraft('Message B');
      await h.loop.finishDraft();
      await flush();
      expect(h.submitDraft).toHaveBeenCalledWith('Message B', 'text');
      expect(h.loop['playback'].hasPending).toBe(false);
    });

    it('does not play turn A once turn B was confirmed sent while A was still awaited, even though A boundary arrives afterward (R2 ordering)', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      h.loop.editDraft('Message A');
      await h.loop.finishDraft();
      await flush();
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.editDraft('Message B');
      await h.loop.finishDraft();
      await flush();
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      h.loop.onTurnBoundary('Reply to A.', tokenA);
      await flush();
      expect(h.loop['playback'].hasPending).toBe(false);
    });

    it('does not invalidate an older reply when the newer send is refused or fails', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      await speakReply(h, 'Reply A still pending.');
      expect(h.loop['playback'].hasPending).toBe(true);
      h.submitDraft.mockResolvedValueOnce('refused');
      h.loop.editDraft('Message B refused');
      await h.loop.finishDraft();
      await flush();
      expect(h.loop['playback'].hasPending).toBe(true);
    });

    it('speaks only the still-relevant reply after three quick messages, without losing an older failure', async () => {
      const h = createHarness('tap');
      await h.loop.start();

      h.loop.editDraft('Message A');
      await h.loop.finishDraft();
      await flush();
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      // B and C queue behind A (still awaited), but each reserves its own
      // 'reply' epoch the moment it is armed, not once it is finally awaited.
      h.loop.editDraft('Message B');
      await h.loop.finishDraft();
      await flush();
      h.loop.armTypedTurn(undefined, { origin: 'user' });

      h.loop.editDraft('Message C');
      await h.loop.finishDraft();
      await flush();
      h.loop.armTypedTurn(undefined, { origin: 'user' });
      expect(h.onVoiceSend).toHaveBeenCalledTimes(1);

      // A fails while already superseded by B and C: the failure is still
      // recorded (not lost), even though it is not spoken.
      h.loop.abandonTurn(tokenA, 'failed');
      expect(h.store.voiceError()?.kind).toBe('chat');
      expect(h.loop['playback'].hasPending).toBe(false);

      // B becomes the awaited turn next; its reply is stale too.
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Reply to B.', tokenB);
      await flush();
      expect(h.loop['playback'].hasPending).toBe(false);

      // C, the still-relevant message, finally gets to speak.
      const tokenC = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Reply to C.', tokenC);
      await flush();
      expect(h.loop['playback'].hasPending).toBe(true);
    });

    it('collapses a joined steer into the running turn so one boundary speaks once and the next turn stays aligned', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      // B steers into the running turn A: only one arm remains on the loop.
      h.loop.armTypedTurn(2, { origin: 'user', joinedRunningTurn: true });
      expect(h.onVoiceSend).toHaveBeenCalledTimes(1);

      h.loop.onTurnBoundary('Reply to A and B.', tokenA);
      await flush();
      await flush();
      expect(h.rpc.call).toHaveBeenCalledWith(
        'voice:synthesize',
        expect.objectContaining({ text: 'Reply to A and B.' }),
        expect.anything(),
      );
      expect(h.onVoiceSend).toHaveBeenCalledTimes(1);
      expect(h.loop['awaitingBoundary']).toBe(false);

      // Next turn C gets its own arm and speaks its own reply.
      h.loop.armTypedTurn(3, { origin: 'user' });
      expect(h.onVoiceSend).toHaveBeenCalledTimes(2);
      const tokenC = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.onTurnBoundary('Reply to C.', tokenC);
      await flush();
      await flush();
      expect(h.rpc.call).toHaveBeenCalledWith(
        'voice:synthesize',
        expect.objectContaining({ text: 'Reply to C.' }),
        expect.anything(),
      );
    });

    it('collapses a queued turn retroactively on collapseJoinedTurn and returns false when nothing is queued', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      expect(h.loop.collapseJoinedTurn()).toBe(false);
      h.loop.armTypedTurn(1, { origin: 'user' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      expect(h.loop.collapseJoinedTurn()).toBe(false);

      h.loop.armTypedTurn(2, { origin: 'user' });
      expect(h.loop.collapseJoinedTurn()).toBe(true);
      expect(h.loop.collapseJoinedTurn()).toBe(false);

      h.loop.onTurnBoundary('Combined reply.', tokenA);
      await flush();
      await flush();
      expect(h.rpc.call).toHaveBeenCalledWith(
        'voice:synthesize',
        expect.objectContaining({ text: 'Combined reply.' }),
        expect.anything(),
      );
      expect(h.onVoiceSend).toHaveBeenCalledTimes(1);
      expect(h.loop['awaitingBoundary']).toBe(false);
    });

    it('matches collapseJoinedTurn by clientMessageId and ignores unrelated steers', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b' });

      expect(h.loop.collapseJoinedTurn('composer-other')).toBe(false);
      expect(h.loop['queuedTurns']).toHaveLength(1);

      expect(h.loop.collapseJoinedTurn('msg-b')).toBe(true);
      expect(h.loop['queuedTurns']).toHaveLength(0);

      h.loop.onTurnBoundary('Reply to A and B.', tokenA);
      await flush();
      await flush();
      expect(h.rpc.call).toHaveBeenCalledWith(
        'voice:synthesize',
        expect.objectContaining({ text: 'Reply to A and B.' }),
        expect.anything(),
      );
    });

    it('keeps the combined reply audible when queuedTurns is non-empty (both joinedRunningTurn and collapseJoinedTurn)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      // A runs (epoch 1), B is queued (epoch 2), C is queued (epoch 3) then C steers into A.
      h.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b' });
      h.loop.armTypedTurn(3, { origin: 'user', clientMessageId: 'msg-c' });

      expect(h.loop.collapseJoinedTurn('msg-c')).toBe(true);
      expect(h.loop['queuedTurns']).toHaveLength(1);
      expect(h.loop['queuedTurns'][0]?.clientMessageId).toBe('msg-b');

      h.loop.onTurnBoundary('Reply to A and C.', tokenA);
      await flush();
      await flush();
      expect(h.rpc.call).toHaveBeenCalledWith(
        'voice:synthesize',
        expect.objectContaining({ text: 'Reply to A and C.' }),
        expect.anything(),
      );

      // Also when C joins directly via joinedRunningTurn while B is already queued.
      const h2 = createHarness('hands-free');
      await h2.loop.start();
      h2.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA2 = h2.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h2.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b' });
      h2.loop.armTypedTurn(3, {
        origin: 'user',
        clientMessageId: 'msg-c',
        joinedRunningTurn: true,
      });
      expect(h2.loop['queuedTurns']).toHaveLength(1);
      h2.loop.onTurnBoundary('Direct A and C.', tokenA2);
      await flush();
      await flush();
      expect(h2.rpc.call).toHaveBeenCalledWith(
        'voice:synthesize',
        expect.objectContaining({ text: 'Direct A and C.' }),
        expect.anything(),
      );
    });

    it('retires a queued turn that was already promoted when a late steer notification arrives', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b' });

      // Pulse 1 fires before steer arrives: B is promoted to awaitingBoundary.
      h.loop.onTurnBoundary('Reply to A.', tokenA);
      await flush();
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      expect(h.loop['awaitingBoundary']).toBe(true);

      expect(h.loop.retireJoinedAwaitingTurn('unrelated')).toBeNull();
      expect(h.loop.retireJoinedAwaitingTurn('msg-b')).toBe(tokenB);
      expect(h.loop['awaitingBoundary']).toBe(false);
    });
  });
  describe('speech grants', () => {
    it('drops unsent audio after voice ends while the question is open, keeping typed text', async () => {
      const answer = deferred<ClipConsent>();
      const h = createHarness(
        'tap',
        {},
        { beforeSendClip: () => answer.promise },
      );
      await h.loop.start();
      h.loop.editDraft('Keep these words');
      const pending = h.loop['onClip'](clip('question'));
      await flush();
      await h.loop.exit({ keepDraft: true });
      answer.resolve({ providerId: 'elevenlabs', valid: () => true });
      await pending;
      expect(h.rpc.call).not.toHaveBeenCalledWith(
        'voice:transcribe',
        expect.anything(),
        expect.anything(),
      );
      expect(h.store.draft().text).toBe('Keep these words');
      expect(h.store.draft().pendingClips).toBe(0);
      expect(h.store.toast()?.message).toBe(
        'Voice ended before the recording was sent. The recording was dropped.',
      );
    });

    it('sends nothing when the question is declined', async () => {
      const h = createHarness(
        'tap',
        {},
        { beforeSendClip: async () => 'declined' },
      );
      await h.loop.start();
      await h.loop['onClip'](clip('no'));
      expect(h.rpc.call).not.toHaveBeenCalledWith(
        'voice:transcribe',
        expect.anything(),
        expect.anything(),
      );
      expect(h.store.draft().failedClip).toBe(true);
    });

    it('release invalidates each pending PTT press independently', async () => {
      const first = deferred<boolean>();
      const second = deferred<boolean>();
      const beforeOpenCapture = jest
        .fn()
        .mockImplementationOnce(() => first.promise)
        .mockImplementationOnce(() => second.promise);
      const h = createHarness('ptt', {}, { beforeOpenCapture });
      const firstStart = h.loop.startPtt();
      await flush();
      await h.loop.releasePtt();
      const secondStart = h.loop.startPtt();
      await flush();
      await h.loop.releasePtt();
      first.resolve(true);
      second.resolve(true);
      expect(await firstStart).toBe(false);
      expect(await secondStart).toBe(false);
      expect(beforeOpenCapture).toHaveBeenCalledTimes(2);
      expect(h.store.captureOpen()).toBe(false);
      expect(h.rpc.call).not.toHaveBeenCalledWith(
        'voice:transcribe',
        expect.anything(),
        expect.anything(),
      );
    });

    it('keeps the question of a press open after its release, and ends it with the voice', async () => {
      const question = deferred<boolean>();
      let seen: Parameters<VoiceSurfacePort['beforeOpenCapture']>[0] | null =
        null;
      const beforeOpenCapture = jest.fn((scope) => {
        seen = scope;
        return question.promise;
      });
      const h = createHarness('ptt', {}, { beforeOpenCapture });
      const start = h.loop.startPtt();
      await flush();
      await h.loop.releasePtt();
      // The press is over, but the user can still answer the question.
      expect(seen!.valid()).toBe(false);
      expect(seen!.session.valid()).toBe(true);
      question.resolve(true);
      expect(await start).toBe(false);
      expect(h.store.captureOpen()).toBe(false);
      await h.loop.exit();
      expect(seen!.session.valid()).toBe(false);
    });

    it('gives up the claim of a press that ended after the claim', async () => {
      const claim = deferred<boolean>();
      const onStartAbandoned = jest.fn();
      const h = createHarness(
        'ptt',
        {},
        { beforeOpenCapture: () => claim.promise, onStartAbandoned },
      );
      const start = h.loop.startPtt();
      await flush();
      await h.loop.releasePtt();
      claim.resolve(true);
      expect(await start).toBe(false);
      expect(onStartAbandoned).toHaveBeenCalled();
    });
  });

  describe('deferred hands-free follow-up bump (TASK_2026_2691_1881 B3)', () => {
    const synthesizedTexts = (h: Harness): string[] =>
      h.rpc.call.mock.calls
        .filter(([method]) => method === 'voice:synthesize')
        .map(([, params]) => (params as { text: string }).text);

    it('speaks the running turn reply when a hands-free follow-up is queued before it ends', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      // User speaks B while A is still running in hands-free mode.
      h.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b' });
      expect(h.onVoiceSend).toHaveBeenCalledTimes(1);

      // A finishes first: A's reply is NOT stale and speaks in full.
      h.loop.onTurnBoundary('Reply to A.', tokenA);
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Reply to A.']);
      expect(h.audio.play).toHaveBeenCalledTimes(1);
      expect(h.loop['playback'].hasPending).toBe(true);

      // B is now awaited, and has not cut A's playing audio yet.
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      expect(tokenB).not.toBe(tokenA);
      expect(h.loop['playback'].isPlaying).toBe(true);

      // A finishes naturally, then B speaks its own reply.
      h.audio.ended[0]();
      await flush();
      h.loop.onTurnBoundary('Reply to B.', tokenB);
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Reply to A.', 'Reply to B.']);
      expect(h.audio.play).toHaveBeenCalledTimes(2);
    });

    it('cuts remaining audio of A and sweeps stale failed records when B first speaks via speakOpening', async () => {
      const stops: jest.Mock[] = [];
      const playHandles: { ended?: () => void }[] = [];
      const h = createHarness(
        'hands-free',
        {},
        {
          audioFactory: (): PlaybackHandle => {
            const stop = jest.fn();
            const handle: { ended?: () => void } = {};
            stops.push(stop);
            playHandles.push(handle);
            return {
              play: async () => undefined,
              stop,
              onEnded: (cb) => {
                handle.ended = cb;
              },
            };
          },
        },
      );
      await h.loop.start();

      // Turn A speaks a three-sentence reply where sentence 1 plays and
      // sentence 3 waits beyond MAX_IN_FLIGHT = 2.
      h.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b' });

      h.loop.onTurnBoundary(
        'First sentence A. Second sentence A. Third sentence A.',
        tokenA,
      );
      await flush();
      await flush();
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      // B is promoted, A's first sentence is still playing; B has not cut it yet.
      expect(stops[0]).not.toHaveBeenCalled();
      expect(playHandles).toHaveLength(1);

      // A chat-level opening without a turnToken does not apply B's pending bump.
      expect(h.loop.speakOpening('Background chat.')).toBe('spoken');
      expect(stops[0]).not.toHaveBeenCalled();

      // When B first calls speakOpening with its own turnToken, A's remaining
      // audio and the background opening are cut at once (only B's opening plays next).
      expect(h.loop.speakOpening('Working on B.', tokenB)).toBe('spoken');
      expect(stops[0]).toHaveBeenCalledTimes(1);
      await flush();
      await flush();
      expect(playHandles).toHaveLength(2);
      expect(synthesizedTexts(h)).toContain('Working on B.');

      // B's own closing reply survives its earlier opening bump and speaks too.
      h.loop.onTurnBoundary('Final B.', tokenB, true, {
        blocks: [],
        heardAny: true,
      });
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toContain('Final B.');
      playHandles[1].ended?.();
      await flush();
      expect(playHandles).toHaveLength(3);
    });

    it('sweeps stale failed records and clears retry-speech toast when the pending bump applies', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user' });

      // A's synthesis fails, leaving a failed Retry target and retry-speech toast.
      h.rpc.call.mockImplementationOnce(async () => ({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      }));
      h.loop.onTurnBoundary('Failed A.', tokenA);
      await flush();
      await flush();
      expect(retryTargetOf(h)).toEqual({ text: 'Failed A.', epoch: 1 });
      expect(h.store.toast()?.action).toBe('retry-speech');

      // B is now awaited, but until B speaks, A's failed record and toast stay.
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      expect(retryTargetOf(h)).toEqual({ text: 'Failed A.', epoch: 1 });
      expect(h.store.toast()?.action).toBe('retry-speech');

      // B first speaks via speakOpening: stale failed record swept, toast cleared.
      expect(h.loop.speakOpening('Plan B.', tokenB)).toBe('spoken');
      expect(retryTargetOf(h)).toBeNull();
      expect(h.store.toast()).toBeNull();
    });

    it('applies the pending bump when a promoted turn speaks a failure status via abandonTurn', async () => {
      const stops: jest.Mock[] = [];
      const h = createHarness(
        'hands-free',
        {},
        {
          audioFactory: (): PlaybackHandle => {
            const stop = jest.fn();
            stops.push(stop);
            return {
              play: async () => undefined,
              stop,
              onEnded: () => undefined,
            };
          },
        },
      );
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user' });

      h.loop.onTurnBoundary('Reply to A.', tokenA);
      await flush();
      await flush();
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      expect(stops[0]).not.toHaveBeenCalled();

      // B fails without an opening: its failure status speaks and cuts A's playing audio.
      h.loop.abandonTurn(tokenB, 'failed');
      expect(stops[0]).toHaveBeenCalledTimes(1);
      expect(h.store.voiceError()?.kind).toBe('chat');
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual([
        'Reply to A.',
        'The turn could not finish.',
        'Please try again.',
      ]);
    });

    it('keeps monotonic order across several queued turns B and C', async () => {
      const stops: jest.Mock[] = [];
      const h = createHarness(
        'hands-free',
        {},
        {
          audioFactory: (): PlaybackHandle => {
            const stop = jest.fn();
            stops.push(stop);
            return {
              play: async () => undefined,
              stop,
              onEnded: () => undefined,
            };
          },
        },
      );
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b' });
      h.loop.armTypedTurn(3, { origin: 'user', clientMessageId: 'msg-c' });

      h.loop.onTurnBoundary('Reply A.', tokenA);
      await flush();
      await flush();
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      // B finishes before C speaks: B cuts A's remaining audio and speaks B's reply.
      h.loop.onTurnBoundary('Reply B.', tokenB);
      expect(stops[0]).toHaveBeenCalledTimes(1);
      await flush();
      await flush();
      const tokenC = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      // C speaks while B is still playing: B's audio is cut and C speaks.
      expect(stops[1]).not.toHaveBeenCalled();
      h.loop.onTurnBoundary('Reply C.', tokenC);
      expect(stops[1]).toHaveBeenCalledTimes(1);
      await flush();
      await flush();

      expect(synthesizedTexts(h)).toEqual(['Reply A.', 'Reply B.', 'Reply C.']);
      expect(h.onVoiceSend.mock.calls.map((c) => c[1])).toEqual([1, 2, 3]);
    });

    it('keeps collapseJoinedTurn and retireJoinedAwaitingTurn working with deferred bumps', async () => {
      const stops: jest.Mock[] = [];
      const h = createHarness(
        'hands-free',
        {},
        {
          audioFactory: (): PlaybackHandle => {
            const stop = jest.fn();
            stops.push(stop);
            return {
              play: async () => undefined,
              stop,
              onEnded: () => undefined,
            };
          },
        },
      );
      await h.loop.start();

      // Case 1: B collapses into A while C stays queued -> A+B speaks, then C speaks.
      h.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b' });
      h.loop.armTypedTurn(3, { origin: 'user', clientMessageId: 'msg-c' });
      expect(h.loop.collapseJoinedTurn('msg-b')).toBe(true);

      h.loop.onTurnBoundary('Reply A+B.', tokenA);
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Reply A+B.']);

      // Case 2: C was promoted; late retireJoinedAwaitingTurn('msg-c') must NOT cut A+B's playing audio.
      const tokenC = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      expect(h.loop.retireJoinedAwaitingTurn('msg-c')).toBe(tokenC);
      expect(stops[0]).not.toHaveBeenCalled();
      expect(h.loop['awaitingBoundary']).toBe(false);
    });

    it('keeps tap and ptt immediate bumps unchanged while idle hands-free arms also cut immediately', async () => {
      for (const mode of ['tap', 'ptt'] as const) {
        const h = createHarness(mode);
        if (mode === 'tap') {
          await h.loop.start();
        } else {
          await h.loop.startPtt();
        }
        h.loop.armTypedTurn(1, { origin: 'user' });
        const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
        h.loop.armTypedTurn(2, { origin: 'user' });

        h.loop.onTurnBoundary('Reply A.', tokenA);
        await flush();
        expect(synthesizedTexts(h)).toEqual([]);
      }

      const stops: jest.Mock[] = [];
      const hIdle = createHarness(
        'hands-free',
        {},
        {
          audioFactory: (): PlaybackHandle => {
            const stop = jest.fn();
            stops.push(stop);
            return {
              play: async () => undefined,
              stop,
              onEnded: () => undefined,
            };
          },
        },
      );
      await hIdle.loop.start();
      hIdle.loop.armTypedTurn(1, { origin: 'user' });
      const token1 = hIdle.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      hIdle.loop.onTurnBoundary('Playing while idle.', token1);
      await flush();
      await flush();
      expect(stops[0]).not.toHaveBeenCalled();
      hIdle.loop.armTypedTurn(2, { origin: 'user' });
      expect(stops[0]).toHaveBeenCalledTimes(1);
    });

    it('leaves no stale pending bump after abandonAllTurns or exit', async () => {
      // Stop (abandonAllTurns) while B is queued / promoted with a pending bump.
      const h1 = createHarness('hands-free');
      await h1.loop.start();
      h1.loop.armTypedTurn(1, { origin: 'user' });
      const tokenA1 = h1.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h1.loop.armTypedTurn(2, { origin: 'user' });
      h1.loop.onTurnBoundary('Reply A1.', tokenA1);
      await flush();
      h1.loop.abandonAllTurns();
      h1.loop.silenceSpeech();

      h1.loop.armTypedTurn(3, { origin: 'user' });
      const tokenD1 = h1.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h1.loop.onTurnBoundary('Reply D1.', tokenD1);
      await flush();
      await flush();
      expect(synthesizedTexts(h1)).toEqual(['Reply A1.', 'Reply D1.']);

      // Session end (exit) while B has a pending bump.
      const h2 = createHarness('hands-free');
      await h2.loop.start();
      h2.loop.armTypedTurn(1, { origin: 'user' });
      h2.loop.armTypedTurn(2, { origin: 'user' });
      await h2.loop.exit();

      await h2.loop.start();
      h2.loop.armTypedTurn(3, { origin: 'user' });
      const tokenD2 = h2.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h2.loop.onTurnBoundary('Reply D2.', tokenD2);
      await flush();
      await flush();
      expect(synthesizedTexts(h2)).toEqual(['Reply D2.']);
    });

    it('speaks a backend reply queued behind a pending user turn after the user turn speaks', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b' });
      h.loop.armTypedTurn(undefined, { origin: 'backend' });

      // A finishes and speaks; B is promoted with a pending bump.
      h.loop.onTurnBoundary('Reply to A.', tokenA);
      await flush();
      await flush();
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      // B speaks (applying its pending bump), then the queued backend turn ends.
      h.loop.onTurnBoundary('Reply to B.', tokenB);
      await flush();
      await flush();
      const tokenBackend = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      h.loop.onTurnBoundary('Backend reply.', tokenBackend);
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual([
        'Reply to A.',
        'Reply to B.',
        'Backend reply.',
      ]);

      // Also when B is aborted without speaking before the backend turn finishes.
      const h2 = createHarness('hands-free');
      await h2.loop.start();
      h2.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a2' });
      const tokenA2 = h2.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h2.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-b2' });
      h2.loop.armTypedTurn(undefined, { origin: 'backend' });
      h2.loop.onTurnBoundary('Reply to A2.', tokenA2);
      await flush();
      await flush();
      const tokenB2 = h2.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h2.loop.abandonTurn(tokenB2, 'aborted');
      const tokenBackend2 = h2.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h2.loop.onTurnBoundary('Backend reply 2.', tokenBackend2);
      await flush();
      await flush();
      expect(synthesizedTexts(h2)).toEqual([
        'Reply to A2.',
        'Backend reply 2.',
      ]);
    });

    it('cuts A audio and clears A retry toast when a promoted caption-only B ends with speak=false', async () => {
      const stops: jest.Mock[] = [];
      const h = createHarness(
        'hands-free',
        {},
        {
          audioFactory: (): PlaybackHandle => {
            const stop = jest.fn();
            stops.push(stop);
            return {
              play: async () => undefined,
              stop,
              onEnded: () => undefined,
            };
          },
        },
      );
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user' });

      h.loop.onTurnBoundary('First sentence A. Second sentence A.', tokenA);
      await flush();
      await flush();
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      expect(stops[0]).not.toHaveBeenCalled();

      // Caption-only B supersedes A's still-playing audio.
      h.loop.showReplyCaption('Caption B.');
      h.loop.onTurnBoundary('Full B.', tokenB, false);
      expect(stops[0]).toHaveBeenCalledTimes(1);
      expect(h.loop['playback'].hasPending).toBe(false);
      expect(h.store.caption()?.role).toBe('agent');
      expect(h.store.caption()?.text).toBe('Caption B.');

      // Also sweeps A's failed record and clears A's retry-speech toast.
      const h2 = createHarness('hands-free');
      await h2.loop.start();
      h2.loop.armTypedTurn(1, { origin: 'user' });
      const tokenA2 = h2.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h2.loop.armTypedTurn(2, { origin: 'user' });
      h2.rpc.call.mockImplementationOnce(async () => ({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      }));
      h2.loop.onTurnBoundary('Failed A.', tokenA2);
      await flush();
      await flush();
      expect(retryTargetOf(h2)).toEqual({ text: 'Failed A.', epoch: 1 });
      expect(h2.store.toast()?.action).toBe('retry-speech');

      const tokenB2 = h2.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h2.loop.showReplyCaption('Caption B2.');
      h2.loop.onTurnBoundary('Full B2.', tokenB2, false);
      expect(retryTargetOf(h2)).toBeNull();
      expect(h2.store.toast()).toBeNull();
    });

    it('stops A retry audio and leaves no retry record or toast when B speaks during a pending bump retry', async () => {
      const stops: jest.Mock[] = [];
      const playHandles: { ended?: () => void }[] = [];
      const h = createHarness(
        'hands-free',
        {},
        {
          audioFactory: (): PlaybackHandle => {
            const stop = jest.fn();
            const handle: { ended?: () => void } = {};
            stops.push(stop);
            playHandles.push(handle);
            return {
              play: async () => undefined,
              stop,
              onEnded: (cb) => {
                handle.ended = cb;
              },
            };
          },
        },
      );
      await h.loop.start();

      h.loop.armTypedTurn(1, { origin: 'user' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(2, { origin: 'user' });

      h.rpc.call.mockImplementationOnce(async () => ({
        success: true,
        data: { ok: true, audioBase64: '', mimeType: 'audio/mpeg' },
      }));
      h.loop.onTurnBoundary('Failed A.', tokenA);
      await flush();
      await flush();
      const tokenB = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      expect(retryTargetOf(h)).toEqual({ text: 'Failed A.', epoch: 1 });
      expect(h.store.toast()?.action).toBe('retry-speech');

      // User presses Retry on A while B's bump is pending.
      h.loop.retrySpeech();
      await flush();
      await flush();
      expect(playHandles).toHaveLength(1);
      expect(stops[0]).not.toHaveBeenCalled();

      // B speaks: retry audio stops and no retry record or toast remains.
      expect(h.loop.speakOpening('Working on B.', tokenB)).toBe('spoken');
      expect(stops[0]).toHaveBeenCalledTimes(1);
      expect(retryTargetOf(h)).toBeNull();
      expect(
        [...h.loop['replies'].values()].filter((record) => record.epoch === 1),
      ).toEqual([]);
      expect(h.store.toast()).toBeNull();
    });

    it('keeps a queued backend reply silent when a newer immediate user send bumps past it (Math.min path)', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();

      // Turn A is awaited at epoch 1; backend turn is queued behind A at epoch 1.
      h.loop.armTypedTurn(1, { origin: 'user', clientMessageId: 'msg-a' });
      const tokenA = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;
      h.loop.armTypedTurn(undefined, { origin: 'backend' });

      // A newer immediate user send (tap mode) bumps replyEpoch to 2 before the backend turn runs.
      h.store.setMicMode('tap');
      h.loop.armTypedTurn(2, { origin: 'user', clientMessageId: 'msg-c' });

      h.loop.onTurnBoundary('Reply to A.', tokenA);
      await flush();
      await flush();
      const tokenBackend = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      // Backend turn is promoted with Math.min(1, 2) === 1 !== 2, so its reply stays silent.
      h.loop.onTurnBoundary('Stale backend reply.', tokenBackend);
      await flush();
      await flush();
      const tokenC = h.onVoiceSend.mock.calls.at(-1)?.[0] as number;

      h.loop.onTurnBoundary('Reply to C.', tokenC);
      await flush();
      await flush();
      expect(synthesizedTexts(h)).toEqual(['Reply to C.']);
    });
  });

  describe('dropped-clip notices (B5)', () => {
    it('shows an info notice when a VAD-started hands-free clip is discarded as too short', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.frame('start');
      h.frame('discard');
      expect(h.store.toast()).toEqual(
        expect.objectContaining({ tone: 'info' }),
      );
    });

    it('shows an info notice when a VAD-started hands-free clip settles as noise or echo', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      await speakReply(h, 'The build finished and all tests passed.');
      await flush();

      h.frame('start');
      endUtteranceClip = clip('echo');
      h.frame('end');
      await h.transcribe('echo', 'build finished and all tests');
      expect(h.store.toast()).toEqual(
        expect.objectContaining({ tone: 'info' }),
      );
      expect(h.loop['playback'].hasPending).toBe(true);
    });

    it('does not overwrite an active error toast with a dropped-clip info notice', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.store.setToast({ message: 'Existing error.', tone: 'error' });
      h.frame('start');
      h.frame('discard');
      expect(h.store.toast()).toEqual({
        message: 'Existing error.',
        tone: 'error',
      });
    });

    it('keeps tap end-phrase submission silent of dropped-clip notices', async () => {
      const h = createHarness('tap');
      await h.loop.start();
      h.frame('start');
      endUtteranceClip = clip('first');
      h.frame('end');
      await h.transcribe('first', 'Check the build');

      h.frame('start');
      endUtteranceClip = clip('cue');
      h.frame('end');
      await h.transcribe('cue', 'خلاص');
      expect(h.submitDraft).toHaveBeenCalledWith('Check the build', 'voice');
      expect(h.store.toast()).toBeNull();
    });

    it('does not overwrite an active Undo toast with a dropped-clip info notice', async () => {
      const h = createHarness('hands-free');
      await h.loop.start();
      h.loop.editDraft('Draft to keep on undo');
      h.loop.cancelDraft();
      expect(h.store.toast()).toEqual({
        message: 'Draft discarded.',
        tone: 'info',
        action: 'undo',
      });

      h.frame('start');
      h.frame('discard');
      expect(h.store.toast()).toEqual({
        message: 'Draft discarded.',
        tone: 'info',
        action: 'undo',
      });
    });

    it.each([
      {
        label: '1-word English',
        spoken: 'The build finished and all tests passed.',
        echo: 'passed',
      },
      {
        label: '2-word English',
        spoken: 'The build finished and all tests passed.',
        echo: 'tests passed',
      },
      {
        label: '1-word Arabic',
        spoken: 'اكتمل البناء والاختبارات نجحت.',
        echo: 'الاختبارات',
      },
      {
        label: '2-word Arabic with diacritics and alef',
        spoken: 'اكتمل البناء والاختبارات نجحت.',
        echo: 'الإختبارات نَجَحَتْ',
      },
    ])(
      'drops 1-2 word echo over playback ($label) without cancelling playback',
      async ({ spoken, echo }) => {
        const h = createHarness('hands-free');
        await h.loop.start();
        await speakReply(h, spoken);
        await flush();

        h.frame('start');
        endUtteranceClip = clip('echo');
        h.frame('end');
        await h.transcribe('echo', echo);
        expect(h.submitDraft).not.toHaveBeenCalled();
        expect(h.loop['playback'].hasPending).toBe(true);
        expect(h.store.toast()).toEqual(
          expect.objectContaining({ tone: 'info' }),
        );
      },
    );

    it('shows a drop notice when autoFinishCheck sends an earlier draft after an empty snapshot', async () => {
      jest.useFakeTimers({ now: 100_000 });
      timersFaked = true;
      try {
        jest
          .spyOn(PcmCapture.prototype, 'snapshot')
          .mockReturnValue(clip('snap'));
        const h = createHarness('hands-free', { continueWindowMs: 5000 });
        h.store.setProvider({
          transcription: true,
          synthesis: true,
          stt: {
            providerId: 'local',
            providerLabel: 'Local',
            modelLabel: 'model',
            ready: true,
            status: 'Ready',
          },
          tts: {
            providerId: 'local',
            providerLabel: 'Local',
            modelLabel: 'voice',
            ready: true,
            status: 'Ready',
          },
        });
        await h.loop.start();
        h.frame('start');
        endUtteranceClip = clip('first');
        h.frame('end');
        await h.transcribe('first', 'Check the logs');
        expect(h.submitDraft).not.toHaveBeenCalled();

        h.frame('start');
        h.loop['pauseStartedAt'] = 1000;
        h.loop['startSnapshot'](1000);
        const snap = h.loop['activeSnapshot'];
        expect(snap).not.toBeNull();
        await h.transcribe('snap', '[music]');
        await snap?.promise;

        await jest.advanceTimersByTimeAsync(2000);
        await flush();
        expect(h.submitDraft).toHaveBeenCalledWith('Check the logs', 'voice');
        expect(h.store.toast()).toEqual(
          expect.objectContaining({ tone: 'info' }),
        );
      } finally {
        timersFaked = false;
        jest.useRealTimers();
      }
    });
  });
});
