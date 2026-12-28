# CI Fix Delta 2 — PR 2003 (`TASK_2026_2589_2d61`)

Status: Complete

## Task 1: `serve.spec.ts` failure and hang investigation

- Ran `libs/backend/worker-host/src/lib/commands/serve.spec.ts` alone under `timeout 600` with `--detectOpenHandles` via `node scripts/verify.mjs --exec --task ci-fix-delta2`.
- Result: No open handles were reported and the suite exited in 45.7s (exit code 1) with one failing test: `wires WorkerService onError to stderr logger for quarantined logs and connection errors without leaking paths` at `serve.spec.ts:388`.
- Root cause of failure: `session:list` throwing `new Error(...)` inside `engine.transport.call` is caught by `InProcessRpc.call`, which returns `{ ok: false, error: { code: 'INTERNAL' } }`, causing `listSessions` (`remote-sessions.ts`) to throw `RemoteMethodError('INTERNAL')`. `serve.ts` `onError` formats `error.name` and `error.code` as `[ptah-worker] worker service error: RemoteMethodError (INTERNAL)`, whereas `serve.spec.ts` checked for `worker service error: Error`.
- Hang guard fix: Updated the `serve.spec.ts` assertion to `worker service error: RemoteMethodError (INTERNAL)` and added `close`/`error` rejection handlers to `sendAndWait` and the `SIGTERM`/`SIGINT` `response` promise so socket failures never stall for the 180s test timeout (also ensured `rm(home)` runs even if `serving` rejects in `it.each`).

## Task 2: Exclusive worker-directory ownership

- Added `workerDirectoryLockPath(paths)` in `libs/backend/worker-runtime/src/lib/paths.ts` (`join(paths.directory, 'worker.lock')`).
- Added `acquireFileLock` and `FileLockHandle` in `libs/backend/worker-runtime/src/lib/file-lock.ts`, reusing the existing kernel abstract-socket (Linux) / named-pipe (Windows) lock mechanism so locks free automatically when a holding process dies (`SIGKILL` / crash), and shared `acquireFileLock` with `withFileLock`.
- Acquired `workerDirectoryLockPath(paths)` with `{ timeoutMs: 0 }` in `EngineAdmission.open` (`libs/backend/worker-runtime/src/lib/engine-admission.ts`) after `ensureWorkerDirectory(paths)` and before opening `WorkRegistry`/`WorkJournal`, releasing it on failed `EngineAdmission.open` and idempotently on `EngineAdmission.close()`.
- Extended the `try/catch` cleanup in `WorkerService.start()` (`libs/backend/worker-runtime/src/lib/worker-service.ts`) and `serveCommand` (`libs/backend/worker-host/src/lib/commands/serve.ts`) so any failed start closes `admission` and releases the directory lock, while keeping the released path without `remoteEngine` unchanged in behavior.
- Added specs in `libs/backend/worker-runtime/src/lib/file-lock.spec.ts`, `libs/backend/worker-runtime/src/lib/admission.spec.ts`, and `libs/backend/worker-host/src/lib/commands/serve.spec.ts` covering live second-start rejection with unchanged journal bytes and zero `engine.recover` calls, lock release on failed start and shutdown, dead-process stale lock freedom, and unchanged port-conflict behavior when `remoteEngine` is absent.

## Task 3: Dormant `remoteEngine` and protocol range 1..1 verification

- Added `dispatches serve without remoteEngine` in `libs/backend/worker-host/src/lib/dispatch.spec.ts` proving `runWorkerCommand(['serve', ...])` passes `remoteEngine: undefined` to `serveCommand`.
- Added `advertises only protocol range 1..1 and omits admin and journal when remoteEngine is absent` in `libs/backend/worker-host/src/lib/commands/serve.spec.ts` proving the CLI `serve` composition negotiates `protocol: 1` for `{ min: 1, max: 2 }`, rejects `{ min: 2, max: 2 }` with `VERSION_MISMATCH` (`detail.worker: { min: 1, max: 1 }`, close code `4409`), and creates neither an admin listener nor `work-journal.jsonl`.
- Client-side default protocol `1..1` is also covered by `libs/backend/remote-machines/src/lib/chat-connection.spec.ts` (`keeps default protocol at 1..1 and uses 8 MiB ws ceiling with compression off and 1 MiB pre-auth guard`).

## Focused Verification (final files)

- `worker-runtime` Jest (`file-lock.spec.ts`, `admission.spec.ts`, `worker-service.spec.ts`): 3 suites passed, 31/31 tests passed (`1.319s`).
- `worker-host` Jest (`dispatch.spec.ts`, `serve.spec.ts`, `remote-sessions.spec.ts`): 3 suites passed, 69/69 tests passed (`3.16s`).
- `remote-machines` Jest (`chat-connection.spec.ts`): 1 suite passed, 23/23 tests passed (`1.621s`).
- `tsc --noEmit` on `tsconfig.lib.json` and `tsconfig.spec.json` for `worker-runtime`, `worker-host`, and `remote-machines`: passed (0 errors).
- `eslint` on all changed `.ts` and `.spec.ts` files: passed (0 errors; 3 pre-existing `max-lines` warnings on `chat-connection.ts`, `work-watch.ts`, `engine-admission.ts`).
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`: passed (`TOTAL 0 unsuppressed site(s)` across 5429 files).
