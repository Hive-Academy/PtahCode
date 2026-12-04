# Batch 5 report

Implemented the Electron activation wiring for TASK_2026_2385_27d7 (PR 1a).

## Files changed

- `apps/ptah-electron/src/activation/task-end-hook.activation.ts` delegates scans to the task-end-hook library and wires persisted close-out resumes and learning waits.
- `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts` exercises startup, index changes, disposal, scan summaries, delayed retries, and stored merges.
- `libs/backend/task-end-hook/src/index.ts` exports `reconcileScanPass`, `ReconcileScanDeps`, and `ReconcileScanSummary`.

## Acceptance mapping

1. Startup schedules each workspace root and index changes schedule the event root. The scheduler serializes passes for each normalized root and coalesces overlapping events into one follow-up.
2. Disposal clears pending continuation timers and guards queued passes and close-out callbacks. The tests exercise delayed retry cancellation and an index callback after disposal.
3. Completed passes emit one aggregate summary. Successful passes use info and passes with task failures use the scan's aggregate warning. The tests assert the skip count and failure summary.
4. The index subscription and opt-in configuration section, key, default, and strict boolean check are preserved. The tests toggle the opt-in before an index-triggered pass.
5. The activation spec covers the lifecycle and verifies repository identity recovery, fallback to the seen root, use of a resolved main root, and resuming a stored merge with its persisted identity and learning-wait callback without PR reconciliation.

## Checks run

- `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts` passed all 13 tests. Earlier runs caught nullable organization fields and a Windows path assertion. The final run passed after both corrections.
- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` passed.
- `npx.cmd eslint apps/ptah-electron/src/activation/task-end-hook.activation.ts apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts libs/backend/task-end-hook/src/index.ts` exited successfully with zero errors and two existing unused catch binding warnings in the activation.
- Scoped `ptah_get_diagnostics` timed out after 45 seconds. The Electron app typecheck and the focused Jest compilation completed successfully.
- Confirmed all four edited files are UTF-8 without BOM.


## Decisions

- The batch describes a pre-existing delay timer. The source had per-root scan serialization and one queued follow-up. I extended that scheduler with one pending continuation per normalized root so a fresh index event can supersede the retry and disposal can cancel it. Keeping a separate retry scheduler would duplicate per-root lifecycle state. This is reversible within the activation.
- The scan already emits an aggregate warning when tasks fail. Using that warning as the pass summary preserves its severity and avoids a duplicate info record. This choice is reversible in the logger adapter.
- Organization metadata allows null, while the scan accepts optional strings. The adapter converts null to undefined at the boundary and reads organization metadata once per session.

## Deviations and open questions

- The timer implementation follows the existing source as described above. The write set and runtime behavior stay within Batch 5.
