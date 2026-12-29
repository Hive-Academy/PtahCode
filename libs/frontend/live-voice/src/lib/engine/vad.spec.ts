import { EnergyVad } from './vad';

const frame = (level: number): Float32Array =>
  new Float32Array(128).fill(level);

describe('EnergyVad', () => {
  it('ignores silence and noise below the floor', () => {
    const vad = new EnergyVad({ noiseFloor: 0.03, speechThreshold: 0.01 });
    expect(
      [0, 100, 200, 400].map((time) => vad.processFrame(frame(0.02), time)),
    ).toEqual([null, null, null, null]);
  });

  it('detects a sustained utterance after hangover', () => {
    const vad = new EnergyVad();
    expect(vad.processFrame(frame(0.1), 0)).toBeNull();
    expect(vad.processFrame(frame(0.1), 120)).toBe('start');
    expect(vad.processFrame(frame(0.1), 400)).toBeNull();
    expect(vad.processFrame(frame(0), 450)).toBeNull();
    expect(vad.processFrame(frame(0), 1749)).toBeNull();
    expect(vad.processFrame(frame(0), 1750)).toBe('end');
  });

  it('reports loud audio that is not yet speech as a pending onset', () => {
    const vad = new EnergyVad();
    expect(vad.isOnsetPending).toBe(false);
    vad.processFrame(frame(0.1), 0);
    expect(vad.isOnsetPending).toBe(true);
    expect(vad.processFrame(frame(0.1), 120)).toBe('start');
    expect(vad.isOnsetPending).toBe(false);
  });

  it('rejects a click shorter than the minimum utterance', () => {
    const vad = new EnergyVad({ speechStartMs: 0, minUtteranceMs: 250 });
    expect(vad.processFrame(frame(0.1), 0)).toBe('start');
    vad.processFrame(frame(0), 50);
    expect(vad.processFrame(frame(0), 1350)).toBe('discard');
  });

  it('applies a configured endpoint and clamps an unsafe one', () => {
    const vad = new EnergyVad({ speechStartMs: 0 });
    vad.setSilenceHangoverMs(1000);
    expect(vad.processFrame(frame(0.1), 0)).toBe('start');
    expect(vad.processFrame(frame(0), 400)).toBeNull();
    expect(vad.processFrame(frame(0), 1399)).toBeNull();
    expect(vad.processFrame(frame(0), 1400)).toBe('end');
  });

  it('requires sustained onset during playback', () => {
    const vad = new EnergyVad();
    expect(vad.processFrame(frame(0.1), 0, true)).toBeNull();
    expect(vad.processFrame(frame(0.1), 120, true)).toBeNull();
    expect(vad.processFrame(frame(0), 140, true)).toBeNull();
    expect(vad.processFrame(frame(0.1), 200, true)).toBeNull();
    expect(vad.processFrame(frame(0.1), 500, true)).toBe('start');
  });

  it.each([false, true])(
    'keeps onset through mid-band dips during playbackMode=%s',
    (playbackMode) => {
      const vad = new EnergyVad();
      const onset = playbackMode ? 300 : 120;
      expect(vad.processFrame(frame(0.1), 0, playbackMode)).toBeNull();
      expect(vad.processFrame(frame(0.01), 60, playbackMode)).toBeNull();
      expect(vad.processFrame(frame(0.1), 120, playbackMode)).toBe(
        playbackMode ? null : 'start',
      );
      if (!playbackMode) return;
      expect(vad.processFrame(frame(0.1), onset, playbackMode)).toBe('start');
    },
  );

  it.each([false, true])(
    'does not start from a stale onset after sustained mid-band noise during playbackMode=%s',
    (playbackMode) => {
      const vad = new EnergyVad();
      expect(vad.processFrame(frame(0.1), 0, playbackMode)).toBeNull();
      for (let time = 50; time < 2000; time += 50) {
        expect(vad.processFrame(frame(0.01), time, playbackMode)).toBeNull();
      }
      expect(vad.processFrame(frame(0.1), 2000, playbackMode)).toBeNull();
    },
  );

  it('requires a new onset after an utterance ends through mid-band hangover', () => {
    const vad = new EnergyVad();
    expect(vad.processFrame(frame(0.1), 0)).toBeNull();
    expect(vad.processFrame(frame(0.1), 120)).toBe('start');
    expect(vad.processFrame(frame(0.01), 400)).toBeNull();
    expect(vad.processFrame(frame(0.01), 1700)).toBe('end');
    expect(vad.processFrame(frame(0.1), 1710)).toBeNull();
  });

  it('resets onset when a frame falls below the noise floor', () => {
    const vad = new EnergyVad();
    expect(vad.processFrame(frame(0.1), 0)).toBeNull();
    expect(vad.processFrame(frame(0), 60)).toBeNull();
    expect(vad.processFrame(frame(0.1), 120)).toBeNull();
    expect(vad.processFrame(frame(0.1), 240)).toBe('start');
  });

  it('emits pause when silence starts inside an utterance and resume only after onset confirms', () => {
    const vad = new EnergyVad({ silenceHangoverMs: 1000 });
    expect(vad.processFrame(frame(0.1), 0)).toBeNull();
    expect(vad.consumePauseTransition()).toBeNull();
    expect(vad.processFrame(frame(0.1), 120)).toBe('start');
    expect(vad.consumePauseTransition()).toBeNull();

    // Silence begins at 450 ms: pause fires once carrying 450 ms.
    expect(vad.processFrame(frame(0), 450)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({ kind: 'pause', atMs: 450 });
    expect(vad.isPaused).toBe(true);
    expect(vad.pausedAt).toBe(450);

    // Continued silence does not re-emit pause.
    expect(vad.processFrame(frame(0), 600)).toBeNull();
    expect(vad.consumePauseTransition()).toBeNull();

    // Brief 20 ms click marks pause dirty without confirming resume, and emits a fresh pause when silence returns.
    expect(vad.processFrame(frame(0.1), 650)).toBeNull();
    expect(vad.consumePauseTransition()).toBeNull();
    expect(vad.isOnsetPending).toBe(true);
    expect(vad.isPauseDirty).toBe(true);
    expect(vad.processFrame(frame(0), 670)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({ kind: 'pause', atMs: 670 });
    expect(vad.isPaused).toBe(true);
    expect(vad.pausedAt).toBe(670);
    expect(vad.isPauseDirty).toBe(false);

    // Sustained speech confirms resume after 120 ms onset.
    expect(vad.processFrame(frame(0.1), 700)).toBeNull();
    expect(vad.isOnsetPending).toBe(true);
    expect(vad.consumePauseTransition()).toBeNull();
    expect(vad.processFrame(frame(0.1), 820)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({
      kind: 'resume',
      atMs: 700,
    });
    expect(vad.isPaused).toBe(false);
    expect(vad.isOnsetPending).toBe(false);

    // Subsequent pause carries the new pause timestamp until hangover ends the utterance.
    expect(vad.processFrame(frame(0), 1000)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({
      kind: 'pause',
      atMs: 1000,
    });
    expect(vad.processFrame(frame(0), 2000)).toBe('end');
    expect(vad.consumePauseTransition()).toBeNull();
    expect(vad.isPaused).toBe(false);
  });

  it('uses the playback onset rule for resume during playbackMode', () => {
    const vad = new EnergyVad({ silenceHangoverMs: 1000 });
    expect(vad.processFrame(frame(0.1), 0)).toBeNull();
    expect(vad.processFrame(frame(0.1), 120)).toBe('start');
    expect(vad.processFrame(frame(0), 400)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({ kind: 'pause', atMs: 400 });

    expect(vad.processFrame(frame(0.1), 500, true)).toBeNull();
    expect(vad.processFrame(frame(0.1), 620, true)).toBeNull();
    expect(vad.consumePauseTransition()).toBeNull();
    expect(vad.processFrame(frame(0.1), 800, true)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({
      kind: 'resume',
      atMs: 500,
    });
  });

  it('marks pause dirty on a sub-onset burst and emits a fresh pause when silence returns', () => {
    const vad = new EnergyVad({ silenceHangoverMs: 1000 });
    expect(vad.processFrame(frame(0.1), 0)).toBeNull();
    expect(vad.processFrame(frame(0.1), 120)).toBe('start');
    expect(vad.processFrame(frame(0), 400)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({ kind: 'pause', atMs: 400 });
    expect(vad.isPauseDirty).toBe(false);

    // 100 ms burst (< 120 ms onset): no resume, pause becomes dirty.
    expect(vad.processFrame(frame(0.1), 800)).toBeNull();
    expect(vad.consumePauseTransition()).toBeNull();
    expect(vad.isPauseDirty).toBe(true);
    expect(vad.isOnsetPending).toBe(true);
    expect(vad.processFrame(frame(0.1), 880)).toBeNull();
    expect(vad.consumePauseTransition()).toBeNull();
    expect(vad.isPauseDirty).toBe(true);

    // Silence returns at 900 ms: emits a fresh pause at 900 ms and clears dirty.
    expect(vad.processFrame(frame(0), 900)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({ kind: 'pause', atMs: 900 });
    expect(vad.pausedAt).toBe(900);
    expect(vad.isPauseDirty).toBe(false);
    expect(vad.processFrame(frame(0), 1899)).toBeNull();
    expect(vad.processFrame(frame(0), 1900)).toBe('end');
  });

  it('marks pause dirty on a sub-playback-onset burst (280 ms) and emits a fresh pause', () => {
    const vad = new EnergyVad({ silenceHangoverMs: 1000 });
    expect(vad.processFrame(frame(0.1), 0)).toBeNull();
    expect(vad.processFrame(frame(0.1), 120)).toBe('start');
    expect(vad.processFrame(frame(0), 400)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({ kind: 'pause', atMs: 400 });

    // 280 ms burst in playback mode (< 300 ms playback onset)
    expect(vad.processFrame(frame(0.1), 800, true)).toBeNull();
    expect(vad.processFrame(frame(0.1), 1060, true)).toBeNull();
    expect(vad.consumePauseTransition()).toBeNull();
    expect(vad.isPauseDirty).toBe(true);

    expect(vad.processFrame(frame(0), 1080, true)).toBeNull();
    expect(vad.consumePauseTransition()).toEqual({ kind: 'pause', atMs: 1080 });
    expect(vad.isPauseDirty).toBe(false);
  });
});
