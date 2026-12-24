# CI Fix — Worker Runtime & Worker Protocol (`ci-fix-runtime`)

Addressed the PR `degradation-audit:lint` failures in `libs/backend/worker-runtime` (12 sites) and `libs/worker-protocol` (1 site), and verified and fixed the startup isolation finding in `WorkerService.recoverLogs()`. No files outside `libs/backend/worker-runtime/**`, `libs/worker-protocol/**`, and this report were modified, and neither `tools/degradation-audit/check-degradation.ts` nor `tools/degradation-audit/baseline.json` was changed.

## A) Degradation Audit Sites (13 sites)

Every flagged site was audited against its error-handling path. All 13 sites already propagate, surface, or forward the failure (or guard best-effort cleanup before rethrowing the primary error), so each was annotated with `// degradation-audit: reported - ...` in a valid Zone 1/Zone 2 position:

1. `libs/backend/worker-runtime/src/lib/engine-admission.ts:208` (`catch-return-sentinel`, `EngineAdmission.recoverOwner`)
   - **Suppression (`reported`)**: `engine.recover` failures are forwarded to `this.options.onError(error)` and fail closed by returning `'unknown'`.
2. `libs/backend/worker-runtime/src/lib/engine-admission.ts:489` (`catch-return-sentinel`, `EngineAdmission.signal`)
   - **Suppression (`reported`)**: `route.handle?.stop()` failures are forwarded to `this.options.onError(error)` and fail closed by returning `'unknown'`.
3. `libs/backend/worker-runtime/src/lib/legacy-projection.ts:305` (`promise-catch-sentinel`, `LegacyProjection.append`)
   - **Suppression (`reported`)**: `.catch(() => undefined)` on `this.ioQueue` prevents an earlier failed I/O operation from aborting the queue chain; the prior rejection already surfaced to its own caller and latched `this.failed`, which throws `TranscriptUnavailableError` in `.then()`.
4. `libs/backend/worker-runtime/src/lib/legacy-projection.ts:347` (`promise-catch-sentinel`, `LegacyProjection.sync`)
   - **Suppression (`reported`)**: `.catch(() => undefined)` on `this.ioQueue` only unblocks queue chaining; the prior rejection already surfaced to its own caller and latched `this.failed`, which throws `TranscriptUnavailableError` in `.then()`.
5. `libs/backend/worker-runtime/src/lib/legacy-projection.ts:367` (`promise-catch-sentinel`, `LegacyProjection.close`)
   - **Suppression (`reported`)**: `await this.ioQueue.catch(() => undefined)` waits for in-flight I/O to settle before closing both file handles (the prior error already rejected to its caller and latched `this.failed`, skipping `this.sync()`).
6. `libs/backend/worker-runtime/src/lib/profile-dispatch.ts:205` (`catch-return-sentinel`, `ProfileDispatch.receive`)
   - **Suppression (`reported`)**: catches request errors, detaches any partial subscription, forwards unexpected errors (`!(error instanceof ProfileFailure)`) to `this.socket.onError?.(error)`, sends a `profileError` response frame to the caller, and returns.
7. `libs/backend/worker-runtime/src/lib/session-log-writer.ts:142` (`promise-catch-sentinel`, `SessionLogWriter.armFlushTimer`)
   - **Suppression (`reported`)**: a failed 1 s timer `sync()` calls `this.fail(error)` inside `drain()`, invoking `this.options.onAppendFailed` and notifying subscribers via `this.fanOut.degraded(...)`.
8. `libs/backend/worker-runtime/src/lib/turn-capacity.ts:156` (`promise-catch-sentinel`, `writeDurableSnapshot`)
   - **Suppression (`reported`)**: best-effort `handle.close()` cleanup inside the `catch (error)` block that unconditionally throws `CapacityStorageError`, preventing a close error from masking the write/sync failure.
9. `libs/backend/worker-runtime/src/lib/turn-capacity.ts:158` (`promise-catch-sentinel`, `writeDurableSnapshot`)
   - **Suppression (`reported`)**: best-effort temporary file `rm()` cleanup inside the `catch (error)` block that unconditionally throws `CapacityStorageError`, preventing a cleanup error from masking the write/sync failure.
10. `libs/backend/worker-runtime/src/lib/work-journal.ts:1089` (`promise-catch-sentinel`, `WorkJournal.open`)
    - **Suppression (`reported`)**: best-effort `handle.close()` cleanup inside the `catch (error)` block that rethrows `JournalStorageError` / `JournalCorruptError`, preventing a close error from masking the open failure.
11. `libs/backend/worker-runtime/src/lib/work-journal.ts:1323` (`promise-catch-sentinel`, `WorkJournal.appendAndSync`)
    - **Suppression (`reported`)**: best-effort `this.handle.truncate(previousSize)` rollback inside the `catch (error)` block that throws `JournalStorageError`, preventing a truncate error from masking the write/sync failure.
12. `libs/backend/worker-runtime/src/lib/work-registry.ts:203` (`promise-catch-sentinel`, `WorkRegistry.open`)
    - **Suppression (`reported`)**: best-effort `journal.close()` cleanup inside the `catch (error)` block when `TurnCapacity.open` fails, preventing a close error from masking `throw error`.
13. `libs/worker-protocol/src/lib/client/worker-client.ts:1010` (`catch-return-sentinel`, `WorkerClient.handleProfile2Message`)
    - **Suppression (`reported`)**: `JSON.parse` failure calls `this.protocolError(socket)`, closing the socket with `PROTOCOL_ERROR_CLOSE` and failing pending calls before returning.

## B) Startup Isolation for Bad or Orphaned `events-v2` Sidecars

- **Verdict**: **Confirmed (True)**.
- **Pre-fix evidence**: `WorkerService.recoverLogs()` (`libs/backend/worker-runtime/src/lib/worker-service.ts`) iterated over all `.jsonl` files across `paths.events` and `events-v2` and awaited `this.openSession(...)` without per-session error handling. An orphaned `events-v2` sidecar or corrupt `events-v2` sidecar caused `LegacyProjection.open` to throw `TranscriptUnavailableError`, rejecting `recoverLogs()` and aborting `WorkerService.start()`, which took down the entire worker (all sessions, pairing, and operator access). The new spec `isolates bad or orphaned events-v2 sidecars to their own sessions on startup` in `libs/backend/worker-runtime/src/lib/worker-service.spec.ts` failed pre-fix with `TranscriptUnavailableError` at `WorkerService.recoverLogs` -> `WorkerService.start`.
- **Fix**: Wrapped `await this.openSession(name.slice(0, -6))` inside a per-entry `try/catch` in `WorkerService.recoverLogs()` (`libs/backend/worker-runtime/src/lib/worker-service.ts`), forwarding any error to `this.options.onError?.(error)` without deleting or modifying any `events` or `events-v2` files. Healthy sessions still recover and open normally, worker startup succeeds, Profile 1 fallback (`Transcript.attach` snapshot when `findWriter` is `undefined`) remains available, and both v1 logs and sidecars remain untouched on disk.
- **Spec**: `libs/backend/worker-runtime/src/lib/worker-service.spec.ts` (`isolates bad or orphaned events-v2 sidecars to their own sessions on startup`) verifies:
  - Worker starts and binds `service.endpoint` despite both an orphaned `events-v2` sidecar and a corrupt `events-v2` sidecar alongside a valid v1 log.
  - `onError` receives `TranscriptUnavailableError` for each bad/orphaned session.
  - Healthy session `healthy` is recovered and readable via `findWriter('healthy')`.
  - Neither `events-v2` sidecar nor the intact `events` v1 log is deleted or altered on disk.

## Check Results

All focused checks ran after the final code edit under `node scripts/verify.mjs --exec --task ci-fix-runtime --`:

- **Jest (`worker-runtime`)**:
  `npx jest --config libs/backend/worker-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath` across `worker-service.spec.ts`, `admission.spec.ts`, `legacy-projection.spec.ts`, `profile-dispatch.spec.ts`, `session-log-writer.spec.ts`, `turn-capacity.spec.ts`, `work-journal.spec.ts`, `work-registry.spec.ts` — **8 passed suites, 102 passed tests** (0 failed, 0 skipped).
- **Jest (`worker-protocol`)**:
  `npx jest --config libs/worker-protocol/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/worker-protocol/src/lib/client/worker-client.spec.ts` — **1 passed suite, 53 passed tests** (0 failed, 0 skipped).
- **Typecheck (`tsc --noEmit`)**:
  Passed (exit code 0) for:
  - `libs/backend/worker-runtime/tsconfig.lib.json`
  - `libs/backend/worker-runtime/tsconfig.spec.json`
  - `libs/worker-protocol/tsconfig.lib.json`
  - `libs/worker-protocol/tsconfig.spec.json`
- **ESLint**:
  `npx eslint` on all 10 modified files in `libs/backend/worker-runtime` and `libs/worker-protocol` passed with **0 errors** (4 pre-existing `max-lines` warnings on `engine-admission.ts`, `work-journal.ts`, `work-registry.ts`, `worker-client.ts`, plus the `enforce-module-boundaries` no-ProjectGraph warning when invoked outside `nx`).
- **Prettier & post-format re-check**:
  `npx prettier --check` passed on all 10 modified files after formatting `worker-service.spec.ts`, followed by a clean re-run under `node scripts/verify.mjs --exec --task ci-fix-runtime --` of `worker-service.spec.ts` (**1 passed suite, 8 passed tests**), `tsc --noEmit --project libs/backend/worker-runtime/tsconfig.spec.json`, and `npx eslint libs/backend/worker-runtime/src/lib/worker-service.spec.ts`.
- **Degradation audit (`npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`)**:
  **0 unsuppressed sites** in `libs/backend/worker-runtime` (down from 12) and **0 unsuppressed sites** in `libs/worker-protocol` (down from 1), with 0 `bare-suppression` and 0 `orphaned-suppression` diagnostics. The 14 remaining sites reported by the tool (`libs/backend/remote-machines`: 9, `libs/backend/worker-host`: 4, `libs/frontend/machines-ui`: 1) are outside this lane's write set and were not touched.
