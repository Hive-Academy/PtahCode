# Batch 2 — C1 close-out identity, wait write, and store contract

Implemented PR 1a Batch 2 against migration 0083.

## Files changed

- `libs/backend/task-end-hook/src/lib/persistence/task-end-store.interface.ts` adds the identity result, conflict and step types and the store methods.
- `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts` implements atomic identity lookup, conflict persistence and clearing, synthetic enrichment, and wait and detail persistence.
- `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts` tests the store against the migration registry.
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts` handles start results and executes with the stored identity.
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts` updates the typed store fixture and tests the service behavior.
- `libs/backend/task-end-hook/src/index.ts` exports the close-out types.

## Acceptance mapping

1. The store normalizes both roots before comparing them. The canonical-root test covers drive-letter case, mixed separators and trailing separators on Windows.
2. The store journals `prUrl` and `mainRoot` conflicts as JSON with field values and a timestamp. Parameterized tests verify both conflicts, stored-step execution, and clearing on a matching observation.
3. A matching root and URL keep the original worktree and branch, as the drift test verifies. That test also verifies separate runs for the same task ID in two repositories.
4. A synthetic path can be enriched once. The store clears the conflict and resets only worktree or branch steps refused with `no-task-worktree`. The enrichment test preserves an OK branch and a learning refusal with the same reason.
5. Deferral updates pending, failed and refused steps in one guarded statement. Tests cover reason, nullable detail, waits above five, unchanged attempts and rejection from running and OK.
6. Finishing persists detail and requires a running step. The wait test covers both writes and the invalid transition.
7. `listIncompleteRuns` returns repository-scoped runs with pending or running steps. The test verifies exclusion after completion and reads the wait and detail fields.
8. `start` returns the stored conflict result immediately. Service tests verify that the conflicting observation launches no work and that `run` joins active stored work if present.
9. Execution reads the stored run and refreshes it before cleanup. The service drift test verifies that inspection and branch deletion use the original identity.
10. The service warns once per repository and task. The conflict test checks that the warning includes the task ID, PR number and differing field names.
11. Service tests cover rejection of `TASK_2026_1` and `task_2026_001` and acceptance of `TASK_2026_2385_27d7`.
12. The service propagates storage errors. A fixture fault verifies the original error reaches the caller.
13. The typed fixture implements the new store methods and extended records.

## Decisions

- Incomplete runs are those with a pending or running step. Failed and refused are recorded outcomes and remain eligible for retry through existing retry rules. This interpretation follows the batch's non-terminal criterion and can be changed in the query if resume policy changes.
- Cleanup reloads the persisted identity after preceding work. This lets queued cleanup use synthetic enrichment that landed after scheduling. Passing the initial snapshot would be simpler, but could leave queued cleanup with an older worktree.

## Verification

- `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts` passed. Two suites, 44 tests. Node emitted a Jest config module-loading warning.
- `npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json` passed.
- `npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.spec.json` passed.
- `npx eslint libs/backend/task-end-hook/src/lib/persistence/task-end-store.interface.ts libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts libs/backend/task-end-hook/src/index.ts` exited 0 with one `max-lines` warning in `sqlite-task-end.store.ts`.
- All six source files decoded as UTF-8 without BOM.
- `ptah_get_diagnostics` returned zero errors and warnings across the six source files on retry after a timeout.

## Deviations and open questions

The store exceeds the lint file-length threshold. Splitting it would expand Batch 2's write set. The reconciler and manual namespace integration belong to Batch 3.
