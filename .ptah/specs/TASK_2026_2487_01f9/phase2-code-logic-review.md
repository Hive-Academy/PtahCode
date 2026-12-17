# Code Logic Review — `TASK_2026_2487_01f9` (Phase 2)

Verdict: APPROVED
Review family: antigravity (reviewer) / codex (implementer)

## Summary

| Metric              | Value                                |
| ------------------- | ------------------------------------ |
| Overall score       | 5/10                                 |
| Assessment          | NEEDS_REVISION (`REVISE`)            |
| Blocking issues     | 1                                    |
| Serious issues      | 2                                    |
| Moderate issues     | 3                                    |
| Minor issues        | 1                                    |
| Failure modes found | 6                                    |

Score band justification: The core design is sound — `diag:heap-snapshot` enforces trusted main-window sender checks with a non-attacker-controlled private directory, `TypeScriptDiagnosticsProvider` keeps its constructor signature and library boundary clean (no `electron` import in `workspace-intelligence`), CLI/VS Code hosts retain `worker_threads`, and the new esbuild target matches the tree-sitter worker's build/dev/watch/test wiring. That keeps the implementation above the 3–4 band. However, the omitted `esm-bundle-gate.spec.ts` updates break 4 existing Electron tests immediately, `DiagnosticsProcess.terminate()` can hang indefinitely and wedge a diagnostics lane on pre-spawn `kill()` or unresponsive exit, and an `exit`-vs-`stderr` race can drop `ERR_WORKER_OUT_OF_MEMORY` on the exact OOM failure path Phase 2 targets. Those defects keep it out of the 7–8 band.

---

## Numbered Findings

### 1. [Blocking] `build-ts-diagnostics-worker` is missing from `esm-bundle-gate.spec.ts`, breaking 4 CI tests and skipping bundle verification

- **File**: `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts:153-165`, `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts:249-262`, `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts:334-356` (triggered by `apps/ptah-electron/project.json:258-280`, `471`, `513`, `574`, `652`)
- **Problem**: `apps/ptah-electron/project.json` adds a new ESM `@nx/esbuild:esbuild` target `build-ts-diagnostics-worker` (matching the `-worker` suffix) and wires it into `build.dependsOn`, `build-dev`, `serve:watch`, and `test.dependsOn`. However, `esm-bundle-gate.spec.ts` enforces strict set-equality against `EXPECTED_ESM_TARGETS`, `OWN_PROJECT_BUILD_TARGETS`, and `WORKER_ENTRY_GUARDS`. Running the spec fails 4 tests immediately:
  1. `discovers exactly EXPECTED_ESM_TARGETS` (unexpected `build-ts-diagnostics-worker`)
  2. `build.dependsOn is exactly the own-project entries plus the webview cross-project entry` (unexpected `build-ts-diagnostics-worker`)
  3. `WORKER_ENTRY_GUARDS covers exactly the discovered -worker targets` (missing `build-ts-diagnostics-worker`)
  4. `build-ts-diagnostics-worker — executable self-test › anti-vacuity` (`entryGuard` is `undefined`)
  As a result, `apps/ptah-electron`'s Jest suite and PR CI fail, and `ts-diagnostics-worker.mjs` is skipped from both the conditional `createRequire` check and the bare executable self-test.
- **Suggested fix**: Add `'build-ts-diagnostics-worker'` to `EXPECTED_ESM_TARGETS` (`esm-bundle-gate.spec.ts:153-165`), `OWN_PROJECT_BUILD_TARGETS` (`esm-bundle-gate.spec.ts:249-262`), and `WORKER_ENTRY_GUARDS` (`esm-bundle-gate.spec.ts:334-356`) mapped to `'Missing TypeScript diagnostics worker startup arguments'` (matching the error thrown by `ts-diagnostics-worker-entry.ts:15`).

### 2. [Serious] `DiagnosticsProcess.terminate()` ignores `child.kill()` returning `false` and lacks timeout/`SIGKILL` escalation, allowing a permanently wedged lane and hanging `dispose()`

- **File**: `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:22-30`, `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:58-65` (coupled with `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts:331-339`, `383`, `440-447`)
- **Problem**: `DiagnosticsProcess.terminate()` calls `this.child.kill()` (ignoring its boolean return value) and returns `this.exited`, which resolves *only* when `child.once('exit')` fires:
  1. **Pre-spawn `kill()` race**: Electron's `utilityProcess.fork()` spawns asynchronously (`child.pid` is `undefined` until `'spawn'` fires). If `terminate()` is called before `'spawn'` (e.g., `dispose()` right after `run()`, or a synchronous `postMessage()` throw caught at `ts-diagnostics-worker.ts:353-355`), `child.kill()` returns `false` without terminating the child. The child then finishes spawning, sits idle indefinitely, and never emits `'exit'`.
  2. **Graceful `SIGTERM` with no escalation**: `UtilityProcess.kill()` sends `SIGTERM` on POSIX. If a wedged or unresponsive child does not exit promptly (or fails to spawn cleanly), `this.exited` never resolves.
  Because `TsDiagnosticsWorker.failWorker()` (`ts-diagnostics-worker.ts:442-446`) sets `this.retiring.set(entry.lane, termination)` and only removes it in `termination.then(...)`, an unresolved `terminate()` permanently locks `this.retiring.has(lane) === true` for the rest of the session: every subsequent `ptah_get_diagnostics` request on that lane queues until its 300 s queue timeout, `RUN_TIMEOUT_MS` never rejects its caller (`ts-diagnostics-worker.ts:337`), and `dispose()` hangs forever with `this.disposing > 0`.
- **Suggested fix**:
  1. Track `spawned` and `exited` flags in `DiagnosticsProcess`. If `terminate()` runs before `'spawn'` (or `child.kill()` returns `false` while not exited), register `child.once('spawn', () => this.child.kill())` so the child is killed immediately once spawned.
  2. Add an `unref()`'d escalation timer in `terminate()`: if `'exit'` does not arrive within e.g. 5 s, send `process.kill(child.pid, 'SIGKILL')` when `child.pid !== undefined`; after a short final grace window (e.g. +2 s), resolve `this.exited` so `retiring` and `dispose()` can never deadlock. Clear the timer on `'exit'`.

### 3. [Serious] `exit`-vs-`stderr` race in `DiagnosticsProcess` can drop `ERR_WORKER_OUT_OF_MEMORY` and misclassify OOMs as generic crashes

- **File**: `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:22-52` (and consumer `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts:412-433`, `libs/backend/workspace-intelligence/src/diagnostics/type-script-diagnostics-provider.ts:445-454`)
- **Problem**: When V8 hits `--max-old-space-size`, it prints its fatal heap-limit message to `stderr` and aborts (`SIGABRT`). On Electron's `UtilityProcess`, `'exit'` arrives via Chromium IPC independently of the Node.js `child.stderr` pipe stream. If `'exit'` fires on the main event loop before the final buffered `stderr` chunk is flushed to JS:
  1. `child.once('exit')` (`ts-diagnostics-worker-composition.ts:23-27`) sets `this.stopping = true` and synchronously emits `'exit'`.
  2. `TsDiagnosticsWorker` (`ts-diagnostics-worker.ts:424-433`) rejects all pending runs with generic `Error('TypeScript diagnostics worker exited with code ...')` (no `ERR_WORKER_OUT_OF_MEMORY` code).
  3. On the next tick, `child.stderr` delivers `FATAL ERROR: Reached heap limit...`, which calls `this.fail(true)`, hits `if (this.stopping) return;` (`ts-diagnostics-worker-composition.ts:46`), and is silently dropped.
  Callers then lose both the actionable `"exceeded its memory limit of X MB. Retry a narrower check (pass files)."` message and the OOM warning log (`type-script-diagnostics-provider.ts:449`).
  Additionally, `fail()` has no `failed` one-shot guard: because `tail = text.slice(-128)` retains the matched signature across subsequent chunks, any consumer that does not synchronously call `terminate()` inside `'error'` receives repeated `'error'` emissions for subsequent `stderr` chunks (or for both `child` `'error'` and `stderr`).
- **Suggested fix**:
  1. Track `stderrClosed` (`child.stderr` `'end'` / `'close'`, or `true` if `child.stderr === null`) and a separate `failed` flag in `DiagnosticsProcess`.
  2. When `child.once('exit')` fires while `!this.stopping && !stderrClosed`, wait briefly (until `stderr` closes or a short bounded grace timer such as 200 ms expires) before emitting `'exit'`, allowing buffered `stderr` chunks to run `this.fail(true)` first.
  3. Guard `fail()` with `if (this.stopping || this.failed) return; this.failed = true;` so `'error'` is emitted at most once per child.

### 4. [Moderate] `ts-diagnostics-worker-entry.ts` reads `process.argv.at(-1)`, making the missing-`tsModulePath` startup guard dead code

- **File**: `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.ts:13-16`
- **Problem**: `process.argv` always contains at least `[execPath]` (or `[execPath, modulePath]`), so `process.argv.at(-1)` is never `undefined`. If the utility process is ever forked without arguments (`utilityProcess.fork(file, [])`), `parentPort` is defined and `tsModulePath` silently resolves to `file` (`ts-diagnostics-worker.mjs` itself). The guard `if (!parentPort || !tsModulePath)` passes, and `TS_DIAGNOSTICS_BODY` executes `require(workerData.tsModulePath)` on the worker bundle itself instead of failing fast with `'Missing TypeScript diagnostics worker startup arguments'`. Likewise, any trailing CLI flag appended to `process.argv` would be misread as the TypeScript module path.
- **Suggested fix**: Read the explicit positional argument `const tsModulePath = process.argv[2]` (checking `typeof tsModulePath === 'string' && tsModulePath.length > 0`) rather than `process.argv.at(-1)`. Update `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.spec.ts:7` to temporarily replace `process.argv` (e.g. `['node', 'entry', require.resolve('typescript')]`) instead of pushing onto Jest's `process.argv`.

### 5. [Moderate] `diag:heap-snapshot` fails with `ENOENT` if `app.getPath('logs')` does not exist yet, omits child-window refusal logging, and leaks empty temp dirs on write failure

- **File**: `apps/ptah-electron/src/ipc/ipc-bridge.ts:1006-1024`
- **Problem**:
  1. `mkdtemp(join(app.getPath('logs'), 'main-heap-'))` (`ipc-bridge.ts:1016`) does not create parent directories. Unlike `CpuProfileCapture.resolveProfileDir()` (`libs/backend/vscode-core/src/diagnostics/cpu-profile-capture.ts:201`), which runs `await mkdir(dir, { recursive: true })`, a fresh profile or cleared logs directory causes `diag:heap-snapshot` to fail with `ENOENT`.
  2. Unlike `diag:cpu-profile` immediately above (`ipc-bridge.ts:992-999`), `diag:heap-snapshot` collapses `role === null` and `'display' | 'git'` into a single `!== 'main'` check without calling `this.refuseChildWindow('diag:heap-snapshot', role)`. Because `preload.ts:62-66` exposes `window.ptahDiag` to child windows too, a refused child-window call is not logged.
  3. If `writeHeapSnapshot(join(dir, 'main.heapsnapshot'))` throws (e.g. disk full or V8 failure), the empty `main-heap-*` directory created by `mkdtemp` is left behind on disk.
- **Suggested fix**:
  1. Call `const logsDir = app.getPath('logs'); await mkdir(logsDir, { recursive: true });` before `mkdtemp`.
  2. Mirror `diag:cpu-profile`'s role check (`if (role === null) ...; if (role !== 'main') { this.refuseChildWindow('diag:heap-snapshot', role); ... }`).
  3. Wrap `writeHeapSnapshot` so a throw removes `dir` via `rm(dir, { recursive: true, force: true }).catch(() => undefined)` before rethrowing.

### 6. [Moderate] Test coverage omits newly introduced failure branches and child-window / transport-parity edge cases

- **File**:
  - `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.spec.ts:1-97`
  - `apps/ptah-electron/src/ipc/ipc-bridge.cpu-profile.spec.ts:111-125`
  - `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.spec.ts:156-171`
  - `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.spec.ts:1-30`
- **Problem**: Key new error and boundary paths are untested:
  1. `ts-diagnostics-worker.ts:346-355` adds a new `try / catch` around `entry.worker.postMessage(...)` that calls `failWorker()`, but `ts-diagnostics-worker.spec.ts` never tests a throwing `postMessage` or a `DiagnosticsTransport` without optional `ref`/`unref` methods.
  2. `ts-diagnostics-worker-composition.spec.ts` never asserts `logger.warn` on missing bundle, never tests `child.stderr` `'error'` events, idempotent or post-exit `terminate()`, pre-spawn `kill()` returning `false`, or `exit`-before-`stderr` ordering.
  3. `ipc-bridge.display-window.spec.ts` and `ipc-bridge.git-window.spec.ts` test `diag:cpu-profile` refusal from Display/Git windows, but neither (nor `ipc-bridge.cpu-profile.spec.ts`) tests refusing `diag:heap-snapshot` from a trusted child window, `dispose()` removing the `diag:heap-snapshot` handler, or guard release when `writeHeapSnapshot` throws.
  4. `ts-diagnostics-worker-entry.spec.ts` never tests the missing `parentPort` or missing `tsModulePath` startup guards.
- **Suggested fix**: Add targeted unit tests for each of the four gaps above, plus one composition test wiring `DiagnosticsProcess` into a real `TsDiagnosticsWorker` to prove OOM -> `ERR_WORKER_OUT_OF_MEMORY` rejection -> wait-for-exit -> respawn end to end.

### 7. [Minor] `TypeScriptDiagnosticsProvider.dispose()` is not wired into Electron `will-quit` shutdown, and `DiagnosticsProcess` leaves child listeners attached after exit

- **File**: `apps/ptah-electron/src/activation/shutdown.ts:582-598`, `libs/backend/workspace-intelligence/src/diagnostics/language-aware-diagnostics-provider.ts`, `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:23-42`
- **Problem**:
  1. `LanguageAwareDiagnosticsProvider` (registered in `libs/backend/workspace-intelligence/src/di/register.ts:118-131`) does not forward `dispose()` to `TypeScriptDiagnosticsProvider`, and `apps/ptah-electron/src/activation/shutdown.ts:598` only disposes `refs.diagnostics` (`vscode-core`'s `DiagnosticsHandle`, not the TypeScript diagnostics provider). Unlike `treeSitterParser` (`shutdown.ts:583`), an active 1.0–1.8 GB TypeScript utility process is not explicitly signalled during `will-quit` and relies on Chromium's final process teardown.
  2. `DiagnosticsProcess` attaches `child.on('message')`, `child.on('error')`, and `child.stderr?.on('data'/'error')` without detaching them once `exit` + `stderr` close settle.
- **Suggested fix**: Add `dispose(): Promise<void>` forwarding on `LanguageAwareDiagnosticsProvider` and invoke it non-fatally in `shutdown.ts` (alongside `treeSitterParser`), and detach child/`stderr` listeners in `DiagnosticsProcess` once exit and stderr teardown complete.

---

## Five Logic Questions

### 1. How does this fail silently?
- **OOM misclassified as generic exit** (`apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:23-38, 45-52`): When `child` emits `'exit'` before buffered `child.stderr` flushes V8's fatal heap-limit line, `this.stopping` becomes `true`, `'exit'` rejects the run as a generic crash, and the OOM signature arriving a tick later is silently discarded.
- **Dead `tsModulePath` startup guard** (`libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.ts:13-16`): `process.argv.at(-1)` is never `undefined`, so omitting the compiler arg silently bypasses the guard and tries to load the worker bundle itself.
- **Silent child-window refusal logging gap** (`apps/ptah-electron/src/ipc/ipc-bridge.ts:1007-1009`): A Display or Git window invoking `diag:heap-snapshot` is rejected, but unlike `diag:cpu-profile` (`ipc-bridge.ts:996-998`), no `refuseChildWindow` warning is logged.

### 2. What user action produces unexpected behaviour?
- **Invoking `window.ptahDiag.captureHeapSnapshot()` twice while the first snapshot blocks main** (`apps/ptah-electron/src/ipc/ipc-bridge.ts:1010-1023`): Because `v8.writeHeapSnapshot()` is synchronous and freezes the main process event loop for seconds, `IpcBridge.snapshotRunning` only rejects concurrent calls that arrive during the brief `await mkdtemp(...)` window. A second call triggered from DevTools while main is frozen queues in IPC and executes immediately *after* the first finishes and resets `snapshotRunning = false`, causing a second multi-second freeze and second multi-hundred-MB dump.
- **Invoking `captureHeapSnapshot()` on a fresh profile / after clearing the logs directory** (`apps/ptah-electron/src/ipc/ipc-bridge.ts:1016`): Fails with `ENOENT` instead of creating `app.getPath('logs')`.

### 3. What input data produces a wrong answer?
- **No wrong diagnostic data observed**: Both worker_threads and utilityProcess execute the exact same `TS_DIAGNOSTICS_BODY` (`libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-source.ts:103-280`), preserving identical request/response schemas and dual root-containment checks (`ts-diagnostics-worker-containment.spec.ts` passes).
- **Empty/extra `process.argv` in `ts-diagnostics-worker-entry.ts:13`**: Passing no compiler arg causes `process.argv.at(-1)` to pick up the entry script path; passing extra trailing args causes it to pick up the wrong argument.

### 4. What happens when a dependency fails, times out, or returns an unexpected shape?
- **Child hits memory cap / crashes**: Kills only the utilityProcess child (not main). However, if `'exit'` arrives before `stderr` drains, `ERR_WORKER_OUT_OF_MEMORY` is lost (Finding 3). Once `'exit'` fires, `TsDiagnosticsWorker` drops the entry, rejects pending runs, and spawns a fresh child on the next request.
- **`utilityProcess.fork()` throws synchronously**: Caught in `TsDiagnosticsWorker.postRun()` (`ts-diagnostics-worker.ts:312-316`) and returned as a rejected promise -> provider returns `unavailable` (never cached).
- **`child.postMessage()` throws synchronously**: Caught in `ts-diagnostics-worker.ts:346-355` -> calls `failWorker()` -> rejects pending runs and terminates the child.
- **`child.kill()` returns `false` (pre-spawn) or child ignores `SIGTERM`**: `this.exited` never resolves -> permanently wedges `this.retiring` for that lane and hangs `dispose()` (Finding 2).
- **Missing `ts-diagnostics-worker.mjs` bundle in Electron**: `registerElectronDiagnosticsWorker` (`ts-diagnostics-worker-composition.ts:74-79`) logs a warning and leaves the default `worker_threads` spawner active.
- **300 s run timeout / 60 s idle timeout**: Preserved intact in `TsDiagnosticsWorker`; both call `failWorker()` -> `terminate()` -> wait for child `'exit'` before admitting the next run (subject to Finding 2 if `'exit'` fails to arrive).

### 5. What is missing that the requirements never mentioned?
- Updating the repository's own ESM bundle gate (`apps/ptah-electron/src/config/esm-bundle-gate.spec.ts`), which enforces strict set-equality on every ESM target and `-worker` target in `apps/ptah-electron/project.json` (Finding 1).
- Pre-spawn `kill()` handling and `SIGKILL`/timeout fallback on `UtilityProcess.kill()`, because Electron's `UtilityProcess` spawns asynchronously and `kill()` sends `SIGTERM` rather than `Worker.terminate()`'s forced isolate teardown (Finding 2).
- `mkdir(..., { recursive: true })` for `app.getPath('logs')` and cleanup of the temp dir if `writeHeapSnapshot` throws (Finding 5).
- Explicit `will-quit` disposal for the TypeScript utility process in `apps/ptah-electron/src/activation/shutdown.ts` (Finding 7).

---

## Data Flow

### Flow A: `window.ptahDiag.captureHeapSnapshot()` -> `.heapsnapshot`
1. `preload.ts:63` exposes `captureHeapSnapshot: () => ipcRenderer.invoke('diag:heap-snapshot')` with no caller arguments — **OK** (path cannot be controlled by renderer; `preload.spec.ts` confirms only `electron` is imported).
2. `ipc-bridge.ts:1006-1009` checks `this.senderRole(event, 'diag:heap-snapshot') !== 'main'` via `isTrustedIpcSender` (verifies `mainWindow.webContents.id`, top frame `frame === mainFrame`, and trusted renderer file URL) — **OK** on access control; **GAP**: omits `this.refuseChildWindow` warning log for `'display' | 'git'` (Finding 5).
3. `ipc-bridge.ts:1010-1013` checks/sets `IpcBridge.snapshotRunning` — **OK** across `await mkdtemp`; note synchronous `writeHeapSnapshot` queues later IPC calls until after `finally`.
4. `ipc-bridge.ts:1016` calls `mkdtemp(join(app.getPath('logs'), 'main-heap-'))` (`0o700` on POSIX) — **GAP**: does not ensure `app.getPath('logs')` exists first (Finding 5).
5. `ipc-bridge.ts:1017-1020` samples `process.memoryUsage()` and `v8.getHeapStatistics()`, runs synchronous `writeHeapSnapshot(join(dir, 'main.heapsnapshot'))`, returns `{ path, memoryUsage, heapStatistics }` — **GAP**: leaves empty `dir` on disk if `writeHeapSnapshot` throws (Finding 5).
6. `ipc-bridge.ts:1021-1023` resets `IpcBridge.snapshotRunning = false` in `finally`, and `dispose()` (`ipc-bridge.ts:1047`) calls `ipcMain.removeHandler('diag:heap-snapshot')` — **OK**.

### Flow B: Electron TypeScript Diagnostics (`registerPhase2Libraries` -> `utilityProcess`)
1. `phase-2-libraries.ts:303` calls `registerElectronDiagnosticsWorker(container, logger, resolveBundleDir())` BEFORE `registerWorkspaceIntelligenceServices` (`:304`) and `registerTypeScriptDiagnosticsProvider` (`:315`) — **OK**.
2. `ts-diagnostics-worker-composition.ts:73-79` checks `existsSync(join(bundleDir, 'ts-diagnostics-worker.mjs'))`; if absent, warns and returns so `tsDiagnosticsWorker` retains its `worker_threads` default — **OK** (CLI and VS Code never call `installWorkerSpawner` and keep `worker_threads`).
3. `ts-diagnostics-worker-composition.ts:81-94` registers the lazy spawner under `TypeScriptDiagnosticsProvider.WORKER_SPAWNER` and installs it via `TypeScriptDiagnosticsProvider.installWorkerSpawner(...)` — **OK** (`utilityProcess.fork` is deferred until first run, well after `app.whenReady()`).
4. `ts-diagnostics-worker.ts:398` spawns `DiagnosticsProcess` with `memoryLimit(lane)` (`1024` scoped / `1792` unscoped), passing `execArgv: ['--max-old-space-size=<mb>']` and `[tsModulePath]` — **OK**.
5. `ts-diagnostics-worker-entry.ts:12-35` verifies `parentPort` & `tsModulePath`, compiles `TS_DIAGNOSTICS_BODY` via `vm.compileFunction`, binds `createRequire(tsModulePath)` and unwraps `{ data }` from Electron's `MessageEvent` — **GAP**: `process.argv.at(-1)` disables the missing-`tsModulePath` guard (Finding 4).
6. `ts-diagnostics-worker-source.ts:260-280` runs `run(message)` and replies `{ id, ok: true, collected, errors, programCount, heapUsedMb, heapTotalMb }` or `{ id, ok: false, error }` — **OK** (100% parity with `worker_threads`).
7. On OOM/crash/timeout/idle: `DiagnosticsProcess` relays `error`/`exit` and `terminate()` waits for `this.exited` — **GAPS**: `terminate()` can hang if `kill()` fails pre-spawn or child ignores `SIGTERM` (Finding 2), and `exit` can beat `stderr` drain to drop `ERR_WORKER_OUT_OF_MEMORY` (Finding 3).
8. Build & packaging: `project.json` builds `dist/apps/ptah-electron/ts-diagnostics-worker.mjs` identically to `tree-sitter-worker.mjs` and `electron-builder.yml` packs `dist/apps/ptah-electron/**/*` — **GAP**: `esm-bundle-gate.spec.ts` is out of sync and fails 4 tests (Finding 1).

---

## Requirements Fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Main-window-only `ptahDiag.captureHeapSnapshot()` IPC (no attacker-controlled path, single-flight, private dir) | PARTIAL | Missing `mkdir({ recursive: true })` for `app.getPath('logs')`, missing `refuseChildWindow` log, temp dir not cleaned on write failure (Finding 5). |
| `utilityProcess` transport with `--max-old-space-size` (1024/1792), protocol parity, 300 s run / 60 s idle timeouts, wait-for-exit before reuse, OOM isolation | PARTIAL | `terminate()` can hang on pre-spawn `kill()` / ignored `SIGTERM` (Finding 2); `exit`-vs-`stderr` race can lose `ERR_WORKER_OUT_OF_MEMORY` (Finding 3); `process.argv.at(-1)` weakens entry guard (Finding 4). |
| Fallback to `worker_threads` for VS Code/CLI and missing Electron bundle; no `electron` import in `workspace-intelligence` | COMPLETE | Verified across all hosts and imports; constructor signature of `TypeScriptDiagnosticsProvider` unchanged. |
| Build & packaging parity with `tree-sitter-worker` | PARTIAL | `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts` was not updated (4 failing tests — Finding 1); `will-quit` shutdown does not dispose diagnostics utility process (Finding 7). |
| Test quality | PARTIAL | Missing coverage for several new failure branches and child-window refusal (Finding 6). |

Implicit requirements not addressed: updating `esm-bundle-gate.spec.ts` when adding an ESM `-worker` target to `apps/ptah-electron/project.json`; handling asynchronous `UtilityProcess` spawn/exit semantics (`kill()` before `'spawn'`, `SIGTERM` escalation, and `stderr`-vs-`exit` ordering).

---

## Edge Cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Untrusted sender / subframe calling `diag:heap-snapshot` | YES | `senderRole` calls `isTrustedIpcSender` (top frame + trusted URL + main webContents id) | Tested for `senderFrame: null` |
| Trusted Display/Git child window calling `diag:heap-snapshot` | YES | `senderRole !== 'main'` throws | No `refuseChildWindow` log and no spec (Findings 5, 6) |
| Concurrent `captureHeapSnapshot()` calls | PARTIAL | `IpcBridge.snapshotRunning` rejects during `await mkdtemp` | Calls arriving during sync `writeHeapSnapshot` queue and run sequentially after `finally` |
| `app.getPath('logs')` missing on disk | NO | `mkdtemp` called directly | Throws `ENOENT` (Finding 5) |
| `writeHeapSnapshot` throws (disk full) | PARTIAL | `finally` resets `snapshotRunning` | Leaves empty `main-heap-*` dir behind (Finding 5) |
| Child OOM (`--max-old-space-size` exceeded) | PARTIAL | Detects heap regex in `error` event and `stderr` chunks | Race if `'exit'` fires before `stderr` flushes (Finding 3) |
| `terminate()` called before `UtilityProcess` `'spawn'` | NO | Calls `child.kill()` once, ignores `false` return, waits on `this.exited` | Permanently wedges lane and hangs `dispose()` (Finding 2) |
| Wedged child ignores `SIGTERM` on `RUN_TIMEOUT_MS` | NO | `child.kill()` only sends `SIGTERM`, no timeout/`SIGKILL` | Permanently wedges lane and hangs timed-out promise (Finding 2) |
| Missing `ts-diagnostics-worker.mjs` bundle | YES | `existsSync` check warns and skips `installWorkerSpawner` | Keeps `worker_threads` fallback cleanly |
| `ts-diagnostics-worker-entry.ts` launched without compiler arg | NO | `process.argv.at(-1)` returns script path | Dead guard (Finding 4) |
| Non-Electron hosts (VS Code, CLI) | YES | `installWorkerSpawner` never called; `workspace-intelligence` has zero `electron` imports | Clean fallback to `worker_threads` |

---

## Verification Evidence

Checks run directly in `/home/<user>/projects/PtahCode/.claude-worktrees/memory-models-byo-embeddings`:

1. `ptah_get_diagnostics` on the 4 changed `workspace-intelligence` source files: **0 errors, 0 warnings** (`clean`).
2. `npx tsc --noEmit --project apps/ptah-electron/tsconfig.ts-diagnostics-worker.json`: **exited 0** (0 errors).
3. `npx jest --config libs/backend/workspace-intelligence/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/workspace-intelligence/src/diagnostics/{ts-diagnostics-worker-entry,ts-diagnostics-worker,ts-diagnostics-worker-containment,type-script-diagnostics-provider,language-aware-diagnostics-provider}.spec.ts`: **5 passed, 155/155 tests passed**.
4. `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/{config/esm-bundle-gate,di/ts-diagnostics-worker-composition,di/phase-2-diagnostics-override,ipc/ipc-bridge.cpu-profile,ipc/ipc-bridge.display-window,ipc/ipc-bridge.git-window,preload}.spec.ts`: **6 passed, 1 FAILED (`esm-bundle-gate.spec.ts`: 4 failed, 166 passed)**.
5. Callers & boundary audit via `ptah_grep`: confirmed zero `electron` imports in `libs/backend/workspace-intelligence`, zero `installWorkerSpawner`/`setSpawner` calls outside `apps/ptah-electron`, and no breaking changes to `TypeScriptDiagnosticsProvider` constructors across all call sites.
6. Residual uncertainty: per review rules, no build or live Electron runtime execution was performed, so real V8 OOM signals and `ts-diagnostics-worker.mjs` runtime behavior inside `app.asar` remain unverified live (consistent with `phase2-report.md`).

---

## Verdict

- **Recommendation**: `REVISE`
- **Confidence**: HIGH
- **Top risk**: `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts` fails 4 tests in CI right now, and `DiagnosticsProcess` can deadlock a diagnostics lane on pre-spawn `kill()`/unresponsive exit or silently drop `ERR_WORKER_OUT_OF_MEMORY` when `'exit'` outruns `stderr`.
- **What a robust implementation would add**:
  1. Register `build-ts-diagnostics-worker` in `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts` (`EXPECTED_ESM_TARGETS`, `OWN_PROJECT_BUILD_TARGETS`, `WORKER_ENTRY_GUARDS`).
  2. Harden `DiagnosticsProcess.terminate()` with pre-spawn kill handling plus bounded `SIGKILL` escalation and resolution fallback.
  3. Drain `child.stderr` (with a short bounded grace timeout) before emitting `'exit'` in `DiagnosticsProcess`, and make `fail()` one-shot.
  4. Read `process.argv[2]` instead of `process.argv.at(-1)` in `ts-diagnostics-worker-entry.ts`.
  5. Ensure `app.getPath('logs')` exists before `mkdtemp`, log child-window refusals via `refuseChildWindow`, and remove `dir` if `writeHeapSnapshot` throws in `ipc-bridge.ts`.
  6. Add unit tests covering the missing failure/boundary paths listed in Finding 6.

---

## Re-review (fix round 1)

- **Finding 1 (Blocking)**: resolved — `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts:160`, `258`, `347-348` (`build-ts-diagnostics-worker` registered in `EXPECTED_ESM_TARGETS`, `OWN_PROJECT_BUILD_TARGETS`, and `WORKER_ENTRY_GUARDS`; all bundle-gate tests pass).
- **Finding 2 (Serious)**: resolved — `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:80-93`, `109-138` (idempotent `terminate()`, pre-spawn `kill()` retry on `'spawn'`, 5 s `SIGKILL` escalation for positive PID, and +2 s final resolution grace releasing `this.exited`).
- **Finding 3 (Serious)**: resolved — `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:18-103` (unexpected `'exit'` waits up to 200 ms for `stderr` `'end'`/`'close'`/`'error'` so late/split V8 heap signatures emit `ERR_WORKER_OUT_OF_MEMORY` first; `fail()` is guarded one-shot).
- **Finding 4 (Moderate)**: resolved — `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.ts:13-16` (reads explicit `process.argv[2]` instead of `process.argv.at(-1)`; spec updated at `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.spec.ts:3-43`).
- **Finding 5 (Moderate)**: resolved — `apps/ptah-electron/src/ipc/ipc-bridge.ts:1006-1034` (logs child-window refusals via `refuseChildWindow`, calls `mkdir(logs, { recursive: true })` before `mkdtemp`, and cleans up `dir` via `rm(..., { recursive: true, force: true })` on `writeHeapSnapshot` failure while preserving the original error).
- **Finding 6 (Moderate)**: resolved — `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.spec.ts:54-243`, `apps/ptah-electron/src/ipc/ipc-bridge.cpu-profile.spec.ts:129-148`, `apps/ptah-electron/src/ipc/ipc-bridge.display-window.spec.ts:235-243`, `apps/ptah-electron/src/ipc/ipc-bridge.git-window.spec.ts:274-282`, `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.spec.ts:157-170`, `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.spec.ts:21-43` (covers all missing failure/boundary branches plus end-to-end real `TsDiagnosticsWorker` pool OOM -> exit -> respawn).
- **Finding 7 (Minor)**: resolved — `libs/backend/workspace-intelligence/src/diagnostics/language-aware-diagnostics-provider.ts:525`, `532-534`, `apps/ptah-electron/src/activation/boot-coordinator.ts:244`, `289`, `apps/ptah-electron/src/activation/wire-runtime.ts:833-847`, `apps/ptah-electron/src/activation/shutdown.ts:584-592`, `617`, `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:83-90` (forwards `dispose()`, captures provider at boot, runs non-fatal 7.5 s budgeted disposal in `will-quit`, and detaches child/`stderr` listeners on finish; verified by `language-aware-diagnostics-provider.spec.ts:243-254`, `wire-runtime.spec.ts:73-81`, and `shutdown.spec.ts:883-892`).

Verification: focused Electron Jest passed 10/10 suites (318/318 tests, including `esm-bundle-gate.spec.ts`), and focused `workspace-intelligence` Jest passed 5/5 suites (158/158 tests). No new Blocking or Serious defects found. **Updated Verdict: APPROVED**.
