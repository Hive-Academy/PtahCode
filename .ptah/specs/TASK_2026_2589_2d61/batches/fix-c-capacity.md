# PR 1 capacity fixes — TASK_2026_2589_2d61

Status: S1 and M4 fixed; all requested focused checks passed.

Scope: review C S1 (review lines 11–15) and M4 (lines 34–37), limited to `turn-capacity.ts`, `turn-capacity.spec.ts`, and this report. Existing changes from other lanes are preserved.

## Changes

- S1: after a successful durable write, `setLimit` increments the current in-memory revision rather than assigning the revision captured before the write. Concurrent reservations/releases retain their revisions; the persisted revision remains a floor.
- M4: `emitChange` catches each listener exception, sends it to the injected optional `TurnCapacityOptions.onError` sink, and continues notifying subsequent listeners. The sink is documented as nonthrowing. Acquisition and release return normally, and a successfully saved limit resolves normally.

## Regression specs

- S1: deferred `syncFile` allows a reservation before the limit write completes. Parameterized coverage also releases that reservation during the write, checking both revision reuse and backwards revision. Checks every emitted revision and the resolved limit snapshot.
- M4: parameterized throwing-listener coverage for `reserveStart`, `countWake`, and `setLimit`. Checks the injected error sink, subsequent listener delivery, successful acquisition/release/reuse, and successful durable limit updates.

## Verification

All heavy checks run sequentially in the foreground through `node scripts/verify.mjs --exec --task fix-capacity --`.

- Before the production fix: focused Jest suite exited 1, with all five new cases failing and all seven original cases passing. The reservation-only test expected revision 2 but received 1; reservation/release expected 3 but received 1. Start/wake listener tests threw the listener error; limit update rejected with that error.
- After the fix: the same focused Jest command exited 0; 12/12 tests passed. Command: `npx jest --config libs/backend/worker-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/worker-runtime/src/lib/turn-capacity.spec.ts`.
- `npx tsc --noEmit --project libs/backend/worker-runtime/tsconfig.lib.json`: PASS, exit 0.
- `npx tsc --noEmit --project libs/backend/worker-runtime/tsconfig.spec.json`: PASS, exit 0.
- `npx eslint libs/backend/worker-runtime/src/lib/turn-capacity.ts libs/backend/worker-runtime/src/lib/turn-capacity.spec.ts`: PASS, exit 0.
- `npx prettier --check libs/backend/worker-runtime/src/lib/turn-capacity.ts libs/backend/worker-runtime/src/lib/turn-capacity.spec.ts`: PASS, exit 0. The spec was formatted before the passing Jest run.
- Jest emitted an existing ES-module loading warning for `jest.config.ts`; it did not prevent the test run.

## Not done

- m5 intentionally unchanged: restart revision/epoch behavior and `restoreHeldSlot` are outside scope.
- No UI changes, remote connections, Git mutations, broad checks, or CI runs.
- Local skill discovery found no matching installed TypeScript CLI skill; no additional skill was loaded.
- The Ptah dependent graph was partial, so its empty dependent result is not proof of no callers.
