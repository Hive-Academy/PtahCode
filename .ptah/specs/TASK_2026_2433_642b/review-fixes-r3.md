# Review Fixes r3 — P4 Task Retirement Queue (`TASK_2026_2433_642b`)

Worktree: `C:\projects\PtahCode\.claude-worktrees\task-retirement-queue` (`feat/task-retirement-queue`)
Scope: User-approved extra fix round (U-P4-1 + U-P4-2) addressing r3 review items A–D while keeping P5b sibling behaviours intact.

---

## A. User decision U-P4-1 — Cancelled for all (strong `merged` rows)

### Changes
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:91-97,366-399,1096-1103`:
  - Removed the strong-`merged` archive-only exception. `RetireProposal.nextStatus` is now always `'cancelled'`.
  - Strong `merged` rows now emit `changes: ['status: <s> → cancelled', '+ archive tag']`, `becomesTerminal: true`, `defaultSelected: false`, and write `status: 'cancelled'` plus the `archived` label (body preserved).
  - The commit trailer still records `Ptah-Hygiene: <taskId> merged from=<status>`, so `restore()` restores the prior status.
- `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.ts:74-79`:
  - Updated the `Merged on main` group hint from archive-only wording to `"A commit on main cites the task ID. Retiring marks the task cancelled and archived. Not selected by default."`

### Tests
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` (39/39 passed):
  - Updated `plans strong-merged in_review and weak-merged/superseded/artifacts as cancel+archive, all defaultSelected: false (U-P4-1)` to assert `status: in_review → cancelled`, `becomesTerminal: true`, written `status: 'cancelled'`, `archived: true`, and trailer `Ptah-Hygiene: TASK_2026_100 merged from=in_review`.
  - Verified `excludes retired rows from queueCap while capping non-retired terminal rows in a mixed batch (Finding 3)` still admits strong-merged rows without consuming `queueCap`.
- `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.spec.ts` (22/22 passed; 237/237 combined in `tasks-ui` run):
  - Updated `retirement-only plan: renders only non-empty retirement groups, unselected by default` to assert `cancelled and archived` and reject `only archives`.
- `libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts:676` (76 passed, 1 pre-existing skipped, 77 total):
  - Added `skips reconcile and grade for a strong-merged retired cancelled carrier (U-P4-1, 0e.6)` confirming `reasons: { 'skipped-retired': 1 }`, `failedTaskIds: []`, no `reconcileTaskEvents`, no grade writes, and v3 harvest marker written.

---

## B. r3 Serious — Stale restore receipt & host re-restore tolerance

### Changes
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:2342-2484,4065-4099`:
  - Removed the client-side early return that suppressed host calls whenever a cached receipt existed. Concurrent in-flight calls still share one RPC via `pendingRestores`; subsequent clicks re-verify with the host so a deleted unmerged branch can never be blocked forever.
  - Added explicit `restoreTaskAgain(taskId)` (`tasks-store.service.ts:2350`) and `{ force?: boolean }` option on `restoreTask` (`tasks-store.service.ts:2366`) that clears the cached receipt and pending retry id before calling the host.
  - Cleared stale receipts on definitive typed host failures or transport drops (`clearRestoreReceiptByKey`, `tasks-store.service.ts:2505`).
  - Tightened `pruneRestoreReceipts` (`tasks-store.service.ts:4065`) so every board load drops receipts (and pending retry ids) for active-workspace tasks that are no longer open-root archived on the board (whether unarchived or removed).
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts:76-85,159-163,221-226`:
  - Added `ExistingHygieneRestoreBranch` and `TaskHygieneGitPort.findExistingRestoreBranch(mainRoot, taskId, baseSha)` (implemented on `UnavailableTaskHygieneGitPort` to throw `HYGIENE_UNAVAILABLE`).
- `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts:186-196,338-385`:
  - Implemented `findExistingRestoreBranch`: scans `refs/heads/chore/task-hygiene-*` via `git for-each-ref` (argument array), requires single parent equal to `baseSha`, host commit subject, and a single `<taskId> restore from=<status>` trailer, and reads the worktree path + committed `task.md` text.
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:719-805,945-999`:
  - `restore()` resolves `base`, deduplicates in-flight restores per `(mainRoot, taskId)`, checks live git via `findExistingRestoreBranch(mainRoot, taskId, baseSha)` and returns that existing receipt without creating a new branch when present; creates a new branch when none exists (or after deletion).
  - Cleans up remembered restore cache entries in `undo()` (`task-hygiene-batch.service.ts:688-694`) and bounds in-memory maps (`MAX_REMEMBERED_RESTORES = 128`).

### Tests
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` (39/39 passed):
  - Added `returns an existing restore branch receipt for (task, base) without creating a new branch, and creates a new branch once deleted (r3 B)`.
- `apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts` (30/30 passed):
  - Added `returns null without running git for invalid taskId or non-SHA baseSha` and `finds an existing host restore branch for (taskId, baseSha) and returns null once deleted in a real temp git repo` (real temp git repo verifying match, non-restore/other-task/different-base exclusion, and `null` after `git branch -D`).
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` (215/215 passed; 237/237 combined in `tasks-ui` run):
  - Updated `restoreTask deduplicates concurrent pending calls and re-verifies with host rather than blocking on a stale receipt (Finding 2, r3 B)` covering concurrent in-flight dedupe, host reuse of existing branch, `restoreTaskAgain` clearing cached receipt and recording replacement branch, and board-load pruning when unarchived.

---

## C. r3 partial r2-2 — Timeout retry identity & host deduplication

### Changes
- `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts:178-186`:
  - Added optional, additive `requestId: z.string().min(1).max(128).optional()` to `TasksHygieneRestoreParamsSchema`.
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts:130-150`:
  - Passed optional `parsed.requestId` through to `this.hygiene.restore(root, parsed.taskId, parsed.requestId)` when present.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:877-883,2378-2492`:
  - Allocated a per-operation `requestId` (`nextRestoreRequestId`) stored in `pendingRestoreRequestIds` keyed by `(workspaceRoot, taskId)`.
  - Retained `requestId` across transport timeout/drop so retries send the exact same `requestId`; cleared it once the host confirms success or a definitive typed failure (or when the task is no longer archived on board load).
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:247-257,732-795,931-999`:
  - Deduplicated on **both** `requestId` (in-memory, live-verified via `describeBatch` so a deleted branch is never returned as stale, while still covering timeout-then-retry even if `base` moved) **and** `(mainRoot, taskId, baseSha)` (in-flight map + `findExistingRestoreBranch`).

### Tests
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.spec.ts` (11/11 passed):
  - Added `tasks:hygieneRestore passes optional requestId through and rejects empty requestId (r3 C)`.
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` (39/39 passed):
  - Added `deduplicates a timeout-then-retry with the same requestId so only one branch is created (r3 C)` verifying one branch even when `baseSha` advances before retry, and fresh branch creation if that branch was deleted.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` (215/215 passed; 237/237 combined):
  - Updated `restoreTask surfaces uncertainty on transport timeout and reuses requestId on retry so host produces one branch (Finding 2, r3 C)` asserting the exact same `requestId` on timeout retry and a new `requestId` on a subsequent `restoreTaskAgain` after confirmation.

---

## D. r3 partial r2-3 — Dialog terminal-change count excludes deferred rows

### Changes
- `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.ts:318-324,342-358`:
  - Subtracted `breakdown.deferredRunRowIds.length` from `breakdown.terminalRowIds.length` in both `terminalCount` and `x1Sentence`, so deferred rows are excluded from `"<N> task(s) move to a finished status."`.

### Tests
- `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.spec.ts` (22/22 passed; 237/237 combined):
  - Fixed `Finding 3: a mix of retired and non-retired terminal rows splits terminal changes, retired rows, runs, and deferrals accurately` to assert `'2 task(s) move to a finished status. 1 retired (no close-out run). Close-out runs this starts: 1 (at most 1 at a time; 1 deferred to a later batch).'`.

---

## Verification

All checks ran sequentially with `NODE_OPTIONS=--max-old-space-size=6144` (no `npm run verify`, no `nx`, no build/serve):

- **Jest (`--runInBand --coverage=false --runTestsByPath`)**:
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts`: **39/39 passed**
  - `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.spec.ts`: **11/11 passed**
  - `apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts`: **30/30 passed**
  - `libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts`: **76 passed, 1 skipped (pre-existing), 77 total**
  - `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.spec.ts` + `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts`: **237/237 passed**
  - `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.spec.ts`: **4/4 passed**
- **Typecheck (`npx tsc --noEmit --project`)**:
  - `libs/shared/tsconfig.lib.json`: **pass (0 errors)**
  - `libs/backend/task-specs/tsconfig.lib.json`: **pass (0 errors)**
  - `libs/backend/rpc-handlers/tsconfig.lib.json`: **pass (0 errors)**
  - `libs/backend/skill-synthesis/tsconfig.lib.json`: **pass (0 errors)**
  - `libs/frontend/tasks-ui/tsconfig.lib.json`: **pass (0 errors)**
  - `apps/ptah-electron/tsconfig.app.json`: **pass (0 errors)**
- **Lint (`npx eslint <changed files>`)**:
  - **0 errors** across all 13 changed files (only 2 pre-existing `max-lines` warnings on `task-hygiene-batch.service.ts` and `tasks-store.service.ts`).
- **`ptah_get_diagnostics`**:
  - Invoked on the 13 changed files; hit its 1024 MB internal cap across 6 projects and reported unavailable, so full type safety was verified with `npx tsc --noEmit` per project above.

---

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| 1 | Combine additive `requestId` dedupe (live-verified via `describeBatch`) with git `(task, base)` dedupe (`findExistingRestoreBranch`) and in-flight `(mainRoot, taskId)` dedupe on the host | (a) `(task, base)` only; (b) `requestId` only; (c) both + in-flight dedupe | `(task, base)` handles re-restore and post-restart recovery, while `requestId` + `describeBatch` covers timeout-then-retry even if `main` advances before the retry arrives, and live verification ensures a deleted branch is never returned as stale. | yes |
| 2 | Have `TasksStore.restoreTask()` re-verify with the host instead of short-circuiting on a cached receipt, in addition to adding explicit `restoreTaskAgain(taskId)` | (a) short-circuit `restoreTask()` and rely only on `restoreTaskAgain()`; (b) re-verify with host on `restoreTask()` + explicit `restoreTaskAgain()` | `task-card.component.ts` (outside this fix round's write set) invokes `store.restoreTask(id)`. Re-verifying with the host fixes the stale-receipt bug immediately for card clicks without creating duplicate branches, while `restoreTaskAgain()` gives callers an explicit clear-and-restore path. | yes |
| 3 | Add `TaskHygieneGitPort.findExistingRestoreBranch` (instead of an unverified in-memory `(task, base)` cache) and reference its return type via `ReturnType<TaskHygieneGitPort['findExistingRestoreBranch']>` in the Electron adapter | (a) in-memory map only; (b) new port method + re-export in `task-specs/index.ts`; (c) new port method without touching `index.ts` | Checking git directly detects externally deleted restore branches and works across restarts; using `ReturnType<...>` stays strictly inside the permitted write set. | yes |

## Open items

- None. All four items (A–D) are implemented, verified with focused Jest/tsc/eslint runs, and ready for the short codex check.
