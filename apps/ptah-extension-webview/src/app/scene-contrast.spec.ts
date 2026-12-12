import { dirname, join } from 'node:path';

// Resolve the internal drawing tokens beside the public entry point.
const scene = join(
  dirname(require.resolve('@ptah-extension/command-center')),
  'lib/scene',
);
const { NODE_THEMES, STATE_LOOK, BOOST_MAX, DARK_HALO_CAP, motionOf } =
  jest.requireActual<
    typeof import('../../../../libs/frontend/command-center/src/lib/scene/node-look')
  >(join(scene, 'node-look'));
const { formatHex } = require('culori/require');
const config = require('../../tailwind.config.js');
const themes: Record<
  string,
  Record<string, string>
> = config.daisyui.themes.find(
  (entry: object) => 'anubis' in entry && 'anubis-light' in entry,
);

function rgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function over(fg: number[], bg: number[], alpha: number): number[] {
  return fg.map((c, i) => c * alpha + bg[i] * (1 - alpha));
}

function luminance(color: number[]): number {
  const [r, g, b] = color.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg: number[], bg: number[]): number {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// Piecewise linear alpha between the three radial gradient stops.
function gradient(t: number, stop: number, start: number, mid: number): number {
  return t < stop
    ? start + ((mid - start) * Math.max(0, t)) / stop
    : (mid * Math.max(0, 1 - t)) / (1 - stop);
}

describe.each(['dark', 'light'] as const)('AC-C1 %s scene contrast', (mode) => {
  const theme = NODE_THEMES[mode];
  const css = themes[theme.name];
  const dark = mode === 'dark';
  const stage = rgb(theme.b2);
  const shadow = theme.shadow.split(',').map(Number);
  const plate = rgb(theme.b1);
  const stagePlate = over(plate, stage, 0.95);
  const silver = rgb(theme.silver);

  it('checks the live theme, ownership, gold, focus and plate text', async () => {
    const { CHILD_SILVER_INK } = await import('@ptah-extension/command-center');
    expect(Object.keys(STATE_LOOK)).toHaveLength(9);
    expect(BOOST_MAX).toBe(1.65);
    expect(formatHex(css['base-200'])).toBe(theme.b2);
    expect(formatHex(css['base-100'])).toBe(theme.b1);
    expect(formatHex(css['base-content'])).toBe(theme.bc);
    expect(formatHex(`oklch(${css['--bcm']})`)).toBe(theme.bcm);
    expect(CHILD_SILVER_INK[mode]).toBe(theme.silver);
    for (const color of [theme.silver, theme.gold, theme.rootGold, theme.bc]) {
      expect(contrast(rgb(color), stage)).toBeGreaterThanOrEqual(3);
    }
    for (const color of [theme.bc, theme.bcm]) {
      for (const bg of [plate, stagePlate]) {
        expect(contrast(rgb(color), bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(Object.entries(STATE_LOOK))(
    '%s clears every adjacent sample',
    (state, look) => {
      const ink = rgb(theme.ink[look.ink]);
      expect(css[`--state-ink-${look.ink}`]).toBe(theme.ink[look.ink]);
      expect(contrast(ink, stage)).toBeGreaterThanOrEqual(3);
      expect(contrast(rgb(theme.glyph), ink)).toBeGreaterThanOrEqual(3);
      expect(contrast(ink, plate)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, stagePlate)).toBeGreaterThanOrEqual(4.5);

      const r = 29;
      const peak = motionOf(
        look,
        look.motion === 'pulse' ? 800 : 1200,
        0,
        false,
        1,
      ).sc;
      const scale = peak * 1.04;
      const haloScale = peak * 1.06;
      const alpha = dark
        ? Math.min(DARK_HALO_CAP, look.glow * BOOST_MAX)
        : Math.min(1, look.lift * BOOST_MAX);

      // DPR 1 pixel centres relative to the node. Composite the cached halo
      // as one layer, then the bare body's only contribution outside r.
      function background(x: number, y: number, body = true): number[] {
        const hx = x / (r * haloScale);
        const hy = y / (r * haloScale);
        const radius = Math.hypot(hx, hy);
        let bg: number[];
        if (dark) {
          const glow = gradient((radius - 0.7) / 1.4, 0.35, 1, 0.42);
          bg = stage.map((c, i) => Math.min(255, c + ink[i] * glow * alpha));
        } else {
          const offset = Math.hypot(hx, hy - 0.34);
          const shade = gradient((offset - 0.5) / 1.2, 0.5, 0.18, 0.06);
          const wash = 0.55 * 0.12 * Math.max(0, 1.7 - radius);
          bg = over(over(ink, over(shadow, stage, shade), wash), stage, alpha);
        }
        if (!body) return bg;
        const dx = x / (r * scale) - 0.06;
        const dy = y / (r * scale) - 0.42;
        if (Math.hypot(dx / 1.25, (dy - 0.04) / 1.05) > 1) return bg;
        const contact = Math.max(0, (1.25 - Math.hypot(dx, dy)) / 1.05);
        return over(shadow, bg, contact * (dark ? 0.3 : 0.06) * look.dim);
      }

      const statusAlpha = dark && state === 'idle' ? 0.8 : 1;
      expect(
        contrast(over(ink, stage, statusAlpha), stage),
      ).toBeGreaterThanOrEqual(3);
      const lower = background(0.5, Math.round((r + 6) * scale) + 0.5, false);
      expect(contrast(ink, lower)).toBeGreaterThanOrEqual(3);

      function sweep(
        radius: number,
        width: number,
        color: number[],
        opacity = 1,
      ) {
        for (let degrees = 0; degrees < 360; degrees += 3) {
          if (Math.abs(degrees - 315) < 22) continue;
          const angle = (degrees * Math.PI) / 180;
          for (const side of [-1, 1]) {
            const distance = radius * scale + side * (width / 2 + 0.75);
            const bg = background(
              Math.round(distance * Math.cos(angle)) + 0.5,
              Math.round(distance * Math.sin(angle)) + 0.5,
            );
            const ratio = contrast(over(color, bg, opacity), bg);
            const onCanvas = over(plate, bg, 0.95);
            expect(contrast(ink, onCanvas)).toBeGreaterThanOrEqual(4.5);
            expect(contrast(rgb(theme.bcm), onCanvas)).toBeGreaterThanOrEqual(
              4.5,
            );
            expect(ratio).toBeGreaterThanOrEqual(3);
          }
        }
      }

      const width =
        state === 'idle'
          ? 1.5
          : ['unknown', 'cancelled'].includes(state)
            ? 2
            : 2.5;
      sweep(r + 6, width, ink, statusAlpha);
      sweep(r + 13, 1, silver);
      if (state === 'running') sweep(r + 10, 1.5, ink);
    },
  );
});
