# Batch B1 Report — Backend Implementation (`TASK_2026_2435_886f`)

Status: Complete

## Files Changed

### B1 Backend Write Set (edited by this lane)

- `libs/backend/task-specs/src/lib/task-link-resolver.ts`
- `libs/backend/task-specs/src/lib/task-link-resolver.spec.ts`
- `libs/backend/session-organization/src/lib/session-organization.service.ts`
- `libs/backend/session-organization/src/lib/session-organization.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.schema.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`

Note: `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts` required no production code changes because `executeSessionList()` already delegates link mapping to `toSessionOrganizationSummary()` and `resolveTaskLinks()` already delegates to `TaskLinkResolver.resolve()` while keeping the legacy `'missing'` sentinel on the no-resolver open-root fallback. Shared contract files (`libs/shared/src/lib/types/session-organization.types.ts` and `libs/shared/src/lib/types/rpc/rpc-session.types.ts`, committed in `16de8d0eb2`) were left untouched as instructed.

### Pre-existing / Concurrent Changes Not Made by This Lane (observed in `git status`, untouched)

- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts`
- `libs/frontend/chat/src/lib/services/session-inspector/session-inspector.types.ts`
- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts`
- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts`
- `libs/frontend/tasks-ui/src/presentation.ts`
- `.ptah/specs/TASK_2026_2435_886f/batch-B2-report.md`

## Requirements Traceability

- **Requirement 2 — `TaskLinkResolver` refresh option, confirmed-miss metadata, and extra worktree copies**
  - `libs/backend/task-specs/src/lib/task-link-resolver.ts:85-132`: Added optional `options?: { readonly refresh?: boolean }` to `TaskLinkResolver.resolve()`. When `options?.refresh === true`, calls `this.visibility.describeWorktrees(workspaceRoot, { refresh: true })` on the first pass and skips the second refresh pass (`if (!forceRefresh)`). Updated the unsettled retry predicate (`isMissingResult(result) || result.resolvedFrom === 'main-worktree-removed'`) and updated retry map reconciliation to delete stale entries when a refreshed scan yields `undefined` (e.g., an unreadable worktree).
  - `libs/backend/task-specs/src/lib/task-link-resolver.ts:135-225`: Updated `decide()` to emit `{ missing: true, searchedWorktrees }` on a conclusive miss (`mainIds !== null && described.listed && !anyUnreadable`), and attached `...extraCopies(...)` across all resolution branches (`main-worktree-removed`, open-folder `main`, `worktree`, and fallback `main`).
  - `libs/backend/task-specs/src/lib/task-link-resolver.ts:278-319`: Added `isMissingResult`, cross-platform `basenameOf`, and `extraCopies` — computing extra copies across eligible non-hygiene `candidates` only when `described.listed && !anyUnreadable`, excluding unreadable entries and `holderKey`, deduplicating by canonical path key (`w.key`), preserving scan order, labeling via `entry.branch || basenameOf(entry.path)`, and omitting both `otherWorktreeCount` and `otherWorktrees` whenever count is 0, `!listed`, or `anyUnreadable`.

- **Requirement 3 — Adapter mapping, stale-field stripping, and legacy `'missing'` compatibility**
  - `libs/backend/session-organization/src/lib/session-organization.service.ts:182-235`: Updated `toSessionOrganizationSummary()` with `mapTaskLinkSummary()` so explicit base fields are mapped identically for all four `TaskLinkLookupResult` variants: `SessionTaskLinkMissing` → `{ missing: true, searchedWorktrees }`, legacy `'missing'` → `{ missing: true }` (no `searchedWorktrees`, no `resolution`), `SessionTaskLinkResolution` → `{ missing: false, resolution }` (no top-level `searchedWorktrees`), `undefined` → `{ missing: false }`.
  - `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts:395-472, 529-562`: Updated `withMissingTasks()` with `applyTaskLinkResult()` and `stripStaleTaskLinkFields()` so stale `resolution` and `searchedWorktrees` are stripped on both the resolver path and the open-index-only fallback (including error/no-index paths), keeping the exact same 4-way mapping across `session:list`, `session:getOrganization`, and all organization mutations.

- **Requirement 4 — `refreshTaskLinks` Zod schema field and threading into `withMissingTasks()`**
  - `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.schema.ts:92-95`: Added `refreshTaskLinks: z.boolean().optional()` to `SessionGetOrganizationParamsSchema`.
  - `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts:325-330, 395-415`: Threaded `{ refresh: parsed.refreshTaskLinks === true }` from `registerGetOrganization()` into `withMissingTasks()`, which invokes `taskLinkResolver.resolve(workspaceRoot, links, { refresh: true })` only when `refresh === true`.

- **Requirement 5 — Nested worktree fresh registration check in `TasksRpcHandlers.resolveTaskRoot()`**
  - `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts:1619-1656`: Removed the `inside ? null :` short-circuit so any non-open-folder path with `target !== null` (including a `.claude-worktrees/` worktree nested inside an open folder created while the 60 s visibility cache is warm) performs one fresh `findSiblingWorktree(target, true)` registration check before falling through to `scope: 'open'` (when `inside`) or throwing `UNAUTHORIZED_WORKSPACE` (when outside), while preserving all `isAuthorizedWorkspace` and `HYGIENE_BRANCH_PREFIX` rules.

## Tests Added / Updated

- `libs/backend/task-specs/src/lib/task-link-resolver.spec.ts` (37 passed):
  - Updated existing assertions for `{ missing: true, searchedWorktrees }` and `otherWorktreeCount` / `otherWorktrees` on duplicate-copy fixtures (`resolves to the open root...`, `S1.4`, `keeps main first...`, `never answers from a task-hygiene worktree`, `reads the index once...`, `Finding 1`, `keeps the cached answer...`).
  - Added `emits { missing: true, searchedWorktrees: 0 } when no eligible worktrees are registered`
  - Added `emits { missing: true, searchedWorktrees: N } excluding hygiene worktrees from the count`
  - Added `drops a cached missing verdict to undefined when the refresh finds an unreadable worktree`
  - Added `options.refresh: true forces a fresh scan on pass 1 without a redundant second refresh on miss`
  - Added `options.refresh: true forces a fresh scan for previously incomplete or positive links without a second pass`
  - Added `attaches otherWorktreeCount and otherWorktrees (including detached basename) excluding the displayed holder`
  - Added `uses directory basename for Windows detached-HEAD worktree paths with trailing separator`
  - Added `omits otherWorktreeCount and otherWorktrees when count is 0, anyUnreadable, or !listed`
  - Added `deduplicates extra worktree copies by canonical path and excludes canonical aliases of the holder`
- `libs/backend/session-organization/src/lib/session-organization.service.spec.ts` (94 passed):
  - Updated `without a lookup marks nothing missing and adds no resolution or searchedWorktrees`
  - Added `maps SessionTaskLinkMissing, legacy missing, resolution (with extra copies), and undefined consistently`
  - Added `preserves searchedWorktrees: 0 on a confirmed miss when zero eligible worktrees exist`
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.spec.ts`:
  - Updated `S1: a mutation result resolves a task found only in the session worktree` to assert `searchedWorktrees: 1` on confirmed miss and field separation.
  - Added `maps all TaskLinkLookupResult variants and strips stale resolution and searchedWorktrees`
  - Added `strips stale resolution and searchedWorktrees on the open-index-only fallback`
  - Added `threads refreshTaskLinks: true into TaskLinkResolver.resolve({ refresh: true }) and defaults to cached`
  - Extended `session:getOrganization` `INVALID_PARAMS` matrix with `'a string refreshTaskLinks'`, `'a numeric refreshTaskLinks'`, and `'a null refreshTaskLinks'`
- `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.spec.ts`:
  - Extended `flags a linked task missing from the task index (one index read)` to verify no-resolver fallback omits `searchedWorktrees` and `resolution`.
  - Added `maps confirmed miss searchedWorktrees and resolution otherWorktrees consistently on session:list`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`:
  - Added `admits a newly created nested worktree as sibling (index-free) via one fresh registration check when cache is warm`
  - Added `excludes a nested hygiene worktree from sibling admission even after the fresh registration check`
  - Updated `keeps an ordinary subdirectory of the open folder on the open path` to expect the cached check followed by one fresh registration check before `scope: 'open'` fallback.

## Verification Results

All checks ran sequentially in `C:\projects\PtahCode\.claude-worktrees\inspector-task-card`:

1. `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-link-resolver.spec.ts`
   - **PASS** — 1 suite passed, 37 passed / 0 failed (5.688 s).
2. `npx jest --config libs/backend/session-organization/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/session-organization/src/lib/session-organization.service.spec.ts`
   - **PASS** — 1 suite passed, 94 passed / 0 failed (37.733 s).
3. `$env:NODE_OPTIONS='--max-old-space-size=6144'; npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`
   - **PASS** — 3 suites passed, 571 passed / 0 failed (69.421 s).
   - Re-ran `session-rpc.handlers.spec.ts` after removing a lint warning in our new test: **PASS** — 1 suite passed, 181 passed / 0 failed (19.66 s).
4. `npx tsc --noEmit -p libs/backend/task-specs/tsconfig.lib.json`
   - **PASS** — exit 0, 0 errors.
5. `npx tsc --noEmit -p libs/backend/session-organization/tsconfig.lib.json`
   - **PASS** — exit 0, 0 errors.
6. `$env:NODE_OPTIONS='--max-old-space-size=6144'; npx tsc --noEmit -p libs/backend/rpc-handlers/tsconfig.lib.json`
   - **PASS** — exit 0, 0 errors.
7. `npx eslint <10 changed files>` (and re-run on `session-rpc.handlers.spec.ts`)
   - **PASS** — exit 0, 0 errors (only pre-existing file-level `max-lines` warnings on `tasks-rpc.handlers.ts` and `session-organization.service.ts` and one pre-existing `no-non-null-assertion` warning at `session-rpc.handlers.spec.ts:1633`; zero new warnings introduced; `@nx/enforce-module-boundaries` emitted standard no-cached-ProjectGraph warning when run via direct `npx eslint`).
8. `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`
   - **PASS** — `degradation-audit: scanned 5089 file(s)`, `degradation-audit: TOTAL 0 unsuppressed site(s)`.

Note: `ptah_get_diagnostics` returned unavailable due to its 1024 MB compiler cap on the 10-file set (which includes `rpc-handlers`); full `tsc --noEmit` across all three project `tsconfig.lib.json` files verified type safety with 0 errors.

## Decisions

1. **Delete stale entries when retry pass becomes unknown (`task-link-resolver.ts:120-125`)**
   - **Decision**: When an unsettled link is retried against a fresh worktree listing (`fresh.listed === true`) and `decide()` returns `undefined` (for example, a newly unreadable worktree), delete its prior cached entry from `results` instead of keeping the stale cached missing verdict.
   - **Options**: Keep stale cached missing vs. delete stale key to reflect unknown state.
   - **Evidence**: Spec §8 B1 requires incomplete/unreadable scans to return `undefined` (never claim missing). Keeping a cached miss after a fresh unreadable scan would contradict that rule.
   - **Reversible**: Yes (3-line loop update).

2. **Strip stale fields on no-index and index-error paths in `withMissingTasks()` (`session-organization-rpc.handlers.ts:440, 457, 549-562`)**
   - **Decision**: Strip any stale `resolution` and `searchedWorktrees` not only when `taskIndex.list()` succeeds, but also when `taskIndex` is absent or throws.
   - **Options**: Strip only on successful `taskIndex.list()` vs. strip on all fallback exits.
   - **Evidence**: §8.1 requires stripping stale fields on the open-index-only fallback; ensuring no stale link metadata survives an index error prevents contradictory wire payloads.
   - **Reversible**: Yes.

3. **Pass `{ refresh: true }` to `taskLinkResolver.resolve()` only when `options?.refresh === true` (`session-organization-rpc.handlers.ts:409-414`)**
   - **Decision**: Omit the 3rd argument when `refresh` is false/undefined, and pass `{ refresh: true }` only when `refreshTaskLinks === true`.
   - **Options**: Always pass `{ refresh: boolean }` vs. pass `{ refresh: true }` only on forced refresh.
   - **Evidence**: Matches `TaskLinkResolver.resolve(workspaceRoot, links, options?)` optional parameter contract and preserves 2-argument call expectations for default cached lookups.
   - **Reversible**: Yes.

## Unresolved / Left Undone

- None. Every B1 requirement (2–5) and acceptance criterion is implemented and verified.
