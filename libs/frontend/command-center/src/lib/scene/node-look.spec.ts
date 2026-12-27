import {
  BOOST_MAX,
  DARK_HALO_CAP,
  drawHalo,
  motionOf,
  nodePhase,
  STATE_LOOK,
} from './node-look';

describe('AC-S1 node looks', () => {
  it('has nine independent ring and badge cues and stable phases', () => {
    const looks = Object.values(STATE_LOOK);
    expect(looks).toHaveLength(9);
    expect(new Set(looks.map((l) => [l.ring, l.badge].join('/'))).size).toBe(9);
    expect(nodePhase('abc')).toBe(0.331);
    expect(nodePhase('cli:b')).not.toBe(nodePhase('cli:a'));
    for (const look of looks) {
      expect(motionOf(look, 700, 0.123, true, 1)).toEqual({
        f: look.reduced,
        sc: 1,
      });
      expect(motionOf(look, 0, 0, false, 0)).toEqual({ f: 1, sc: 1 });
    }
  });
  it('uses only the specified waves through 0.77 Hz, attenuated by calm', () => {
    for (let t = 0; t < 10000; t += 113) {
      const phase = 0.23;
      const cycle = (ms: number, p = phase) => 2 * Math.PI * (t / ms + p);
      const u = 0.5 - 0.5 * Math.cos(cycle(2400));
      const v = 0.5 - 0.5 * Math.cos(cycle(1600));
      const w =
        0.85 * Math.sin(cycle(1300)) +
        0.15 * Math.sin(cycle(4100, phase * 0.7));
      const running = motionOf(STATE_LOOK.running, t, phase, false, 0.5);
      expect(running.f).toBeCloseTo(0.8 + 0.2 * u, 10);
      expect(running.sc).toBeCloseTo(1 + 0.02 * u, 10);
      const pulse = motionOf(STATE_LOOK['awaiting input'], t, phase, false, 1);
      expect(pulse.f).toBeCloseTo(0.55 + 0.45 * v, 10);
      expect(pulse.sc).toBeCloseTo(1 + 0.06 * v, 10);
      expect(motionOf(STATE_LOOK.failed, t, phase, false, 1).f).toBeCloseTo(
        0.87 + 0.13 * w,
        10,
      );
    }
  });
  it('blends the final 1.5 seconds of failed flicker into the static glow', () => {
    const look = STATE_LOOK.failed;
    const sample = (age: number) => motionOf(look, 3200, 0.15, false, 1, age).f;
    const flicker = sample(0);
    expect(sample(8500)).toBe(flicker);
    expect(sample(9250)).toBeCloseTo((look.reduced + flicker) / 2, 10);
    expect(sample(9999)).toBeCloseTo(look.reduced, 6);
    expect(sample(10000)).toBe(look.reduced);
    expect(sample(60000)).toBe(look.reduced);
  });

  it('adds hover and selection once and caps dark emission', () => {
    const ctx = {
      save: jest.fn(),
      restore: jest.fn(),
      drawImage: jest.fn(),
    } as unknown as CanvasRenderingContext2D;
    const img = document.createElement('canvas');
    expect(BOOST_MAX).toBe(1.65);
    for (const theme of ['light', 'dark'] as const) {
      drawHalo(
        ctx,
        img,
        0,
        0,
        29,
        STATE_LOOK.running,
        theme,
        { f: 1, sc: 1.04 },
        1,
        true,
      );
      expect(ctx.globalAlpha).toBeCloseTo(
        theme === 'light' ? 0.3 * 1.65 : DARK_HALO_CAP,
      );
      expect(ctx.globalCompositeOperation).toBe(
        theme === 'light' ? 'source-over' : 'lighter',
      );
    }
    expect(DARK_HALO_CAP).toBe(0.45);
  });
});
