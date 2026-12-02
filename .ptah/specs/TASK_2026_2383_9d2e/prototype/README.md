# Prototype - review run detail pane (TASK_2026_2383_9d2e)

Open `index.html` in a browser (no build). Deep link: `index.html#state=failed&theme=light&w=1280&full=1`
(`state`: empty, loading, error, queued, running, failed, partial, legacy, succeeded; `theme`: dark|light; `w`: auto or px; `full=1` expands panes for screenshots).
Controls: state buttons, theme toggle, window-width select and slider (the three panes re-tier from the frame width), Expand panes. Escape closes the detail.
Covers: populated (failed, partial, succeeded), empty, loading, error, queued, running (live timer), legacy (no usage / lane / stop), dark and light, 768 (list + detail), 1280, 1920, and < 768 single pane (set width 400).

## Status of this prototype

It is a static illustration with hand-written HTML. It is NOT the Angular component library: `ptah-status`, `ptah-alert`, `ptah-stat`, `ptah-ring`, `ptah-donut`, `ptah-meter`, `ptahBadge` are re-drawn with CSS that mirrors their documented look. Icons are simplified redraws of the lucide icons named in `design-spec.md` 5.1 (lucide is not loaded in a static file). Real component rendering (glyph shapes, sr text of `ptah-stat`) must be confirmed in the Electron visual review.

## Project rules `[project-rule]` (with sources)

| Rule | Source |
| --- | --- |
| Theme tokens: ptah-glass / ptah-glass-light colours, state inks, `--bcm` | `apps/ptah-extension-webview/tailwind.config.js` (themes at lines ~316-420) |
| `surface-1` pane, `surface-2` tile/card, `surface-1` = 88% base-200 over base-100 | `apps/ptah-extension-webview/src/styles.css` `--surface-*` |
| Secondary text = `base-content-muted`; state inks for status text | `tailwind.config.js` colors block |
| Tinted callout fill (16% tone) with `base-content` text | `styles.css` `:root[data-glass='on'] .alert:is(...)` |
| Status glyph shapes differ per ink (colour is never the only cue) | `libs/frontend/ui/src/lib/badge/status.component.ts` doc comment |
| Intrinsic `auto-fit minmax(min(X,100%),1fr)` grids | `libs/frontend/ui/src/lib/patterns/card-grid/card-grid.directive.ts` |
| Pane tiers 768 / 1200 px by viewport media query (no container queries) | `libs/frontend/ui/src/lib/surfaces/inbox-layout.component.ts` |
| One primary action (Rerun dry run); live rerun ghost | existing `review-run-detail.component.ts` + skill rule |
| Existing strings, `data-testid`s, usage format ("≥", "—", sr text) | `review-run-detail.component.ts`, `review-usage-format.ts`, `parity-inventory.md` |
| `Esc` closes; stage cards in seconds | parity rows 2 and 29 |

## Lane-proposed constraints

- [lane-proposed] Repositories pane shown only at window width >= 1800 px; below it the repository filter is a select in the list header.
- [lane-proposed] List pane width 280 / 300 / 320 px at 768 / 1024 / 1280 px; page cap 1920 px; page padding 16 px below 1024 px.
- [lane-proposed] Grid minimums: tiles 9rem, charts 20rem, stage cards 17rem, lens cards 22rem.
- [lane-proposed] Cause classes, labels, icons, tones and detail copy (design-spec 5.1); causes grouped by (class, reset time) in the summary.
- [lane-proposed] Charts use state-ink variables (not tone hues) as mark colours.
- [lane-proposed] Callout secondary text uses `base-content`, not `base-content-muted` (measured: fails on anubis-light err fill).
- [lane-proposed] Coverage notes collapse into a disclosure when more than 4.
- [lane-proposed] Live lane limit state ("now") is not shown.

## Screenshots (`screenshots/`, rendered headless in Chromium from this file, not in the Electron app)

`1280-dark-failed.png`, `1280-light-partial.png`, `1920-light-failed.png`, `1920-dark-partial.png`, `1920-dark-running.png`, `768-light-failed.png`.
Not captured: empty/loading/error/legacy/queued screenshots (switchable in the prototype), and the Electron-hosted render (the Electron visual review owns it).

## Gate 1.7

Pending: the cross-side reviewer (kimi lane, lane-review mode) must return APPROVED before implementation starts.
