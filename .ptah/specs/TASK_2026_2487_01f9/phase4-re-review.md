# Code Logic Re-review — `TASK_2026_2487_01f9` (PR 4)

## Verdict

- **Verdict:** **REVISE** (`NEEDS_REVISION`)
- **Reviewed diff:** `git diff HEAD~1..HEAD -- libs` (commit `cbe8c9670f`), with `phase4-fix-a-report.md` and `phase4-fix-b-report.md`
- **Previous findings:** 12 of 14 cleanly fixed; 1 disputed claim (`Promise.race` unhandled rejection, S4/FM8) **upheld in favor of Fix B**; 1 partially fixed but regressed by the new `vector-maintenance.ts` worker (S1/FM4).
- **New / remaining verified defects:** **2 Blocking**, **1 Serious**, **2 Moderate**.

---

## Verification of previous findings

| Finding | Status | Notes |
| --- | --- | --- |
| **B1 / FM1** (`checkpoint-pressure` livelock) | **Fixed** | `preflight()` runs before `register()`/`claim()`, updates `checkedAt`/`walBytes` on deferral, uses 32 MiB delta above 512 MiB, and `defer('checkpoint-pressure')` skips `release()` (zero WAL writes under pressure). (`reembed-coordinator.ts:314-318,404-420,722-726`) |
| **B2 / FM2** (`code_symbols_au` FTS5 storm) | **Fixed** | `0098_embedding_index_meta.ts:53-57` narrows `code_symbols_au` to `AFTER UPDATE OF text ... WHEN old.text IS NOT new.text`; `code-vector-backfill.ts:25,44-45` skips matching hashes and tolerates concurrent deletes/replacements. |
| **B3 / FM3** (`db:reloadVec` pending migrations) | **Fixed** *(see R5)* | `sqlite-connection.service.ts:465-481` calls `catchUpAfterReload(MIGRATIONS)`; `migration-runner.ts:451-530` handles archive preflight for version 57 and rechecks `schema_migrations_vec_pending` inside `BEGIN IMMEDIATE`; `reembed-coordinator.ts:374-377,518-521` fails fast with `'unavailable'` when `!schema.available()`. |
| **S1 / FM4** (startup stall & two-host `SQLITE_BUSY`) | **Regressed** *(see R1–R3)* | Removing both 469k-row composite indexes from `0098`, delaying coordinator start by 5 s, and using `max(rowid)` in `preflight()` are all verified improvements. Moving `installLocal`/`countSources`/`localGaps` into `vector-maintenance.ts` introduces R1, R2, and R3. |
| **S2 / FM6–7** (3x memory embed, dirty rerank, `isFileUnchanged` flood) | **Fixed** | Inline valid memory vectors and trigger-covered deletions skip `markDirty` (`memory.store.ts:644-656,748-785`); dirty jobs allow reranking while staying uncached (`memory-search.service.ts:545,693-701,902`); `code-symbol.store.ts:441-450,472-490` skips `missingOnly` when `!handle` and acknowledges dirty keys under the publication fence. |
| **S3 / FM5** (4.8 s search stall while `pending`) | **Fixed** | `LocalQueryResolver`, `HostBridgeEmbedder`, `CodeSymbolStore.vecSearchSymbols`, and `ReembedCoordinator.query` all check `reader.resolve(route)` before invoking `embed()`. |
| **S4 / FM8** (`Promise.race` unhandled rejection — **disputed**) | **Dispute upheld** | Fix B is right: `Promise.race` attaches rejection handlers to all input promises synchronously per ECMA-262 `PerformPromiseRace`, so a late rejection from `initialize()` after `timeout` settles does not emit `unhandledRejection` (verified empirically under Node). Fix B's settled-outcome wrapper and awaited `dispose()` cleanup (`embedder-worker.ts:193-239`) are clean. |
| **S4 / FM9 & FM12** (stuck `downloading`, `'offline'`, warmup lease) | **Fixed** | Terminal `'failed'` progress clears `downloading` while keeping embedder ready on reranker failure (`embedder-worker.ts:203`, `embedder-status.service.ts:197-208`); allowlisted network codes cross the wire and classify `'offline'` (`embedder-worker.ts:282-300`, `reembed-coordinator.ts:296-301`); 40 s heartbeat renews lease during warmup (`reembed-coordinator.ts:491-508`). |
| **S5 / FM10** (singleton dead after `dispose()`) | **Fixed** | `start()` replaces aborted `AbortController`; `dispose()` resets scheduling flags while preserving singleton listeners; `run()` captures per-run `signal`; `query()` no longer passes the background `AbortSignal`. (`reembed-coordinator.ts:77,183,229-231,243-261,286-310`) |
| **S6 / FM11** (`memory:rebuildIndex` leaves orphans) | **Fixed** | `localGaps` and `reconcile()` delete up to 32 orphan `memory_chunks_vec` rowids per pass under the lease with a live `memory_chunks` recheck. (`vector-index-schema.service.ts:261-268`, `reembed-coordinator.ts:681-704`) |
| **M1** (CLI-only runtime) | **Fixed** | `cli-engine/src/lib/bootstrap/thoth-runtime.ts:151-163,198-200` starts `coordinator.start(5000)` on the `runtime` tier (skipping `oneshot`) and disposes it in `disposeThoth()`. |
| **M2** (backup reserve & orphan dirty rows) | **Fixed** | `reembed-coordinator.ts:729-741` drops duplicate backup/WAL reserves; `vector-index-schema.service.ts:114-117` deletes `embedding_index_dirty` on owner retirement. |
| **M3** (mismatched `text_hash` loop) | **Fixed** | `reembed-coordinator.ts:631-657` normalizes mismatched `code_symbols.text_hash` rows under the lease and re-queues the corrected hash. |
| **m1** (diagnostics missing job row) | **Fixed** | `diagnostics.service.ts:113` checks `if (!handle || stage !== 'ready')`. |
| **m2** (extended SQLite busy/locked codes) | **Fixed** | `reembed-coordinator.ts:56-68` checks both `error.code` and `error.message` for `SQLITE_BUSY` / `SQLITE_LOCKED`. |

---

## Verified defects requiring revision

### Blocking

1. **R1 — Packaged Electron ASAR breakage in `vector-maintenance.ts` permanently bricks local index installation**
   - **Location:** `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts:26,56-62`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:174-180,295-301,514-516`, `apps/ptah-electron/electron-builder.yml:14,65`, `apps/ptah-electron/esbuild.config.cjs:66`
   - **Scenario:** Packaged Electron runs `main.mjs` from `resources/app.asar/main.mjs` (`asar: true`, `asarUnpack: ['node_modules/better-sqlite3/**']`). `vector-maintenance.ts:61` passes `driver: require.resolve('better-sqlite3')` without `toUnpackedAsarPath(...)` into `new Worker(source, { eval: true })`. In Electron, `createRequire(import.meta.url).resolve('better-sqlite3')` resolves to `.../resources/app.asar/node_modules/better-sqlite3/lib/index.js`, and Node `worker_threads` does not receive Electron's ASAR `fs` patch—so `require(data.driver)` fails with `MODULE_NOT_FOUND` / `ENOTDIR` (and `better-sqlite3/lib/binding.js:44` resolves `../prebuilds/<target>.node` relative to `__dirname`, also requiring the unpacked path). `ReembedCoordinator.run()` classifies the rejection as neither `busy` nor `offline` and calls `this.fail('failed', error)`, permanently blocking 768-d local index installation in packaged Electron. In addition, `esbuild --format=esm` compiles `require.resolve('better-sqlite3')` to `__require.resolve("better-sqlite3")`, which throws `TypeError: __require.resolve is not a function` in any ESM bundle lacking a `createRequire` banner.

2. **R2 — Second-connection `BEGIN IMMEDIATE` DDL (`DROP TABLE code_symbols_vec`) still freezes the main thread up to 5 s, causes user `SQLITE_BUSY`, and starves on its 100 ms timeout**
   - **Location:** `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts:27,31-41`, `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:130-136,361-367`, `libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:112`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:258,395-403`
   - **Scenario:** SQLite WAL mode permits only one writer across all connections. While the worker holds `BEGIN IMMEDIATE` to drop the ~1.25 GB `code_symbols_vec` (~320k pages across shadow tables), any synchronous main-thread write on `SqliteConnectionService.db` (`busy_timeout = 5000`)—chat/session persistence, memory writes, `code_symbols` updates, `markDirty`, cron, gateway, or `ReembedCoordinator.dispose()` calling `this.release()`—blocks the Electron main thread synchronously for up to 5,000 ms and fails with `SQLITE_BUSY` if the drop exceeds 5 s. Conversely, the worker's `timeout: 100` aborts on any >100 ms main-thread write or WAL checkpoint, causing `defer('busy')` backoff and lease churn.

### Serious

3. **R3 — Unowned, ref'd `Worker` lifetime at shutdown, workspace dispose, and `db:reset`**
   - **Location:** `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts:48-74`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:243-261,465,515,527,681,705`, `libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.ts:198-232`
   - **Scenario:** `runMaintenance()` accepts no `AbortSignal`, does not `unref()`, and never calls `worker.terminate()`. When `ReembedCoordinator.dispose()` runs (CLI `disposeThoth()`, Electron `will-quit`, workspace close/reopen, or `db:reset`), `dispose()` returns synchronously while an in-flight `countSources`, `localGaps`, or `installLocal` worker stays alive and keeps the process open. `sqliteConnection.close()` runs while the worker still holds an open `better-sqlite3` handle (blocking Windows file unlink/rename on `db:reset`), and an `installLocal` worker that already passed `guard` can still commit DDL after `dispose()` or overlap with a restarted coordinator.

### Moderate

4. **R4 — End-of-transaction lease expiry in `installLocal` permanently fails indexing**
   - **Location:** `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts:36,44,64-65`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:292-302`
   - **Scenario:** If `now >= data.expires` triggers after `DROP TABLE` (e.g., slow disk or laptop sleep/resume), the worker rolls back atomically but rejects with `Error('Vector lease expired')`. `ReembedCoordinator.run()` does not treat that message as `busy`, permanently entering `stage: 'failed'` instead of deferring and re-claiming a lease like start-of-transaction `guard` failure does.

5. **R5 — Failed `catchUpAfterReload` wipes `vecDiagnostic.attemptedPath` and masks failure cause**
   - **Location:** `libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:465-481`, `libs/backend/rpc-handlers/src/lib/handlers/persistence-rpc.handlers.ts:240-250`
   - **Scenario:** If `loadVecExtension()` succeeds and `catchUpAfterReload(MIGRATIONS)` subsequently throws (e.g., transient `SQLITE_BUSY` or DDL conflict), `this.vecDiagnostic` is overwritten without `attemptedPath` or `fsExists`, breaking `db:openBindingFolder` and reporting a generic `'load-failed'` message instead of preserving the binary path and failure classification.

---

## Verification run

- `ptah_get_diagnostics` on the 6 key modified files: **0 errors, 0 warnings**.
- Focused Jest (`--runInBand --coverage=false --runTestsByPath`, disposable `HOME`):
  - `persistence-sqlite` (`vector-index-schema.service.spec.ts`, `sqlite-connection.realbinary.spec.ts`): **2 suites, 14 tests passed**.
  - `memory-curator` (`reembed-coordinator`, `embedder-worker`, `embedder-status.service`, `code-symbol.store`, `code-vector-backfill`, `diagnostics.service`): **6 suites, 128 tests passed**.
- In-memory `esbuild.buildSync` (`format: 'esm'`, `external: ['better-sqlite3']`, `write: false`) on `vector-maintenance.ts`: confirmed `__require.resolve("better-sqlite3")` emission without `toUnpackedAsarPath`.
- Empirical Node probe: confirmed `Promise.race` with a faster-rejecting timeout and later-rejecting initializer emits zero `unhandledRejection` events.
