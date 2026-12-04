# Batch 4 report

Implemented the reconciliation scan, detector main-root lookup, and learning retry scheduling for TASK_2026_2385_27d7, PR 1a.

## Files changed

- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.spec.ts`
- `libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.ts`
- `libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.spec.ts`
- `.ptah/specs/TASK_2026_2385_27d7/batch-4-report.md`

## Acceptance mapping

| Criteria | Implementation and evidence |
| --- | --- |
| 1, 7 | The scan isolates exceptions per task, counts lookup failures and skip reasons, and emits one failure summary with at most 20 task and error-class pairs plus overflow. The scan spec exercises a successful task after the failure cap is reached. |
| 2, 3, 13 | The scan uses the shared workspace path normalizer and falls back to the normalized seen root. The detector uses the existing Git identity and worktree resolvers. Tests cover Windows path variants, linked-worktree resolution to an unregistered main checkout, and unresolved identity. |
| 4–6 | The scan looks up incomplete runs by repository and resumes them with the persisted identity and `bypassBackoff: true`, even with an invalid or absent carrier. Its stored-run path never calls the PR reconciler. |
| 8, 11 | Merged observations go through the Batch 2 close-out service, which owns identity conflict warnings. The learning retry fixture receives a conflict record and verifies that the retry uses the stored PR and worktree fields. |
| 9 | Fake timers exercise a watched PR merging, the first learning retry leaving attempts at zero, and a later retry after creating the task folder. The PR lookup count stays fixed after the merge, and the shared timer is released. Close-out behavior is supplied by a filesystem-backed fixture. |
| 10, 12 | The scan passes resumed records and requests to the learning-wait callback. Reconciler tests cover startup registration, deduplication, no-lookup retry, and disposal with both watch types present. |

## Checks

- PowerShell blocked `npx.ps1`. The checks used the equivalent `npx.cmd` launcher.
- Baseline Jest with the detector spec alone reported 9 failed and 13 passed.
- Focused Jest with the three Batch 4 specs reported 9 failed and 28 passed. Both close-out suites and both new detector cases passed. The nine detector failures match the baseline.
- `npx.cmd tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json` passed.
- Ptah diagnostics reported zero errors and warnings for the changed TypeScript files.
- `npx.cmd eslint` passed with zero errors and warnings across the six changed TypeScript files.

### Detector failures before and after

- post-write boundary (AC 1.8) › held writer: commits only after the write has returned
- post-write boundary (AC 1.8) › settle re-check: a write starting before the timer delays the commit to its settle
- post-write boundary (AC 1.8) › bulk path: deferred writes then one index change give one commit and three runs
- deduplication and episodes › the writer's own watcher echo gives one run and one duplicate-ignored (AC 1.3)
- deduplication and episodes › watcher then write for the same change gives one run and one duplicate-ignored (AC 1.3)
- deduplication and episodes › the worktree root then the main root after merge gives one run (AC 1.3)
- startup and settings › worktree-only startup: the run and repo state hold the unregistered main checkout
- startup and settings › a dubious-ownership root is not baselined as nogit and is retried once repaired
- run notifications › announces created and cancelled runs to subscribers

## Decisions

- Reused `TaskCloseOutService.run()` for accepted merge observations. The alternative was to retain the reconciler's separate store write and index notification. The service already performs both, owns the conflict warning set, and returns the persisted run. This consolidation is reversible.
- Kept the existing PR polling cadence and scheduled one five-minute scan continuation per pass with lookup failures. The alternative was relying solely on PR watches, which do not cover failed `done` carrier lookups. The cadence is reversible.
- Preserved an existing learning wait deadline when registering the same run again. Resetting it on each scan could postpone retries while task-index events continue. This scheduling choice is reversible.

## Deviations and open questions

- The current `TaskCloseOutService` does not yet produce `pending/awaiting-main-update`, apply the associated cleanup gate, or consume `bypassBackoff`. Batch 4 supplies the scan request flag and handles returned waits, with fixture coverage for folder creation and unchanged attempts. Production integration needs those close-out behaviors from the lane that owns the service.
- Batch 5 owns host activation wiring. This batch provides the scan and callback APIs for that wiring.
- The task-end run reader spec was outside the write set and focused check set.
