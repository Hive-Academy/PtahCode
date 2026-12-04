# Batch 5 — Close-out and manual cleanup

## Changed files and symbols

- `libs/backend/platform-electron/src/git/task-cleanup.adapter.ts` and `libs/backend/platform-cli/src/git/task-cleanup.adapter.ts` — `TaskCleanupAdapter.inspectTaskWorktree`, `removeWorktree`, and `deleteBranch` verify the dependency leaf, retain the clean and merged prerequisites, serialize mutations, and report an unlink separately if Git removal fails. The inspection excludes the managed leaf only after confirming it contains no tracked paths.
- Both `task-cleanup.adapter.spec.ts` files use real temporary junctions or symlinks and a stub Git runner to cover dirty refusal, real-directory refusal, lease ownership at removal, failure after unlink, safe retry, and preservation of the primary `node_modules/.bin` sentinel.
- `libs/backend/task-end-hook/src/lib/dispose/disposal-input.collector.ts` — `DisposalInputCollector.readStatus` verifies the managed leaf via the read-only Git port and excludes its exact untracked or ignored entry. It preserves other entries, including rename and copy records.
- `libs/backend/task-end-hook/src/lib/dispose/ignored-files.walker.ts` — `walkIgnored` checks filesystem metadata before descent and counts a junction or symlink as a leaf. `ignored-files.walker.spec.ts` covers top-level and nested links in temporary directories.
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts` covers journalled unlink-then-failure, branch deletion after a manual retry, and reuse of successful learning.
- `libs/backend/review-core/src/lib/context/review-worktree.service.ts` — `create`, `cleanup`, `releaseSource`, and `prune` use the lease. `removeSource` centralizes the removal guard. `verifyOwnedDependencies` validates the review-only directory exception against the SQLite attempt registry, Git registration and full detached HEAD, filesystem path components, and canonical containment. Checkout timeouts leave the attempt available for reconciliation.
- `libs/backend/review-core/src/lib/context/review-worktree.service.spec.ts` covers guarded reuse and cleanup, review timeout behavior, an owned real directory, a managed link, and a path redirected outside the review scratch source.
- `libs/backend/review-core/src/lib/context/review-context.spec.ts` — coordinator-authorized fixture hunk provides a temporary Git common directory while preserving the HEAD-mismatch assertion.
- `apps/ptah-electron/src/services/review/review-command-runner.ts` and its spec — coordinator-authorized Electron allowlist hunks admit only the exact additional common-directory and NUL-delimited worktree-list probes. The spec covers both vectors and near-misses.
- `CLAUDE.md` — added both paragraphs verbatim from plan section 8 in the creation and cleanup instructions. Existing wording is preserved.

## Decisions

- Used the existing SQLite attempt record plus Git registration and the full HEAD to establish ownership for the review directory exception. Alternatives were a new marker or inferring ownership from the directory name. The coordinator required existing evidence. The exception is isolated to review scratch cleanup.
- Used a tracked-only status probe and an untracked scan with a command-line ignore pattern for the verified leaf. The index check preserves tracked-change protection and the ignore rule prunes the junction before descent. Both probes are local to the two adapters. [Git directory traversal](https://raw.githubusercontent.com/git/git/master/dir.c)
- Kept recursive review attempt-directory cleanup behind successful Git source removal or source absence. On checkout timeout, the service leaves the path available for reconciliation because Git may still be writing.

## Verification

Initial platform runs failed during test setup, on missing Reflect metadata in Electron and the VS Code runtime module in CLI. A later Electron run exposed cross-realm ENOENT handling in a Jest fixture and in the adapter's already-removed branch. The test setup and ENOENT handling were corrected. The first task-end-hook test run expected the adapter's full reason in the journal. The existing service records `git-failed`, while the adapter returns and logs the unlink detail. The spec now checks that journal contract and the successful manual retry.

All checks used repository configurations. Jest configuration loads with `TS_NODE_TRANSPILE_ONLY=true` and `TS_NODE_IGNORE_DIAGNOSTICS=5107`.

- `npx.cmd jest --config libs/backend/platform-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-electron/src/git/task-cleanup.adapter.spec.ts` — **PASS** on rerun (9 tests). Initial checks failed on Jest setup and cross-realm ENOENT handling.
- `npx.cmd jest --config libs/backend/platform-cli/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-cli/src/git/task-cleanup.adapter.spec.ts` — **FAIL** (exit 1). Initial setup failed to load `vscode`. After the fixture fix, the repository config stopped at `provider-account.schemas.ts:119` before any tests ran.
- `npx.cmd jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/dispose/ignored-files.walker.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts` — **PASS** on rerun (19 tests). Initial run failed the journal-reason expectation.
- `npx.cmd jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/context/review-worktree.service.spec.ts libs/backend/review-core/src/lib/context/review-context.spec.ts` — **PASS** (27 tests).
- `npx.cmd tsc --noEmit --project libs/backend/platform-electron/tsconfig.lib.json` — **PASS** (including rerun).
- `npx.cmd tsc --noEmit --project libs/backend/platform-electron/tsconfig.spec.json` — **PASS** (including rerun).
- `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` — **PASS** (including rerun).
- `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.spec.json` — **FAIL** (exit 2, including rerun). See the four out-of-scope diagnostics below.
- `npx.cmd tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json` — **PASS**.
- `npx.cmd tsc --noEmit --project libs/backend/task-end-hook/tsconfig.spec.json` — **PASS**.
- `npx.cmd tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json` — **PASS**.
- `npx.cmd tsc --noEmit --project libs/backend/review-core/tsconfig.spec.json` — **PASS**.
- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — **FAIL** (exit 2). Batch 4 result-type mismatch at `tasks-rpc.handlers.ts:794`.
- `npx.cmd eslint libs/backend/platform-electron/src/git/task-cleanup.adapter.ts libs/backend/platform-electron/src/git/task-cleanup.adapter.spec.ts libs/backend/platform-cli/src/git/task-cleanup.adapter.ts libs/backend/platform-cli/src/git/task-cleanup.adapter.spec.ts libs/backend/task-end-hook/src/lib/dispose/disposal-input.collector.ts libs/backend/task-end-hook/src/lib/dispose/ignored-files.walker.ts libs/backend/task-end-hook/src/lib/dispose/ignored-files.walker.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts libs/backend/review-core/src/lib/context/review-worktree.service.ts libs/backend/review-core/src/lib/context/review-worktree.service.spec.ts libs/backend/review-core/src/lib/context/review-context.spec.ts apps/ptah-electron/src/services/review/review-command-runner.ts apps/ptah-electron/src/services/review/review-command-runner.spec.ts` — **PASS** (exit 0). Nx's module-boundary rule lacked a cached project graph.
- `npx.cmd eslint libs/backend/platform-electron/src/git/task-cleanup.adapter.ts libs/backend/platform-electron/src/git/task-cleanup.adapter.spec.ts libs/backend/platform-cli/src/git/task-cleanup.adapter.ts libs/backend/platform-cli/src/git/task-cleanup.adapter.spec.ts libs/backend/task-end-hook/src/lib/dispose/disposal-input.collector.ts libs/backend/task-end-hook/src/lib/dispose/ignored-files.walker.ts libs/backend/task-end-hook/src/lib/dispose/ignored-files.walker.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts libs/backend/review-core/src/lib/context/review-worktree.service.ts libs/backend/review-core/src/lib/context/review-worktree.service.spec.ts libs/backend/review-core/src/lib/context/review-context.spec.ts apps/ptah-electron/src/services/review/review-command-runner.ts apps/ptah-electron/src/services/review/review-command-runner.spec.ts CLAUDE.md` — **PASS** on rerun (exit 0). ESLint skipped its Nx module-boundary rule because the graph cache was absent and skipped `CLAUDE.md` because no config applies. Both Markdown paragraphs were checked directly against plan section 8.

Scoped `ptah_get_diagnostics` was unavailable because its TypeScript worker exceeded 45 seconds. Native focused project checks were used as fallback. The host exposed no lane skill catalogue or skill loader.

The CLI spec typecheck diagnostics are **outside batch 5; to compare with main**.

- `libs/backend/harness-sync/src/lib/targets/mcp/json-mcp-facet.ts:227` (TS2698)
- `libs/backend/vscode-core/src/services/workspace-aware-state-storage.ts:83` (TS2740)
- `libs/shared/src/lib/types/provider-account.schemas.ts:119` (TS2322)
- `libs/shared/src/lib/types/session-runtime.schemas.ts:39` (TS2322)

## Unverified items

- Electron `review-command-runner.spec.ts` requires CI per coordinator guidance.
- The CLI adapter spec is blocked before test execution by `provider-account.schemas.ts:119`. The Electron app typecheck is blocked by `tasks-rpc.handlers.ts:794`, where the task creation timeout and unknown-outcome codes are missing from `TasksCreateResult`. The coordinator owns that Batch 4 correction.
- Tests use OS temporary paths and simulated Git outcomes for the new removal cases. Live review shell execution and real checkout removal were outside the focused checks. Repository worktrees and their links were untouched.

