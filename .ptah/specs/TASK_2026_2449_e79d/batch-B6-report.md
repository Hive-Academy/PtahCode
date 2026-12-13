# B6 session rail tree

## Changed files

Paths are relative to `libs/frontend/canvas/src/lib/`.

| File | Change |
|---|---|
| `canvas-rail/canvas-rail.component.ts` | Per-status trees, saved folds, relationship and attention summaries, roving focus, Rename ownership, reveal, FLIP integration, and the rail view token and clear-finished methods. |
| `canvas-rail/canvas-rail.component.spec.ts` | Attribute card stub and facts source double, treeitem selectors, keyboard controller cases, and updated widths. |
| `canvas-rail/canvas-rail.tree.spec.ts` | Tree DOM, restored and adopted tabs, folds, reveal, focus repair, FA-13 view, and indexed 50-tile production path. |
| `canvas-rail/canvas-rail.focus.spec.ts` | Real Rail, Card, and CompactSession for relationship tint, Rename remount, denial editor, and the 56 px form. |
| `canvas-rail/canvas-rail-needs-index.ts` and `canvas-rail/canvas-rail-needs-index.spec.ts` | Indexed attention ownership and precedence tests. |
| `canvas-rail/canvas-inspector-dock.component.spec.ts` | Updated 384 px budget and md overlay cases at 1200 and 1264 px. |
| `canvas-board-mode.ts` | Rail widths of 384, 368, and 352 px by band, plus 56 px collapsed. |
| `canvas.store.ts` and `canvas.store.spec.ts` | Workspace-scoped reveal revisions, including repeated explicit selection and passive focus with `reveal: false`. |

## Acceptance

Unqualified test names below are from the seven focused suites. Shared tests appear under the acceptance items they exercise.

| B6 acceptance item | Test |
|---|---|
| AC-1.1–1.2 and AC-1.6, roots, children, and leaves | “renders named trees, nested restored and late-adopted rows, and only tiled tabs” and “flattens grandchildren, breaks cycles and ignores self-links in the rendered tree” |
| AC-1.3–1.5, depth, cycles, and unique order | “flattens grandchildren, breaks cycles and ignores self-links in the rendered tree” |
| AC-2.2, AC-2.4, and AC-2.6, restored, late-adopted, and late-organization children | “renders named trees, nested restored and late-adopted rows, and only tiled tabs” |
| AC-2.7, restored A → B → C | “restores an A to B to C handoff and nests the original child under C” |
| AC-3.6, regrouping a family and FLIP | “renders three groups in display order and updates them after a live status change”, “preserves passive folds and reveals the actual group once per explicit request”, and “passes an eligible layout update to play under reduced motion”. The dedicated B4 FLIP helper suite was outside the focused run. |
| AC-3.7–3.9, own row status, group count, deduplicated attention | “keeps the Finished default open with three Finished rows and a Done child in Running”, “retains folded child identity and fresh chips and deduplicates attention indicators”, and “keeps the state producer mounted while collapsed and updates the dot” |
| AC-4.1 and AC-4.4–4.6, default open, mounted folds, parent count, and snackbar visibility | “walks across groups, folds and enters a family, selects explicitly and escapes from inner controls” and “retains folded child identity and fresh chips and deduplicates attention indicators” |
| AC-4.7–4.9, explicit repeat reveal, actual group, foreign workspace, exact announcements, passive regroup, and resize | “preserves passive folds and reveals the actual group once per explicit request” and “records explicit workspace-scoped reveals even for repeated focus and leaves passive repair alone” |
| AC-4.12, all rows in the 56 px form | “renders one dot and one action per tile at 56 px with a folded child request” and “moves DOM focus through collapsed treeitems with repeated ArrowDown and ArrowUp” |
| AC-5.1–5.5, orphan as root, name, late adoption, and orphan X with children | “keeps orphan and parent relations independent in both densities and checks live finished candidates” and “renders named trees, nested restored and late-adopted rows, and only tiled tabs”. The focused cases cover the missing parent and late adoption paths. The full orphan input matrix is distributed across the B3 resolver and B5 facts specs. |
| AC-8.1–8.6 and AC-8.8–8.10, roving row, keys, and group fallback | “walks across groups, folds and enters a family, selects explicitly and escapes from inner controls”, “moves DOM focus through collapsed treeitems with repeated ArrowDown and ArrowUp”, “routes plain arrows from inner actions and handles Alt+Shift moves only on the row”, and “preserves passive folds and reveals the actual group once per explicit request” |
| AC-8.7 and AC-8.12, Tab and Shift+Tab with denial editor | “keeps the denial editor in the roving row Tab and Shift+Tab sequence”. The test asserts DOM tab order and unhandled Tab modifier events in Jest. |
| AC-9.1–9.2, row click, pane selection, and independent fold | “holds passive focus repair through removal and selects a folded parent without toggling it” and “renders named trees, nested restored and late-adopted rows, and only tiled tabs” |
| AC-9.6, fold and lost-focus repair | “walks across groups, folds and enters a family, selects explicitly and escapes from inner controls”, “preserves passive folds and reveals the actual group once per explicit request”, and “holds passive focus repair through removal and selects a folded parent without toggling it” |
| AC-10.1 and AC-10.5, layout key and stable state updates | “retains folded child identity and fresh chips and deduplicates attention indicators” and “passes an eligible layout update to play under reduced motion” |
| AC-10.8, remount focus, Rename draft and composition, and single submission | “restores remounted row and action focus and drives tint using the resolved parent” and “keeps Rename composition mounted and restores its draft and focus after reparent and regroup” |
| AC-11.1–11.3, band widths and inspector budget | “renders the width railWidthPx gives (collapsed %p, band %p)”, “uses an overlay at %ipx and occupies only the compact rail”, and “uses the correct dock mode at %ipx with the md rail” |
| AC-12.1 and AC-12.3, tiled rows and live tile-based chips | “renders named trees, nested restored and late-adopted rows, and only tiled tabs”, “retains folded child identity and fresh chips and deduplicates attention indicators”, and “indexes 50 tiles once for needs, summaries and finished counts through the production facts source” |
| AC-12.5, Finished placement controls its default | “starts Finished collapsed above three cards and opens it on the Done jump reveal” and “keeps the Finished default open with three Finished rows and a Done child in Running” |
| AC-12.6, empty states, density, and footers | “shows the zero state and permits New session”, “shows a compact zero state in the collapsed 56 px rail and keeps its words for screen readers”, “toggles density, hides it when collapsed, and shows the large-list hint”, and “opens Previous sessions in both footer forms even when New session is capped” |
| NFR-1.1–1.5, named trees and row semantics | “renders named trees, nested restored and late-adopted rows, and only tiled tabs”, “flattens grandchildren, breaks cycles and ignores self-links in the rendered tree”, and “walks across groups, folds and enters a family, selects explicitly and escapes from inner controls” |
| NFR-1.6–1.8, names, fold control, attention alternative, and announcement | “exposes the full treeitem name for an orphan parent in both densities and widths”, “retains folded child identity and fresh chips and deduplicates attention indicators”, “walks across groups, folds and enters a family, selects explicitly and escapes from inner controls”, and “preserves passive folds and reveals the actual group once per explicit request” |
| NFR-3.1–3.3, indexed work, 50-tile cost, stable tree identity | “indexes 50 tiles once for needs, summaries and finished counts through the production facts source” and “retains folded child identity and fresh chips and deduplicates attention indicators”. The production path checks 50 facts reads and zero cross-workspace tab lookup calls. |
| Needs index, exact tab, SDK fallback, duplicate SDK, foreign request, reverse request order, and activation | “indexes exact tabs, SDK fallback, request order and activation ownership in one pass”, “prefers tab id and assigns a session fallback to only the first tile”, “projects a request onto its card only and dispatches the authoritative action”, and “indexes 50 tiles once for needs, summaries and finished counts through the production facts source” |
| AC-13.1, counts 0/some/all, orphan root with and without child tiles, child and leaf, menu output | “keeps orphan and parent relations independent in both densities and checks live finished candidates”, “shows Clear finished in the %s menu (collapsed %s) and emits the tab id”, and “omits Clear finished with zero candidates” |
| FA-13 view, ordered candidates, current title, rebind and sleeping checks, action-trigger focus | “keeps orphan and parent relations independent in both densities and checks live finished candidates” |
| FA-13 close blocker, close execution, confirm, and post-close board repair | **HELD** under D39, D40, and §2.12a. See the held integration list below. |

## B6 parity rows

| Row | Test evidence |
|---|---|
| 1 | “renders named trees, nested restored and late-adopted rows, and only tiled tabs” |
| 2 | “renders named trees, nested restored and late-adopted rows, and only tiled tabs” |
| 3 | “renders three groups in display order and updates them after a live status change” |
| 6 | “keeps the state producer mounted while collapsed and updates the dot” and “renders one dot and one action per tile at 56 px with a folded child request”. Board case deferred to B7a. |
| 8 | “offers five labeled jump actions and keeps Finished preference while mounted” and “preserves passive folds and reveals the actual group once per explicit request”. Complete-order status cycling belongs to the B3 helper and B7a caller. |
| 9 | “collapses and expands every status group and keeps the count visible” |
| 10 | “retains folded child identity and fresh chips and deduplicates attention indicators” |
| 11 | “starts Finished collapsed above three cards and opens it on the Done jump reveal” and “keeps the Finished default open with three Finished rows and a Done child in Running” |
| 12 | “keeps collapsed Finished cards emitting state and leaves their requests unsuppressed” and “retains folded child identity and fresh chips and deduplicates attention indicators” |
| 13 | “shows the sort choice, emits its toggle and offers manual moves only in manual order”. Persistence belongs to the Board. |
| 16 | “retains folded child identity and fresh chips and deduplicates attention indicators” and “renders three groups in display order and updates them after a live status change” |
| 18 | “routes plain arrows from inner actions and handles Alt+Shift moves only on the row” |
| 20 | “routes plain arrows from inner actions and handles Alt+Shift moves only on the row” and “emits the tab id from Open beside, Move up and Move down (payload forwarding, card side)” |
| 21 | “computes Move up/down from the sorted ids: first card no Move up, last no Move down” and “routes plain arrows from inner actions and handles Alt+Shift moves only on the row” |
| 24 | “exposes the full treeitem name for an orphan parent in both densities and widths” and “keeps orphan and parent relations independent in both densities and checks live finished candidates”. Glyph and hint rendering is also covered by the existing CompactRail suite outside the focused run. |
| 25 | “keeps orphan and parent relations independent in both densities and checks live finished candidates” and “indexes 50 tiles once for needs, summaries and finished counts through the production facts source”. The B3 `railRelationshipTotal` cases cover the full known-child input matrix outside the focused run. |
| 26 | “restores remounted row and action focus and drives tint using the resolved parent” |
| 27 | “exposes the full treeitem name for an orphan parent in both densities and widths” |
| 32 | “passes the board reason to every card, else the focused-pane reason to the focused card only (B6)” |
| 33 | “projects a request onto its card only and dispatches the authoritative action” |
| 34 | “prefers tab id and assigns a session fallback to only the first tile” |
| 35 | “suppresses the snackbar for the request each open card shows inline” and “retains folded child identity and fresh chips and deduplicates attention indicators” |
| 36 | “keeps a folded child dispatch in flight, recovers lost action focus, and releases snackbar suppression on teardown” |
| 37 | “renders named trees, nested restored and late-adopted rows, and only tiled tabs” |
| 38 | “starts Finished collapsed above three cards and opens it on the Done jump reveal” and “preserves passive folds and reveals the actual group once per explicit request” |
| 39 | “moves DOM focus through collapsed treeitems with repeated ArrowDown and ArrowUp” and “walks across groups, folds and enters a family, selects explicitly and escapes from inner controls” |
| 42 | “drops the cards of a collapsed group from the keyboard order” and “walks across groups, folds and enters a family, selects explicitly and escapes from inner controls” |
| 43 | “moves keyboard focus to the removed card’s next displayed neighbour, then its predecessor” and “holds passive focus repair through removal and selects a folded parent without toggling it”. Confirmed Board-close cases deferred to B7a. |
| 45 | “renders three groups in display order and updates them after a live status change” and “passes an eligible layout update to play under reduced motion”. The B4 FLIP suite owns the block-carry and promotion mechanics and was outside the focused run. |
| 47 | “preserves passive folds and reveals the actual group once per explicit request” and “passes an eligible layout update to play under reduced motion”. The nested suppression mechanics are covered in the B4 FLIP suite outside the focused run. |
| 48 | “renders the width railWidthPx gives (collapsed %p, band %p)” |
| 50 | “uses an overlay at %ipx and occupies only the compact rail” and “uses the correct dock mode at %ipx with the md rail” |
| 52 | “drops the horizontal list padding and the scrollbar gutter only in the collapsed 56 px rail”, “gives the collapse toggle at least a 24 x 24 px target in both rail widths (WCAG 2.5.8)”, “gives the collapsed button a paint-only hover and keeps its 56px height”, and “renders one dot and one action per tile at 56 px with a folded child request” |
| 53 | “toggles density, hides it when collapsed, and shows the large-list hint” |
| 56 | “walks across groups, folds and enters a family, selects explicitly and escapes from inner controls” and “preserves passive folds and reveals the actual group once per explicit request”. Other Board announcements belong to B7a. |
| 57 | “shows the zero state and permits New session” and “shows a compact zero state in the collapsed 56 px rail and keeps its words for screen readers” |
| 58 | “keeps a capped New session focusable and refuses its click”, “emits the actual secondary footer button as the popover anchor”, and “opens Previous sessions in both footer forms even when New session is capped” |
| 61 | “renders named trees, nested restored and late-adopted rows, and only tiled tabs” and “restores an A to B to C handoff and nests the original child under C” |
| 63 | **Partial.** “retains folded child identity and fresh chips and deduplicates attention indicators” covers preserving the held child and the `holdText` input while folded. The B5 Card declares `holdText` without a consumer. Verifying frozen visible text requires wiring outside the B6 write set. |
| 67 | “keeps a folded child dispatch in flight, recovers lost action focus, and releases snackbar suppression on teardown” and “indexes 50 tiles once for needs, summaries and finished counts through the production facts source” |
| 68 | “keeps Rename composition mounted and restores its draft and focus after reparent and regroup” |
| 69 | “renders one dot and one action per tile at 56 px with a folded child request” |
| FA-13 gated close integration | **HELD** under D39, D40, and §2.12a. |

## HELD integration

- `CanvasRailComponent.finishedOf` calls `railFinishedChildren`. Pass `blockerOf` as its final argument when the close blocker lands. This shared call supplies both `clearFinishedCounts` and `clearFinishedView`.
- `CanvasRailComponent.clearFinishedCheck` calls `railClearCheck`. Pass the same `blockerOf` as its final argument so confirmation and the per-child recheck agree with the menu count.
- The `ChildTabCloseBlocker` and `ChildTabCloseService` integration, B7a handler, confirmation, close announcements, and post-close selection and focus are held pending PR #1775. B6 includes the parent id output and the action-trigger focus method.

## Verification

Commands ran sequentially from the assigned worktree. Paths in this table are relative to that root.

| Check | Final exit | Log and result |
|---|---:|---|
| Jest | 0 | `.ptah/tmp/B6-jest.log`, 7 suites and 165 tests passed |
| Library TypeScript | 0 | `.ptah/tmp/B6-tsc-lib.log`, zero diagnostics |
| Spec TypeScript | 2 | `.ptah/tmp/B6-tsc-spec.log`, the same 15 diagnostics as B5 |
| ESLint | 0 | `.ptah/tmp/B6-eslint.log`, 0 errors and 44 warnings for non-null assertions and Rail file length |

```sh
npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.focus.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.spec.ts libs/frontend/canvas/src/lib/canvas.store.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-needs-index.spec.ts
npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json
npx eslint libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-needs-index.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-needs-index.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.focus.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.spec.ts libs/frontend/canvas/src/lib/canvas-board-mode.ts libs/frontend/canvas/src/lib/canvas.store.ts libs/frontend/canvas/src/lib/canvas.store.spec.ts
diff -u .ptah/tmp/B5-tsc-spec.log .ptah/tmp/B6-tsc-spec.log
```

The unfiltered `diff -u` exited 0 with empty output. Both spec tsc logs contain one deferred Board spec diagnostic, four testing mock diagnostics, and ten BigInt target diagnostics. B6 added zero and removed zero.

Earlier runs of the same focused commands used the same log paths. In order, Jest returned `1, 1, 0, 0, 0, 0, 0` while the fixtures and coverage were refined. Library tsc returned `0, 0, 0, 0`. Spec tsc returned `2, 2, 2, 2, 2`, first with fixture diagnostics and then with the B5 baseline only. ESLint returned `1, 0` after resolving the tree ARIA and real-sanitizer fixture lint conflicts.

## Deviations and follow-up

- Parity row 63 has a frozen-text coverage gap. The existing Card input has no display consumer. The focused test verifies that a hold reaches the same child Card through a fold. A visible-text fix requires a change outside the write set.
- The browser's native Tab traversal and visual details were outside this lane. The denial test checks the DOM tab order and confirms that the rail leaves Tab and Shift+Tab to the browser. Electron review, Board and Orchestra suites, and renderer-template verification remain assigned to their later lanes.
- Scoped inline lint exceptions preserve the specified tree semantics and exercise the real restore sanitizer. The treeitem rule assumes tree selection, while this rail tracks pane selection with `aria-current`. The restore fixture imports the private sanitizer directly from chat-state so the production export surface stays intact.
- Used `ui-ux-designer` for token guidance. `angular-developer` was listed only as an uninstalled marketplace entry, and `angular-frontend-patterns` was absent from the active skill catalog.
