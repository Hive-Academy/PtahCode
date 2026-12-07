import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * TASK_2026_popover_transparent_bg — a floating surface must never be able to paint transparent.
 *
 * WHY THIS IS A SOURCE-TEXT SPEC AND NOT A RENDER TEST
 * The failure is `color-mix()` over an undefined custom property. jsdom does
 * not implement `color-mix()` and reports `backgroundColor` as the literal
 * `var(--surface-3)`, so it cannot tell a valid token from an invalid one;
 * `design-tokens.spec.ts` recomputes the mixes in `culori` for the same
 * reason. What is checkable — and what actually broke — is the INVARIANT:
 * every daisyUI channel variable that a surface fill depends on has a
 * document-wide definition, so `var()` substitution can never produce an
 * invalid value.
 *
 * THE BUG THIS PINS
 * `background: var(--surface-3)` where `--surface-3` substitutes to an invalid
 * value is "invalid at computed-value time": the property resolves to `unset`,
 * i.e. fully transparent, and an earlier duplicate declaration in the same
 * rule is NOT consulted. Measured in Electron's Chromium against the built
 * renderer sheet: with `--b1/--b2/--b3` undefined, every popover, dropdown,
 * autocomplete panel, drawer, tooltip and card computed
 * `rgba(0, 0, 0, 0)` and every glass `::after` fill computed `none`.
 */

const css = readFileSync(join(__dirname, '..', 'styles.css'), 'utf8');

/** The `:where(:root)` channel floor, which cannot outrank any theme block. */
const CHANNEL_FLOOR =
  /:where\(:root\)\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? '';

/** Channel variables the floor defines, e.g. `b1`, `bc`, `n`. */
const FLOORED_CHANNELS = new Set(
  [...CHANNEL_FLOOR.matchAll(/--([a-z0-9]+):/g)].map((m) => m[1]),
);

/** Body of the `:root, [data-theme]` block that defines the surface tokens. */
const SURFACE_TOKEN_BLOCK =
  /:root,\s*\[data-theme\]\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';

/** Declarations whose value is a floating-surface fill. */
const GLASS_FILL_DECLARATIONS = [
  ...css.matchAll(/--glass-(?:fill-[a-z]+|plate|tint|scrim-text):([^;]+);/g),
].map((m) => m[1]);

function channelsReferencedIn(text: string): string[] {
  return [...text.matchAll(/var\(--([a-z0-9]+)(?=[,)])/g)].map((m) => m[1]);
}

describe('floating surfaces can never compute transparent', () => {
  it('ships a channel floor so no surface token can be invalid-at-computed-value-time', () => {
    expect(CHANNEL_FLOOR).not.toBe('');
    for (const channel of ['b1', 'b2', 'b3', 'bc']) {
      expect(FLOORED_CHANNELS).toContain(channel);
    }
  });

  it('keeps the floor at zero specificity so every theme block outranks it', () => {
    // A bare `:root` block here would be (0,1,0) — a tie with
    // `[data-theme=winter]` from the deferred `theme-extra.css`, decided by
    // sheet order, which repaints all 32 deferred themes as `light`. See the
    // `themeRoot` comment in tailwind.config.js.
    expect(css).toContain(':where(:root) {');
    const bareRootChannelBlock =
      /(^|\n):root\s*\{[^}]*--b1:/.exec(css)?.[0] ?? '';
    expect(bareRootChannelBlock).toBe('');
  });

  it('floors every daisyUI channel the surface tokens depend on', () => {
    expect(SURFACE_TOKEN_BLOCK).toMatch(/--surface-3:/);
    const referenced = channelsReferencedIn(SURFACE_TOKEN_BLOCK).filter(
      (name) => !name.startsWith('surface'),
    );
    expect(referenced.length).toBeGreaterThan(0);
    for (const channel of referenced) {
      expect(FLOORED_CHANNELS).toContain(channel);
    }
  });

  it('floors every daisyUI channel the glass overlay fills depend on', () => {
    // Overlay-role panels are `background: transparent` BY DESIGN and put the
    // real fill on `::after` via these tokens, so an invalid value here is a
    // see-through popover with no second line of defence at all.
    expect(GLASS_FILL_DECLARATIONS.length).toBeGreaterThan(0);
    for (const value of GLASS_FILL_DECLARATIONS) {
      for (const channel of channelsReferencedIn(value)) {
        if (channel.startsWith('glass')) continue;
        expect(FLOORED_CHANNELS).toContain(channel);
      }
    }
  });

  it('does not reintroduce the dead duplicate-declaration "fallback" pattern', () => {
    // `background: oklch(var(--b3)); background: var(--surface-3);` reads like
    // a fallback and is not one: IACVT skips to `unset`, never to the previous
    // declaration. Keeping it hid this bug for as long as it existed.
    for (const surface of ['surface-1', 'surface-2', 'surface-3']) {
      const rule = new RegExp(
        `\\.${surface}\\s*\\{([\\s\\S]*?)\\}`,
      ).exec(css)?.[1];
      expect(rule).toBeDefined();
      expect(rule).not.toMatch(/background:\s*oklch\(var\(--b\d\)\);/);
    }
  });

  it('gives .dropdown-content a theme-agnostic opaque floor', () => {
    // daisyUI ships `.dropdown-content` with no fill; only anubis-light and
    // `data-glass=on` used to paint it.
    const rule = /\n\.dropdown-content\s*\{([\s\S]*?)\n\}/.exec(css)?.[1];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/background:\s*var\(--surface-\d\)/);
  });
});
