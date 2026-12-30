# Context

## Problem

A full `ptah-electron` Jest run prints "Cannot log after tests are done" 16
times, always the same line: `[Ptah Electron] Install-scope migration could not
start (non-fatal): not registered: Symbol(Logger)`.

## Cause

`bootHeavyServicesOnce` ends with `setImmediate(startInstallScopeMigration)`.
`src/activation/boot-order.spec.ts` drives that boot with a stub container that
has no Logger. The immediate fires after the test body returns. By then
`afterEach` has run `jest.restoreAllMocks()`, so the "could not start" error
reaches the real console, and Jest reports the log as late. Found by running the
ten specs that use the heavy boot one by one: only `boot-order.spec.ts` prints
it. `container.smoke.spec.ts` does not.

The late log does not change the Jest exit code (ten specs, `--maxWorkers=2`,
exit 0 with 16 late logs). It is noise that hides real output.

## Fix

Spec only. `afterEach` waits one `setImmediate` turn and a few microtask turns
before it restores the mocks, so the start path logs into the console spy that
`beforeEach` installed. No `forceExit`, no silent logger, no exit code change,
no production code change.

## Checks

- `boot-order.spec.ts` alone: 19 passed, 0 late logs.
- The ten specs that use the heavy boot together (`--maxWorkers=2`): 254
  passed, 0 late logs (16 before).
