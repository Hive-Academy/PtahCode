# Review fixes (backend): code-review.md findings 1, 2, 4, 5

Finding 3 (`providers-settings-sections.ts`) belongs to another agent. This round did not touch that file.

## Finding 1 [Serious]: quitting mid-install left the installer running

**Change**
- `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-runner.ts`: new synchronous `terminateAll()`. For each active run it marks the run abandoned (`stopping` and `finished`), clears the flush and timeout timers, removes the run from `active` and publishes nothing. It then calls `killTree(pid, 'SIGKILL', onError)`. On POSIX the group SIGKILL in `killProcessTree` is sent synchronously. On win32 `taskkill` starts in the same tick, because the runner now calls `preloadProcessTreeKill()` at its first spawn. This follows the `StdioServerHost.preloadKill` pattern, and the preload is skipped when `killTree` is injected. When `handle.pid` is not known yet, the kill is chained on `whenSpawned`. A run whose installer already closed (only re-detection is left) is not signalled, because its pid could belong to another process by then. Late `close` and `error` events of an abandoned run are ignored.
- `apps/ptah-electron/src/activation/boot-coordinator.ts`: new `BootRefs.cliInstallRunner: { terminateAll(): void } | null`, set to null in `createEmptyBootRefs`.
- `apps/ptah-electron/src/activation/wire-runtime.ts`: `captureShutdownHandles` resolves `CLI_AGENT_RUNTIME_TOKENS.CLI_INSTALL_RUNNER` eagerly when it is registered. On failure it logs a warning and sets the ref to null. This is the same pattern as the other handles.
- `apps/ptah-electron/src/activation/shutdown.ts`: `disposeBeforePersistence` calls `nonFatal('CLI install runner terminate', () => refs.cliInstallRunner?.terminateAll())`, next to `killRunningChecks()`.

**Tests**
- Runner spec: `terminateAll` kills every running tree in the same tick, publishes nothing, leaves no timer to fire a second kill, ignores late events and is idempotent. A closed run is not signalled.
- `wire-runtime.spec.ts`: the runner is captured and not called. A failed resolve is logged and the ref stays null. The ref is null when the runner is unregistered.
- `main.quit-path.spec.ts`: `cliInstallRunner` is added to `EXPECTED_LIFO_ORDER` (after `searchWorker`) and to `makeFullRefs`.

## Finding 2 [Serious]: stop() published before the kill; kill failure was only logged

**Change**
- `stop()` is now async and kills first. It sets `run.stopping` and clears the timeout timer. It then awaits `whenSpawned` and `killTree(..., onError)`, and collects any `onError` call or rejection. The final state is published only after that:
  - On success: flush the partial lines, then publish `cancelled` or `timeout`, and resolve `true`.
  - On failure: log a warning, publish `failed` with the new `errorCode: 'kill-failed'`, and resolve `false`.
- While `stopping` is set, the `close` and `error` events caused by the kill are ignored, so they cannot publish `exit-nonzero` or `spawn-failed`.
- `cancel()` is now `async cancel(): Promise<boolean>`. It returns false when nothing is running, when a stop is already in progress, or when the kill failed.
- `libs/backend/rpc-handlers/src/lib/handlers/cli-setup-rpc.handlers.ts`: `cancelled: await this.runner.cancel(...)`.
- `libs/shared/src/lib/types/rpc/rpc-cli-setup.types.ts`: `CliInstallErrorCode` gains `'kill-failed'`.
- `libs/frontend/core/src/lib/services/cli-setup.service.ts`: `ERROR_CODES` (used by `parseCliInstallState`) gains `'kill-failed'`. The existing cancel `catch { return false; }` was flagged by the degradation audit and now has a `reported` justification.
- `libs/frontend/chat/src/lib/settings/providers/cli-setup/cli-setup-guide.component.ts`: new copy for `kill-failed`: "Ptah could not stop the installer. It may still be running. Close it in Task Manager, Activity Monitor or your system monitor, then check again." The guide has no "Re-check" button; "check again" is the wording the host views already use.

**Tests**
- Runner spec:
  - Cancel calls the kill but keeps the status at `running` until the kill resolves.
  - A `close` during the kill does not change the state, and a second cancel during the kill resolves false.
  - After the kill, exactly one final `cancelled` state is published and the call resolves true.
  - A failed kill on cancel gives `failed`/`kill-failed`, resolves false and never publishes `cancelled`. A failed kill on timeout also gives `kill-failed`.
  - A timeout publishes `timeout` after the kill.
- RPC handler spec: the runner mock is async, and `{ cancelled: false }` passes through.
- `cli-setup.service.spec.ts`: every host error code, `kill-failed` included, survives parsing.
- `cli-setup-guide.component.spec.ts`: the `kill-failed` copy renders and does not say "cancelled".

## Finding 4 [Moderate]: post-install detection could join a stale scan

**Change**
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts`: `refresh(options?: { force?: boolean })`. With `force`, it never joins the in-flight scan. It runs `invalidateCache()` (which bumps the generation) and then a fresh `detectAll()`. The call without options behaves as before.
- `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-setup-detection.ts`: `CliSetupDetectionSource.refresh` accepts the option. Mode `full-refresh`, which only the install-completion path uses, calls `refresh({ force: true })`. The sign-in path (`fresh`) and the pre-check (`last`) are unchanged.

**Tests**
- Detection spec: `refresh({ force: true })` while a young scan is in flight starts new probes instead of joining it. Copilot waits for its live probe, which is the existing behaviour.
- Runner spec: install completion calls `refresh({ force: true })`.

## Finding 5 [Minor]: a synchronous throw from spawnProcess became `unavailable`

**Change**
- `spawn()` wraps `spawner.spawnProcess` in try/catch. On a throw it logs a warning and builds a `failed` state with `errorCode: 'spawn-failed'`. It stores and publishes that state, then returns `{ ok: true, state }`. That is the same shape the UI already gets from an async spawn `error`, so the existing "could not start the installer" copy applies. No run is registered, so the provider is free again.

**Tests**
- Runner spec: a throwing spawner gives `ok: true` with a `failed`/`spawn-failed` state, publishes it, logs a warning, and a later start for the same provider runs.

## Verification (focused, worktree root; logs in `.ptah/tmp/rf-*.log`)

| Check | Result |
| --- | --- |
| `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath cli-install-runner.spec.ts cli-detection.service.spec.ts cli-sign-in-launcher.spec.ts` | First run: 64/65 passed. The failure was my new detection test expecting Copilot to re-probe; I fixed the expectation. Re-run of `cli-detection.service.spec.ts`: 30/30 passed. The runner and sign-in suites passed in the first run. |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts ... cli-setup-rpc.handlers.spec.ts` | 11/11 passed |
| `npx jest --config apps/ptah-electron/jest.config.ts ... main.quit-path.spec.ts activation/wire-runtime.spec.ts` | 49/49 passed |
| `npx jest --config libs/frontend/core/jest.config.ts ... cli-setup.service.spec.ts` | 11/11 passed |
| `npx jest --config libs/frontend/chat/jest.config.ts ... cli-setup-guide.component.spec.ts` | 12/12 passed |
| `npx tsc --noEmit -p` cli-agent-runtime `tsconfig.lib.json` and `tsconfig.spec.json`, rpc-handlers `tsconfig.lib.json`, shared `tsconfig.lib.json`, ptah-electron `tsconfig.app.json` and `tsconfig.spec.json`, frontend core and chat `tsconfig.lib.json` | all exit 0 |
| `npx eslint <all 17 changed files>` | exit 0 |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | First run had 2 sites: my misplaced marker and the existing catch in `cli-setup.service.ts` `cancel`. Both fixed; re-run: TOTAL 0 |

After the last test run, I only moved a comment in the runner and added a comment in `cli-setup.service.ts`. Lint and the degradation audit were re-run after those edits (both exit 0).

I did not run these, by instruction: `npm run verify`, `nx`, build, Angular `typecheck-templates`. The guide component template was not changed; only a TypeScript string in the component class.

## Decisions

- **`cancel()` became async.** Options: keep it synchronous and return an optimistic true, or make it async and return the confirmed kill result. The review asks for `false` on kill failure, and that can only be known after the kill. The RPC handler already runs in an async callback. Reversible.
- **Spawn throw returns `{ ok: true, state: failed/spawn-failed }`.** Options: add a new `CliInstallStartFailure` reason, or reuse the run-state path. Reusing it means no new contract and the same UI copy as an async spawn error. Reversible.
- **`terminateAll()` publishes nothing.** The renderer is going away and the states map dies with the process. Not signalling closed runs avoids killing a reused pid.
- **Placement in the quit chain:** `disposeBeforePersistence`, next to `killRunningChecks`. The installer writes nothing to SQLite, and an early kill gives SIGKILL and `taskkill` the most time before the process exits.

## Out-of-scope observations

- None.
