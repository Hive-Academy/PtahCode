/**
 * TASK_2026_2463_2138 — every `ptah-alert` tone must clear WCAG AA (4.5:1)
 * on every theme this app ships (the picker's `DAISYUI_THEMES`).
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
 * the surface with the tone (`color-mix(in oklab, <tone> <pct>%, <base-100>)`)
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
 *
 * CSS comments are stripped before any rule is read, so a rule that is
 * commented out (and so ignored by the browser) is not found either; the
 * last block of this file proves that. Every theme in the picker is
 * measured against the rule that actually applies to it: a
 * `[data-theme='<name>'] .alert.alert-<tone>` override when one exists
 * (Aqua, whose base-content clears only 4.73:1 on its own base-100),
 * otherwise the shared rule. Built-in daisyUI palettes come from
 * `daisyui/dist/themes.css`, the exact sheet project.json ships as
 * `theme-extra`.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { interpolate, wcagContrast } from 'culori';
import { DAISYUI_THEMES } from '@ptah-extension/core';

const TAILWIND_CONFIG = require('../../tailwind.config.js');

const AA_NORMAL = 4.5;
const STYLES_CSS = join(__dirname, '..', 'styles.css');
// Resolved from package.json: Jest's moduleNameMapper stubs `.css` requests.
const DAISY_THEMES_CSS = join(
  dirname(require.resolve('daisyui/package.json')),
  'dist',
  'themes.css',
);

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

/** The palette keys this spec reads, with their daisyUI CSS variable. */
const PALETTE_VARS: Record<string, string> = {
  'base-100': '--b1',
  'base-200': '--b2',
  'base-300': '--b3',
  'base-content': '--bc',
  info: '--in',
  success: '--su',
  warning: '--wa',
  error: '--er',
};

/** Remove CSS comments: the browser ignores any rule inside one. */
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The shared `color: oklch(var(--bc))` rule covering all four `.alert-*`
 * tones. Fails to match if the fix is reverted to the tone's own
 * `-content` colour (daisyUI's original, contrast-failing behaviour).
 * Pass comment-stripped CSS.
 */
function readSharedTextColorRule(css: string): string {
  const pattern =
    /(?:^|\})\s*\.alert\.alert-info,\s*\.alert\.alert-success,\s*\.alert\.alert-warning,\s*\.alert\.alert-error\s*\{\s*color:\s*([^;]+);\s*\}/;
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

interface ToneMixRule {
  pct: number;
  toneVar: string;
  baseVar: string;
}

/**
 * The `<scope>.alert.alert-<tone> { background-color: color-mix(in oklab,
 * <tone> <pct>%, <base>) }` rule, or `undefined` when there is none. The
 * selector must start the rule, so the unscoped lookup never matches a
 * theme-scoped override. Pass comment-stripped CSS.
 */
function findToneMixRule(
  css: string,
  tone: string,
  scope = '',
): ToneMixRule | undefined {
  const pattern = new RegExp(
    `(?:^|\\})\\s*${escapeRegExp(scope)}\\.alert\\.alert-${tone}\\s*\\{[^}]*background-color:\\s*color-mix\\(in oklab,\\s*oklch\\(var\\(--(\\w+)\\)\\)\\s*(\\d+(?:\\.\\d+)?)%,\\s*oklch\\(var\\((--\\w+)\\)\\)\\)`,
  );
  const match = pattern.exec(css);
  if (!match) return undefined;
  return { toneVar: match[1], pct: parseFloat(match[2]), baseVar: match[3] };
}

/**
 * The unscoped per-tone rule. Returns the literal mix percentage parsed out
 * of the file — not a value this spec assumes — so a weakened percentage is
 * caught for real.
 */
function readToneMixRule(css: string, tone: string): ToneMixRule {
  const rule = findToneMixRule(css, tone);
  if (!rule) {
    throw new Error(
      `No ".alert.alert-${tone} { background-color: color-mix(in oklab, ` +
        `oklch(var(--${TONE_VAR[tone]})) <pct>%, oklch(var(<base>))); }" rule found ` +
        'in styles.css — the alert tone-contrast fix was moved, weakened or ' +
        'reverted; update this spec with it rather than deleting the guard.',
    );
  }
  return rule;
}

/** The rule that paints `tone` alerts under `theme`: its override, else the shared one. */
function effectiveToneMixRule(
  css: string,
  theme: string,
  tone: string,
): ToneMixRule {
  return (
    findToneMixRule(css, tone, `[data-theme='${theme}'] `) ??
    readToneMixRule(css, tone)
  );
}

/**
 * A built-in theme's palette as daisyUI ships it: the computed variables in
 * `daisyui/dist/themes.css` (including the generated `--bc`, `--b2`, `--b3`).
 */
function readBuiltInPalette(
  themesCss: string,
  name: string,
): ThemeSource | undefined {
  const block = new RegExp(
    `\\[data-theme=${escapeRegExp(name)}\\]\\s*\\{([^}]*)\\}`,
  ).exec(themesCss);
  if (!block) return undefined;
  const vars = new Map<string, string>();
  for (const declaration of block[1].split(';')) {
    const colon = declaration.indexOf(':');
    if (colon > 0) {
      vars.set(
        declaration.slice(0, colon).trim(),
        declaration.slice(colon + 1).trim(),
      );
    }
  }
  const palette: ThemeSource = {};
  for (const [key, cssVar] of Object.entries(PALETTE_VARS)) {
    const value = vars.get(cssVar);
    if (value === undefined) return undefined;
    palette[key] = `oklch(${value})`;
  }
  return palette;
}

/** `color-mix(in oklab, tone <pct>%, base <100-pct>%)`, culori direction-checked. */
function mixedBackground(base: string, tone: string, pct: number) {
  // culori's interpolate([a, b], mode)(t) returns `a` at t=0 and `b` at
  // t=1, so the base (t=0) must be first and the tone (t=1) second for
  // `t = pct / 100` to land on "pct% tone, (100-pct)% base" — the same
  // weighting `color-mix(in oklab, tone pct%, base (100-pct)%)` uses.
  return interpolate([base, tone], 'oklab')(pct / 100);
}

/** WCAG contrast of `theme`'s base-content on its `tone` alert under `css`. */
function alertContrast(
  css: string,
  name: string,
  theme: ThemeSource,
  tone: string,
): number {
  const { pct, toneVar, baseVar } = effectiveToneMixRule(css, name, tone);
  expect(toneVar).toBe(TONE_VAR[tone]);
  const baseKey = BASE_VAR_TO_KEY[baseVar];
  if (baseKey === undefined) {
    throw new Error(
      `Unmapped base layer variable "${baseVar}" in the alert-${tone} rule.`,
    );
  }
  return wcagContrast(
    theme['base-content'],
    mixedBackground(theme[baseKey], theme[tone], pct),
  );
}

const RAW_CSS = readFileSync(STYLES_CSS, 'utf8');
const THEMES_CSS = readFileSync(DAISY_THEMES_CSS, 'utf8');

/** Every theme the picker exposes, paired with the palette that ships for it. */
const SHIPPED_THEMES: ReadonlyArray<readonly [string, ThemeSource]> =
  DAISYUI_THEMES.map(({ name }) => {
    const palette = customThemes[name] ?? readBuiltInPalette(THEMES_CSS, name);
    if (palette === undefined) {
      throw new Error(
        `Theme '${name}' is listed in DAISYUI_THEMES but has no palette in ` +
          'tailwind.config.js or daisyui/dist/themes.css.',
      );
    }
    return [name, palette] as const;
  });

describe('ptah-alert tone fills', () => {
  const css = stripCssComments(RAW_CSS);
  const sharedColor = readSharedTextColorRule(css);

  it('keeps base-content as the alert text colour, not a tone -content colour', () => {
    expect(sharedColor).toBe('oklch(var(--bc))');
  });

  describe.each(SHIPPED_THEMES)('theme "%s"', (name, theme) => {
    it.each(TONES)(
      `%s clears ${AA_NORMAL}:1 against the actual styles.css rule`,
      (tone) => {
        expect(alertContrast(css, name, theme, tone)).toBeGreaterThanOrEqual(
          AA_NORMAL,
        );
      },
    );
  });
});

describe('ptah-alert tone fills: commented-out rules do not count', () => {
  /** `RAW_CSS` with the first occurrence of `rule` wrapped in a CSS comment. */
  function commentOut(rule: RegExp): string {
    const match = rule.exec(RAW_CSS);
    if (!match) throw new Error(`Rule ${rule} not found in styles.css.`);
    return RAW_CSS.replace(match[0], `/* ${match[0]} */`);
  }

  it('fails when the shared text-colour rule is commented out', () => {
    const mutated = commentOut(
      /\.alert\.alert-info,\s*\.alert\.alert-success,\s*\.alert\.alert-warning,\s*\.alert\.alert-error\s*\{[^}]*\}/,
    );
    expect(() => readSharedTextColorRule(stripCssComments(mutated))).toThrow(
      /No shared ".alert.alert-<tone> \{ color: ... \}" rule/,
    );
  });

  it('fails when a shared tone fill rule is commented out', () => {
    const mutated = commentOut(/\n\.alert\.alert-success\s*\{[^}]*\}/);
    expect(() => readToneMixRule(stripCssComments(mutated), 'success')).toThrow(
      /No ".alert.alert-success \{ background-color/,
    );
  });

  it('fails when the Aqua override is commented out', () => {
    const aqua = SHIPPED_THEMES.find(([name]) => name === 'aqua')?.[1];
    if (aqua === undefined) throw new Error('Aqua is not in DAISYUI_THEMES.');
    const mutated = stripCssComments(
      commentOut(/\[data-theme='aqua'\] \.alert\.alert-error\s*\{[^}]*\}/),
    );
    expect(alertContrast(mutated, 'aqua', aqua, 'error')).toBeLessThan(
      AA_NORMAL,
    );
  });
});
