/**
 * TASK_2026_2463_2138 — every `ptah-alert` tone must clear WCAG AA (4.5:1)
 * on the themes this app ships eagerly.
 *
 * ## The defect this guards
 *
 * daisyUI's `.alert-info`/`-success`/`-warning`/`-error` paint a full-opacity
 * tone (`oklch(var(--in)/1)` etc., see `node_modules/daisyui/dist/full.css`)
 * behind that tone's own `-content` text. Recomputed from the literal
 * `tailwind.config.js` sources with the same `culori` library
 * `base-content-muted.spec.ts` trusts for this exact kind of check:
 *
 * | tone    | anubis (fg=`-content`, bg=tone) | anubis-light |
 * |---------|----------------------------------|--------------|
 * | info    | 2.95:1 (FAIL)                    | 5.08:1       |
 * | success | 2.64:1 (FAIL)                    | 6.05:1       |
 * | warning | 6.61:1                           | 5.67:1       |
 * | error   | 3.87:1 (FAIL)                    | 4.12:1 (FAIL)|
 *
 * `styles.css` now keeps `base-content` as the alert text colour and tints
 * the surface with the tone (`color-mix(in oklch, <tone> <pct>%, <base-100>)`)
 * instead of painting it solid.
 *
 * This spec does NOT just recompute that formula in isolation — a code
 * review (TASK_2026_2463_2138) found that an earlier version of this file
 * still passed with the CSS fix deleted entirely, because it never looked
 * at `styles.css`. Instead it parses the actual `.alert.alert-<tone>` rules
 * out of `styles.css`, so reverting the fix (restoring a solid fill, or the
 * tone's own `-content` text) makes the regex below fail to match and the
 * suite fails loudly, and a weakened mix percentage is read from the file
 * and would fail the contrast assertion for real.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { oklch, interpolate, wcagContrast } from 'culori';

const TAILWIND_CONFIG = require('../../tailwind.config.js');

const AA_NORMAL = 4.5;
const STYLES_CSS = join(__dirname, '..', 'styles.css');

type ThemeSource = Record<string, string>;

const customThemes: Record<string, ThemeSource> = Object.assign(
  {},
  ...TAILWIND_CONFIG.daisyui.themes,
);

/** daisyUI's own CSS-variable short names for each tone. */
const TONE_VAR: Record<string, string> = {
  info: 'in',
  success: 'su',
  warning: 'wa',
  error: 'er',
};
const TONES = Object.keys(TONE_VAR) as Array<keyof typeof TONE_VAR>;

/** daisyUI base-layer CSS variables, mapped to their tailwind.config.js key. */
const BASE_VAR_TO_KEY: Record<string, string> = {
  '--b1': 'base-100',
  '--b2': 'base-200',
  '--b3': 'base-300',
};

/**
 * The shared `color: oklch(var(--bc))` rule covering all four `.alert-*`
 * tones. Fails to match if the fix is reverted to the tone's own
 * `-content` colour (daisyUI's original, contrast-failing behaviour).
 */
function readSharedTextColorRule(css: string): string {
  const pattern =
    /\.alert\.alert-info,\s*\.alert\.alert-success,\s*\.alert\.alert-warning,\s*\.alert\.alert-error\s*\{\s*color:\s*([^;]+);\s*\}/;
  const match = pattern.exec(css);
  if (!match) {
    throw new Error(
      'No shared ".alert.alert-<tone> { color: ... }" rule found in ' +
        'styles.css — the alert tone-contrast fix was moved, weakened or ' +
        'reverted; update this spec with it rather than deleting the guard.',
    );
  }
  return match[1].trim();
}

/**
 * The per-tone `background-color: color-mix(in oklch, <tone> <pct>%, <base>)`
 * rule. Returns the literal mix percentage parsed out of the file — not a
 * value this spec assumes — so a weakened percentage is caught for real.
 */
function readToneMixRule(
  css: string,
  tone: string,
): { pct: number; toneVar: string; baseVar: string } {
  const toneVar = TONE_VAR[tone];
  const pattern = new RegExp(
    `\\.alert\\.alert-${tone}\\s*\\{[^}]*background-color:\\s*color-mix\\(in oklch,\\s*oklch\\(var\\(--${toneVar}\\)\\)\\s*(\\d+(?:\\.\\d+)?)%,\\s*oklch\\(var\\((--\\w+)\\)\\)\\)`,
  );
  const match = pattern.exec(css);
  if (!match) {
    throw new Error(
      `No ".alert.alert-${tone} { background-color: color-mix(in oklch, ` +
        `oklch(var(--${toneVar})) <pct>%, oklch(var(<base>))); }" rule found ` +
        'in styles.css — the alert tone-contrast fix was moved, weakened or ' +
        'reverted; update this spec with it rather than deleting the guard.',
    );
  }
  return { pct: parseFloat(match[1]), toneVar, baseVar: match[2] };
}

/** `color-mix(in oklch, tone <pct>%, base <100-pct>%)`, culori direction-checked. */
function mixedBackground(base: string, tone: string, pct: number) {
  // culori's interpolate([a, b], mode)(t) returns `a` at t=0 and `b` at
  // t=1, so the base (t=0) must be first and the tone (t=1) second for
  // `t = pct / 100` to land on "pct% tone, (100-pct)% base" — the same
  // weighting `color-mix(in oklch, tone pct%, base (100-pct)%)` uses.
  return interpolate([base, tone], 'oklch')(pct / 100);
}

describe('ptah-alert tone fills', () => {
  const css = readFileSync(STYLES_CSS, 'utf8');
  const sharedColor = readSharedTextColorRule(css);

  it('keeps base-content as the alert text colour, not a tone -content colour', () => {
    expect(sharedColor).toBe('oklch(var(--bc))');
  });

  describe.each(['anubis', 'anubis-light'] as const)('theme "%s"', (name) => {
    const theme = customThemes[name];
    const bc = oklch(theme['base-content']);

    it.each(TONES)(`%s clears ${AA_NORMAL}:1 against the actual styles.css rule`, (tone) => {
      const { pct, toneVar, baseVar } = readToneMixRule(css, tone);
      const baseKey = BASE_VAR_TO_KEY[baseVar];
      if (baseKey === undefined) {
        throw new Error(`Unmapped base layer variable "${baseVar}" in the alert-${tone} rule.`);
      }
      const toneColor = theme[tone];
      const baseColor = theme[baseKey];
      expect(toneVar).toBe(TONE_VAR[tone]);

      const background = mixedBackground(baseColor, toneColor, pct);
      expect(wcagContrast(bc, background)).toBeGreaterThanOrEqual(AA_NORMAL);
    });
  });
});
