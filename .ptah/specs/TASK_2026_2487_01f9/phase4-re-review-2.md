# Code Logic Re-review (Round 3) — `TASK_2026_2487_01f9` (PR 4)

## Verdict

- **Verdict:** **APPROVED**
- **Reviewed diff:** `git diff HEAD~1..HEAD -- libs` (commit `4515124701`), with `phase4-fix-c-report.md` and `phase4-re-review.md`
- **Previous findings (R1–R5):** All **5 closed**.
- **New verified defects:** **0 blocking**, **2 non-blocking**.

---

## Verification of R1–R5

| Finding | Status | Verification |
| --- | --- | --- |
| **R1** (ASAR / ESM breakage in `vector-maintenance.ts`) | **Closed** | `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts` is deleted. No `Worker(..., { eval: true })` and no `require.resolve('better-sqlite3')` remain. |
| **R2** (Second-connection `BEGIN IMMEDIATE` `DROP TABLE` stalling main thread / `SQLITE_BUSY`) | **Closed** | Installation and retirement run on the host connection inside short `BEGIN IMMEDIATE` transactions (`busy_timeout = 20`, restored in `finally`, `vector-index-schema.service.ts:355-372`). New namespaces get per-namespace tables (`<base>_<id>[_g<gen>]`, `vector-index-schema.service.ts:72-73`) without dropping the legacy table; retirement drains at most 128 rowids per tick with a 10 ms soft break (`vector-index-schema.service.ts:267-288`) and drops on a separate tick once empty. Count and coverage scans are paged in 256-row keyset transactions (`vector-coverage.ts:7,27-97`). |
| **R3** (Unowned, ref'd `Worker` lifetime at shutdown / `db:reset`) | **Closed** | `vector-maintenance.ts` is removed. All maintenance runs synchronously in bounded ticks on the host `SqliteConnectionService.db` under `ReembedCoordinator`'s existing `AbortController` / `dispose()`. |
| **R4** (End-of-transaction lease expiry permanently fails indexing) | **Closed** | `install()` retains `fence.expires` at start of `BEGIN IMMEDIATE` and throws `ExpiredLease` before commit if `Date.now() >= fence.expires` (`vector-index-schema.service.ts:381-397,460`). `maintenance()` rolls back, `ensure()` catches `ExpiredLease` and returns `null` (`vector-index-schema.service.ts:346-351`), and `ReembedCoordinator.processIndex()` defers with `'busy'` instead of failing (`reembed-coordinator.ts:505`). |
| **R5** (Failed `catchUpAfterReload` wipes `vecDiagnostic.attemptedPath` and masks failure cause) | **Closed** | `sqlite-connection.service.ts:474-490` spreads `...this.vecDiagnostic` (preserving `attemptedPath` and `fsExists`), extracts `cause.code` (falling back to `'MIGRATION_FAILED'`), and preserves `stringifyError(error)` in `error.message`. |

---

## Audit of Per-Namespace Tables & Batched Retirement

### 1. Crash at any step
- **Mid-`install()`:** `BEGIN IMMEDIATE` wraps `retireOwner()`, `CREATE VIRTUAL TABLE`, `DROP TRIGGER IF EXISTS memory_chunks_vec_ad`, `CREATE TRIGGER`, `UPDATE embedding_index_meta`, and the end-of-transaction lease expiry check (`vector-index-schema.service.ts:363-369,438-461`). A crash before `COMMIT` rolls back atomically with old table and trigger intact; after `COMMIT`, the new table/trigger are active and legacy table names or `embedding_retired_tables` durably record pending retirement.
- **Mid-`drain()` / `discardKeys()`:** Each batch of <= 128 virtual row deletions or <= 256 key deletions commits independently. Crash before `COMMIT` leaves the batch intact; restart re-queries `${table}_rowids ORDER BY rowid LIMIT 128` (`vector-index-schema.service.ts:272-276`), drops the table on the next tick once empty, and deletes the `embedding_retired_tables` row only after table and keys are drained.
- **Mid-`scanCoverage()`:** Generators (`index.count`, `index.coverage`) hold no open statement or read snapshot across ticks (`db.transaction(() => scan.next())()`, `reembed-coordinator.ts:514,677`); a crash or lost lease discards the generator and resumes from the committed job cursor / `embedding_index_dirty`.

### 2. Two hosts on one database
- **Concurrent `install()`:** Serialized by `BEGIN IMMEDIATE`, fenced by `embedding_index_jobs` lease + active-lease check across both `route.namespaceId` and `owner.namespaceId`, plus `UNIQUE INDEX embedding_local_owner` (`vector-index-schema.service.ts:382-430`).
- **Concurrent `retireBatch()`:** Both `reembed-coordinator.ts:437` and `509` run inside `maintenance()` (`BEGIN IMMEDIATE`, `busy_timeout = 20`). `drain()` re-checks `exists(table)` and reads live rowids inside the lock; lock contention throws `SQLITE_BUSY`, which `ReembedCoordinator.run()` catches via `busy(error)` and backs off via `defer('busy')`.
- **Concurrent reactivation while retiring:** `retireBatch()` re-reads `row.schemaState` inside `BEGIN IMMEDIATE` (`vector-index-schema.service.ts:243-251`). It drains only `old.table` (`<base>_<id>` vs the reactivated `<base>_<id>_g2`) and skips `discardKeys(row)` when `row.schemaState !== 'pending'`, so active `code_vector_keys` and `embedding_index_dirty` are never deleted underneath a reactivated namespace.
- **Concurrent readers (`SearchWorkerRuntime`, `MemorySearchService`, `CodeSymbolStore`, `buildMemoryGraph`):** Read only from `VectorIndexReader.withResolved` active tables; WAL MVCC isolates readers from retirement batches and empty-table drops.

### 3. Readers, triggers, and cleanup paths naming old tables
- Repo-wide grep across `apps/` and `libs/` confirmed all active production readers and writers (`MemorySearchService`, `CodeSymbolStore`, `scoped-vector-search.ts`, `memory-graph.ts`, `SearchWorkerRuntime`, `MemoryStore`, `memory-vector-backfill.ts`, `code-vector-keys.ts`, `vector-coverage.ts`, `ReembedCoordinator`, `MemoryDiagnosticsService`) query resolved `handle.table` / `${handle.table}_rowids`.
- `MemoryLifecycleStore.canDelete()` (`memory-lifecycle.store.ts:60-61`) checks `name = 'memory_chunks_vec_ad' OR name GLOB 'memory_chunks_vec_[0-9]*_ad'`, matching legacy, gen-1 (`memory_chunks_vec_1_ad`), and repaired (`memory_chunks_vec_1_g2_ad`) triggers when `vec0` is unavailable, protecting both `MemoryLifecycleStore` and `MemoryBotRetentionParticipant`.
- Remaining literal `memory_chunks_vec` / `code_symbols_vec` references in production code are limited to historical migrations (`0002`, `0007`, `0013`, `0019`), slow-query telemetry labels (`memory_chunks_vec.knn`, `code_symbols_vec.knn`), diagnostics wire field names (`MemoryDbHealth`), and `VectorIndexSchemaService`'s legacy retirement and trigger-drop logic.

### 4. Delete of a memory or symbol while retirement runs
- **Memory delete:** Before `memory_chunks_vec_<id>` is installed, `memory_chunks_vec_ad` deletes from `memory_chunks_vec` and `MemoryStore.markDeletion()` marks dirty. Once `install()` commits `memory_chunks_vec_<id>`, it atomically drops `memory_chunks_vec_ad` and creates `memory_chunks_vec_<id>_ad` (`vector-index-schema.service.ts:445-449`), so subsequent deletes cascade strictly to the active table while `drain('memory_chunks_vec')` drains stale legacy rows independently.
- **Code symbol delete:** `CodeSymbolStore.changed()` (`deleteByFile`, `purgeMissing`, `purgeWorkspace`, `purgeJunk`, `scanAndPurgeStaleRoots`) calls `releaseUnreferenced()` only on the resolved active namespace handle (or marks dirty when pending), never touching the retiring `code_symbols_vec`.

### 5. Downgrade to the previous app version
- Checked against pre-PR4 `83184d63ed`: every host entrypoint opens `ptah.sqlite` through `SqliteConnectionService.openAndMigrate()`. `SqliteMigrationRunner.applyAll()` enforces the forward-only guard (`dbMaxVersion > bundledMaxVersion`, i.e., `98 > 97`), throws `Refusing to downgrade`, and `SqliteConnectionService` closes the connection and classifies `migration_failed` without mutating the DB. The pre-migration backup taken before `0098` retains schema 97 with intact 384-d `memory_chunks_vec` and `code_symbols_vec`.

### 6. Unbounded work per tick
- Verified via `EXPLAIN QUERY PLAN` and empirical Node + `better-sqlite3` + `sqlite-vec` probes:
  - `drain(table)`: `LIMIT 128` on `${table}_rowids` PK index + 10 ms soft cap; works identically on `0013_code_symbols`'s explicit `rowid INTEGER PRIMARY KEY` `code_symbols_vec`. Draining 10,240 rows (10 chunks, 16.1 MB) wrote <= 260 KB WAL per batch and `DROP TABLE` once empty wrote 45 KB WAL; non-existent `DROP TRIGGER IF EXISTS` did not bump `schema_version`.
  - `discardKeys(owner)`: `LIMIT 256` with indexed PK seek on `embedding_index_dirty` and covering index seek on `code_vector_keys(namespace_id, text_hash)`.
  - `scanCoverage()` / `nextHashes()`: 256-row keyset pages, 1 covering-index seek per distinct hash on `idx_code_symbols_text_hash` (no duplicate run scan), <= 32 repair keys per publication, returning to the governor and 5 s WAL/disk preflight between ticks.

---

## Verified Non-Blocking Defects

1. **Non-blocking — UI remains stuck on `'downloading'` ("Waiting for the model download.") during batched retirement and source-count scans**
   - **Location:** `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:472-527`, `libs/frontend/chat/src/lib/settings/memory-index-progress.component.ts:13-16`
   - **Scenario:** `processIndex()` emits `'downloading'` before `this.embedder.warmup()` (line 474), then sets `this.warmed = true` and returns `0` (line 495). On subsequent ticks it runs `schema.ensure()` (line 499), the entire multi-thousand-tick retirement of legacy `memory_chunks_vec` and 469k-row `code_symbols_vec` (`reembed-coordinator.ts:509`, ~3,664+ ticks / ~15–50 s), and the paged `scanCoverage` count scan (`reembed-coordinator.ts:512-516`) without emitting `'preparing'`. `this.current.stage` stays `'downloading'` until line 527 (`this.emit('embedding')`), so the Settings UI displays *"Waiting for the model download."* throughout local SQLite retirement even when the model is already cached.
   - **Why non-blocking:** Cosmetic stage label only; indexing and retirement progress normally and transition cleanly to `'embedding'` and `'ready'`.

2. **Non-blocking — Low-disk preflight blocks reclaiming retired tables when both active indexes are already `ready`**
   - **Location:** `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:366-389,405-414,436-440,732-735`
   - **Scenario:** If both `memory` and `code` are `ready` while a retired table still exists (e.g. after a namespace switch/repair or direct `schema.ensure()`), `!schema.hasRetiredTables()` (line 369) skips the idle fast-path and runs `preflight()` (line 405), which requires `576 MiB + rows * (dim * 4 + 128)` free bytes (line 733). If free disk is below that reserve, `this.fail('low-disk')` flips the coordinator to `stage: 'failed'` (`reasonCode: 'low-disk'`) and prevents `retireBatch()` (line 437) from freeing the retired table's pages.
   - **Why non-blocking:** Only triggers when disk falls below the ~576+ MiB reserve while retired tables remain after both indexes are already `ready`; active indexes remain intact and usable.

---

## Verification Evidence

- **`ptah_get_diagnostics`** on the 7 key modified production files (`vector-index-schema.service.ts`, `sqlite-connection.service.ts`, `reembed-coordinator.ts`, `vector-coverage.ts`, `code-vector-backfill.ts`, `diagnostics.service.ts`, `memory-lifecycle.store.ts`): **0 errors, 0 warnings**.
- **Focused Jest** (`--runInBand --coverage=false --runTestsByPath`, disposable `HOME`, zero writes to `~/.ptah`):
  - `persistence-sqlite`: **3 suites, 22 tests passed** (`vector-index-schema.service`, `vector-index-registry`, `sqlite-connection.realbinary`).
  - `memory-curator`: **14 suites, 373 tests passed** (`reembed-coordinator`, `memory-vector-backfill`, `code-vector-backfill`, `diagnostics.service`, `memory-graph`, `retention/memory-bot-retention.participant`, `retention/memory-lifecycle.store`, `retention/memory-retention.integration`, `code-symbol.store`, `memory.store`, `memory-search.service`, `quarantine.round-trip`, `search-worker-runtime`, `scoped-vector-search`).
  - `cli-engine`: **2 suites, 33 tests passed** (`memory-ownership-parity`, `bootstrap/thoth-runtime`).
- **Empirical SQLite / `sqlite-vec` probes** (disposable temp WAL DB): verified `EXPLAIN QUERY PLAN` (all indexed seeks), `0013_code_symbols` explicit-rowid `code_symbols_vec` chunk release to 0, <= 260 KB WAL per 128-row drain batch, 45 KB WAL for empty `DROP TABLE`, and unchanged `schema_version` on no-op `DROP TRIGGER IF EXISTS`.
- No source files were edited and no git write commands were executed.
