# Visual Review - TASK_2026_2449_e79d (Electron, after state)

## Verdict: PASS WITH FIXES (partial coverage)

Everything the "Ptah Dev" profile could show passes. The profile has exactly one session (a leaf,
"driver verify", Done), so the tree-specific states could not be captured (see "Not captured").
Verdict covers the width ladder, the 56 px rail, theme parity, a11y/axe on the states available, and
one layout consequence found at 1320 px.

## Environment

- Electron window "Ptah Dev" built from this branch, CDP `http://127.0.0.1:9333`, page `renderer/index.html`. Reused, nothing launched, built or killed.
- Themes switched only via `data-theme` / `data-theme-mode` / `data-glass`; original `ptah-glass` restored and verified (`restore-check.cjs`: theme `ptah-glass`, metrics override cleared, 1 treeitem, rail 368). Group fold restored. The kebab menu was closed with Escape; no close was confirmed.
- Scripts: `.ptah/tmp/rail-tree/review-after.cjs` (capture + probe + axe), `review-dock.cjs`, `restore-check.cjs`; raw data `review-after.json`.
- Viewports: 1320x860 (board 1224, rail 368), 1376 (rail 384, board 1280), 1176 (board 1120, rail 368), 816 (board 720, rail 352), 700 (board 719, rail 56).
- Expectations come from design-spec.md section 8 (width table: 384 at >= 1280, 368 at >= 1120, 352 at 720-1119, 56 below 720 / user collapse).

## Before / after

Folder: `.ptah/specs/TASK_2026_2449_e79d/prototype/screenshots/`

| State | Before | After dark | After light |
|---|---|---|---|
| Default 1320x860 | before-dark.png / before-light.png | after-default-dark.png | after-default-light.png |
| Folded status group | n/a | after-folded-group-dark.png | after-folded-group-light.png |
| Rail 384 (board 1280) | n/a | after-rail-384-dark.png | after-rail-384-light.png |
| Rail 368 (board 1120) | n/a | after-rail-368-dark.png | after-rail-368-light.png |
| Board 720 (rail 352, pane controls shown) | n/a | after-board-720-dark.png | after-board-720-light.png |
| Board 719 (rail forced to 56) | n/a | after-board-719-dark.png | after-board-719-light.png |
| Collapsed rail 56 | n/a | after-rail-56-dark.png | after-rail-56-light.png |
| Row kebab menu (leaf) | n/a | after-leaf-menu-dark.png | not captured |
| Focus ring on tree row / Tab to kebab | n/a | after-focus-row-dark.png / after-tab-action-dark.png | not captured |

Measured widths (`review-after.json`): board 1280 gives rail 384, 1120 gives 368, 720 gives 352, 719 gives 56 with
"Expand rail" disabled (title "Widen the canvas to expand the Rail", `aria-describedby=rail-collapse-reason`).
This matches design-spec section 8 including the 719/720 boundary. Card widths: 329 / 313 / 297 px.
The card shows the same name, Done pill, +6.9k -13 stats and kebab as before, with the extra 80 px going to the
title; at 352 px the diff stats drop out and name, pill and kebab remain without overlap.

## Findings

| ID | Severity | State + theme | Screenshot | What is wrong | Expected (design-spec) |
|---|---|---|---|---|---|
| F1 | Moderate | Default 1320x860 (board 1224, rail 368), dark and light | after-default-dark.png, after-default-light.png vs before-dark.png | The rail grew 288 to 368, so the right dock (336) no longer fits beside chat (368 + 336 + 560 = 1264 > 1224) and now overlays the chat column. The composer's model picker, effort, mic and send controls are hidden under the dock, and the chat message is cut off at the dock edge (before: chat beside the dock, send visible). Reachable again by closing the dock or widening to 1264+. | Section 8: "At md 1200 ... the dock overlays; it sits beside chat again from 1264". This is the specified behaviour, but it is a user-visible regression at the common 1320 window size. Confirm it is accepted (the 1264 threshold) or let the overlay leave the composer controls visible. |
| F2 | Minor | 56 px rail, dark and light | after-rail-56-dark.png, after-rail-56-light.png | The kebab glyph is small and sits at the rail edge, low prominence. Not measured as an axe failure. | Section 8: 32 px cell + 24 px actions. Measured card 55 x 56 and conforms. No change required. |
| F3 | Minor | Keyboard probe, single row | after-focus-row-dark.png | Arrow, Home and End keys could not show movement because there is only one row. Behaviour for multi-row walks is unverified in the app. | Sections 7 and 11 keyboard model. |

No visual-breaking or serious defects. No horizontal overflow at any width (the only overflow
entries are `sr-only` spans). No overlap in the rail at 352, 368 or 384.

## ARIA / keyboard probe (live, default state)

- Structure: one group toggle button (`Finished`, `aria-expanded=true`, `aria-controls=rail-1-finished-tree`), one `role=tree` per group, named by `aria-labelledby=rail-1-finished-label` ("Finished"), not hidden.
- Treeitem: `role=treeitem`, `aria-level=1`, `aria-setsize=1`, `aria-posinset=1`, `aria-current=true`, accessible name "driver verify, Done" via `aria-labelledby`, `aria-expanded` absent (leaf, correct).
- Tab stops: exactly one `tabindex=0` row (`tabStops: 1`).
- Keys walked (focused row before/after): ArrowUp, ArrowDown, ArrowRight, ArrowLeft, Home and End all left focus on the single row (expected for one row, no errors). Tab moved focus to the "Session actions" kebab (`aria-expanded=false`); Shift+Tab returned to the treeitem. Escape from the kebab menu closed it.
- Kebab menu (`role=menuitem`): Open beside (disabled hint), Rename, Organize, Switch to compact view, Hand off, Close session. No "Clear finished" item, correctly absent because this is a leaf.
- Not verifiable: `aria-expanded` toggling, aria-level 2, setsize/posinset across several rows, Left to parent and Right to first child.

## Axe (axe-core injected from node_modules, scoped to `aside[aria-label="Sessions"]`, single product theme each)

| State | ptah-glass (dark) | ptah-glass-light |
|---|---|---|
| Default, expanded group | 0 violations | 0 violations |
| Folded status group | 0 | 0 |
| Board 720 (rail 352) | 0 | not run |
| Board 719 (rail 56) | 0 | 0 |
| Rail 56 | 0 | 0 |
| Expanded parent, folded parent, dense callout | not capturable | not capturable |

No rule ids to report: no violations (including `nested-interactive`, `color-contrast`, `aria-required-children`).
The helper's default theme pair was not used; themes were applied directly.

## Not captured, and why

The profile holds one session and no parent/child relationships, no attention item and no orphan. Starting real
agent sessions was out of scope, so these are not captured: expanded parent with children, folded parent roll-up,
dense attention callout at 352 with the board-count prefix, parent kebab with "Clear finished (N)" and its confirm
dialog, orphan "parent: <name>" hint, and axe for those states. Recommend those are verified through the
prototype (`prototype/proto-*.png`) and unit tests, or in a profile seeded with a parent that has finished children.
The light-theme leaf menu was also not captured.

## Prototype fidelity

Fidelity assessment: PARTIAL. Rail widths, collapse threshold, card content and group header match the spec.
Tree-level fidelity (twisty, indent guide, roll-up, relation hint, Clear finished) is unverified in the live app.

## Verdict

- Recommendation: REVISE only if F1 is not an accepted consequence of section 8; otherwise APPROVE for the captured scope.
- Confidence: MEDIUM (limited by the single-session profile).
- Key concern: F1, the dock overlaying the composer controls at 1320 px.

---

# Addendum: seeded family (parent + children + orphan)

Seeded TEMPORARY in-memory state in the running Ptah Dev renderer through the app's own objects
(`ng.getComponent(ptah-canvas-rail-board)`: `tabs._tabs` signal, `store.adoptTab`). No RPC, no agent started.
Seeds: parent `release planner` (`seed-parent`), children `lint sweep` (running, `streaming`), `type audit`,
`docs pass`, `changelog draft with a deliberately long title...` (done), and an orphan `stray helper`
(`agentOrigin.parentTabId` points to a tab that is not on the board). Children link through
`agentOrigin.parentTabId` (resolver step `tab-id`). Scripts: `.ptah/tmp/rail-tree/seed.cjs`, `family.cjs`,
`attn.cjs`, `cleanup.cjs`; data `family.json`; localStorage snapshot `ls-snapshot.json` (taken before seeding).

## Incident: the app exited before cleanup (restore is pending)

At 22:31:41 the Electron process died (`FATAL: GPU process isn't usable. Goodbye.`, last lines of
`electron-after.log`), after `family.cjs` finished and before `attn.cjs` could connect (CDP 9333 refused). I did not launch another app
(forbidden), so:

- The seeded tabs and tiles lived in renderer memory and are gone with the process.
- The canvas layout persistence had already written one seeded layout to disk: `ptah.canvas-layout.ws._2Fhome_2F<user>_2Fprojects_2FPtahCode.electron-main` in
  `~/.config/Ptah Dev/Local Storage/leveldb/000003.log` contains tiles `seed-parent`, `seed-c1`, ... (the tab store key `ptah.tabs...` shows no `seed-` string).
- The pre-seed snapshot is in `ls-snapshot.json` (no `seed-` strings, 11 keys). The restore is `node .ptah/tmp/rail-tree/cleanup.cjs`, to be run against the next live
  Ptah Dev window: it removes `seed-*` tabs/tiles, waits for debounced saves, then resets localStorage to the snapshot and reports `identical: true|false`.
  Until it runs, the next launch of this profile may hold dangling seed tiles in the canvas layout (the board is expected to drop tiles with no tab, unverified).
- Not verified: "rail back to the single driver verify session". Needs the coordinator to start the app, then run `cleanup.cjs`.

## New captures (folder `prototype/screenshots/`)

| State | Dark | Light |
|---|---|---|
| Expanded parent + 4 children + orphan, 1320 (rail 368) | after-tree-expanded-dark.png | after-tree-expanded-light.png |
| Folded parent (roll-up) | after-tree-folded-parent-dark.png | after-tree-folded-parent-light.png |
| Parent kebab menu with "Clear finished (3)" | after-parent-menu-dark.png | after-parent-menu-light.png |
| Clear-finished confirm dialog (dismissed, never confirmed) | after-clear-finished-confirm-dark.png | after-clear-finished-confirm-light.png |
| Orphan row crop | after-orphan-dark.png | after-orphan-light.png |
| Family at 352 rail (board 720) | after-tree-rail-352-dark.png | after-tree-rail-352-light.png |
| Family at 56 rail (board 719) | after-tree-rail-56-dark.png | after-tree-rail-56-light.png |
| Dense attention callout at 352 | not captured | not captured |

Observed: parent card shows chevron, `v 4` count pill, Done pill and roll-up line `4 · 1 running · 3 done · +6.9k -13`
(folded: roll-up kept, children hidden, `aria-expanded=false`, 0 visible child rows). Children sit under the parent with an indent guide, no overlap, long title
truncated with an ellipsis at 368 and 352. Menu lists Open beside, Rename, Organize, Switch to compact view, Hand off, `Clear finished (3)`, Close session.
The confirm reads "Close 3 finished sessions?" ("Closes the tabs of the 3 finished child sessions of "release planner" on this board. The parent and its running or waiting
children stay open."), buttons `Keep Open` / `Close`. I dismissed it with Escape (rows stayed 7, nothing closed); the `Keep Open` click path was not re-run (see below).
The orphan reads `↳ stray helper` with the hint `↳ parent: agent session` (the generic name is because the seeded parent session has no known name).
At 56 px all 7 sessions show as one flat column in tree order, no chevron, 55 x 56 cells.

## New findings

| ID | Severity | State + theme | Screenshot | What is wrong | Expected |
|---|---|---|---|---|---|
| F4 | Minor | Expanded parent, any theme | after-tree-expanded-dark.png | `role=group` wrapping the children has no accessible name (`aria-labelledby`/`aria-label` null, no id). axe does not flag it, APG does not require it. | Spec 7 does not require a name; optional. |
| F5 | Minor | Orphan row | after-orphan-dark.png, after-orphan-light.png | The orphan shows the `↳` glyph twice (before the title and before `parent:`). Check against the prototype disclosure column. | Coordinator says leaf-root indent matches the prototype; confirm the double glyph too. |
| F6 | Minor | Folded parent, light | after-tree-folded-parent-light.png | The keyboard focus ring is a white outer halo around a green border on the light glass background; visible but weak. | Section 11 focus visibility; measured as visible, not a failure. |
| F7 | Process | Whole run | n/a | Electron crashed (GPU fatal) after capture; seeded layout reached disk. See Incident. | Restore via `cleanup.cjs`. |

No visual-breaking or serious defects in the family states.

## ARIA probe (dark, 1320, expanded)

- 2 `role=tree` (Running, Finished). Parent is `treeitem` level 1, `aria-expanded=true`, setsize 1, posinset 1; its children sit in a `role=group` inside the parent `li` (4 items).
- Children: `treeitem`, `aria-level=2`, no `aria-expanded`, setsize 4, posinset 1..4.
- Finished tree: orphan level 1 (2/1), driver verify level 1 (2/2), no `aria-expanded`.
- Exactly one `tabindex=0` row at rest (driver verify); `tabStopsAll=1`; still 1 after the walk.

## Keyboard walk (focus after each key, `family.json`)

| Key | From | To |
|---|---|---|
| Home | driver verify | release planner (L1, expanded) |
| ArrowDown x2 | release planner | lint sweep, then type audit (L2) |
| ArrowRight | type audit (leaf) | stays |
| ArrowDown x2 | type audit | docs pass, then changelog draft |
| End | changelog draft | driver verify (last row, crosses into the Finished tree) |
| ArrowUp x2 | driver verify | stray helper, then changelog draft (back into the Running tree) |
| ArrowLeft | changelog draft (child) | release planner (parent) |
| ArrowLeft | release planner (expanded) | folds it (`aria-expanded=false`), focus stays |
| Home / ArrowLeft x2 on folded parent | n/a | stays |
| ArrowRight | folded parent | expands it |
| ArrowRight | expanded parent | first child (lint sweep) |
| Home, End, ArrowUp at top, ArrowDown at bottom | n/a | first row, last row, no wrap (stays) |

All behave as the tree model in sections 7 and 11 describes. No keyboard trap, roving tabindex follows focus.

## Axe (axe-core injected, one product theme at a time, scope `aside[aria-label="Sessions"]` plus `[role=menu]`)

| State | ptah-glass | ptah-glass-light |
|---|---|---|
| Expanded parent | 0 | 0 |
| Folded parent | 0 | 0 |
| Parent menu open (menu + rail) | 0 | 0 |
| 56 px with the family | 0 | 0 |
| Clear-finished confirm dialog | not run (my selector found no `role=dialog` element, the script then fell back to Escape; re-run script `attn.cjs` was written but the app exited) | not run |
| Dense callout at 352 | not run | not run |

## Not captured, and why

- Dense attention callout at 352 px and its axe: attention items come from `NotificationService.needsYou` (a computed fed by permission/question sources). It cannot be seeded through a
  public store method; I planned a reversible in-memory override of that property (`attn.cjs`, with unpatch), but the app exited before that step ran. Still open.
- Confirm-dialog axe and the `Keep Open` click path: same reason.

## Updated verdict

PASS WITH FIXES (unchanged). The tree states captured (expanded, folded, orphan, menu with Clear finished (3), confirm text, 352, 56) show no visual-breaking or serious issue; F1 is accepted;
F2/F3 no change; F4-F6 are minor. Two items remain open for the coordinator: (1) start the app and run `cleanup.cjs` (the seeded layout reached disk), and
(2) optionally have the dense callout and dialog axe captured after that, using `attn.cjs`.
