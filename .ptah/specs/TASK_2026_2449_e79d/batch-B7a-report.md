# B7a batch report

## Changed files

| File | Change |
| --- | --- |
| `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts` | Connects the Rail view, reveal requests, repair hold and live region. Synchronizes close against the rendered tree and uses the tree for move, jump and geometry checks. Auto-collapse starts below 720 px. |
| `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts` | Updates the token and CompactSession doubles, the geometry fixtures, and the dock and width expectations. Retains the press, text selection, dock and pane regressions. |
| `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts` | Adds Board integration coverage using the real Rail, real card and store. |
| `libs/frontend/canvas/src/lib/orchestra-canvas.component.ts` | Delegates row focus and outside Escape to the Rail view. |
| `libs/frontend/canvas/src/lib/orchestra-canvas.rail.spec.ts` | Mounts the real Rail with compatible facts-source doubles and exercises bubbling keyboard events and collapsed Escape. |

## Acceptance

| Item | Test evidence |
| --- | --- |
| AC-4.7 and AC-6.5 | “jumps to a folded child in complete order and reveals an external selection via the request” covers the chip, wrapping, group and parent reveal, and a store-issued request. |
| AC-7.1 | “refuses a move in Recent and announces a failed save after a tree move” and “refuses manual moves in recent mode”. Recent menu and shortcut coverage also lives in B5/B6. |
| AC-7.2 | “bubbles a valid move once, keeps a boundary silent and still wraps from a pane” and the sibling bounds in the two move cases. Card menu accessibility remains covered in B5. |
| AC-7.3 | “refuses a move in Recent and announces a failed save after a tree move” asserts the exact boundary refusal for an invalid Board request. |
| AC-7.4–AC-7.8 | “moves P within sibling slots and restores its persisted order” and “moves p2 within sibling slots and restores its persisted order” assert both AC-7.6 arrays, position text, focus, scroll and restoration. |
| AC-8.8 | “leaves leaf Right, folded parent Left and inner controls with the Rail as they bubble”. |
| AC-8.9 | “gives outside Escape to the roving row when selection is hidden, then to the folded header”. |
| AC-8.10 | “keeps collapsed Up and Down on the complete tree order even when a parent is folded” and “returns outside Escape focus to the tree row containing the visible collapsed Rail button”. |
| AC-8.11 | “bubbles a valid move once, keeps a boundary silent and still wraps from a pane” and all three outside Escape targets in the preceding cases. |
| AC-9.3 | “closes child B to C in P/B/C, with one passive selection and no announcement” and “holds selection through a render before dispatch resolves and uses the regrouped neighbour”. |
| AC-9.4 | “keeps the composer focused while closing an inactive pane and keeps the active selection” and “keeps the split survivor in its host and announces the close once”. |
| AC-9.5 | The P/B/C close, composer pointer close, folded toggle fallback and “moves lost focus to New session on removal of the final tree and never focuses null”. |
| AC-9.6 | “gives outside Escape to the roving row when selection is hidden, then to the folded header” and “keeps the child text and selection in place through a parent fold during a press”. |
| AC-9.7 | The composer close confirms the inactive parent closes while its child stays selected and becomes a root. |
| AC-9.8 | The split survivor close confirms the last child is removed and the parent's fold control and attention roll-up are absent. |
| AC-9.9–AC-9.10 | “releases a cancel without selecting or moving focus”, the delayed regroup, composer pointer close, inactive pane, split survivor, folded-only and final-tree cases. |
| AC-10.6, AC-10.7 and NFR-3.4 unit coverage | “keeps railShifts zero through folds, tree reorder and streaming, and counts bad height and reordered DOM” covers the zero-shift path, wrong-height control and same-length DOM permutation control. |
| AC-11.4 | “width 719: the Rail toggle is auto-disabled and a click never writes the persisted collapse”, “width 720: the Rail toggle persists the collapse as before” and “uses 384/368/352/56 px across width boundaries and keeps the manual preference”. |
| AC-12.2 and AC-12.4 | “shows the running count with duplicate SDK tiles, a hidden workspace turn, agent-only activity and an untiled parent”; “running cap blocks create”. |
| Close hold during pending dispatch | “holds selection through a render before dispatch resolves and uses the regrouped neighbour” asserts the provisional ID and zero interim store writes. |
| Close hold during AD14 composition | “waits for compositionend before finalizing a close from the rendered AD14 projection” asserts one selection write after the consumed tree changes. |
| Folded-only survivors and null neighbour | “repairs to a folded group toggle without unfolding its parent or issuing a reveal” and “moves lost focus to New session on removal of the final tree and never focuses null”. |
| Cancel, rejection and workspace change | “releases a cancel without selecting or moving focus”, “releases a rejection without selecting or moving focus” and “releases a workspace change without selecting or moving focus”. |
| AC-13.3 | **HELD.** Opening the confirm dialog with the parent title and count. Cancel and Escape focus return, with zero closes and zero announcements. |
| AC-13.4 | **HELD.** Confirm-time snapshot, empty snapshot, sequential dispatch and pre-dispatch eligibility and identity checks. |
| AC-13.5 | **HELD.** Once-only aggregate outcome, frozen denominator, skips and exact announcement copy. |
| AC-13.6 | **HELD.** Parent-row focus restoration and post-dispatch roll-up, count, relationship and chip updates, including the last-child case for bulk close. |
| AC-13.7 | **HELD.** Board dispatch scenarios including rebind, live turn, workspace switch, newly finished or already-gone children, orphan parents and no per-tab dialog. B5/B6 supply the existing item and predicate. |

## Parity

| Row | Test evidence |
| --- | --- |
| 7 | “shows the running count with duplicate SDK tiles, a hidden workspace turn, agent-only activity and an untiled parent”. |
| 17 | “moves P within sibling slots and restores its persisted order”, “moves p2 within sibling slots and restores its persisted order”, and “moves only within a displayed group while preserving unrelated stored slots”. |
| 18 | “refuses manual moves in recent mode” and “refuses a move in Recent and announces a failed save after a tree move”. |
| 19 | Both persisted sibling move cases and the invalid-move assertion in “refuses a move in Recent and announces a failed save after a tree move”. |
| 40 | “returns outside Escape focus to the tree row containing the visible collapsed Rail button”, “gives outside Escape to the roving row when selection is hidden, then to the folded header” and the outside-wrap case. |
| 43 | The real-Rail P/B/C, delayed regroup, folded-only and final-tree close cases above. |
| 49 | “uses 384/368/352/56 px across width boundaries and keeps the manual preference” asserts the persisted board shape and absence of a Rail resizer. |
| 50 | “lg: the Stats tab is expanded and the dock renders the default width with the floor max”, “md: 1200 px overlays and 1264 px docks at the default width”, “crossing md to sm closes the dock and sm to md opens it again” and both single-focus floor cases. |
| 51 | The 719/720 cases and “uses 384/368/352/56 px across width boundaries and keeps the manual preference” cover width zero, the remaining band boundaries, a small split with a dock, and the manual preference. |
| 54 | “keeps railShifts zero through folds, tree reorder and streaming, and counts bad height and reordered DOM”. |
| 55 | “anchors the last focused card after a density toggle”, “anchors from the rendered card bounds when group headers change its position” and “restores persisted scroll while Finished cards are collapsed”. |
| 56 | “announces needs and error transitions after the initial state”, both sibling move cases, the Recent sort case, the split survivor, the jump/reveal/expand/collapse case, and the P/B/C close with an empty live region. |
| 59 | “stacked swap keeps hosts and top-before-bottom Tab order”, “side-by-side swap keeps DOM Tab order (B3)” and “keeps the split survivor in its host and announces the close once”. |
| 60 | “C3: a write failure after a reorder reads the neutral layout message on a visible board, nothing while hidden” and “refuses a move in Recent and announces a failed save after a tree move”. |
| 63 | Existing Board pointer and selection cases, including “holds card text for a text selection or a press, never for a caret (V1 serious 1)”, plus “keeps the child text and selection in place through a parent fold during a press”. |
| 64 | All three “real card %s selects the inactive split pane without losing either host” cases, plus the real child selected in “keeps the split survivor in its host and announces the close once”. |
| 70 | Outside Escape and wrap in Orchestra, “Tab focus arriving from outside the board activates the pane it lands in”, “stacked swap keeps hosts and top-before-bottom Tab order” and “Tabs from the last Rail control to the first visible pane in swapped stacked order”. |
| 72 | “moves lost focus to New session on removal of the final tree and never focuses null”, the real-move write failure, and the existing zero-tile and write failure cases. |

## Held FA-13 code

- **HELD** Board template `(clearFinishedRequested)="clearFinished($event)"` goes immediately after `(closeRequested)="close($event)"` at line 180 and before the closing `/>` at line 181 in `canvas-rail-board.component.ts`.
- **HELD** Insert `clearFinished(...)` and `closeFinishedChild(...)` after `applyClose` and before `jumpTo` at line 1067 in the same file. The sibling `ChildTabCloseBlocker` and `ChildTabCloseService` from PR #1775 must be available for this dispatch. The B6 Rail blocker arguments and held B5/B6 tests remain with that follow-up.

## Verification

| Log | Exact command | Exit |
| --- | --- | --- |
| `.ptah/tmp/B7a-jest.log` | `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts libs/frontend/canvas/src/lib/orchestra-canvas.rail.spec.ts` | 0, 179 passed |
| `.ptah/tmp/B7a-tsc-lib.log` | `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` | 0 |
| `.ptah/tmp/B7a-tsc-spec.log` | `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json` | 2, same 15 diagnostics as B6 |
| `.ptah/tmp/B7a-eslint.log` | `npx eslint libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts libs/frontend/canvas/src/lib/orchestra-canvas.component.ts libs/frontend/canvas/src/lib/orchestra-canvas.rail.spec.ts` | 0, 0 errors and 64 warnings |

The final commands ran serially under the repository lock using `node scripts/verify.mjs --exec --task B7a-<check> -- <exact command>`. Output was redirected to the indicated files before filtering.

| Focused suite | Passed |
| --- | --- |
| `canvas-rail-board.component.spec.ts` | 137/137 |
| `orchestra-canvas.rail.spec.ts` | 23/23 |
| `canvas-rail-board.tree.spec.ts` | 19/19 |

The full spec typecheck output matches all 36 diagnostic lines of `.ptah/tmp/B6-tsc-spec.log` after accounting for the Board spec's existing `Element.click` error moving from `2491:8` to `2541:8`. The output has one TS2339, four TS2352 and ten TS2737 diagnostics. Added 0, removed 0.

| Earlier check logs under `.ptah/tmp/` | Exit |
| --- | --- |
| `B7a-jest-initial.log`, `B7a-jest-retry.log`, `B7a-jest-third.log`, `B7a-jest-debug.log` | 1 each |
| `B7a-jest-fourth.log` | 0 |
| `B7a-jest-fifth.log`, `B7a-jest-sixth.log`, `B7a-jest-seventh.log` | 1 each |
| `B7a-jest-prior.log` | 0 |
| `B7a-tsc-spec-initial.log` | 2 |
| `B7a-eslint-initial.log` | 1 |

## Scope and deviations

- The Board exposes `railOrderMismatches` as a local signal and host data attribute. The metrics service has no matching key in this branch and is outside the write set.
- The attribute selector on the Orchestra keyboard card double matches the real card selector. One targeted lint suppression preserves the selector when replacing the component in this fixture.
- The first eight iterative Jest runs used the focused command serially before the repository lock wrapper was applied. The final commands use the lock.
- The integrated canvas suite and Electron renderer template typecheck remain with the orchestrator as specified by the lane. The lane excludes visual review. There are no new deferred items.
