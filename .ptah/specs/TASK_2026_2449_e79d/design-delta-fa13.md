# Design delta — FA-13 "Clear finished (N)" (D25, D26)

Scope: one new state added to the approved two-level session tree design. No other section
changed.

## What changed

| File | Section | Change |
|---|---|---|
| `design-spec.md` | §5 Interaction and state map | New row "Clear finished (FA-13, D25, D26)": placement (last menu section, directly above "Close session", `canvas-rail-card.component.ts:414-424`), item markup (same `ptahButton ghost sm compact` menu item, `data-action="clear-finished"`, `aria-haspopup="dialog"` as Rename `:333`), visibility (parent with N ≥ 1 finished child tiles only; absent, not disabled, elsewhere), keyboard path (D17: row → Tab → kebab → Enter → arrows → Enter), confirm (reuses `ConfirmationDialogService.confirm()` / `ptah-confirmation-dialog`, called like `TabManagerService.closeTab`, `tab-manager.service.ts:1515-1523`), cancel focus (kebab), confirm flow (recompute set, close one tab at a time, sequential per-tab confirms kept), focus after (parent row), no height change |
| `design-spec.md` | §11 Copy | Three rows: menu item label + `title`; confirm title / message / buttons (`Keep Open` / `Close`, `confirmStyle: 'error'`, same as `closeTab`); live-region texts incl. `Closed {k} of {N} finished sessions` and `No finished sessions to close` |
| `prototype/index.html` | CSS, markup, script | Row actions menu (popover look of `native-popover.component.ts:65` + card menu `w-60`), Clear finished item, confirm modal (look of `confirmation-dialog.component.ts:38-89`), keyboard + focus return, URL states `menu=<id>`, `confirm=<id>`. Other kebab items are shown for context only and are not modelled |
| `prototype/README.md` | Open, What it models, Screenshots | New URL parameters, FA-13 bullet, two screenshot rows, capture script |

## Screenshots (Electron "Ptah Dev", CDP 9333, 1320 × 860, existing dist build)

- `prototype/screenshots/proto-clear-finished-dark.png` / `proto-clear-finished-light.png` — the
  Orchestrator row's actions menu, focus on "Clear finished (2)" directly above "Close session".
- `prototype/screenshots/proto-clear-finished-confirm-dark.png` /
  `proto-clear-finished-confirm-light.png` — confirm "Close 2 finished sessions?", Keep Open
  focused, Close in `btn-error`.

Two images per theme: the menu closes when the confirm opens, so one frame cannot show both
truthfully.

Checks in Electron (`.ptah/tmp/rail-tree/shots-fa13.json`): Tab from the parent row lands on
"Session actions for Orchestrator…"; menu items `Open beside | Rename | Switch to compact view |
Clear finished (2) | Close session`; confirm opens with focus on Keep Open; Escape returns focus to
the kebab; Close announces `Closed 2 finished sessions` and focuses the `orch` row; card heights
128 px before and after; the item is absent on a child row (`des`) and a leaf root (`scr`).

## Contrast (WCAG 2.2 AA, 1.4.3 text 4.5:1; script `.ptah/tmp/rail-tree/contrast-fa13.cjs`)

| Pair | Dark | Light |
|---|---|---|
| Menu item `base-content` on `--surface-3` | 12.43 | 12.67 |
| Confirm title `base-content` on `base-100` | 15.71 | 15.39 |
| Confirm message `base-content-muted` on `base-100` | 13.07 | 6.49 |
| `Close` label `error-content` on `error` (`#2a0505`/`#ff6b6b`, `#ffffff`/`#cf3a3a`) | 6.74 | 4.86 |

All pass. Glass mode (blur) is off in the prototype; the existing dialog and menu glass rules apply
unchanged.

## D26 validation

D26 is right: a kebab item keeps every card and row height unchanged (AC-4.10), sits in the
existing D17 order (row → kebab → item) without a new tab stop on every parent, works the same in
the 352 px, dense and 56 px forms where a visible row button has no room, and puts a bulk
destructive action behind the same menu-plus-confirm pattern as "Close session" — a visible
button would trade those for discoverability, which the `(N)` count in the label partly restores.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Item directly above "Close session", in the last menu section | above / below Close session; own section | Brief: next to Close session; keeps the single-session Close as the last item, as today (`canvas-rail-card.component.ts:414-424`) | yes |
| Item absent (not `aria-disabled`) when N = 0 or not a parent | absent / disabled with reason | AC-13.1 "do not show it"; D26 "shown only on a parent row with N ≥ 1" | yes |
| Confirm buttons `Keep Open` / `Close`, `confirmStyle: 'error'` | reuse closeTab labels / new labels | `tab-manager.service.ts:1520-1522`; brief: no new dialog style | yes |
| Cancel focuses the kebab explicitly | rely on dialog opener-restore / explicit | AC-13.3; the opener is the menu item, which is removed when the menu closes (`confirmation-dialog.component.ts:27-33` restores to the opener) | yes |
| Empty set at confirm announces `No finished sessions to close` | silent / message | AC-13.4 recomputes at confirm; AC-13.5 covers only N ≥ 1 | yes |
| Confirm message does not promise later resume | add "resume from Previous sessions" / omit | No code evidence read for this delta that closed child sessions stay listed there | yes |
