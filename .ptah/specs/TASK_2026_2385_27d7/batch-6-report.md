# Batch 6 report

## Files changed

- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts` implements the local checkout wait, readiness bypass and cleanup gate.
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts` covers the new behavior through the service entry points.

## Acceptance mapping

| Criterion | Evidence |
| --- | --- |
| 1, 3 | Missing paths, permission errors and files yield `pending/awaiting-main-update` via `deferCloseOutStep`. The tests verify that waits increment, attempts stay at zero, and neither learning start nor harvest is called. A legacy null root waits without a stat. |
| 2 | A directory lets learning call `harvestTask(mainRoot, taskId)`. The readiness test verifies that an ordinary poll can harvest at its scheduled check after an early scan still finds the folder missing. |
| 4 | Tests verify that `ok` and `skipped` learning skip even the stat, and that an automatic run still caps failed learning at five attempts with `bypassBackoff`. The manual path retries the capped failure. |
| 5, 8 | Automatic and manual cleanup refuse the worktree with `learning-pending` while learning is pending or running. Running learning is never deferred. Branch cleanup keeps the existing `worktree-removal-pending` refusal. |
| 6 | An opted-in scan retry can finish learning and retry worktree and branch cleanup. The same scan without opt-in finishes learning and leaves both cleanup steps refused. |
| 7, 9 | The service stats the path built with `node:path.join` from the stored identity. A conflicting checkout observation is rejected before stat and joins an already active run without changing its path. Malformed IDs are rejected before stat. |

## Checks run

- `npx.cmd jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts` passed all 23 tests. Node emitted a module-loading warning for the Jest config, and Jest ran the suite.
- `npx.cmd tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json` passed.
- `npx.cmd eslint libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts` passed without warnings.
- Scoped `ptah_get_diagnostics` exceeded its 1 GiB memory limit. Standalone TypeScript and the focused Jest run completed successfully.

## Decisions

- Shared the journal step eligibility rules between the readiness check and the usual step start. This keeps completed states, manual retries, and automatic attempt caps consistent. The eligibility check after stat also prevents deferring a step that became running or completed during the probe.
- Used a five-minute in-process readiness window to honor the scan's `bypassBackoff` flag. The landed reconciler owns the timer and increasing polling intervals. The service uses a timestamp only while learning waits and lets a scan probe immediately without extending an existing window. This reversible approach fits the Batch 6 write set and avoids introducing persistent scheduling state ahead of PR 1b.

## Deviations and open questions

- None against Batch 6 acceptance. Verification ran at the service boundary. Electron activation wiring remains in Batch 5's scope.
