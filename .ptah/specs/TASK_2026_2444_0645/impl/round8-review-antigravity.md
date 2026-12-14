Verdict: ship

All four fixes close their respective windows at the cause, and focused Jest, ESLint, and TypeScript checks pass across all six modified files. No Major or Blocking defects were found in the diff; two Minor items (one test-interleaving gap on Fix 2 and one minor flag-clear ordering edge case in `checkRoots`) plus two pre-existing same-class notes from the sweep are documented below, ordered by severity.

---

## Findings Summary (Ordered by Severity)

1. **[Minor — Test Coverage Gap]** `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.spec.ts`: The new Fix 2 test (`hands the queued roots check to the worker that replaced an exited one`) emits `ready` on the replacement worker *before* releasing the exited worker's in-flight `init()` promise, so it does not pin the `child === this.process` guard on `rootsOwnerChanged = false`, the `child !== current` requeue in `finally`, or the `rootsRecheckQueued` branch in `ready`.
2. **[Minor — Same-Class Ordering]** `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts:426`: `this.rootsOwnerChanged = false` is cleared before `this.sendRoots(child, payload)` confirms `this.post(...)` succeeded.
3. **[Minor — Pre-Existing, Outside Diff]** `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:410-416`: In-memory `this.discoveryKey` is advanced before `scanFile` completes and is not reverted if `stop()` interrupts the pass mid-file, which skips the file if the same service instance is restarted in-process (`this.discoveryLoaded` remains `true`).
4. **[Low — Pre-Existing, Outside Diff]** `libs/backend/cli-engine/src/lib/bootstrap/with-engine.ts:379-382`: The early `SdkInitFailedError` exit path before the `try/finally` does not call `closeAccountDatabase(ctx.container)`, unlike the `finally` block.

---

## Fix 1: Revoke Codex Roots While Worker Is Starting

**Files:** `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts` (`invalidateRoots`), verified against `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-runtime.ts` (`handle`, `init`, `setRoots`)

**Judgment:** Closes the window at the cause.

**Evidence:**
- In `UsageImportWorkerClient.invalidateRoots()` (lines 200-209), guarding on `if (this.disposed || !child) return;` instead of `if (this.health !== 'running' || !child) return;` ensures `revokeCodexRoots(child)` runs for a worker in `'starting'`, while `if (this.health !== 'running') return;` defers the replacement `checkRoots` lookup to the `ready` handler.
- A `roots` message reaching `UsageImportWorkerRuntime` in the `'composing'` state is **neither lost nor applied out of order**:
  - `UsageImportWorkerClient.spawn()` assigns `this.process = child` (line 293) and posts `init` (line 311) synchronously with no `await` in between, so `invalidateRoots()` cannot post `roots` ahead of `init`.
  - Over the FIFO IPC channel, `init` always arrives first. `UsageImportWorkerRuntime.init()` synchronously transitions `this.state = 'composing'` and calls `this.setRoots(payload)` (lines 210-211, raising `epoch` to `1`) *before* `await this.options.compose(...)`. It never calls `setRoots` again after `compose` resolves.
  - `UsageImportWorkerRuntime.handle()` routes `'roots'` directly to `this.setRoots(message)` in every state (lines 183-185), atomically replacing `this.roots` with empty `codexRoots`, `coverage.codex: 'partial'`, and `epoch + 1` (`2`).
  - Because `this.rootsHolder.current()` reads `this.roots` dynamically, either `service.start()` lists the revoked empty roots after `compose` finishes, or (if the first pass already started before `ready` arrived at the host) `validateRoot` sees `staleEpoch` (`1 !== 2`) and discards the in-flight chunk before commit.
- If `invalidateRoots()` fires earlier—while `spawn()` is still awaiting `init()`—`this.process` is still `null`, and `spawn()` strips `codexRoots` via `if (this.rootsOwnerChanged)` (lines 277-283) before posting `init`.

---

## Fix 2: Preserve `rootsOwnerChanged` and Hand Off Queued Rechecks Across Worker Exit

**Files:** `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts` (`handleMessage` `case 'ready'`, `checkRoots`)

**Judgment:** Closes the crash/respawn window at the cause, with one Minor ordering edge case noted below.

**Evidence:**
- **No unbounded recursion in `finally`:** `checkRoots` is async (`await init()`), so follow-up calls yield to the event loop rather than recursing synchronously. `finally` sets `this.rootsRecheckQueued = true` only when `!this.disposed && child !== current` (line 448), and then invokes `void this.checkRoots(current)` (line 451). When that follow-up finishes on the same live worker, `child === current`, so it does not re-queue. Repeated worker crashes are bounded by `USAGE_IMPORT_MAX_FAILURES` (5 failures per hour transitions to `'failed'` with `this.process = null`).
- **No lost flag or harmful stuck-forever flag:**
  - If the exited worker's lookup settles while no replacement is `'running'` (`current === null` or `this.health === 'starting'`), `rootsRecheckQueued` stays `true` and is consumed by the next worker's `ready` handler (lines 336-340).
  - If the client transitions permanently to `'failed'` or `'disposed'`, a remaining `true` flag is inert because no further worker can become `'ready'`.
  - Note: If a periodic 10-minute `checkRoots` (with `rootsOwnerChanged === false`) was in flight when a worker exited, `finally` still sets `rootsRecheckQueued = true`, causing one extra `init()` call when the replacement reports `ready` even though `spawn()` already resolved fresh roots. This is redundant but harmless.
- **`ready` cannot consume a queued check from a different ownership generation with stale data:** `rootsRecheckQueued` carries no cached payload or generation—it is only a boolean trigger. When `ready` clears `this.rootsRecheckQueued = false` and calls `checkRoots(child)`, `checkRoots` snapshots the *current* `this.rootsGeneration` and performs a fresh `init()` lookup. If another `invalidateRoots()` arrives while that lookup is in flight, `this.rootsGeneration` increments and queues a recheck, so the superseded lookup exits at `if (generation !== this.rootsGeneration) return;` and `finally` launches a lookup for the newer generation.
- **Minor ordering edge case (line 426):** `if (ownerChanged && child === this.process && !this.disposed) this.rootsOwnerChanged = false;` runs immediately *before* `this.sendRoots(child, payload)`. If `this.post(child, toRootsMessage(roots))` throws and returns `false` while `child === this.process` is still true (e.g., broken IPC pipe before the `'exit'` event is delivered, or a transient send failure), `this.sentRoots` is not updated and the message never landed, yet `rootsOwnerChanged` is already `false` and `finally` sees `child === current` so no recheck is queued. In Node/Electron a broken `utilityProcess` channel is followed by `'exit'` -> `spawn()`, which calls `init()` afresh and recovers the roots; only a non-fatal `postMessage` failure without subsequent exit would leave the worker on empty Codex roots until the 10-minute interval. Returning a boolean from `sendRoots` (true when posted or when `key === this.sentRootsKey`) and clearing `rootsOwnerChanged` only on `true` would eliminate even that edge case.

---

## Fix 3: Check Epoch Before `homePath` Exemption in `validateRoot`

**Files:** `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts` (`validateRoot`)

**Judgment:** Closes the window at the cause.

**Evidence:**
- **Claude scan roots and descriptors without `canonicalRoot` are unaffected:** `listRoots(CLAUDE_INDEX)` and import-collector `listRoots` return `{ root }` objects with `canonicalRoot: undefined` (lines 516, 521). `validateRoot` still returns `true` immediately at `if (!entry?.canonicalRoot) return true;` (line 552) before inspecting `entry.dropped`, `staleEpoch`, or `entry.homePath`.
- **Legacy Codex descriptors:** `listCodexRoots()` stamps every legacy string root with `canonicalRoot` (from `realpath` or `normalize`) and the pre-listing `epoch` (line 602), with `homePath: undefined`. Previously, `if (!entry?.canonicalRoot || !entry.homePath) return true;` bypassed both `entry.dropped` and `staleEpoch(entry)`. Now `validateRoot` checks `entry.dropped` and `this.staleEpoch(entry)` first, and returns `true` on `if (!entry.homePath) return true;` only when the epoch is still current.
- **No remaining commit race:** Between `this.staleEpoch(entry)` returning `false` and `this.cursors.commit(...)` starting in `scanFile` (lines 838-839), there is no I/O—only microtask settlement of `async validateRoot`, whereas incoming IPC `roots` messages are dispatched as macrotasks on the event loop. Thus an epoch bump cannot interleave between `validateRoot` and the synchronous SQLite commit.

---

## Fix 4: Always Run `closeAccountDatabase` in `withEngine` Teardown

**Files:** `libs/backend/cli-engine/src/lib/bootstrap/with-engine.ts` (`withEngine` `finally` block)

**Judgment:** Closes the window at the cause.

**Evidence:**
- **Does not close a connection `disposeThoth` still needs:** `closeAccountDatabase(ctx.container)` runs at line 500, strictly *after* `await disposeThoth(ctx.thothRefs, logger)` (line 483) has finished awaiting every Thoth teardown step (including `workspaceIndex`, `pushDisposables`, `chatBridge`, `gateway`, `cronScheduler`, `skillTrigger`, `memoryTrigger`, `memoryCurator`, `embedderClient`, and `refs.sqliteConnection?.close()`).
- **Does not double-close:** `SqliteConnectionService.close()` (`libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:573-604`) sets `this.database = null` so `get isOpen()` (`Boolean(this.database?.open)`) returns `false`, and `close()` itself is idempotent (`if (!this.database) return;`). `closeAccountDatabase` (`libs/backend/cli-engine/src/lib/cli-account-database.ts:19-36`) checks `if (connection.isOpen) connection.close();`, making the post-`disposeThoth` call a no-op whenever `disposeThoth` already closed the connection, while closing any connection reopened by a Codex lane after `activateThoth` recorded `sqliteConnection: null`.

---

## Same-Class Defect Sweep

Scanned `libs/backend/usage-analytics/src/lib/` and `libs/backend/cli-engine/src/lib/bootstrap/` for flags/cursors cleared before guarded work is known to have landed, or liveness checks made against stale handles.

- **In diff (Minor):** `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts:426` — `rootsOwnerChanged` cleared before `sendRoots` confirms `post` succeeded (detailed under Fix 2).
- **Pre-existing, outside diff (Minor):** `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:410-416` — `this.discoveryKey` is updated in memory to `{ source: index, root, file }` before `await this.scanFile(...)`. If `stop()` is called mid-file, line 416 returns early without persisting `discoveryKey`, but `this.discoveryLoaded` stays `true` and the in-memory `this.discoveryKey` is not restored to its previous value. This does not affect the forked import worker (which exits after `stop()`), but an in-process `stop()` followed by `start()` on the same instance would skip the interrupted file until the next cycle.
- **Pre-existing, outside diff (Low):** `libs/backend/cli-engine/src/lib/bootstrap/with-engine.ts:379-382` — The `SdkInitFailedError` early-return path before `try/finally` calls `disposeSdkAdapter`, `shutdownHostRuntime`, and `runDispose`, but omits `closeAccountDatabase(ctx.container)`. Only relevant if `sdkAdapter.initialize()` itself opened the account database before failing.
- **Verified clean:**
  - `libs/backend/usage-analytics/src/lib/repository-identity-backfill.service.ts` (uses a monotonic `generation` counter and `if (this.inFlight === pass) this.inFlight = null;`).
  - `libs/backend/usage-analytics/src/lib/codex-warm-retry.ts` (clears `inFlight` in `finally` before `notify()`).
  - `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-runtime.ts` (re-reads `this.currentState()` after `await compose`; `closeComposition()` clears `this.composition` before closing).
  - `libs/backend/cli-engine/src/lib/bootstrap/cli-workspace-index.ts` (re-checks `disposed` after `await connection.openAndMigrate()` and closes the connection if disposed mid-open).
  - `libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.ts`, `shutdown-host-runtime.ts`, `session-store-migration.ts` (no stale-handle or premature-clear issues found).

---

## Test Judgment

1. **`libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.spec.ts` — `revokes the Codex roots of a worker that is still starting` (Fix 1):**
   - **Pins the fix.** Verifies that `invalidateRoots()` on a `'starting'` worker immediately posts the empty/partial Codex revocation `roots` message, defers the replacement `init()` lookup until `ready` (`expect(f.init).toHaveBeenCalledTimes(1)` before `ready`, `2` after), and delivers the replacement roots after `ready`.
2. **`libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.spec.ts` — `hands the queued roots check to the worker that replaced an exited one` (Fix 2):**
   - **Partially pins the fix (Minor gap).** It pins the `finally` handoff to `current` (`void this.checkRoots(current)` instead of `if (child === this.process) void this.checkRoots(child)`). However, because `second.emit({ type: 'ready' })` executes *before* `release()`, `second`'s `ready` handler sees `rootsOwnerChanged === true` and calls `checkRoots(second)` while `rootsCheckInFlight === true`, setting `rootsRecheckQueued = true` before `first`'s lookup resolves. Consequently, even if `if (ownerChanged && child === this.process && !this.disposed)` were reverted to `if (ownerChanged)` and `if (!this.disposed && child !== current) this.rootsRecheckQueued = true;` were removed, this test would still pass. A companion case where `release()` settles *after* `first.exit(1)` and *before* `second` spawns (or before `second` emits `ready`) is needed to pin the `rootsOwnerChanged` preservation, the `child !== current` requeue, and the `ready` handler's `rootsRecheckQueued` branch.
3. **`libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts` — `discards a legacy root chunk when the host replaced the roots before the commit` (Fix 3):**
   - **Pins the fix.** Uses a legacy string root (`'/codex/legacy'`, no `homePath`), increments `codexRootsEpoch` during `codex.collect`, and asserts `codex.collect` ran once while `store.commit` was not called. Fails without Fix 3.
4. **`libs/backend/cli-engine/src/lib/bootstrap/with-engine.spec.ts` — `closes an account database a lane reopened after the Thoth open failed` (Fix 4):**
   - **Pins the fix.** Exercises `thoth: 'oneshot'` with `activateThoth` returning `{ marker: 'thoth-refs', sqliteConnection: null }` while the container holds an open `SQLITE_CONNECTION`, asserting both `disposeThothMock` and `connection.close` are called once and `connection.isOpen` becomes `false`. Fails without Fix 4.

---

## Verification Checks Run

- `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.spec.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts` -> **PASS** (2 suites, 98 tests)
- `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/bootstrap/with-engine.spec.ts` -> **PASS** (1 suite, 57 tests)
- `npx eslint` on all 6 modified files -> **PASS** (0 errors, 0 warnings)
- `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json` -> **PASS**
- `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json` -> **PASS**
