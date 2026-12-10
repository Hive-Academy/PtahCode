# P4 Task Retirement Queue — Review Fixes (r2)

Status: complete (Findings 1, 2 + 8, 3, and 6 fixed; Finding 4 untouched by design; Findings 5 and 7 deferred)

Worktree: `C:\projects\PtahCode\.claude-worktrees\task-retirement-queue` (branch `feat/task-retirement-queue`)

## Finding 1 — Sibling Restore Guard (UI + RPC)

- **Changes**:
  - `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:100`, `:392-427`, `:1392-1420`, `:1625`: disabled "Restore from archive" when `isSibling()` (`task.worktree` is set), matching the disabled Start pattern with `title="Open this worktree to restore the task."`, muted explanation text (`data-testid="task-card-restore-disabled-reason"`), `aria-describedby` linked to the unique reason id, and an early guard in `onRestore()`.
  - `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts:50`, `:131-147`, `:174-191`: added `resolveOpenRoot()` using `findOpenWorkspaceRoot()` for `tasks:hygieneRestore` so any `workspaceRoot` that is not an exact open workspace folder (including sibling worktree subdirectories under `.claude-worktrees/` as well as external paths) is refused with `RpcUserError(..., 'UNAUTHORIZED_WORKSPACE')`.
- **Tests**:
  - `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts` (1 new test in 143-test suite): `Finding 1: disables Restore on a sibling archived card with an accessible reason and never invokes restoreTask`.
  - `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.spec.ts` (1 new test in 10-test suite): `tasks:hygieneRestore refuses a sibling worktree path inside the open folder with UNAUTHORIZED_WORKSPACE (Finding 1)`.

## Finding 2 (+ 8) — Restore Delivery Receipt, Dedupe & Refresh Status

- **Changes**:
  - `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts:196-211`: additively widened `TasksHygieneRestoreResult` (`TasksHygieneRestoreSuccess`) with `targetBranch`, `targetWorktree`, and `commitSha`, mirroring `DoctorBatchResult`'s field names.
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:686-718`, `:813-851`: returned `{ taskId, status, statusInferred, targetBranch: prepared.branch, targetWorktree: prepared.worktreePath, commitSha }` from `restore()`.
  - `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts:136-145`: mapped `targetBranch`, `targetWorktree`, and `commitSha` onto the `tasks:hygieneRestore` wire response.
  - `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:182-217`, `:878-888`, `:1222`, `:2315-2485`, `:4004-4030`:
    - Added `TaskRestoreReceipt`, `TaskRestoreRefreshStatus`, `formatRestoreReceiptMessage()`, `restoreReceipts`, and `restoreReceipt(taskId, workspaceRoot?)`.
    - Formatted success banners as `Restore for <taskId> (<status>) committed on <targetBranch> (<shortSha>) — pending merge.` (never claiming `"Restored"`).
    - Deduplicated per `(normalizeRootKey(workspaceRoot), taskId)` across both concurrent in-flight restores (`pendingRestores`) and committed-but-unmerged receipts in the session (`_restoreReceipts`), re-surfacing the existing receipt instead of creating another branch; pruned receipts in `pruneRestoreReceipts()` once a subsequent board load shows the open-root copy unarchived.
    - Attached board-refresh status (`ok` / `skipped` / `failed`) to the receipt for both rejected calls and non-throwing `loadBoard()` / `loadTaskDetail()` failures (inspecting `_error()`, `_noWorkspace()`, and `detailErrorMessage`) so restore-specific branch context is preserved on `_actionMessage` and `_error` (Finding 8).
    - Surfaced transport/timeout uncertainty without claiming rollback (`unconfirmedRestoreError`).
  - `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:405-439`, `:1395-1420`: read `pendingRestoreReceipt` from `TasksStore` (with optional chaining for lightweight test doubles); kept the card archived and displayed `"Restore pending merge"` + `"Committed on <branch> — pending merge."` rather than claiming `"Restored"`.
- **Tests**:
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` (6 updated restore tests in 37-test suite): verified `targetBranch`, `targetWorktree`, and `commitSha` returned on every restore success path.
  - `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.spec.ts` (1 updated test in 10-test suite): `tasks:hygieneRestore forwards taskId and maps delivery receipt and typed failure (0e.9, Finding 2)`.
  - `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` (1 updated + 3 new tests in 190-test suite):
    - `restoreTask returns a pending-merge receipt on the hygiene branch and does not claim "Restored" (0e.9, Finding 2)`
    - `restoreTask deduplicates concurrent pending calls and repeated clicks before merge (Finding 2)`
    - `restoreTask attaches non-throwing board refresh failure to the receipt with restore context (Finding 8)`
    - `restoreTask surfaces uncertainty on transport timeout rather than claiming rollback (Finding 2)`
  - `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts` (1 updated + 1 new test in 143-test suite):
    - `Finding 2: keeps the card archived and shows pending-merge receipt text instead of claiming "Restored"`

## Finding 3 — Confirmation Counts (Journaled Retired vs Close-Out Runs)

- **Changes**:
  - `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts:213-309`: added pure shared helpers `isDoctorBatchRetirementKind()`, `rowStartsCloseOutRun()`, and `computeDoctorBatchCloseOut()` returning `DoctorBatchCloseOutBreakdown` (`terminalRowIds`, `retiredTerminalRowIds`, `admittedRunRowIds`, `deferredRunRowIds`, `applicableCount`). Retirement rows (`merged`, `superseded`, `artifacts`) journal `no_run_reason = 'retired'` and produce 0 close-out runs, so they are excluded from close-out admissions and `queueCap` deferrals while still counted in `terminalRowIds` and `retiredTerminalRowIds`.
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:485-502`, `:544-563`: used `computeDoctorBatchCloseOut()` in both `plan()` (`plannedCloseOutRuns`) and `apply()` (`queue-cap` deferrals + message naming non-retired tasks).
  - `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:220-231`: updated `expectedHygieneTotal()` to derive deferred rows from `computeDoctorBatchCloseOut()`.
  - `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.ts:305-355`: derived `terminalCount`, `retiredTerminalCount`, `closeOutRuns`, `deferredCloseOutRuns`, and `x1Sentence` from `computeDoctorBatchCloseOut()`, reporting terminal changes and retired rows separately from close-out runs and omitting cap warnings when 0 non-retired runs are eligible.
- **Tests**:
  - `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.spec.ts` (4 new tests):
    - `classifies retirement kinds vs fix kinds accurately`
    - `produces 0 close-out runs and 0 deferrals for one superseded row with close-out enabled`
    - `splits retired terminal rows from close-out admissions and queueCap deferrals in a mixed batch`
    - `produces 0 runs and 0 deferrals when close-out hook is disabled`
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` (1 updated test in 37-test suite): `excludes retired rows from queueCap while capping non-retired terminal rows in a mixed batch (Finding 3)`.
  - `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.spec.ts` (2 new tests in 35-test suite):
    - `Finding 3: one selected superseded row with close-out enabled reports 0 runs and no cap warning`
    - `Finding 3: a mix of retired and non-retired terminal rows splits terminal changes, retired rows, runs, and deferrals accurately`

## Finding 6 — Agent Inventory `showArchived` Default

- **Changes**:
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:52`, `:311`, `:1413`, `:1444-1450`: added optional `showArchived: z.boolean().optional()` to `TaskListArgsSchema` and passed `{ ...EMPTY_TASK_FILTER, showArchived: showArchived ?? true }` into `mergeStatusTypeFacets()` at the agent `tasks.list` boundary, preserving archived tasks in the agent inventory by default while keeping the UI board default `false`.
- **Tests**:
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts` (1 new test in 137-test suite): `includes archived tasks by default to preserve agent inventory semantics and honours explicit showArchived: false (Finding 6)`.

## Verification

All checks ran with `NODE_OPTIONS=--max-old-space-size=6144` inside `C:\projects\PtahCode\.claude-worktrees\task-retirement-queue`:

- **Jest** (all 7 changed spec files across 5 projects — **556 passed, 0 failed**):
  - `libs/shared`: `rpc-tasks-hygiene.types.spec.ts` — 1 suite, 4 passed
  - `libs/backend/task-specs`: `task-hygiene-batch.service.spec.ts` — 1 suite, 37 passed
  - `libs/backend/rpc-handlers`: `tasks-hygiene-rpc.handlers.spec.ts` — 1 suite, 10 passed
  - `libs/backend/vscode-lm-tools`: `tasks-namespace.builder.spec.ts` — 1 suite, 137 passed
  - `libs/frontend/tasks-ui`: `task-card.component.spec.ts`, `task-doctor-batch-dialog.component.spec.ts`, `tasks-store.service.spec.ts` — 3 suites, 368 passed
- **TypeScript (`tsc --noEmit`)**: passed with 0 errors on all 5 `tsconfig.lib.json` projects (`libs/shared`, `libs/backend/task-specs`, `libs/backend/rpc-handlers`, `libs/backend/vscode-lm-tools`, `libs/frontend/tasks-ui`).
- **ESLint**: `npx eslint <14 changed files>` passed with 0 errors (4 pre-existing `max-lines` warnings on files that were already >1,000 lines).

## Decisions

- **Shared close-out policy helper placement**: Placed `computeDoctorBatchCloseOut`, `isDoctorBatchRetirementKind`, and `rowStartsCloseOutRun` in `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts` (re-exported via `rpc.types.ts` -> `@ptah-extension/shared`) rather than adding a new backend plan field. Options: (a) new per-row plan field vs (b) pure shared helper in `libs/shared`. Evidence: dialog selection toggles live on the client, so a pure shared function lets `TaskHygieneBatchService.plan()`, `.apply()`, `TasksStore.expectedHygieneTotal()`, and `TaskDoctorBatchDialogComponent` compute identical admissions and deferrals for any live selection without duplicating logic. Reversible.
- **Exact open-root check scoped to `tasks:hygieneRestore`**: Added `resolveOpenRoot()` using `findOpenWorkspaceRoot()` for `tasks:hygieneRestore` (leaving `resolveRoot()` untouched for the other hygiene methods). Options: (a) tighten `tasks:hygieneRestore` only vs (b) tighten all 5 hygiene methods. Evidence: the prompt specifically targeted `tasks:hygieneRestore` for sibling-row protection, minimizing behavioral blast radius on unrelated hygiene callers. Reversible.
- **Restore receipt clearing**: Cleared a stored pending-merge receipt for `(workspaceRoot, taskId)` in `TasksStore.pruneRestoreReceipts()` once a subsequent board load shows the open-root task unarchived (`worktree === undefined && archived !== true`). Options: (a) keep for the whole session vs (b) clear when the board observes the merge. Evidence: clearing upon observed unarchive prevents stale "pending merge" state if the task is merged and later re-archived in the same session. Reversible.

## Open items

- Pre-existing uncommitted files in this worktree (`.ptah/specs/TASK_2026_2433_642b/context.md` and `code-logic-review-r2.md`) were left untouched per read-only git rules.
- Finding 4 (strong-merged archive-only vs cancelled) was intentionally left unchanged as disputed/archive-only by design; Findings 5 and 7 remain deferred as instructed.
- Angular template compilation (`ngc --noEmit`) was not run by this lane per lane verification rules; coordinating agent / PR CI runs full template type-checking.
