# Code Logic & Style Review — TASK_2026_2415_82b2

## Scope and Evidence

### Reviewed Scope
Uncommitted working-tree diff on branch `fix/task-close-out-links` at `C:\projects\PtahCode\.claude-worktrees\fix-task-close-out-links-fac4be4d80c3` (22 modified files + 2 new migration files).

### Background Documents Read in Full
- `.ptah/specs/TASK_2026_2415_82b2/context.md` (1–95)
- `.ptah/specs/TASK_2026_2415_82b2/decisions.md` (decisions 1–10)
- `.ptah/specs/TASK_2026_2415_82b2/status.md` (Batch A and Batch B reports, 1–314)
- `CLAUDE.md` (lane verification and worktree rules)

### Production Files Read in Full (Whole Files + `git diff`)
1. `libs/backend/persistence-sqlite/src/lib/migrations/0090_task_close_out_linked.ts` (1–12)
2. `libs/backend/persistence-sqlite/src/lib/migrations/index.ts` (1–592)
3. `libs/backend/task-end-hook/src/lib/persistence/task-end-store.interface.ts` (1–339)
4. `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts` (1–966)
5. `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts` (1–366)
6. `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts` (1–131)
7. `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.ts` (1–222)
8. `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts` (1–289)
9. `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-close-out.tools.ts` (1–81)
10. `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts` (1–1440)
11. `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts` (imports, constructor, `build()`, `resolveSessionWorkspaceRoot`, `resolveCallerLiveSessionId`, `recordWorktreeForCaller`)
12. `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts` (task specs routing cases 3260–3320)

### Collaborators & Call Sites Inspected for End-to-End Verification
- `libs/backend/session-organization/src/lib/session-organization.store.ts` (`getOrganization`, `linkTask`, `writeTaskLink`, `recordAgentStartedSession`)
- `libs/backend/session-organization/src/lib/session-organization.service.ts` (`linkTask`, `capture`, `commitCapture`, `resolveRoot`)
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/session-organization-namespace.builder.ts` (1–163)
- `libs/backend/platform-core/src/utils/normalize-workspace-root.ts` (33–40)
- `libs/backend/platform-electron/src/git/task-cleanup.adapter.ts` (`inspectTaskWorktree`, `removeWorktree`)
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts` (`recordOrganization`)
- `apps/ptah-electron/src/activation/task-end-hook.activation.ts` (85–204)
- `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts` (165–194)
- `apps/ptah-electron/src/di/task-end-hook-composition.ts` (`readMerged` 295–370)
- `apps/ptah-electron/src/di/task-end-hook-composition.spec.ts` (155–189)
- Global grep across the repository for `TaskCloseOutRequest`, `CloseOutIdentity`, `CloseOutRunRecord`, `getOrCreateCloseOut`, `.closeOut(`, `tasks.create(`, `SESSION_ORGANIZATION_STORE_TOKEN`.

### Specs Inspected
All changed/added specs were inspected in full (`git diff` + full reads for new specs): `0090_task_close_out_linked.spec.ts`, `task-close-out.service.spec.ts`, `task-pr-reconcile-scan.spec.ts`, `task-pr-reconciler.service.spec.ts`, `sqlite-task-end.store.spec.ts`, `task-close-out.tools.spec.ts`, `task-close-out.namespace.spec.ts`, `tasks-namespace.builder.spec.ts`, `ptah-api-builder.service.spec.ts`, `protocol-dispatcher.spec.ts`, `effective-tool-list.spec.ts.snap`, `task-end-hook-composition.integration.spec.ts`.

### Focused Execution Evidence
- Ran `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts` -> **FAIL** (exit code 1): `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts:169:11 - error TS2741: Property 'linked' is missing ... but required in type 'CloseOutRunRecord'`.
- Full `ptah-electron:typecheck` remained unavailable locally due to heap OOM (reported by orchestrator); targeted grep + focused Jest run proved the Electron spec breakage directly, while confirming Electron production composition wiring in `apps/ptah-electron/src/di/task-end-hook-composition.ts` and `apps/ptah-electron/src/activation/task-end-hook.activation.ts` compiles cleanly and handles `'(no linked worktree)'` safely.

---

## Five Logic Answers

### 1. Does any path silently turn failure into success (or silently no-op when it must act)?
**Yes — three distinct paths in Scope 1 (`ptah_task_create` linking):**
- **Worktree root / Windows normalization mismatch (`ptah-api-builder.service.ts:1042-1046`, `tasks-namespace.builder.ts:1180`)**: When `ptah_task_create` is called with `worktreePath` (the standard worktree workflow in `CLAUDE.md:94`), `context.root` is `worktreePath`, not the main workspace root. `SessionOrganizationStore.getOrganization(workspaceRoot, sessionId)` (`session-organization.store.ts:21-24, 625-632`) performs a raw SQLite equality lookup expecting `normalizeWorkspaceRoot(mainWorkspaceRoot)` (lowercase Windows drive letter, no trailing slash). Passing `worktreePath` (or an unnormalized Windows `C:\...` root) returns `null`, causing `if (!callerWorktreePath) return;` to silently skip linking 100% of the time in the primary production scenario.
- **Tab ID vs canonical live session ID (`protocol-dispatcher.ts:3278`, `ptah-api-builder.service.ts:1042-1053`)**: `getCallerSessionId()` can return a webview tab ID or provisional ID in Electron chat sessions. `SessionOrganizationStore` rows are keyed by canonical SDK/provider `sessionId` (and `SessionOrganizationService.resolveRoot` drops tab IDs). Passing a tab ID to `getOrganization` silently returns `null` and skips linking.
- **Synthetic-worktree enrichment corruption (`sqlite-task-end.store.ts:211-223`)**: Not silent-success, rather silent state corruption — an incoming unlinked run (`value.linked === false`, `value.worktreePath === '(no linked worktree)'`) hitting a pre-0090 `worktree_path === main_root` row overwrites `worktree_path` with `'(no linked worktree)'` while leaving `linked = 1` and resetting `worktree`/`branch` steps to `pending`.

### 2. Is there any surprising behavior for valid callers?
**Yes:**
- Calling `ptah_task_create` from a session in worktree A with `{ worktreePath: wtB }` (creating a task in a different registered worktree B) would link the task in B to the session in A once the root/session-ID lookup is fixed, because `onTaskCreated` never checks whether `callerWorktreePath` matches the requested `worktreePath`.
- In `task-close-out.service.ts:250-292`, when `linked === false`, `worktree` and `branch` transition to `skipped/worktree-already-gone` even if `learning` is still `pending/awaiting-main-update` (unlike `linked === true`, which returns `refused/learning-pending`). This is actually desirable (there is no worktree to preserve while waiting for `main` to update, and learning reads from `mainRoot`), though worth keeping explicit.
- Calling `ptah_task_close_out` on a task that has a live link AND also passing an explicit `branch` silently ignores `explicitBranch` (documented in JSDoc) while still enforcing the `prNumber` cross-check against the live link's PR.

### 3. Are there inputs that produce wrong answers?
**Yes:**
- `ptah_task_create({ title, type, worktreePath: '<repo>/.claude-worktrees/<wt>' })` from an attributed worktree session: creates the task, fails to link it (Blocking B1/B2).
- `ptah_task_close_out({ taskId, workspaceRoot, branch: '   ' })`: whitespace-only `branch` passes `z.string().min(1)` and truthy `if (!branch)`, sending `"   "` to `getPrStatus` instead of refusing as invalid/missing branch (Minor M2).
- Pre-0090 `task_close_out_runs` row with `worktree_path === main_root` (`linked = 1`) + manual `ptah_task_close_out({ taskId, workspaceRoot, branch: 'feat/x' })` with no live link (`linked = false`): corrupts row to `{ worktree_path: '(no linked worktree)', linked: 1 }` and causes subsequent cleanup retry/scan to probe git with `'(no linked worktree)'` (Blocking B4).

### 4. What happens on dependency failure, timeout, or malformed data?
- **`taskSessionStore.getOrganization` throws (Blocking B3)**: `SessionOrganizationStore.getOrganization` throws synchronously when SQLite is closed/busy/corrupted (`session-organization.store.ts:26-27`). `onTaskCreated` has no `try/catch`, and `tasks-namespace.builder.ts:1178` calls it inside `create()`'s outer `try { ... } catch` *after* `context.writer.create()` has already committed the task folder to disk. A store failure turns a committed creation into `{ ok: false, error, requestId }`.
- **`sessionOrganizationRecorder.linkTask` throws**: Production implementation never throws, but a test double or faulty host implementation throwing would similarly fail `create()` after disk write unless wrapped (unlike `recordWorktreeForCaller` at `ptah-api-builder.service.ts:1424-1436` and `buildSessionOrganizationNamespace` at `session-organization-namespace.builder.ts:144-159`, which both wrap it).
- **`getPrStatus` fails/times out in `task-close-out.namespace.ts:171-176`**: Throws are caught at `:205-211` -> `{ status: 'retryable-failure' }`; `{ kind: 'unknown' }` -> `{ status: 'refused', reason: 'A merged PR could not be confirmed.' }`. Safe.
- **Malformed SQLite `linked` value**: `closeOutRunRow` (`sqlite-task-end.store.ts:130`) validates `z.number().int().min(0).max(1).transform((v) => v === 1)`, rejecting anything outside `0 | 1`. Safe.
- **`ptah-electron` typecheck/tests (Blocking B5)**: Fails to compile `task-end-hook.activation.spec.ts:169` (`TS2741`).

### 5. Are any requirements from the background missing or violated?
- **Scope 1 ("link at creation")**: Implemented structurally, **not working in Electron production** due to B1 (wrong/unnormalized workspace root), B2 (raw tab ID instead of `resolveCallerLiveSessionId()`), and B3 (uncaught store throw breaking `create`).
- **Scope 2 ("explicit close-out from merged PR evidence without a live worktree")**: Mostly solid and well-isolated, with two defects to fix: B4 (`getOrCreateCloseOut` synthetic-worktree enrichment corrupting `worktree_path` while leaving `linked = 1`) and B5 (`task-end-hook.activation.spec.ts` compile/assertion failure).
- **Scope 3 ("backfill 5 merged tasks")**: Operational follow-up after code lands, outside this code diff as expected.

---

## Five Style Answers

### 1. Six-month maintainability
The Scope 2 `linked: boolean` persistence design (migration 0090 + `CloseOutIdentity.linked` + first-line short-circuit in `cleanupSteps` + literal sentinel `'(no linked worktree)'`) is clean, self-documenting, and easy to reason about. The Scope 1 wiring in `ptah-api-builder.service.ts:1041-1054`, however, breaks the file's own conventions (`resolveCallerLiveSessionId()`, `resolveSessionWorkspaceRoot()`, `try/catch` around organization side effects), making it a trap for future readers who expect `tasks` to follow the same caller-attribution model as `git`/`sessionOrganization`/`cron`.

### 2. Misreadable or deceptive code
- `ptah-api-builder.service.spec.ts:1718` uses `const ROOT = 'D:\\worktree-root'` as *both* `event.workspaceRoot` and `worktreePath`, which hides the distinction between main workspace root (the DB key in `session_organization`) and worktree path (the `worktree_path` column value).
- `task-close-out.namespace.ts:158-186` re-checks `candidate?.worktreePath && candidate.branch` three times and casts `(candidate?.worktreePath as string)` on line 186 instead of narrowing once to a typed `liveLink`.
- `task-pr-reconcile-scan.ts:81` and `task-pr-reconciler.service.ts:204` construct `{ linked: false, autoRemoveMergedWorktreeAndBranch: true }` when resuming an unlinked run under an opted-in setting, which looks contradictory to a reader even though `cleanupSteps` guards it via `if (!linked)`.

### 3. Maintenance cost
Low for Scope 2 once B4 and B5 are fixed. Threading `callerSessionId` through `protocol-dispatcher.ts` -> `tasks-namespace.builder.ts` -> `ptah-api-builder.service.ts` for Scope 1 is slightly more ceremony than `buildGitNamespace`/`buildSessionOrganizationNamespace` (which accept a `resolveCallerSessionId` callback in `deps` and don't touch `protocol-dispatcher.ts`), though keeping the `tasks.create(args, callerSessionId?)` parameter is acceptable as long as `PtahAPIBuilder` resolves the canonical live session ID rather than trusting a raw tab ID.

### 4. Local-pattern consistency
- **Consistent**: Migration 0090 SQL style, header security comment, registration in `migrations/index.ts`, and `0090_task_close_out_linked.spec.ts` follow `0082_cron_job_budget` / `0089_lane_outcome_limit_reset` cleanly. SQLite `INTEGER NOT NULL DEFAULT 1` + Zod `z.number().int().min(0).max(1).transform((v) => v === 1)` matches repo conventions. Tool schema budget (`186 <= 201` chars) and snapshot regeneration match `mcp-contract.sweep.spec.ts` and `effective-tool-list.spec.ts`.
- **Inconsistent**: `ptah-api-builder.service.ts:1041-1054` diverges from `git` (`:983, :1416-1437`), `cron` (`:1084-1087`), `sessionOrganization` (`:1092-1095`), and `harness` (`:1151`) by not using `resolveCallerLiveSessionId()`, not normalizing the workspace root via `normalizeWorkspaceRoot`, and omitting `try/catch`.

### 5. Clearer alternatives
- In `ptah-api-builder.service.ts`, extract a small private helper `linkCreatedTaskForCaller(taskId: string, createdRoot: string, explicitWorktreePath?: string): void` mirroring `recordWorktreeForCaller` (`:1416-1437`): resolves `sessionId = this.resolveCallerLiveSessionId()`, resolves `orgRoot = this.resolveSessionWorkspaceRoot()`, normalizes `orgRoot` with `normalizeWorkspaceRoot`, checks `callerWorktreePath` (and compares with `explicitWorktreePath` when given) inside a single `try/catch`, and calls `sessionOrganizationRecorder.linkTask(...)`.
- In `task-close-out.namespace.ts:158-187`, introduce `const liveLink = candidate?.worktreePath && candidate.branch ? { worktreePath: candidate.worktreePath, branch: candidate.branch } : null;` to eliminate three duplicate checks and the `as string` assertion.

---

## Failure Modes

1. **Silent no-op on worktree task creation (Scope 1)** — `ptah_task_create({ worktreePath })` passes `context.root === worktreePath` to `taskSessionStore.getOrganization(worktreePath, sessionId)`; store keys by `normalizeWorkspaceRoot(mainRoot)` -> returns `null` -> no link written -> future merged PR close-out still lacks a link.
2. **Silent no-op on Windows / Electron tab sessions (Scope 1)** — Unnormalized `C:\...` root vs normalized `c:\...` key in SQLite, OR tab ID from `getCallerSessionId()` vs canonical SDK session ID in SQLite -> returns `null` -> no link written.
3. **Committed task creation reported as failed (Scope 1)** — `SessionOrganizationStore.getOrganization` throws when SQLite connection is closed/locked -> outer `catch` in `tasks-namespace.builder.ts:1197` returns `{ ok: false, error, requestId }` even though `task.md` is already on disk.
4. **Cross-worktree mis-linking (Scope 1)** — Session running in `wt-A` calls `ptah_task_create({ worktreePath: wt-B })` -> once B1/B2 are fixed, links task in `wt-B` to session in `wt-A` -> wrong worktree/branch later associated with the task.
5. **Pre-0090 synthetic row corruption + git probe on sentinel path (Scope 2)** — Pre-0090 `task_close_out_runs` row with `worktree_path === main_root` (`linked = 1`) hit by unlinked manual `ptah_task_close_out` (`linked = false`, `worktreePath = '(no linked worktree)'`) -> `getOrCreateCloseOut` overwrites `worktree_path` with `'(no linked worktree)'` while keeping `linked = 1` and resets steps to `pending` -> subsequent cleanup probes git with `'(no linked worktree)'` and refuses with `git-refused`.
6. **Electron CI build/test break (Scope 2)** — `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts` fails `tsc`/Jest (`TS2741` on missing `linked`, plus `toHaveBeenCalledWith(request)` mismatch).

---

## Findings

### Blocking Findings

#### B1. `onTaskCreated` queries `taskSessionStore.getOrganization` with `context.root` (worktree path & unnormalized) instead of `normalizeWorkspaceRoot(sessionWorkspaceRoot)`
- **Location**: `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:1177-1183` and `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts:1041-1054`
- **Impact**: Scope 1 silently fails to link tasks in the exact workflow it exists to fix (`ptah_task_create({ worktreePath })`, per `CLAUDE.md:94`), and on Windows even when `worktreePath` is omitted. `tasks-namespace.builder.ts:1009` sets `context.root = worktreePath` when `worktreePath` is supplied, and passes `workspaceRoot: context.root` to `onTaskCreated`. `SessionOrganizationStore.getOrganization(workspaceRoot, sessionId)` (`session-organization.store.ts:21-24, 625-632`) expects an already-normalized main workspace root (`normalizeWorkspaceRoot(mainRoot)`, lowercase Windows drive letter, no trailing slash) and performs a literal `WHERE workspace_root = ? AND session_id = ?` lookup. Querying with a worktree path or unnormalized `C:\...` path always returns `null`, causing `onTaskCreated` to return early without calling `linkTask`.
- **Correction**: In `ptah-api-builder.service.ts`, import `normalizeWorkspaceRoot` from `@ptah-extension/platform-core`, resolve the organization workspace root via `const sessionRoot = this.resolveSessionWorkspaceRoot(); if (!sessionRoot) return;` (never using `context.root` when it is a worktree path, and never falling back to `$HOME`), call `this.taskSessionStore?.getOrganization(normalizeWorkspaceRoot(sessionRoot), liveSessionId)`, and pass `workspaceRootHint: sessionRoot` to `linkTask`. Update `ptah-api-builder.service.spec.ts` to test `worktreePath !== mainWorkspaceRoot` and Windows uppercase drive-letter normalization.

#### B2. `ptah_task_create` threads raw `getCallerSessionId()` (may be a tab ID or provisional ID) instead of resolving via `resolveCallerLiveSessionId()`
- **Location**: `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:3277-3281` and `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts:1041-1054`
- **Impact**: In Electron chat sessions (SDK, Codex, provider sessions), `getCallerSessionId()` can return a webview tab ID or provisional session ID rather than the canonical live SDK/provider session ID stored in `session_organization`. Every other session-organization producer in `ptah-api-builder.service.ts` (`git` at `:983`, `cron` at `:1084`, `sessionOrganization` at `:1092`, `harness` at `:1151`) uses `this.resolveCallerLiveSessionId()` precisely because `SessionOrganizationStore` keys rows by canonical session ID and `SessionOrganizationService.resolveRoot` drops tab IDs (`session-organization.service.ts:795, 926-935`). Passing a raw tab ID causes `getOrganization` to return `null` and silently skips linking.
- **Correction**: Resolve the canonical live session ID using `this.resolveCallerLiveSessionId()` in `ptah-api-builder.service.ts` (matching `git` / `sessionOrganization` / `cron`) rather than querying `taskSessionStore` or calling `linkTask` with raw `getCallerSessionId()`. If `resolveCallerLiveSessionId()` returns `undefined` (unattributed or provisional caller), do not query the store or call `linkTask`. Add unit tests in `ptah-api-builder.service.spec.ts` verifying tab-ID resolution to canonical `realSessionId` and skipping provisional/unknown callers.

#### B3. Uncaught throw from `taskSessionStore.getOrganization(...)` (or a faulty recorder) fails `ptah_task_create` after the task was written to disk
- **Location**: `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts:1041-1054` and `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:1177-1199`
- **Impact**: `SessionOrganizationStore.getOrganization` is synchronous SQLite I/O that explicitly throws when the DB connection is closed or fails (`session-organization.store.ts:26-27`). `onTaskCreated` has no `try/catch`, and `tasks-namespace.builder.ts:1178` invokes `deps.onTaskCreated?.(...)` inside the `try` block *after* `context.writer.create()` succeeded. Any exception thrown by `taskSessionStore` (or a misbehaving recorder) is caught at `:1197` and returned as `{ ok: false, error, requestId }`, telling the caller that task creation failed after the task folder and `task.md` were already created on disk.
- **Correction**: Wrap the body of `onTaskCreated` in `ptah-api-builder.service.ts` in `try { ... } catch (error: unknown)` with debug/warn logging (matching `recordWorktreeForCaller` at `:1424-1436`), AND wrap `deps.onTaskCreated?.(...)` in `tasks-namespace.builder.ts:1177-1183` in its own `try/catch` (matching `readEndHook` at `:1102-1109`) so no post-create hook failure can ever turn a committed task creation into `ok: false`. Add throwing-store and throwing-recorder tests in `tasks-namespace.builder.spec.ts` and `ptah-api-builder.service.spec.ts`.

#### B4. `SqliteTaskEndStore.getOrCreateCloseOut` synthetic-worktree enrichment overwrites `worktree_path` with `'(no linked worktree)'` while leaving `linked = 1`
- **Location**: `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:211-223`
- **Impact**: If an existing close-out row has `worktree_path === main_root` (e.g. a pre-0090 synthetic row whose `linked` defaulted to `1` via migration 0090 and whose `worktree`/`branch` steps are `refused/no-task-worktree`), and manual `ptah_task_close_out` is later called with an explicit `branch` (`value.linked === false`, `value.worktreePath === '(no linked worktree)'`), lines 211–215 evaluate to `true` (`normalizeWorkspaceRoot(row.worktreePath) === storedRoot && normalizeWorkspaceRoot('(no linked worktree)') !== incomingRoot && value.branch.trim() !== ''`). Lines 216–222 then overwrite `worktree_path` with `'(no linked worktree)'` and reset `worktree`/`branch` steps to `pending`, while leaving `linked = 1`. On a subsequent `reconcileScanPass` or `ptah_task_cleanup_completed` with `allowRemoval = true`, `cleanupSteps` sees `linked === true` and invokes `this.cleanup.inspectTaskWorktree(mainRoot, '(no linked worktree)', branch)`, executing `git worktree list` against the sentinel string (refused by `!inside(resolved, context.area)` before deletion, so no data is deleted, but disk/git is probed and the steps land on `refused/git-refused` instead of remaining undisturbed / skipped).
- **Correction**: Add `value.linked &&` to the `else if` guard at `sqlite-task-end.store.ts:211-215`:
  ```ts
  } else if (
    value.linked &&
    normalizeWorkspaceRoot(row.worktreePath) === storedRoot &&
    normalizeWorkspaceRoot(value.worktreePath) !== incomingRoot &&
    value.branch.trim() !== ''
  ) {
  ```
  Add a regression test in `sqlite-task-end.store.spec.ts` proving an unlinked incoming identity (`linked: false`, `worktreePath: '(no linked worktree)'`) does not overwrite a `worktree_path === main_root` row or reset its `no-task-worktree` refusals.

#### B5. `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts` fails TypeScript compilation (`TS2741`) and assertion after adding required `linked` to `CloseOutRunRecord`
- **Location**: `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts:169-187`
- **Impact**: Breaks `ptah-electron` typecheck and Jest suite in CI (missed locally because `ptah-electron:typecheck` OOMed). Verified directly via Jest: line 169 fails with `TS2741: Property 'linked' is missing ... but required in type 'CloseOutRunRecord'`. In addition, lines 180–187 assert `expect(run).toHaveBeenCalledWith(request)` where `request` omits `linked`, which will fail at runtime because `reconcileScanPass` now attaches `linked: stored.linked`.
- **Correction**: Add `linked: true` to `stored` (line 169) and `linked: true` to `request` (line 180) in `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts`, and re-run that focused spec to verify pass.

---

### Serious Findings

#### S1. `onTaskCreated` does not verify that an explicitly requested `worktreePath` matches `callerWorktreePath`
- **Location**: `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:1177-1183` and `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts:1041-1054`
- **Impact**: Once B1/B2 are fixed, if a session whose org row has `worktreePath = wt-A` calls `ptah_task_create({ worktreePath: wt-B, ... })` (creating a task inside a *different* registered worktree `wt-B`), `onTaskCreated` only checks `if (!callerWorktreePath) return;` and links the task in `wt-B` to the session in `wt-A`. Downstream PR-reconcile and close-out for that task would then inspect `wt-A` and `wt-A`'s branch instead of `wt-B`.
- **Correction**: Pass `worktreePath?: string` (from `parsed.data.worktreePath`) on the `onTaskCreated` event; when `event.worktreePath` is present, require `normalizeWorkspaceRoot(callerWorktreePath) === normalizeWorkspaceRoot(event.worktreePath)` before calling `linkTask`.

---

### Minor Findings

#### M1. Resumed/retried unlinked runs pass `autoRemoveMergedWorktreeAndBranch: true` when the user opt-in setting is enabled
- **Location**: `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts:81` and `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.ts:204`
- **Impact**: Not exploitable today because `TaskCloseOutService.cleanupSteps` checks `if (!linked)` before `allowRemoval`, so disk/git are not touched. Still weakens defense-in-depth and violates the `context.md:90` invariant that `autoRemoveMergedWorktreeAndBranch` is always `false` on unlinked runs.
- **Correction**: Set `autoRemoveMergedWorktreeAndBranch: stored.linked && autoRemoveMergedWorktreeAndBranch` in `task-pr-reconcile-scan.ts:81` and `autoRemoveMergedWorktreeAndBranch: request.linked && (this.settings.read().taskCloseOut?.autoRemoveMergedWorktreeAndBranch === true)` in `task-pr-reconciler.service.ts:204`.

#### M2. `TaskCloseOutArgsSchema` and `task-close-out.namespace.ts` accept whitespace-only `branch`
- **Location**: `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-close-out.tools.ts:20` and `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts:163-166`
- **Impact**: `branch: "   "` passes `z.string().min(1)` and truthiness `if (!branch)`, invoking `getPrStatus(workspaceRoot, "   ")` instead of rejecting at validation.
- **Correction**: Use `branch: z.string().trim().min(1).optional()` in `TaskCloseOutArgsSchema` and `explicitBranch?.trim()` in `task-close-out.namespace.ts`.

#### M3. Duplicate `candidate?.worktreePath && candidate.branch` check and `as string` assertion
- **Location**: `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts:158-187`
- **Impact**: Minor readability/type-safety friction (checked three times and cast with `as string` on line 186).
- **Correction**: Narrow once into `const liveLink = candidate?.worktreePath && candidate.branch ? { worktreePath: candidate.worktreePath, branch: candidate.branch } : null;` and derive `linked`, `branch`, and `worktreePath` from `liveLink` without `as string`.

#### M4. Spec gaps on `linked: false` resume/retry and mixed live-link + explicit-`branch` precedence
- **Location**: `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts`, `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.spec.ts`, `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts`
- **Impact**: `reconcileScanPass` and `watchLearningWait` specs only use `linked: true` fixtures, so `linked: false` propagation on resume/retry is untested; `task-close-out.namespace.spec.ts` does not assert live-link precedence when both a live link and `explicitBranch` are present.
- **Correction**: Add targeted unit tests for resuming a `linked: false` run in `reconcileScanPass` and `watchLearningWait`, and for calling `closeOut` with both a live link and an explicit `branch`/`prNumber`.

---

## Data Flow for `linked` End-to-End

1. **Manual MCP entry (`ptah_task_close_out`)**:
   - `task-close-out.tools.ts:11-24, 60-71`: `TaskCloseOutArgsSchema` validates `{ taskId, workspaceRoot, branch?, prNumber? }` (strict) and forwards to `api.tasks.closeOut(parsed.data)`.
   - `task-close-out.namespace.ts:157-194`: Resolves `links = deps.getLinks?.(workspaceRoot, taskId) ?? []` and finds `candidate = links.find((l) => l.worktreePath && l.branch)`.
     - Computes `linked = Boolean(candidate?.worktreePath && candidate.branch)`.
     - When `linked === true`: `branch = candidate.branch`, `worktreePath = candidate.worktreePath`, `autoRemoveMergedWorktreeAndBranch = deps.allowRemoval?.() === true`.
     - When `linked === false`: `branch = explicitBranch` (refuses `'No linked task worktree and branch.'` if absent), `worktreePath = '(no linked worktree)'`, `autoRemoveMergedWorktreeAndBranch = false` unconditionally (verified against focus Q2).
     - Confirms PR via `deps.getPrStatus(workspaceRoot, branch)` (`pr.kind === 'merged' && pr.number && pr.url`), cross-checks `expectedPrNumber !== undefined && pr.number !== expectedPrNumber` -> `pr-number-mismatch`, and passes `linked` into `service.start(request, true)`.
2. **Automatic PR-reconcile entry (fresh merge)**:
   - `task-pr-reconcile-scan.ts:105-115`: Filters carriers for `links` with `candidate.worktreePath && candidate.branch`; skips under `no-session-link` or `no-branch` otherwise (verified against focus Q4: evidence-only path is unreachable from the automatic scan).
   - `task-pr-reconciler.service.ts:86-94`: Constructs `TaskCloseOutRequest` with hardcoded `linked: true` (verified against focus Q3).
3. **Persistence (`SqliteTaskEndStore`)**:
   - `0090_task_close_out_linked.ts:11`: `ALTER TABLE task_close_out_runs ADD COLUMN linked INTEGER NOT NULL DEFAULT 1;` (static SQL, registered as version 90 immediately after 89 in `migrations/index.ts:587-591`; pre-0090 rows default to `1`; verified against focus Q6).
   - `sqlite-task-end.store.ts:119-131, 183-197`: `closeOutIdentitySchema` requires `linked: z.boolean()`; `INSERT OR IGNORE` writes `value.linked ? 1 : 0`; `closeOutRunRow` reads `0 | 1` and transforms via `value === 1` to `boolean`.
   - **Defect B4 at `sqlite-task-end.store.ts:211-223`**: On conflict-free existing row with `worktree_path === main_root`, missing `value.linked &&` allows an incoming `linked: false` call to overwrite `worktree_path` with `'(no linked worktree)'` while keeping stored `linked = 1`.
4. **Execution & cleanup (`TaskCloseOutService`)**:
   - `task-close-out.service.ts:43, 86`: `requestSchema` requires `linked: z.boolean()`.
   - `task-close-out.service.ts:246-293` (`cleanupSteps`): Reads `linked` from `this.requireRun(runId)` (stored DB record, not ephemeral request).
     - `worktree` callback line 253: `if (!linked) return { state: 'skipped', reason: 'worktree-already-gone' };` — runs before `learningTerminal`, `allowRemoval`, `inspectTaskWorktree`, and `removeWorktree`.
     - `branch` callback line 282: `if (!linked) return { state: 'skipped', reason: 'worktree-already-gone' };` — runs before `worktree?.state !== 'ok'`, `allowRemoval`, and `deleteBranch`.
     - No other code path in `TaskCloseOutService` invokes `this.cleanup.*` (verified against focus Q1, conditional on fixing B4 so a stored row never pairs `linked: true` with `'(no linked worktree)'`).
   - `cleanupCompleted` (`:131-144`): Calls `this.cleanupSteps(this.requireRun(runId), allowRemoval, true)`. Already-skipped steps are skipped by `canStartStep` (`:328`), and any unstarted step on a `linked === false` record hits the line 253/282 short-circuit.
5. **Resume & learning-wait retry paths**:
   - `task-pr-reconcile-scan.ts:76-86`: Carries forward `linked: stored.linked` into `resumeStored` request (note M1 on `autoRemoveMergedWorktreeAndBranch`).
   - `task-pr-reconciler.service.ts:115-120, 202-205`: `watchLearningWait` stores `linked: record.linked`, and `retryLearningWait` spreads `...request` (note M1 on `autoRemoveMergedWorktreeAndBranch`).
6. **Downstream readers**:
   - `apps/ptah-electron/src/di/task-end-hook-composition.ts:316-317` (`TaskCompletionLedger.readMerged`): Checks `if (!isAbsolute(path) || ...)` before `lstat(path)`. Because `'(no linked worktree)'` is not absolute, `readMerged` records the task as merged without probing disk.
   - `task-close-out.namespace.ts:94-108` (`closeOutStatus`): Maps internal `state: 'skipped'` to external `{ state: 'skipped', reason: 'worktree-already-gone', detail: null, retryable: false }`.

---

## Requirements Fulfillment (Against Background)

| Requirement (`context.md` / `decisions.md`) | Status | Notes |
| --- | --- | --- |
| Scope 1: `ptah_task_create` links task to calling session when session's org row has `worktreePath` | **Not met** | Fails in production due to B1 (worktreePath/unnormalized root passed to `getOrganization`), B2 (raw tab ID not resolved via `resolveCallerLiveSessionId()`), and B3 (uncaught store throw breaks task creation). |
| Scope 1: `ptah_session_start` with explicit `taskId` left untouched | **Met** | Untouched; confirmed already atomic via `recordAgentStartedSession`. |
| Scope 2: `ptah_task_close_out` accepts optional `branch` (+ optional `prNumber` cross-check) when no live link exists | **Met** (minor M2) | Works cleanly; trims/rejects whitespace-only `branch` as M2. |
| Scope 2: `autoRemoveMergedWorktreeAndBranch` forced `false` on evidence-only path regardless of user setting | **Met on initial start** (minor M1 on resume/retry) | Enforced at `task-close-out.namespace.ts:193`; add defense-in-depth guard on resume/retry (M1). |
| Scope 2: Dispose skips worktree/branch as `skipped/worktree-already-gone` without ever probing disk/git | **Mostly met** (blocked by B4) | `cleanupSteps` short-circuits cleanly when `record.linked === false`, but B4 in `getOrCreateCloseOut` can corrupt a pre-0090 `worktree_path === main_root` row to `{ worktree_path: '(no linked worktree)', linked: 1 }`. |
| Scope 2: Automatic status-hook and background PR-reconcile scan unchanged (`no-session-link` eligibility preserved, `linked: true`) | **Met** | `dispose-evaluate.step.ts` untouched; `reconcileScanPass` eligibility loop untouched; `reconcileTask` hardcodes `linked: true`. |
| Electron-first compatibility & compilation | **Not met** (blocked by B5) | `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts` fails TS2741 and request assertion. Production Electron composition is compatible. |
| Migration 0090 valid SQLite, safe default, ordered after 89 | **Met** | Verified syntax, static SQL, `DEFAULT 1`, registration order, and unit test. |

---

## Edge Cases

- **Unlinked task that DOES have session links without `worktreePath`/`branch`**: `candidate` is `undefined`, `linked` is `false`, `sessionIds` still carries `links.map((l) => l.sessionId)`. Memory curation curates those sessions, harvest runs from `mainRoot`, and worktree/branch skip cleanly. Good behavior.
- **Unlinked task whose `main` checkout hasn't pulled the task folder yet**: `learn()` defers `learning` with `awaiting-main-update`; `worktree` and `branch` still skip immediately (`!linked`). On later `reconcileScanPass` resume, `listIncompleteRuns` picks up the run (because `learning` is `pending`), carries `linked: false`, runs `learn()`, and `canStartStep` leaves `worktree`/`branch` as `skipped`. Clean (strengthen with M1).
- **Pre-0090 `task_close_out_runs` row with `worktree_path === main_root` hit by unlinked manual close-out**: **Broken (B4)** — overwrites `worktree_path` with `'(no linked worktree)'` while keeping `linked = 1`.
- **Unlinked run followed later by automatic reconcile with a real link for the same `(repoId, taskId, prNumber)`**: `getOrCreateCloseOut` keeps `linked = 0` and `'(no linked worktree)'` (already acknowledged in `status.md:307-314` as intentionally out of scope).
- **Idempotent retry of `ptah_task_create` with same `requestId`**: `SessionOrganizationStore.writeTaskLink` upserts on `(workspace_root, session_id, task_id)` — cannot create duplicate rows.
- **Session already holding a `primary` link creates a second task**: `linkTask(..., role: 'primary')` demotes the previous primary to `related` (`session-organization.store.ts:1081-1085`); both tasks remain linked for `listTaskLinks`, so close-out is not lost for the first task.
- **Session in `wt-A` creates task in `wt-B`**: **Mis-links (S1)** unless `callerWorktreePath` is checked against explicit `worktreePath`.
- **Whitespace-only `branch: "   "`**: **Accepted at schema boundary (M2)**.

---

## Pattern Compliance

- **Migration & SQLite store**: Compliant with static-SQL security rule (`no-template-curly-in-migration`), `MIGRATIONS` ordering, Zod row parsing, and `0/1 -> boolean` transform.
- **MCP tool contract**: Compliant with strict Zod schema, `additionalProperties: false`, description budget (`186 <= 201`), and `effective-tool-list.spec.ts.snap` update.
- **PtahAPIBuilder caller attribution & error isolation**: **Non-compliant** in `onTaskCreated` (`ptah-api-builder.service.ts:1041-1054`) — fails to match `resolveCallerLiveSessionId()`, `normalizeWorkspaceRoot`, and `try/catch` isolation used by `git`, `sessionOrganization`, and `cron` namespaces in the same file.
- **Electron-first rule (`CLAUDE.md`)**: **Non-compliant** until `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts` (B5) is updated and verified.

---

## Maintenance Debt

- **Pre-existing `getLinks` normalization in `ptah-api-builder.service.ts:1061-1067`**: Adjacent to `onTaskCreated`, `getLinks` passes `root` directly to `this.taskSessionStore?.listTaskLinks(root, [taskId])` and `getOrganization(root, link.sessionId)` without `normalizeWorkspaceRoot(root)`. Not introduced by this diff (so not a blocking finding here), but on Windows with uppercase drive letters this shares the same underlying sensitivity if `workspaceRoot` isn't already normalized — worth tracking in a follow-up.
- **Pre-existing link-selection order divergence**: `task-close-out.namespace.ts:158` uses `links.find(...)` (oldest link) while `task-pr-reconcile-scan.ts:106` uses `[...links].reverse().find(...)` (newest link). Pre-existing, not introduced by this diff; low-priority cleanup.

---

Verdict: REVISE

Reviewer family: antigravity/gemini
Review family: antigravity/gemini (cross-family from the Claude-family implementers, per task mandate).
