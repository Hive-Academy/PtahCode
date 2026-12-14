# Context

Two follow-ups recorded in `follow-ups.md` (TASK_2026_2460_0bf2) after PR #1797 (plan-limit
card visual redesign), scoped by the parent coordinator into one PR for the next release.

## F1 — `formatResetSpan` rounds up across a unit boundary

`libs/shared/src/lib/utils/plan-limits/limits-format.ts:136` rounded the minute count with
`Math.round` before picking a unit, so a span just under a boundary (59m40s, 23h59m40s)
printed the next unit up (`1h`, `1d`). Fix: `Math.floor` instead of `Math.round`. One-line
change; `<1m` floor and the hour/day derivation already used `Math.floor`.

Added boundary-case tests to `limits-view.spec.ts` beside the existing "writes a compact
reset span" test: 40s, `MIN - 1`, `MIN`, `HOUR - 20s`, `HOUR`, `DAY - 20s`, `DAY`.

## F2 — the `success` fill measures 2.85:1 against the dark meter track

`contrast-measurements.md` (same task) measured the `anubis` (dark) theme's stock 22%
`--ptah-meter-track` mix at 2.85:1 against the `ok` (success) fill on the card surface
(`surface-1`), below WCAG 2.2 SC 1.4.11 (3:1 non-text contrast). `error` always fills the bar
to 100%, so it sits on the card surface, not the track, and needs no change (already
4.65:1/5.56:1). `anubis-light` already passes (4.60:1+) and is untouched.

### Decision: scope the fix to `[data-theme='anubis']`, not `data-theme-mode='dark'`

The existing `--ptah-meter-track` overrides in `ptah-tokens.css` are tuned per theme name
(stock `light` gets 16%, `anubis-light` gets 6%), not by `data-theme-mode`, because the right
percent differs per theme's base/content colors. Only `anubis` has a measured baseline; the
32 stock daisyUI dark themes (deferred/picker-only) were not measured, so a broad
`data-theme-mode='dark'` rule would apply an unverified value to them. Scoped the new rule to
`[data-theme='anubis']` only, matching the light-theme precedent.

### Decision: 15% (down from 22%)

Derived the browser's `color-mix(in oklch, oklch(bc) p%, transparent)` composited over an
opaque surface as a plain sRGB alpha blend of `--bc` at alpha `p` (CSS Color 4: mixing with
the `transparent` keyword keeps the other color's channels, scales only alpha). Verified this
model against the pixel-sampled baseline: blending anubis `--bc` (`#e8e6e1`) at 22% over
`surface-1` (`rgb(25,25,31)`) gives `rgb(70.5,70.1,73.7)`, matching the measured
`rgb(70,70,73)` almost exactly.

Used that model (via `culori`, already a project dependency) to scan alpha values 10-18%
against `surface-0..3` for the `ok` and `warn` fills (the two tones that can sit at a partial
width against the track). 15% clears 3:1 on every surface tested (worst case 3.18:1 on
`surface-3` for `ok`); `warn` and the other brighter tones (`info`, `primary`, `gold`) only
improve, since they are all lighter than the track and darkening the track increases their
contrast. No consumer of `--ptah-meter-track` regresses.

### Verification

Added `libs/frontend/ui/src/lib/tokens/meter-track.contrast.spec.ts`: reads the mix percent
from `ptah-tokens.css`, reconstructs the composited track color per the model above, and
asserts `ok`/`warn` clear 3:1 on `surface-0..3`. Pins the pre-fix 2.85:1 baseline as
documentation. This is a computed, CI-checked regression test, not a one-off screenshot
measurement, mirroring the existing `series-tokens.contrast.spec.ts` pattern.

A mandatory visual check (plan-limits design-preview harness, both themes, before/after)
still runs before the PR, per the product's Electron-first UI rules.

## Verification run so far

- `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/ui` — pass.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/shared,@ptah-extension/ui` — pass.
- No template changes, so `typecheck-templates` is not required.

## Remaining

- Independent code-logic review (different vendor) before first push.
- Mandatory visual check in Electron (both themes), screenshots posted to the approved
  `Abdallah-khalil/pr-assets-pr1799-cc-visual` repository.
- Commit, push, open PR against `main`, watch CI.
