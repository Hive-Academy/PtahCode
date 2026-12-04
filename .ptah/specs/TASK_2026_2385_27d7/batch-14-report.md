# Batch 14 report — Electron completion ledger (PR 1a)

## Files changed

- `apps/ptah-electron/src/di/task-end-hook-composition.ts` binds the completion ledger and resolves its engines lazily.
- `apps/ptah-electron/src/di/task-end-hook-composition.spec.ts` exercises token registration, merged records, root provenance, memory-folder selection, failures, timeout and the inert rescan method.
- `apps/ptah-electron/src/di/task-end-hook-composition.integration.spec.ts` drives the real Electron composition, detector, close-out store, scan, harvester and grade store against isolated fixtures.
- `apps/ptah-electron/src/di/expected-resolvable.ts` adds the completion ledger to the task-end DI check.
- `libs/backend/task-end-hook/src/index.ts` exports `READ_ONLY_GIT_VECTORS` beside `ReadOnlyGit`.

## Acceptance mapping

| Criterion | Evidence |
| --- | --- |
| 1 | The ledger reads `mergedTaskIds(repoId)` and `getCloseOutForTask(repoId, taskId)`, keeping the PR number and URL and skipping deleted rows. The unit and integration tests cover the trusted root set described below. |
| 2–3 | Unit tests cover absent registrations, missing repository ID or verified main checkout, unexpected store errors, the five-second timeout and a successful empty ledger after a Git listing failure. |
| 4–5 | Unit tests verify first-match memory-folder selection in workspace order, a null memory root without a match, and a void rescan with no engine calls or timers. |
| 6 | The composition registers the token as a stable value and appends it to `EXPECTED_TASK_END_TOKENS`. The focused tests resolve the ledger and use it through the harvester. |
| 7–8 | The integration fixture requeues two historical `failed/no-carrier` learning rows. The carrier present in the temp main checkout produces passing agent and phase grades from a Git-listed worktree. The absent carrier waits at its existing attempt count, then the next scan harvests passing grades without a PR lookup. The fixture uses an in-memory SQLite database, temporary folders and a simulated Git runner. |
| 9 | The task-end-hook barrel change adds the Git vectors export alongside the existing class export. |

## Decisions

- The main root comes from `TaskEndTransitionDetector.resolveMainRoot`. The detector verifies the main checkout against repository identity and worktree membership. The adapter runs the read-only Git worktree listing from that checkout. Additional roots come from absolute, non-bare, non-prunable entries in that successful listing. The adapter retains their path spelling and deduplicates equivalent Windows spellings. If the listing fails after the main checkout is verified, the ledger uses the main checkout alone.
- The Batch 14 sketch also admitted the caller path and stored run paths. Those inputs can contain session metadata. The implementation admits them only if Git independently lists them, as required by the root matcher’s trust contract. The integration fixture stores a path that Git omits and verifies that its lane earns no grade. If the detector cannot verify a main checkout, the ledger returns `root-unresolved`. This is an Electron adapter policy and can be revised in place if the provenance contract changes.
- The fixture uses the next-scan recovery option. It runs the real scan helper with an empty carrier index to exercise recovery from stored runs and to keep the test independent of polling time.

## Checks

- `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath` with the two changed specs passed all 32 tests. The first run exposed a path-format mismatch in the integration assertion. The corrected assertion uses the grade store's platform normalizer.
- Scoped `ptah_get_diagnostics` exceeded its 1,024 MB compiler limit. Both focused compiler checks passed.
- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` passed.
- `npx.cmd tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json` passed.
- `npx.cmd eslint` on all five changed TypeScript files passed with two existing unused-variable warnings in the close-out PR status adapter (`logger` and `error`).

## Deviations and open questions

- Criterion 1 and the Git failure fallback follow the requested trusted-root rule above.
- The unchanged container smoke spec was excluded under the changed-specs-only restriction. Its existing loop will include the new tuple.
