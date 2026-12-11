# Backend Review Fixes — Phase P5b (Sibling-Worktree Routed Writes)

Task: `TASK_2026_2432_0585`
Worktree: `C:\projects\PtahCode\.claude-worktrees\task-sibling-worktrees` (`feat/task-sibling-worktrees`)
Scope: Review findings 1 (Blocking), 2 (Blocking), and 4 (Serious) in the backend.

## Finding 1 — Strict Write-Root Admission (Blocking)

### What changed
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts:955`, `:1062`, `:1752-1827`:
  - Added `resolveWriteTaskRoot(requested)` (`:1803-1827`) dedicated to routed per-task writes (`tasks:updateStatus` at `:955` and `tasks:updateMetadata` at `:1062`), leaving `resolveTaskRoot` (`:1754-1782`) and its compatible lexical fallback completely unchanged for the five per-task reads (`get`, `getDigest`, `getArtifact`, `readFolderMarkdown`, `listFolderEntries`).
  - When `requested` is omitted, `resolveWriteTaskRoot` delegates to `resolveRoot(undefined)` (implicit open workspace root).
  - When `requested` is supplied, `resolveWriteTaskRoot` canonicalizes `requested` (`canonicalPath`) and admits ONLY:
    1. An exact canonical match of an open workspace folder (`workspace.getWorkspaceFolders()`), returning `normalizeWorkspaceRoot(folder)` (host-selected open folder path, never the renderer-supplied string); or
    2. A fresh Git worktree registration via `findSiblingWorktree(target, true)` (`describeWorktrees(folder, { refresh: true })`), which rejects `chore/task-hygiene-` branches with `UNAUTHORIZED_WORKSPACE` before any write or `index.ensureStarted`, and returns `normalizeWorkspaceRoot(worktree.path)` (host-selected registered path).
  - Removed any lexical `isAuthorizedWorkspace` fallback on the write path so descendants, symlinked subdirectories escaping the workspace, nested sibling subdirectories, newly registered nested hygiene worktrees, and deregistered cached worktrees are all refused with `UNAUTHORIZED_WORKSPACE` before any write or index start.

### Tests proving it
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts` (`describe('0f.3 routed writes')`):
  - `updateStatus maps a sibling INVALID_PARAMS to WRITE_FAILED and broadcasts nothing` — verifies pre-write admission refresh runs once with `{ refresh: true }` and no post-write refresh or broadcast runs on failure.
  - `refuses a descendant of the open folder on writes while preserving the read fallback` — rejects `tasks:updateStatus` and `tasks:updateMetadata` on `openRoot/packages/sub` while `tasks:getDigest` still succeeds.
  - `refuses a subdirectory of a sibling nested inside the open folder on writes` — rejects writes targeting `openRoot/.claude-worktrees/wt-nested/sub`.
  - `refuses a symlink/junction inside the open folder that resolves outside the workspace` — creates a real Windows junction (or POSIX dir symlink) pointing outside and rejects both write RPCs before any write or index start.
  - `refreshes before writing so a newly registered nested hygiene worktree cannot bypass a warm cache` — warm cache omits the new `chore/task-hygiene-` worktree; `{ refresh: true }` reveals and rejects it before write/index start.
  - `refreshes before writing so a deregistered sibling cannot outlive removal in cache` — warm cache still lists the sibling; `{ refresh: true }` omits it and rejects the write.
  - `writes to the host-selected path when given a symlink/junction alias of open or sibling root` — verifies writes target `normalizeWorkspaceRoot(openRoot)` / `normalizeWorkspaceRoot(sibling)`, never the alias string.
- Suite result: **328 passed, 328 total** (all junction/symlink specs executed on Windows without `EPERM`).

## Finding 2 — Writer-Boundary Carrier Containment (Blocking)

### What changed
- `libs/backend/task-specs/src/lib/task-writer.service.ts:312-336`, `:1077-1197`, `:1444-1600`, `:1681-1727`:
  - Added canonical path helpers (`isNotFound`, `canonicalKey`, `isStrictlyInside` at `:312-336`) and `resolveContainedCarrier(root, taskId)` (`:1444-1532`).
  - `resolveContainedCarrier` resolves `root`, `.ptah/specs`, `<taskId>`, and `task.md` step-by-step via `this.fs.realpath`, returning `TASK_NOT_FOUND` on `ENOENT` and refusing with existing error code `WRITE_FAILED` (without widening any public result union) whenever any resolved component escapes the canonical checkout / canonical `.ptah/specs` / canonical task folder or is not a direct child of its expected parent.
  - Updated `applyFrontmatterPatch` / `patchCarrier` (`:1534-1727`) and `replaceCarrier` / `replaceCarrierBytes` (`:1077-1197`) to:
    1. Resolve and verify containment before acquiring the per-carrier lock (keyed on the canonical path);
    2. Re-verify containment and path identity immediately after acquiring the lock and again immediately before the pre-write re-read + `writeFile`;
    3. Perform every `exists`, `readFile`, pre-write re-read `readFile`, and `writeFile` on the exact same resolved canonical destination (`target`) that passed containment.

### Tests proving it
- `libs/backend/task-specs/src/lib/task-writer.service.spec.ts` (`describe('TaskWriterService carrier containment')`):
  - `refuses a real junction/symlinked task folder pointing outside the checkout` — creates a real Windows junction (skips gracefully only on `EPERM`/`EACCES`; executed and passed on this Windows host without `EPERM`), verifies `updateStatus`, `updateMetadata`, and `replaceCarrier` all return `{ success: false, error: { code: 'WRITE_FAILED' } }` with zero reads/writes and outside `task.md` untouched.
  - `reads and writes the same resolved canonical carrier destination` — writes through a real junction alias to the checkout and verifies every `readFile` and `writeFile` call receives the exact canonical `realpath` target.
  - `refuses when realpath redirects the spec root, task folder, or carrier outside the checkout` — verifies all three escape levels are refused with `WRITE_FAILED` and perform zero reads/writes.
  - `refuses to write if the carrier redirects between read and pre-write verification` — simulates TOCTOU symlink swap after initial read and verifies `WRITE_FAILED` with `writeFile` never called.
- Suite result: **30 passed, 30 total**.

## Finding 4 — D15 Default-Root Guard Fail-Closed Behavior (Serious)

### What changed
- `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts:1454-1486`:
  - Kept `resolveCallerWorktreePath` returning `null` for an unbound store (`!this.taskSessionStore`) or absent session/root/worktree link (guard inactive), while rethrowing bound-store lookup errors after debug-logging so the guard distinguishes a failing bound store from an unbound store or unlinked session.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:198-208`, `:942-1033`:
  - Replaced `requiredWorktreeFor` with `checkDefaultRootGuard` (`:959-1007`), returning `{ allow: true }` only when the store is unbound (`!deps.getSessionWorktree`), the session has no linked worktree (`null`), or the linked worktree canonicalizes to `workspaceRoot`.
  - Returns a structured `{ ok: false, code: 'WORKTREE_REQUIRED', error }` refusal naming the specific cause when:
    - The bound session store lookup throws (`session store lookup failed`),
    - The linked worktree cannot be canonicalized on disk (`could not be resolved on disk`), or
    - `workspaceRoot` cannot be canonicalized while verifying a linked session (`Could not canonicalize workspace root`).

### Tests proving it
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts` (`describe('default-root guard (D15, 0f.7)')`):
  - `stays inactive when the session has no linked worktree or the store is unbound` — proves unbound store (`undefined`) and absent link (`null`) still allow default-root `create`/`update`.
  - `refuses with WORKTREE_REQUIRED when the bound session store lookup throws` — proves both `create` and `update` refuse with `code: 'WORKTREE_REQUIRED'` and never call `writer`.
  - `refuses with WORKTREE_REQUIRED when the linked worktree cannot be resolved on disk` — proves both `create` and `update` refuse with `code: 'WORKTREE_REQUIRED'` naming the unresolved worktree path and never call `writer`.
  - `refuses with WORKTREE_REQUIRED when workspace root canonicalization fails for a linked session` — proves refusal with `code: 'WORKTREE_REQUIRED'` and no write.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts` (`describe('getSessionWorktree binding (D15, 0f.7)')`):
  - `returns null when the session has no worktree row` and `returns null when the store is unbound (VS Code / CLI)` — guard inactive cases preserved.
  - `propagates bound-store failures so the D15 guard fails closed` — proves bound-store errors throw instead of collapsing to `null`.
- Suite result: **198 passed, 198 total** across 2 suites.

## Verification

All commands ran sequentially with `NODE_OPTIONS=--max-old-space-size=6144`:

| Check | Target | Result |
| --- | --- | --- |
| Jest | `libs/backend/task-specs/src/lib/task-writer.service.spec.ts` | 1 suite, **30 passed / 30 total** |
| Jest | `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts` | 1 suite, **328 passed / 328 total** |
| Jest | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts` + `ptah-api-builder.service.spec.ts` | 2 suites, **198 passed / 198 total** |
| `tsc --noEmit` | `libs/backend/task-specs/tsconfig.lib.json` | Passed (0 errors) |
| `tsc --noEmit` | `libs/backend/rpc-handlers/tsconfig.lib.json` | Passed (0 errors) |
| `tsc --noEmit` | `libs/backend/vscode-lm-tools/tsconfig.lib.json` | Passed (0 errors) |
| `eslint` | All 8 modified `.ts` / `.spec.ts` files | Passed (**0 errors**, 4 pre-existing `max-lines` warnings on the 4 source files) |
| `ptah_get_diagnostics` | All 8 modified files | Unavailable (hit its internal 1024 MB memory cap across the 3 projects; covered by the 3 `tsc --noEmit` runs above) |

Total focused Jest tests: **556 passed, 0 failed** across 4 spec files.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Use `WRITE_FAILED` for writer containment refusals | `WRITE_FAILED` vs widening `UpdateStatusResult`/`UpdateMetadataResult`/`ReplaceCarrierResult` with `UNAUTHORIZED_WORKSPACE` | Prompt forbids widening public unions; `WRITE_FAILED` is already present in every writer result union (`task-writer.service.ts:154-160`, `:323-325`, `:364-369`). | Yes |
| Enforce containment in `replaceCarrier` as well as `applyFrontmatterPatch` | Patch only `applyFrontmatterPatch` vs share `resolveContainedCarrier` with `replaceCarrier` | `replaceCarrier` had the exact same pattern (`realpath` only for lock key, write to raw `carrier` at `:1052-1108`); sharing one helper prevents drift and keeps all existing-carrier mutations contained. | Yes |
| Propagate bound-store throws from `getSessionWorktree` instead of changing its return union | Rethrow on bound-store failure vs change `TasksNamespaceDependencies.getSessionWorktree` signature to a discriminated union | Keeps the exported `TasksNamespaceDependencies` interface backwards-compatible (`string \| null`), distinguishes unbound/no-link (`null`) from bound-store failure (throw), and matches `checkDefaultRootGuard` refusal handling cleanly. | Yes |
| Reuse `WORKTREE_REQUIRED` for D15 lookup/canonicalization refusals | Reuse `WORKTREE_REQUIRED` vs introduce new error code | No other existing code in `tasks-namespace.builder.ts` fits; prompt explicitly prefers `WORKTREE_REQUIRED` with a message naming the cause. | Yes |

## Open Items

- Review findings 3 and 8 (`libs/frontend`) are intentionally untouched here and assigned to the frontend lane.
- Pre-existing `max-lines` ESLint warnings remain on the 4 large source files (no new errors introduced).
- Symlink/junction specs executed on Windows via NTFS directory junctions (`'junction'`) without hitting `EPERM`; POSIX hosts use `'dir'` symlinks and any host lacking permission skips gracefully on `EPERM`/`EACCES` while mock-fs containment tests still run unconditionally.
