# TASK_2026_2449_e79d batch report

## B7b

B7b is complete. The two focused Jest suites passed all 39 tests. Library TypeScript and ESLint passed. The spec TypeScript check produced the same 15 diagnostics as B7a.

### Changed files

- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-grouping.util.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-grouping.util.spec.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.spec.ts`

### Acceptance

| Acceptance item | Test or verification | Result |
| --- | --- | --- |
| Reference gate | `ptah_grep` over `libs/` and `apps/` | No external consumers of the deleted symbols |
| Parity row 6 | `maps every rail state to its group` | Passed |
| Parity row 16 | `compares tile orders by identity` | Passed |
| Existing sorting behavior | `keeps the stored order in manual mode, whatever the activity`; `puts the newest activity first in recent mode and breaks ties by stored order`; `treats unknown activity as oldest`; `ranks live turns as equally recent so streaming sessions keep their stored order` | Passed |
| Required row and Escape callbacks | `uses the focus callbacks and prevents Escape only on a successful restore`; `steps with wrap outside cards and returns on Escape without selecting`; `moves focus when the window keydown target is the document body` and library TypeScript | Passed |
| Existing focus behavior | `focuses the containing treeitem and scrolls it to the nearest edge`; `focuses a pre-tree select or collapsed dot` | Passed |
| Parity row 22 | `ptah_grep` for `dragstart|cdkDrag` in Card and Board component sources | Zero hits in each |

### Reference audit

Before editing, `ptah_grep` searched for `\b(groupRailTiles|sameGroupMoveIds|GROUPS|neighbouringVisibleId|focusRailSelectButton|focusSelectButton)\b` separately over `libs/` and `apps/`. A second search checked the fallback-only `focusInnerButtons` field. The relevant `apps/` searches had zero hits. After editing, the rail search returned zero hits for all six deleted names.

| Deleted symbol | References before cleanup |
| --- | --- |
| `groupRailTiles` | Declaration plus the grouping spec. Zero external consumers. |
| `sameGroupMoveIds` | Declaration plus the grouping spec. Zero external consumers. |
| `GROUPS` | Private constant used only by `groupRailTiles`. Four hits in a memory curator spec refer to its own constant. Zero external consumers of the rail constant. |
| `focusRailSelectButton` | Alias declaration plus the keyboard spec. Zero external consumers. |
| `focusSelectButton` | Context declaration, fallback call, and keyboard spec. Zero external consumers. |
| `focusInnerButtons` | Context declaration, fallback guard, and keyboard spec. Zero external consumers. |

### Checks

| Exact command | Exit code | Log |
| --- | --- | --- |
| `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-grouping.util.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.spec.ts` | 0 | `.ptah/tmp/B7b-jest.log` |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` | 0 | `.ptah/tmp/B7b-tsc-lib.log` |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json` | 2 | `.ptah/tmp/B7b-tsc-spec.log` |
| `npx eslint libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-grouping.util.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-grouping.util.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.spec.ts` | 0 | `.ptah/tmp/B7b-eslint.log` |

### TypeScript baseline diff

Compared the full spec TypeScript output with `.ptah/tmp/B7a-tsc-spec.log`. All 15 diagnostic locations and codes match, with zero added or removed. The existing TS2352 at `libs/frontend/core/src/testing/mock-rpc-service.ts:54` prints `568 more` instead of `567 more` for a truncated RPC union. The other diagnostic text matches.

### Deviations

D45 supersedes the original deletion list. `neighbouringVisibleId` remains in the utility because `canvas-rail-tree.ts:155` calls it. The private `GROUPS` had no remaining user and was removed. Focused checks ran serially in the assigned worktree.

## B8

FA-13 now uses the shared renderer close service. The Board uses the opening count for the dialog and freezes eligible tab and session identities at confirmation. It rechecks each identity before sequential dispatch, arms the existing close hold for each dispatch, announces once against the frozen count, and returns focus after the dialog and rail render.

### Changed files

- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-clear-finished.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-clear-finished.spec.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-view.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.tree.spec.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.spec.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts`
- `libs/frontend/canvas/src/lib/orchestra-canvas.rail.spec.ts`

### Acceptance

| Acceptance item | Test name |
| --- | --- |
| AC-13.1–13.2 and §2.12a. Candidate identity, order, blocker precedence and reactive counts | `returns child identities in display order and excludes the root and off-board children`, `returns session changed before testing current finish eligibility`, `reports the blocker before no longer finished`, `keeps orphan and parent relations independent in both densities and checks live finished candidates`, and `updates a parent card count when its finished child is blocked without rebuilding the tree` |
| AC-13.3. Opening count and current parent title in the confirmation | `uses the opening title and count for copy and freezes the replacement child at confirm` |
| AC-13.4. Confirm-time freeze, empty confirmation, shared seam and sequential dispatch | `uses the opening title and count for copy and freezes the replacement child at confirm`, `announces an empty confirm-time set without dispatching`, `passes the identity and returns $outcome from the shared closer`, and `closes sequentially through the shared seam and announces a draft skip without another dialog` |
| AC-13.4. Streaming, rebinding, blockers and workspace switching while first close is pending. Later finishers stay outside the snapshot. | `rechecks the second child when it %s while the first close is pending` for streams, rebinds, gets blocked and loses the workspace |
| AC-13.5. One announcement, frozen denominator, skipped reasons and gone outcomes | `closes sequentially through the shared seam and announces a draft skip without another dialog`, `counts a gone recheck and a not-open result without adding a skip suffix`, `uses the empty, singular and all-closed forms`, `uses the frozen denominator with no suffix for not-open results`, `lists only skipped reasons in result order with the frozen denominator`, and `maps %s to its short reason` for every frontend reason and Board-local reason |
| AC-13.6. Exact focus return on confirm, Cancel and Escape | `uses the opening title and count for copy and freezes the replacement child at confirm` and `%s restores the originating kebab without closing or announcing` for Cancel and Escape |
| AC-13.7 and D33. Orphan parent X closes finished Y and refreshes row state | `clears an orphan parent’s finished child and updates its roll-up, relationship total and chips` |

### Merged API text

| Frontend outcome | Announcement handling |
| --- | --- |
| `closed` | Increments the closed count. All closed uses `Closed N finished session(s)`. |
| `not-open` | Stays in the frozen denominator. The text is `Closed k of N finished sessions` if the batch has no skipped outcomes. A `gone` recheck maps to this outcome. |
| `skipped` | Adds `; S skipped: <reasons>` to the partial-close message. Reasons appear in result order. |

A frozen denominator of zero yields `No finished sessions to close`. The merged frontend result union contains three outcomes and the skip union contains the eleven reasons below. `unavailable` is outside both frontend unions.

| Frontend reason | Text |
| --- | --- |
| `live-turn` | live turn |
| `unsent-input` | draft |
| `queued-message` | queued message |
| `background-work` | background work |
| `permission-prompt` | permission request |
| `command-center` | command center |
| `session-mismatch` | session mismatch |
| `other-status` | other status |
| `close-rejected` | close rejected |
| `close-error` | close error |
| `invalid-request` | invalid request |

Board-local reasons appear verbatim as `moved`, `session changed`, `no longer finished`, and `workspace changed`.

### Checks

| Exact command | Exit code | Log |
| --- | --- | --- |
| `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-clear-finished.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts libs/frontend/canvas/src/lib/orchestra-canvas.rail.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.focus.spec.ts` | 0 | `.ptah/tmp/B8-jest.log` |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` | 0 | `.ptah/tmp/B8-tsc-lib.log` |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json` | 2 | `.ptah/tmp/B8-tsc-spec.log` |
| `npx eslint libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-clear-finished.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-clear-finished.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-view.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts libs/frontend/canvas/src/lib/orchestra-canvas.rail.spec.ts` | 0 | `.ptah/tmp/B8-eslint.log` |

Jest passed 295 tests across seven suites. ESLint reported zero errors and 99 warnings, including the Board's max-lines warning and test non-null assertions. The checks ran serially.

### TypeScript baseline diff

Compared the entire spec compiler output with `.ptah/tmp/B7a-tsc-spec.log`. Both contain 15 diagnostics, with zero added or removed. The provider-only additions shift the existing Board spec TS2339 from line 2541 to line 2543. The existing RPC mock TS2352 displays `568 more` in the truncated union where the baseline displays `567 more`. After accounting for those two differences and the baseline log wrapper, the compiler output matches exactly.

### Deviations

D46 authorizes importing `ChildTabCloseSkipReason` and `ChildTabCloseResult` type-only from the public `@ptah-extension/shared` entry point. `ChildTabCloseBlocker` and `ChildTabCloseService` come from their public Chat and Chat State entry points. Rail resolves the blocker when it evaluates a finished child or rechecks a candidate. This keeps the blocker outside the facts index and lets the unchanged focus fixture exercise Rail without needing an unrelated provider.
