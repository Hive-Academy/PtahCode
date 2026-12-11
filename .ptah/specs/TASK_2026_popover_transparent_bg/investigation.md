# TASK_2026_popover_transparent_bg — app-wide transparent popovers

Branch: `fix/popover-transparent-bg` · Host: Electron (`apps/ptah-electron`) ·
Renderer: `apps/ptah-extension-webview`

## Symptom

Every floating surface — popovers, dropdowns, menus, tooltips, autocomplete
panels — rendered with no background at all; page content showed through.
Reported 2026-12-06 on a light theme.

## Root cause

`background: var(--surface-3)` where `--surface-3` substitutes to an **invalid**
value is *invalid at computed-value time* (IACVT). CSS resolves such a property
to `unset` — fully transparent — and, critically, **does not fall back to an
earlier duplicate declaration in the same rule**.

Three facts combine into the bug:

1. **Every floating panel in the app shares one fill: `.surface-3`.**
   - `libs/frontend/ui/src/lib/native/popover/native-popover.component.ts:65`
   - `libs/frontend/ui/src/lib/native/dropdown/native-dropdown.component.ts:93`
   - `libs/frontend/ui/src/lib/native/autocomplete/native-autocomplete.component.ts:100`
   - `libs/frontend/ui/src/lib/overlays/dropdown/dropdown.component.ts:69-70`
   - `libs/frontend/ui/src/lib/overlays/popover/popover.component.ts:77,79`

   `.surface-3` is defined once, in `apps/ptah-extension-webview/src/styles.css`
   (pre-fix line 416), and resolves through `--surface-3`
   (pre-fix line 171):

   ```css
   --surface-3: color-mix(in oklch, oklch(var(--b3)) 86%, oklch(var(--b2)));
   ```

   No `var()` fallbacks. If `--b2`/`--b3` are undefined, the `color-mix()` is
   invalid and the popover paints transparent.

2. **The `:root` safety net for the daisyUI channel variables no longer exists.**
   `apps/ptah-extension-webview/tailwind.config.js:440` sets
   `themeRoot: '[data-theme=ptah-glass]'` (deliberately, to stop daisyUI's bare
   `:root` copy from outranking the deferred sheet). Consequence, verified
   against the built renderer sheet
   (`dist/apps/ptah-electron/renderer/styles.css`): only **five** blocks define
   `--b1` and all five are theme-scoped — `[data-theme=ptah-glass]` (+ its
   `prefers-color-scheme: dark` variant), `[data-theme=anubis]`,
   `[data-theme=anubis-light]`, `[data-theme=ptah-glass-light]`. There is **no
   `:root` definition of `--b1/--b2/--b3/--bc` anywhere in the eager sheet.**

   The other **32** of the app's 36 picker themes
   (`libs/frontend/core/src/lib/services/theme.service.ts:107-145`) get their
   channels only from the deferred `theme-extra.css`. That sheet is optional by
   design: `ThemeService.loadDeferredThemeSheet`
   (`theme.service.ts:504-530`) resolves its promise on **`error` as well as
   `load`**, with the comment *"The user gets `:root` (anubis) variables
   instead."* — a promise that stopped being true when `themeRoot` moved. The
   pre-paint loader in `apps/ptah-extension-webview/src/index.html:20-28,167`
   can miss for the same reasons, and a window served the extension host's
   fallback HTML never links the sheet at all.

   So: theme is one of the 32 + deferred sheet missing ⇒ **no channel variables
   ⇒ every `--surface-*` token IACVT ⇒ every popover transparent.**

3. **The guard that was supposed to catch this was dead code.**
   `styles.css` carried, in each surface rule:

   ```css
   background: oklch(var(--b3)); /* Electron fallback before color-mix. */
   background: var(--surface-3);
   ```

   A duplicate declaration is not a `var()` fallback. When the second
   declaration goes IACVT the property becomes `unset`; the first is never
   consulted. Both lines also depend on the same missing `--b3`.

### Secondary hole (same symptom class, independent of theme loading)

`.dropdown-content` is shipped by daisyUI with **no fill of its own**. It was
painted only by `[data-theme=anubis-light]` (`styles.css`, pre-fix line 2641)
and, when `data-glass=on`, by the glass `::after` recipe (pre-fix 3733-3749).
**Every other theme with glass off left it transparent** — reproduced on
`anubis`, `ptah-glass-light` and `winter` (see the measurement table).

## Evidence — measured in real Chromium, not jsdom

jsdom cannot compute `color-mix()`. Measurements were taken by loading the
**built** renderer sheet (`dist/apps/ptah-electron/renderer/styles.css`,
610 799 bytes, built 2026-12-06 17:43 — it contains the real daisyUI theme
output) into a headless Chromium with a DOM that mirrors each floating-panel
component, then reading `getComputedStyle(el).backgroundColor` and the
`::after` background layers across the theme × glass matrix.
Probe: `.ptah/tmp/popover-probe2.html`.

`backgroundColor`, before the fix:

| theme | glass | `.surface-3` popover | overlay-role `::after` fill | `.dropdown-content` | `.surface-1` card |
|---|---|---|---|---|---|
| `ptah-glass-light` | on | `oklch(0.907 0.031 301.75)` | `oklch(0.970 … / 0.9)` | — / `::after` ok | `oklch(0.970 … / 0.6)` |
| `ptah-glass-light` | off | `oklch(0.907 0.031 301.75)` | opaque | **`rgba(0, 0, 0, 0)`** | `oklch(0.944 …)` |
| `anubis` | on | `oklch(0.259 0.021 284.87)` | `oklch(0.189 … / 0.9)` | `::after` ok | `oklch(0.189 … / 0.5)` |
| `anubis` | off | `oklch(0.259 0.021 284.87)` | opaque | **`rgba(0, 0, 0, 0)`** | `oklch(0.217 …)` |
| any of the 32 deferred themes, sheet missing | on | **`rgba(0, 0, 0, 0)`** | **`none`** | **`rgba(0, 0, 0, 0)`** | **`rgba(0, 0, 0, 0)`** |
| any of the 32 deferred themes, sheet missing | off | **`rgba(0, 0, 0, 0)`** | **`none`** | **`rgba(0, 0, 0, 0)`** | **`rgba(0, 0, 0, 0)`** |

The last two rows are the bug: with the channel variables absent, every
surface **and** every glass `::after` fill collapses to nothing.

After adding the `:where(:root)` channel floor, re-measured in the same probe:

| theme | glass | `.surface-3` popover | change |
|---|---|---|---|
| `anubis` | on / off | `oklch(0.259365 0.0207655 284.872)` | **identical** to pre-fix |
| `ptah-glass-light` | on / off | `oklch(0.907037 0.0308065 301.75)` | **identical** to pre-fix |
| unstyled theme | on | `oklch(0.929 0.0009 219.94)`, `::after` `oklch(1 0 0 / 0.9)` | was transparent |
| unstyled theme | off | `oklch(0.929 0.0009 219.94)` | was transparent |

Every themed value is byte-for-byte unchanged; only the previously invisible
case changes.

### Hypotheses ruled out, with evidence

- **PR #1699 / `feat/command-center-rail`** — its `styles.css` diff adds only
  `--ptah-state-you` / `--ptah-state-tint`; whole-branch UI diff is 3 files /
  123 lines. Worktree not touched.
- **daisyUI v5 variable rename** — `package.json` pins `daisyui@^4.12.24`.
- **Chromium too old for `color-mix()`** — `electron@^44.4.3` ≈ Chromium 146.
- **Tailwind purging `.surface-3`** — present verbatim in the built sheet at
  lines 9006-9026. (`.elev-0` *is* purged, which is how `@layer components`
  tree-shaking was confirmed.)
- **`ptah-glass-light` missing theme variables** — fully defined in
  `tailwind.config.js:361+`; measured `--b1/--b2/--b3` all present.
- **The `data-composer-overlay` transparency rule** (`styles.css` pre-fix
  3767-3772) — 3 call sites, not app-wide.
- **A leaked `[popover]` UA reset or `ViewEncapsulation.None`** — every reset
  found is selector-scoped to its own component wrapper.
- **A recent regression on `main`** — no CSS/tailwind/token change on `main`
  since Dec 2, and that one was a single backdrop selector.

## The fix — central, three edits in one sheet

`apps/ptah-extension-webview/src/styles.css`

1. **Channel floor (new block, before the surfaces section).** A
   `:where(:root)` block defining the 20 daisyUI colour channels
   (`--p/--pc/--s/--sc/--a/--ac/--n/--nc/--b1/--b2/--b3/--bc/--in/--inc/--su/--suc/--wa/--wac/--er/--erc`)
   with daisyUI v4's `light` values — the same values as the `:root` block that
   opens `theme-extra.css`. This makes **every** `oklch(var(--bN))` in the
   renderer valid, so no surface, glass fill or `::after` recipe can ever go
   IACVT: tokens, component rules and the overlay `::after` are all fixed by
   this one block.

   `:where(:root)` is specificity **(0,0,0)** on purpose. A bare `:root` block
   would be (0,1,0) — a tie with `[data-theme=winter]` in `theme-extra.css`,
   broken by sheet order, which is exactly the incident the `themeRoot` comment
   in `tailwind.config.js:423-440` documents. At zero specificity every theme
   block outranks the floor regardless of which sheet loads first, which the
   re-measurement above confirms (themed values unchanged).

   Degradation target is the `light` theme, so an unthemed document renders a
   legible light UI, never invisible chrome.

2. **Removed the dead `background: oklch(var(--bN));` lines** from
   `.surface-1/.surface-2/.surface-3`, with a comment explaining why a
   duplicate declaration is not a `var()` fallback. They were a no-op that hid
   the failure.

3. **`.dropdown-content` floor** — `background: var(--surface-3)` on the
   existing unlayered `.dropdown-content` rule, theme-agnostic. Deliberately
   the lowest-priority fill: `bg-base-*` utilities and the glass `::after`
   recipe are emitted later in the sheet and still win.

No component, template or TypeScript source was changed — the fix is entirely
in tokens and the shared primitive, as required.

## The spec

`apps/ptah-extension-webview/src/app/surface-opacity.spec.ts` (new, 6 tests).
Source-text assertions, because jsdom reports `backgroundColor` as the literal
`var(--surface-3)` and cannot tell a valid token from an invalid one — the same
reason `design-tokens.spec.ts` recomputes mixes in `culori`. It pins the
invariant that actually broke:

1. a channel floor exists and covers `b1/b2/b3/bc`;
2. the floor is `:where(:root)`, and **no bare `:root` block defines `--b1`**
   (the regression that would repaint all 32 deferred themes);
3. every non-surface channel referenced by the `--surface-*` tokens is floored;
4. every channel referenced by the glass fill tokens
   (`--glass-fill-*`, `--glass-plate`, `--glass-tint`, `--glass-scrim-text`) is
   floored — overlay-role panels are `background: transparent` by design, so an
   invalid value there has no second line of defence;
5. the dead duplicate-declaration pattern is not reintroduced in
   `.surface-1/2/3`;
6. `.dropdown-content` has a `var(--surface-*)` floor.

**Verified to fail before the fix:** running the new spec against
`git show HEAD:apps/ptah-extension-webview/src/styles.css` gives
`Tests: 6 failed, 6 total`; against the fixed sheet, `6 passed`.

## Checks

| Check | Result | Log |
|---|---|---|
| `npx jest … --runTestsByPath` on the 5 stylesheet specs (`surface-opacity`, `elevation-tokens`, `design-tokens`, `glass-scrim`, `base-content-muted`) | **5 suites / 322 tests passed** | `.ptah/tmp/css-specs.log` |
| New spec against the pre-fix sheet (negative control) | **6 failed / 6** — the spec does catch the bug | — |
| `npm run verify -- -t lint,typecheck -p ptah-extension-webview` | **2 tasks: 2 succeeded**, exit code 0 (26.1 s) | `.ptah/tmp/verify-lint-typecheck.log` |
| `typecheck-templates` | **not run — not needed**, no template or `.ts` component changed (only CSS plus one new spec) | — |

No workspace-wide check, `build`, `serve` or `e2e` was run.

## Residual risk / follow-ups (not in this change)

- The comment in `ThemeService.loadDeferredThemeSheet` still claims a missing
  deferred sheet falls back to ":root (anubis) variables". The floor makes the
  failure benign, but the comment is stale and the fallback is now `light`, not
  `anubis`. Worth a doc-only follow-up.
- `libs/frontend/ui/src/lib/native/popover/native-popover.component.ts` and the
  native dropdown/autocomplete panels carry no `data-glass-surface="overlay"`,
  unlike their `overlays/*` counterparts, so they keep a flat `.surface-3` fill
  in glass mode instead of the blurred overlay recipe. That is a visual
  inconsistency, not a transparency bug, and is out of scope here.
- The legacy `[data-theme=anubis-light]` popover/dropdown safety nets
  (`styles.css` `.ptah-native-popover-panel, [class*='popover']…`) are now
  redundant. Left in place to keep this change minimal.
