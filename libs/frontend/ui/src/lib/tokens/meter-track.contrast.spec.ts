/**
 * TASK_2026_2460 F2: the `ok` (success) meter fill measured 2.85:1 against the dark
 * (anubis) meter track on the card surface, below WCAG 2.2 SC 1.4.11 (3:1). The fix
 * lowers the anubis `--ptah-meter-track` mix percent in ptah-tokens.css; this spec reads
 * that percent from the token source and checks every meter fill tone against the
 * composited track color, on every semantic surface. See contrast-measurements.md
 * (TASK_2026_2460_0bf2) for the pixel-sampled baseline this spec is pinned against.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// culori ships no types for its CommonJS entry; the two functions are typed below.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const culori = require('culori/require') as {
  parseHex: (hex: string) => { r: number; g: number; b: number };
  wcagContrast: (a: string, b: string) => number;
};

const CSS = readFileSync(join(__dirname, 'ptah-tokens.css'), 'utf8');
const GRAPHICS_AA = 3;

type Rgb = readonly [number, number, number];

/** anubis `--bc` (base-content) and base-100/200/300, from `tailwind.config.js`. */
const ANUBIS_BC = '#e8e6e1';
const ANUBIS_BASE_100: Rgb = [19, 19, 23]; // #131317
const ANUBIS_BASE_200: Rgb = [26, 26, 32]; // #1a1a20
const ANUBIS_BASE_300: Rgb = [36, 36, 48]; // #242430

/** Per-channel sRGB mix, matching a `color-mix(in oklch, ...)` of two opaque colors
 * closely enough for this check (verified below against the sampled baseline): oklch
 * mixing two colors of similar lightness tracks its sRGB-channel mix within ~1 unit. */
function mix(a: Rgb, b: Rgb, percentA: number): Rgb {
  const at = (i: number) => percentA * a[i] + (1 - percentA) * b[i];
  return [at(0), at(1), at(2)];
}

/**
 * anubis surfaces 0-3, from the `--surface-0..3` formulas in this file (`oklch(b1)`,
 * `color-mix(... b2 88%, b1)`, `oklch(b2)`, `color-mix(... b3 86%, b2)`).
 */
const ANUBIS_SURFACES: readonly Rgb[] = [
  ANUBIS_BASE_100,
  mix(ANUBIS_BASE_200, ANUBIS_BASE_100, 0.88),
  ANUBIS_BASE_200,
  mix(ANUBIS_BASE_300, ANUBIS_BASE_200, 0.86),
];

/**
 * Meter fill tones that can sit at a partial width against the track (`chart-geometry.ts`
 * `CHART_BG`). `err` always fills the bar to 100% (contrast-measurements.md), so it never
 * meets the track and is not part of this check.
 */
const ANUBIS_FILLS: Readonly<Record<string, string>> = {
  ok: '#16a34a',
  warn: '#f97316',
};

/** The `--ptah-meter-track` mix percent in the `[data-theme='anubis']` block. */
function anubisTrackPercent(): number {
  const start = CSS.indexOf(":root[data-theme='anubis'] {");
  expect(start).toBeGreaterThanOrEqual(0);
  const block = CSS.slice(start, CSS.indexOf('}', start));
  const match =
    /--ptah-meter-track:\s*color-mix\(in oklch, oklch\(var\(--bc\)\) (\d+)%, transparent\)/.exec(
      block,
    );
  if (!match) throw new Error('anubis --ptah-meter-track is missing or not a bc color-mix');
  return Number(match[1]) / 100;
}

/**
 * The browser composites `color-mix(in oklch, oklch(bc) p%, transparent)` over an opaque
 * background as a plain alpha blend of `bc` at alpha `p`: CSS Color 4 premultiplies by
 * alpha before interpolating, `transparent`'s premultiplied channels are zero in every
 * color space, so un-premultiplying after the mix recovers `bc`'s own channels unchanged,
 * at alpha `p`, regardless of the interpolation space. Verified below against the
 * pixel-sampled baseline.
 */
function trackOver(surface: Rgb, percent: number): Rgb {
  const bc = culori.parseHex(ANUBIS_BC);
  const blend = (channel: number, bcChannel: number) =>
    percent * bcChannel * 255 + (1 - percent) * channel;
  return [blend(surface[0], bc.r), blend(surface[1], bc.g), blend(surface[2], bc.b)];
}

function rgbStr(c: Rgb): string {
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

describe('anubis meter track contrast', () => {
  const percent = anubisTrackPercent();

  it('matches the pixel-sampled baseline within one channel level at the stock 22%', () => {
    // contrast-measurements.md sampled rgb(70,70,73) on surface-1 at the stock 22%.
    const [r, g, b] = trackOver(ANUBIS_SURFACES[1], 0.22);
    expect(Math.abs(r - 70)).toBeLessThanOrEqual(1);
    expect(Math.abs(g - 70)).toBeLessThanOrEqual(1);
    expect(Math.abs(b - 73)).toBeLessThanOrEqual(1);
  });

  it('pins the pre-fix baseline this task found: ok measured 2.85:1 at the stock 22%', () => {
    expect(culori.wcagContrast(ANUBIS_FILLS['ok'], rgbStr(trackOver(ANUBIS_SURFACES[1], 0.22)))).toBeCloseTo(
      2.85,
      1,
    );
  });

  it.each(Object.keys(ANUBIS_FILLS))('%s clears 3:1 against the fixed track on every surface', (tone) => {
    for (const surface of ANUBIS_SURFACES) {
      const track = trackOver(surface, percent);
      expect(culori.wcagContrast(ANUBIS_FILLS[tone], rgbStr(track))).toBeGreaterThanOrEqual(GRAPHICS_AA);
    }
  });
});
