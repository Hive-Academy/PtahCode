# Code Logic Review — `TASK_2026_2487_01f9` (PR 4: Local Models, Shared Code Vectors, and Re-embed Migration)

## Summary

| Metric              | Value                                                 |
| ------------------- | ----------------------------------------------------- |
| Scope               | `git diff 83184d63ed..HEAD -- libs` (commits `e4105500cb`, `9ce6525ddd`) |
| Overall score       | 4/10                                                  |
| Verdict             | **REVISE** (`NEEDS_REVISION`)                         |
| Blocking issues     | 3                                                     |
| Serious issues      | 6                                                     |
| Moderate issues     | 3                                                     |
| Minor issues        | 2                                                     |
| Failure modes found | 12                                                    |

**Score calibration:** Placed in the **3–4 ("needs another pass")** band rather than 1–2 because the foundational architecture—generation-fenced namespace registry (`VectorIndexReader`/`VectorIndexRegistry`), `withResolved` snapshot pinning, pre-filtered `vec0` KNN with partition/quarantine enforcement, D10 shared `code_vector_keys` deduplication, and `SearchWorkerHostCalls` binding anti-spoofing—is sound. It cannot sit in 5–6 because three verified blocking defects will permanently wedge or severely degrade the target production database (~1.78 GB DB, ~1.8 GB WAL, 469k `code_symbols` rows, 62k distinct hashes) and break `db:reloadVec` recovery.

---

## Five logic questions

### 1. How does this fail silently?

- **Permanent `checkpoint-pressure` livelock that looks like normal "waiting" (`reembed-coordinator.ts:361,383-392,605-609`, `287-292`):** On any DB with a >512 MiB WAL (such as the real 1.8 GB WAL), `claim()` appends WAL frames before `preflight()` runs, `preflight()` sees `wal > this.walBytes > 512 MiB` and returns `'checkpoint-pressure'` without updating `this.checkedAt`, and `defer()` calls `release()` which appends more WAL frames. The coordinator emits `waiting (checkpoint-pressure)` forever without failing or progressing while continuously appending to the WAL.
- **`db:reloadVec` recovery silently spins forever in `waiting (busy)` (`sqlite-connection.service.ts:453-467`, `vector-index-schema.service.ts:163-168,230`, `reembed-coordinator.ts:444-447`):** `reloadVecExtension()` never drains `schema_migrations_vec_pending`, so `VectorIndexSchemaService.ensure()` returns `null` (which the coordinator treats identically to lease contention) and retries every 10 s forever.
- **Reranker warmup failure leaves `EmbedderStatusService` permanently stuck in `downloading: true` (`embedder-worker.ts:235-242`, `embedder-status.service.ts:208-242`):** `warmup()` swallows reranker errors after emitting `{ target: 'reranker', status: 'initiate' }`. When triggered by `ReembedCoordinator`, no terminal event is emitted, leaving the UI showing `"Reranker download 0%"` permanently even after `reembed.stage === 'ready'`.
- **Manual `memory:rebuildIndex` returns `{ rebuiltFts: true, rebuiltVec: true }` while leaving orphaned `memory_chunks_vec` rows intact (`memory.store.ts:1558-1577`, `reembed-coordinator.ts:407-419,555-568`):** Diagnostics continues reporting `mismatches: ['memory_chunks/memory_chunks_vec']` after a "successful" rebuild.
- **CLI-only hosts silently lose vector search (`libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.ts:111-177`):** `cli-engine` registers `EMBEDDER_WORKER_PROCESS_FACTORY` to enable vector search, but never starts `ReembedCoordinator`; `VectorIndexReader.resolve()` suppresses all vector reads until a coordinator runs `ensure()`.

### 2. What user action produces unexpected behaviour?

- **Closing a workspace and opening another in the same Electron process (`boot-thoth-runtime.ts:273-290`, `reembed-coordinator.ts:81,176-183,209-243`):** Disposing the first workspace calls `coordinator.dispose()`, permanently aborting `this.controller` on the singleton `ReembedCoordinator`. Subsequent workspace opens cannot restart it, `memory:rebuildIndex` rejects with `'Memory rebuild unavailable'`, and main-process `CodeSymbolStore.vecSearchSymbols()` permanently fails because `coordinator.query()` passes the aborted `this.controller.signal`.
- **Searching memory or code while models download or code hashes normalize (`memory-search.service.ts:266-275`, `search-worker-runtime.ts:206-214`, `search-worker-host-embedder.ts:111-120`):** Every search stalls for up to 4.8 s awaiting query embedding against a `'pending'` route before `withResolved` returns `null` and discards the vector.
- **Routine memory writes or edits in normal steady state (`memory.store.ts:753-774`, `reembed-coordinator.ts:514-538`):** Every memory insert marks the chunk dirty even after writing its vector, flipping `stage` to `'dirty'` for up to 30 s (disabling reranking and search caching), then causing the coordinator to re-embed the same chunk twice more (3x total inference) and flash the Settings progress panel through `preparing -> embedding -> ready`.
- **Upgrading while offline (`reembed-coordinator.ts:294-313`, `embedder-status.service.ts:208-242`):** The UI never displays the `'offline'` message (`"Check the network connection."`); instead it displays `"Indexing failed. Try again to resume indexing."` simultaneously alongside an active `"Embedding model download 0%"` progress bar.

### 3. What input data produces a wrong answer?

- **Un-normalized / mismatched `code_symbols.text_hash` (`code-vector-keys.ts:63`, `reembed-coordinator.ts:539-551,568-590`):** If any `code_symbols` row has `text_hash !== textHash(text)` (e.g. from a legacy writer or corrupt row), `gaps` enqueues it as dirty, `infer()` computes its embedding, and `publish()` returns `false`—causing an infinite 10 s ONNX inference loop that never fails and never reaches `ready`.
- **Orphaned `memory_chunks_vec` rowids (`diagnostics.service.ts:184-196`, `reembed-coordinator.ts:558-567`):** Live search filters through `eligibleChunkRowidsSql` so orphans do not leak into search hits, but `MemoryDiagnosticsService` reports `coherent: false` permanently because neither `gaps` nor manual rebuild removes orphans.
- **Installed `handle` with no `embedding_index_jobs` row (`diagnostics.service.ts:112-113`):** `if (!handle || (stage && stage !== 'ready'))` fails to classify an unstarted namespace as `rebuilding` when `stage` is `undefined`, reporting false corruption instead of `rebuilding`.

### 4. What happens when a dependency fails?

- **Embedder worker download stalls, hits 10 min cap, or is disposed mid-load (`embedder-worker.ts:145-215`):** `Promise.race([initialize(), timeout])` leaves `initialize()` unhandled when `timeout` rejects first. Any subsequent rejection of `mod.pipeline(...)` or the `if (!active) throw new Error('Model load expired')` at line 191 becomes an **unhandledRejection**, crashing the embedder utility process and tripping the 30 s crash-loop backoff.
- **Cold download takes > 120 s (`reembed-coordinator.ts:44,435-442`):** `LEASE_MS` (120 s) is shorter than `LOAD_LIMIT_MS` (600 s) and is never renewed during `await this.embedder.warmup?.()`, letting a second host steal the lease mid-download.
- **Second host opens the DB while Host A runs migration `0098` (`0098_embedding_index_meta.ts:52-53`, `migration-runner.ts:340-371`):** Building two composite indexes over 469k rows under `BEGIN IMMEDIATE` can exceed Host B's `busy_timeout = 5000`, causing Host B's `openAndMigrate()` to fail and enter `PERSISTENCE OFFLINE` for its entire lifetime.
- **SQLite write contention during boot file scan (`code-symbol.store.ts:440-450,693-719`):** While `code` is `pending` or `vec` is offline, `isFileUnchanged()` executes write transactions (`markDirty`) for every symbol of every unchanged file; any `SQLITE_BUSY` is caught and converted to `return false`, triggering unnecessary full tree-sitter re-parses.

### 5. What is missing that the requirements never mentioned?

- **Narrowing `code_symbols_au` trigger (`0013_code_symbols.ts:42-45`):** The plan required keyset hash normalization over 469k rows without full materialization, but did not notice that `code_symbols_au` is `AFTER UPDATE ON code_symbols` (not `AFTER UPDATE OF text`), turning `UPDATE code_symbols SET text_hash = ?` into a full 469k-row FTS5 delete+reinsert storm.
- **Pre-migration backup double-counting in `preflight()` (`reembed-coordinator.ts:624-629`):** `openAndMigrate()` already took and wrote the 1.78 GB pre-migration backup before `ReembedCoordinator` starts; `preflight()` reserves another `backup` (1.78 GB) + `max(wal, 256 MiB)` (1.8 GB) + 320 MiB + destination (~200 MiB) = ~4.1 GB free *after* the backup is already on disk, falsely failing upgrades with `low-disk` on laptops with 2–4 GB free.
- **Orphaned `embedding_index_dirty` rows on future local model swaps (`vector-index-schema.service.ts:325-344`):** `invalidate()` clears `code_vector_keys` for a superseded local `owner`, but does not delete `embedding_index_dirty` rows for that old `namespaceId`.
- **Two-host downgrade/old-writer fencing:** An older pre-PR4 binary opening the same DB writes model-salted `text_hash` values into `code_symbols`, triggering the infinite ONNX burn loop in Finding 12.

---

## Targeted audit of the five production-risk areas

1. **Migration `0098`, `vec0` table replacement, crash/resume, and two hosts:**
   - Relational schema (`0098_embedding_index_meta.ts`), `VectorIndexRegistry` CAS fencing (`claim`/`renew`/`checkpoint`/`publish`), and `VectorIndexSchemaService.ensure()` rollback safety preserve all source tables (`memories`, `memory_chunks`, `code_symbols`) and FTS tables across crashes and restarts.
   - **Defects:** Blocking #1 (`checkpoint-pressure` livelock), Blocking #2 (`code_symbols_au` FTS5 rewrite storm during `normalizeCodeHashes`), Blocking #3 (`db:reloadVec` stuck forever on `schema_migrations_vec_pending`), Serious #4 (two-host `SQLITE_BUSY` on `0098` 469k-row index creation), Serious #9 (manual rebuild ignores `memory_chunks_vec` orphans).
2. **Re-embed coordinator (loops, WAL/memory, stale publication, lease expiry, shutdown, download failure/offline):**
   - Memory usage per page is bounded (keyset pagination: 256 rows for hash normalization, ≤32 items per embed batch; no `.all()` over the whole table). Stale publication checks (source ID/text/hash/owner/root + lease sequence/generation/expiry) are properly fenced inside the publish transaction.
   - **Defects:** Blocking #1 (WAL-growing livelock above 512 MiB), Blocking #2 (hundreds of MB WAL explosion from `code_symbols_au`), Blocking #3 (infinite `busy` loop after `reloadVec`), Serious #7 (worker crash via unhandled rejection on load timeout/cancel, stuck `downloading: true`, missing `'offline'` reasonCode, 120 s lease expiry during up-to-600 s download), Serious #8 (singleton permanently dead after `dispose()`), Moderate #12 (infinite inference loop on mismatched `text_hash`).
3. **Search scoping, ownership, quarantine leaks, and search behaviour during rebuild:**
   - **Verified sound:** Partition ownership (`unowned` / `owned` / `workspace`) and `quarantined_at IS NULL` are enforced *before* `vec0` KNN (`eligibleChunkRowidsSql` in `memory-partition.ts:164-175`, `prefilteredVectorCandidates` in `scoped-vector-search.ts:67-103`) and re-checked inside the same `reader.withResolved()` read transaction (`memory-search.service.ts:690-750`). Code search pre-filters `code_vector_keys.vector_id` by `(namespace_id, workspace_root)` before KNN and re-filters after hash-to-symbol expansion (`scoped-vector-search.ts:20-61`, `code-symbol.store.ts:1250-1290`). Cache keys include principal, partition scope, partition revision, route, and job generation/sequence/stage, and degraded/partial answers are never cached (`memory-search.service.ts:320-402,602,939`). Worker host calls bind `requestId`, canonical `scope`, exact query text, `dim`, and rerank `embeddedRoute` (`search-worker-host-calls.ts:114-142`, `search-worker-host-embedder.ts:254-257`). Old 384-d vectors are suppressed immediately on mismatch (`resolve()` checks `schema_state='ready'` and exact `FLOAT[768]` DDL).
   - **Defects:** Serious #6 (up to 4.8 s stall per query while index is `pending` because `embed()` runs before `resolve()`), Serious #5 (every routine write flips `stage='dirty'` for up to 30 s, disabling rerank and cache). *(Note: pre-existing minor race at `memory-search.service.ts:581-583`, where `lookupMemory` uses `getById` instead of `getActiveById` after `await rerankFused`, is unchanged by PR 4.)*
4. **Old 384-d tables/vectors and disk growth:**
   - `VectorIndexSchemaService.ensure()` (`vector-index-schema.service.ts:310-313`) explicitly runs `DROP TABLE IF EXISTS memory_chunks_vec` and `DROP TABLE IF EXISTS code_symbols_vec`, deleting the old 384-d virtual tables and all sqlite-vec shadow tables (`*_vector_chunks00`, etc.) once each index reaches `installing`.
   - Disk space is **not** immediately returned to the OS: `ptah.sqlite` uses `auto_vacuum = INCREMENTAL` (migration `0009`), so ~1.25 GB (~320k pages) moves to the freelist and is reclaimed only by `MemoryRetentionService` at most 128 MiB per 24 h completed run (`RETENTION_MAX_RECLAIM_PAGES_PER_RUN = 32_768`, `memory-retention-config.ts:94,100`) — ~10+ days if retention runs, or never if retention is disabled/busy. Meanwhile, Blocking #1 and #2 drive large WAL growth on top of the existing 1.8 GB WAL, and `preflight()` double-counts the pre-migration backup (Moderate #11).
5. **Startup cost on the main thread:**
   - **Defects:** Serious #4 (`0098` builds two 469k-row composite indexes synchronously on the main thread inside `openAndMigrate()` before `markPersistenceSettled()`; `coordinator.start()` fires on `setTimeout(..., 0)` and runs two full-table scans in `preflight()` synchronously on the main thread; `ensure()` drops the 1.25 GB `code_symbols_vec` synchronously on the main thread in one transaction), Blocking #2 (1,833 synchronous 256-row FTS5-rewriting transactions scheduled with `setTimeout(..., 0)`).

---

## Blocking issues

### B1. Self-inflicted `checkpoint-pressure` livelock permanently stalls re-embedding and grows the WAL forever when WAL > 512 MiB

- **File:** `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:287-292,361,383-392,605-609`
- **Scenario:** On the real user DB (`ptah.sqlite-wal` ≈ 1.8 GB > 512 MiB) with any open reader (e.g. search worker or active session) keeping the WAL from truncating below 512 MiB:
  1. Tick 1 (`this.walBytes = 0`, `this.checkedAt = 0`): `preflight()` records `this.walBytes = 1.80 GB`, returns `undefined`, and line 391 sets `this.checkedAt = T0`. The coordinator writes pages for 5 s, appending to the WAL (`wal = 1.80 GB + X`).
  2. At `T0 + 5.1 s`, `Date.now() - this.checkedAt > 5000` triggers `preflight()`. `wal > this.walBytes && this.walBytes > 512 * MIB` is `true`, so `preflight()` returns `'checkpoint-pressure'`.
  3. Line 387 executes `return this.defer('checkpoint-pressure')` **before** line 391 (`this.checkedAt = Date.now()`). `defer()` calls `this.release()`, which executes `UPDATE embedding_index_jobs SET lease_owner=NULL...` — **appending frames to the WAL** (`1.80 GB + X + Δ`).
  4. After backoff (500 ms → 10 s), `this.active` is `undefined`, so line 361 calls `registry.claim(...)` — **appending another `Δ` to the WAL** (`1.80 GB + X + 2Δ`) *before* `preflight()` runs.
  5. Because `this.checkedAt` is still `T0` (>5 s old), `preflight()` runs immediately, sees `wal (1.80 GB + X + 2Δ) > this.walBytes (1.80 GB + X) > 512 MiB`, and returns `'checkpoint-pressure'` again. `defer()` calls `release()`, appending yet another `Δ`.
  6. Every 10 s forever, `claim()` + `release()` guarantees `wal` strictly exceeds `this.walBytes`, so `processIndex()` never executes again.
- **Impact:** Re-embedding is permanently wedged on the exact ~1.8 GB WAL user database PR 4 targets; vector search stays degraded indefinitely while the coordinator continuously appends to the WAL.
- **Fix:**
  1. Run `preflight()` **before** `registry.claim()` (when no lease is held) so a deferred check performs zero SQLite writes.
  2. Update `this.checkedAt = Date.now()` whenever `preflight()` completes (including `'checkpoint-pressure'`), or track WAL growth across a real measurement window (e.g. compare `wal - walAtWindowStart > deltaThreshold`, not `wal > this.walBytes` by 1 byte/frame).
  3. Do not release-and-reclaim the lease on transient `checkpoint-pressure` unless yielding to another host; if released, do not re-claim until the WAL check clears.

### B2. `normalizeCodeHashes` triggers unconditional `code_symbols_au` FTS5 delete+reinsert on all 469k rows

- **File:** `libs/backend/memory-curator/src/lib/code-vector-backfill.ts:120-149`, `libs/backend/persistence-sqlite/src/lib/migrations/0013_code_symbols.ts:42-45`
- **Scenario:** Migration `0013` defines `CREATE TRIGGER code_symbols_au AFTER UPDATE ON code_symbols` (not `AFTER UPDATE OF text`). `normalizeCodeHashes` executes `UPDATE code_symbols SET text_hash=? WHERE rowid=? AND id=? AND text=?` for every row in `code_symbols` (469,231 rows in 1,833 batches of 256), even when `text_hash` already equals the computed SHA-256. Every single `UPDATE` fires `code_symbols_au`, deleting and re-tokenizing/re-inserting the unchanged symbol text in `code_symbols_fts` while also rewriting three B-tree indexes (`idx_code_symbols_text_hash`, `idx_code_symbols_hash_root`, `idx_code_symbols_root_hash`), all synchronously on the main thread with `setTimeout(..., 0)` pacing (`reembed-coordinator.ts:428,483`).
- **Impact:** Hundreds of megabytes of avoidable WAL amplification on a 1.8 GB WAL database (directly tripping B1), heavy sustained main-thread blocking across 1,833 transactions, and whole-batch rollbacks if any 1 of 256 rows is concurrently edited by `replaceFileSymbols`.
- **Fix:**
  1. Replace `code_symbols_au` (in `0098_embedding_index_meta.ts` or a follow-up migration) with `CREATE TRIGGER code_symbols_au AFTER UPDATE OF text ON code_symbols BEGIN ... END;` (or `WHEN old.text IS NOT new.text`) so updating `text_hash` never touches `code_symbols_fts`.
  2. In `normalizeCodeHashes`, select `text_hash` as well, skip rows where `row.text_hash === hashes[i]`, perform the update only for changed rows, and avoid rolling back the entire 256-row page when a concurrent `replaceFileSymbols` deletes/updates one row (check/skip rows already rewritten with a valid hash or deleted).
  3. Drop the now-redundant single-column `idx_code_symbols_text_hash` (covered by the leading column of `idx_code_symbols_hash_root(text_hash, workspace_root)`) so updates maintain two indexes instead of three.

### B3. `db:reloadVec` recovery never drains `schema_migrations_vec_pending`, causing an infinite `waiting (busy)` loop in `ReembedCoordinator`

- **File:** `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:152-171,230`, `libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:453-467`, `libs/backend/rpc-handlers/src/lib/handlers/persistence-rpc.handlers.ts:207-218`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:179-181,444-447`
- **Scenario:**
  1. A database opens while `sqlite-vec` cannot load (e.g. fresh install with AV quarantine). `openAndMigrate()` defers vec migrations (7, 13, 19) into `schema_migrations_vec_pending`.
  2. User resolves the binary issue and clicks "Retry vec" (`db:reloadVec`). `connection.reloadVecExtension()` loads the extension without calling `migrationRunner.runVecCatchUp()`, then `vecStatus.refresh()` notifies `ReembedCoordinator`.
  3. `ReembedCoordinator` claims a lease, warms up the embedder (downloading 294 MB), and calls `schema.ensure(space, kind, lease)`.
  4. `VectorIndexReader.available()` checks `NOT EXISTS (SELECT 1 FROM schema_migrations_vec_pending)` and `(SELECT count(*) FROM schema_migrations WHERE version IN (7,13,19,98))=4` → returns `false` → `ensure()` returns `null`.
  5. `reembed-coordinator.ts:445-446` maps `null` unconditionally to `this.defer('busy')`, releasing the lease and retrying every 10 s forever until process restart.
- **Impact:** Vec recovery without restart never completes; the coordinator loops forever claiming/releasing leases every 10 s while reporting `"Indexing is paused. Waiting for other tasks to finish."` and keeping vector search disabled.
- **Fix:** Run pending vec catch-up migrations when `reloadVecExtension()` succeeds (before `vecStatus.refresh()`), and have `VectorIndexSchemaService.ensure()` distinguish precondition unavailability (pending migrations / no vec) from lock/lease contention so `ReembedCoordinator` fails with `'unavailable'` instead of busy-looping.

---

## Serious issues

### S1. Heavy synchronous main-thread work at startup (`0098` dual 469k-row index build + immediate `preflight` scans + 1.25 GB `DROP TABLE`) and two-host `SQLITE_BUSY` boot failure

- **File:** `libs/backend/persistence-sqlite/src/lib/migrations/0098_embedding_index_meta.ts:52-53`, `libs/backend/persistence-sqlite/src/lib/migration-runner.ts:340-371`, `libs/backend/thoth-runtime/src/lib/boot-thoth-runtime.ts:282`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:182,613-623`, `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:228-235,311`
- **Scenario:**
  1. `0098` executes both `CREATE INDEX idx_code_symbols_hash_root ON code_symbols(text_hash, workspace_root)` and `CREATE INDEX idx_code_symbols_root_hash ON code_symbols(workspace_root, text_hash)` synchronously on the Electron main thread inside `BEGIN IMMEDIATE` during `openAndMigrate()` (before `markPersistenceSettled()`). On 469,231 rows with a 1.8 GB WAL, this holds the write lock for multiple seconds and can exceed a second host's `busy_timeout = 5000` (`sqlite-connection.service.ts:112`), causing the second host to fail `openAndMigrate()` into `PERSISTENCE OFFLINE`.
  2. Immediately after `openAndMigrate()`, `bootThothRuntime` calls `coordinator.start()`, which schedules `setTimeout(..., 0)` → `preflight()` runs `countMemoryChunks(db)` and `SELECT count(DISTINCT text_hash)+count(*)-count(text_hash) AS n FROM code_symbols` synchronously on the main thread during startup before the app finishes booting.
  3. Later, `ensure()` drops the 1.25 GB `code_symbols_vec` table (~320k pages) synchronously on the main thread in one transaction.
- **Impact:** Multi-second UI/main-thread freeze on first upgrade boot; probable `SQLITE_BUSY` boot failure when two hosts (e.g. Electron + CLI) open the DB together during the `0098` upgrade.
- **Fix:**
  1. Defer `ReembedCoordinator` initial discovery by a boot-settle delay (e.g. 5–15 s or after `bootHeavyServicesOnce` finishes, respecting the governor) instead of `setTimeout(..., 0)`.
  2. Evaluate whether both `idx_code_symbols_hash_root` and `idx_code_symbols_root_hash` are needed inside `0098` (note `0077` already created `idx_code_symbols_text_hash`; `idx_code_symbols_root_hash` alone supports scoped lookups while `idx_code_symbols_text_hash` already supports unscoped hash lookups and `DELETE ... NOT EXISTS`), cutting `0098` index-build time and WAL size in half, or create non-essential indexes in a resumable background step / with an increased migration busy timeout for peer waiters.
  3. Avoid scanning `code_symbols` twice at boot (`preflight` `COUNT(DISTINCT)` + `installing` `countCodeHashes`): approximate initial preflight row budget from `SELECT MAX(rowid) FROM code_symbols` or cache the count across `preflight` and `installing`.

### S2. Every normal memory/code write leaves `stage = 'dirty'` for up to 30 s, triggers 3x memory embedding, and `isFileUnchanged()` floods `embedding_index_dirty` when pending

- **File:** `libs/backend/memory-curator/src/lib/memory.store.ts:753-774`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:514-538`, `libs/backend/memory-curator/src/lib/code-symbol.store.ts:440-450,474-480,693-719`
- **Scenario:**
  - **Memory writes (`memory.store.ts:753-774`):** `writeChunks()` calls `registry.markDirty(...)` unconditionally even when `insertVecStmt.run(...)` just wrote the 768-d vector. That flips `embedding_index_jobs.stage` from `'ready'` to `'dirty'`. For up to 30 s (`IDLE_MS`), `MemorySearchService` (`memory-search.service.ts:695`) treats `stage !== 'ready'` as `degraded = true`, skipping cross-encoder reranking and bypassing the LRU cache. When `ReembedCoordinator` wakes up 30 s later, it drains `dirty` (re-embedding the chunk a 2nd time without advancing `job.cursor`), then on the next tick scans `WHERE c.rowid > job.cursor` and finds the same new chunk again (**re-embedding it a 3rd time**), then runs a full-table `gaps` LEFT JOIN and flashes the UI progress panel `preparing → embedding → ready`.
  - **Code writes (`code-symbol.store.ts:474-480,562`):** `writeSymbols()` marks all touched hashes dirty, then `fill()` writes their vectors with `dirty: []`, leaving `stage = 'dirty'` and the dirty rows unacknowledged for up to 30 s.
  - **Unchanged file checks (`code-symbol.store.ts:440-450,693-719`):** `isFileUnchanged()` calls `this.changed(rows, true)`. When `handle` is `null` (`vec` offline, or `code` still `pending`/`hashing`/`downloading` during boot), `handle && missingOnly` evaluates to `false`, so `pending` becomes **all** hashes in the file. Every unchanged file check in a boot workspace scan becomes a SQLite write transaction inserting thousands of (often pre-normalization) hashes into `embedding_index_dirty`; any `SQLITE_BUSY` makes `isFileUnchanged()` return `false`, triggering full file re-parses.
- **Impact:** 3x ONNX inference cost on every memory write; 30 s of degraded (no-rerank, uncached) search after every write; unnecessary Settings UI flicker; thousands of spurious write transactions and dirty rows during boot scans while `code` is pending.
- **Fix:**
  1. In `MemoryStore.writeChunks()`, call `registry.markDirty(...)` **only** when the vector was NOT written (i.e. `!handle` or missing/invalid vector or `stage !== 'ready'`); when `stage === 'ready'` and the vector was written inline, keep `stage = 'ready'` (or update cursor/count without marking dirty). Similarly, in `ReembedCoordinator.page()`, check whether a dirty chunk already has a vector (or advance cursor when draining) instead of re-embedding it twice.
  2. In `CodeSymbolStore.isFileUnchanged()`, when `!handle` (`schema_state !== 'ready'` or `!vecStatus.available`), do **not** write to `embedding_index_dirty`—the full backfill/reconciliation pass already covers all rows in `code_symbols` once `handle` is installed.
  3. In `CodeSymbolStore.fill()`, acknowledge the dirty keys that `fill()` itself just published (and skip `markDirty` for hashes that already exist in `code_vector_keys` + `code_symbols_vec`).

### S3. Searches stall for up to 4.8 s per query while an index is `pending` because `embed()` runs before `reader.resolve(route)`

- **File:** `libs/backend/memory-curator/src/lib/memory-search.service.ts:266-275,680-701`, `libs/backend/memory-curator/src/lib/search-worker-runtime.ts:206-214`, `libs/backend/memory-curator/src/lib/search-worker-host-embedder.ts:111-120`, `libs/backend/memory-curator/src/lib/code-symbol.store.ts:1233-1241`
- **Scenario:** `VectorIndexReader.lookup()` returns a `Route` even when `schema_state = 'pending'` (registered immediately on boot before model download or `code` hash normalization). `LocalQueryResolver.query()`, `SearchWorkerRuntime`'s `lookup` callback passed to `HostBridgeEmbedder`, and `CodeSymbolStore.vecSearchSymbols()`'s fallback path all call `embedder.embed([query])` without calling `reader.resolve(route)` first. While the 294 MB models are downloading (47 s – 10 min) or while `code` is hashing 469k symbols, every memory and code search sends an `embed` call to the host, blocks up to 4.8 s waiting behind the download (or runs an ONNX forward pass if warm), and then immediately discards the vector when `reader.withResolved(route, ...)` returns `null`.
- **Impact:** Severe search latency regression (up to 4.8 s stall on every query) throughout model download, hash normalization, or paused/failed migration states, violating the requirement for fast BM25 fallback during rebuilds.
- **Fix:** Check `reader.resolve(route)` before invoking `embed()` in `LocalQueryResolver.query()`, `SearchWorkerRuntime`'s `lookup` callback (`return route && reader.resolve(route) ? route : null`), and `CodeSymbolStore.vecSearchSymbols()` (matching `ReembedCoordinator.query()` at `reembed-coordinator.ts:221`).

### S4. Unhandled promise rejection crashes `embedder-worker.ts` on load timeout/cancel; offline/download failures stick `EmbedderStatusService` in `downloading: true`, drop `'offline'` reasonCode, and expire leases mid-download

- **File:** `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts:145-215,235-242`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:44,294-313,435-442`, `libs/backend/memory-curator/src/lib/embedder/embedder-status.service.ts:208-242`
- **Scenario:**
  1. **Worker crash (`embedder-worker.ts:191,203`):** `await Promise.race([initialize(), timeout])` attaches no rejection handler to `initialize()`. If `timeout` rejects first (120 s inactivity stall, 600 s limit, or `dispose()` calling `cancel()`), `initialize()` continues running; when `mod.pipeline(...)` later rejects (network drop) or line 191 throws `'Model load expired'`, Node emits an unhandled rejection and crashes the worker process.
  2. **Stuck download UI & missing `'offline'` reason (`embedder-worker.ts:235-242`, `embedder-status.service.ts:208-242`, `reembed-coordinator.ts:294-313,439`):**
     - `ReembedCoordinator` calls `this.embedder.warmup()` directly (not `EmbedderStatusService.ensureReady()`). The worker emits `{ target: 'embedder', status: 'initiate' }`, setting `EmbedderStatusService.downloading = true`. When offline/download fails, `ReembedCoordinator` calls `this.fail('failed', error)` (never classifying `ENETUNREACH`/`EAI_AGAIN`/`ENOTFOUND`/`fetch failed` as `reasonCode: 'offline'`) and never notifies `EmbedderStatusService` to clear `downloading`. The UI renders `"Indexing failed"` and an active `"Embedding model download 0%"` bar at the same time.
     - If the embedder loads but the **reranker** fails inside `warmup()`'s `try/catch` (`embedder-worker.ts:237-241`), `{ target: 'reranker', status: 'initiate' }` was emitted and the error was swallowed without emitting a terminal event; `EmbedderStatusService` stays permanently stuck at `downloading: true, downloadTarget: 'reranker', progress: 0` even after `reembed.stage === 'ready'`.
  3. **Lease expiry during cold download (`reembed-coordinator.ts:44,435-442`):** `LEASE_MS = 120_000` is never renewed while `await this.embedder.warmup?.()` runs (up to `LOAD_LIMIT_MS = 600_000`), so a second host can claim the lease mid-download and run a duplicate download/rebuild.
- **Impact:** Worker crashes on slow/offline networks; permanently stuck download indicator on reranker failure; misleading failure banner instead of offline guidance; duplicate cross-host work on slow connections.
- **Fix:**
  1. In `embedder-worker.ts`, attach `.catch(() => undefined)` to the `initialize()` promise (or handle disposal/errors inside `initialize()` without rethrowing when `!active`), and emit a terminal/failed progress event (e.g. `status: 'failed'` or clear target) when a loader rejects—especially in `warmup()`'s reranker catch block.
  2. In `ReembedCoordinator.fail()`, map network/offline errors (`ENETUNREACH`, `EAI_AGAIN`, `ENOTFOUND`, `ECONNRESET`, `ETIMEDOUT`, `fetch failed`) to `reasonCode: 'offline'`, and route warmup through `EmbedderStatusService` (or clear `downloading` on failure).
  3. Periodically renew the lease (e.g. every `LEASE_MS / 3` on an unref'd timer cleared in `finally`) during `warmup()`, or warm up *before* claiming the namespace lease.

### S5. Singleton `ReembedCoordinator` is permanently bricked after `dispose()` if a workspace closes before the next opens in the same host process

- **File:** `libs/backend/thoth-runtime/src/lib/boot-thoth-runtime.ts:273-290`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:81,176-183,209-243`
- **Scenario:** `ReembedCoordinator` is a container singleton (`di/register.ts:82-92`). When a workspace shuts down and `bootThothRuntime`'s `dispose()` runs before another workspace boots in the same Electron process, `coordinator.dispose()` aborts `private readonly controller = new AbortController()` permanently and leaves `this.started = true`. When the next workspace calls `bootThothRuntime`, `coordinator.start()` is a no-op (`this.started` is true and `this.writable()` returns `false` because `this.controller.signal.aborted` is true). Furthermore, `CodeSymbolStore` delegates vector queries to `coordinator.query()`, which passes `signal: this.controller.signal` (permanently aborted) to `embedder.embed()`, and `MemoryStore.rebuildIndex()` calls `coordinator.ensure('memory', 'manual')` which rejects `'Memory rebuild unavailable'`.
- **Impact:** Permanent silent loss of background re-embedding, manual `memory:rebuildIndex`, and main-process code vector search for the rest of the Electron session after close-workspace → open-workspace.
- **Fix:** Make `ReembedCoordinator` stoppable/restartable (`stop()` vs `dispose()`, recreating `this.controller` on `start()` and resetting `this.started = false` on `stop()`), and do not bind `query()` to the background-loop `AbortController`.

### S6. Manual `memory:rebuildIndex` never removes orphaned vectors from `memory_chunks_vec`

- **File:** `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:407-419,555-568`, `libs/backend/memory-curator/src/lib/memory.store.ts:1558-1577`, `libs/backend/memory-curator/src/lib/diagnostics.service.ts:184-196`
- **Scenario:** When `memory_chunks_vec` contains orphaned rowids (e.g. from deletions while `vec` was offline or an interrupted write), `MemoryDiagnosticsService` reports `coherent: false, mismatches: ['memory_chunks/memory_chunks_vec']`. Running `memory:rebuildIndex` delegates to `coordinator.ensure('memory', 'manual')`, which resets the cursor to `null` and overwrites vectors for existing chunks (`publishMemoryPage`) and checks only `memory_chunks LEFT JOIN memory_chunks_vec_rowids` in `gaps` (`reembed-coordinator.ts:561-565`). Unlike `code` (`575-577`), it never queries or deletes `memory_chunks_vec_rowids` rows absent from `memory_chunks`.
- **Impact:** The primary user-facing repair command (`memory:rebuildIndex`) reports `{ rebuiltFts: true, rebuiltVec: true }` while leaving orphan-vector corruption unrepaired.
- **Fix:** Add an orphan-cleanup step during memory reconciliation (before marking `ready`) that deletes bounded batches of `memory_chunks_vec` rowids where `NOT EXISTS (SELECT 1 FROM memory_chunks c WHERE c.rowid = memory_chunks_vec_rowids.rowid)` inside a fenced `publish()` transaction.

---

## Moderate and minor issues

- **M1 (Moderate) — CLI host never starts `ReembedCoordinator` (`libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.ts:111-177`, `libs/backend/cli-engine/src/lib/thoth/register-thoth-libraries.ts:88-90`):** `cli-engine` registers `CliEmbedderWorkerFactory` specifically to restore CLI vector search, but `activateThoth()` never starts `ReembedCoordinator`. CLI-only users on upgraded or fresh DBs never run `ensure()` and silently degrade to BM25-only forever. Start `ReembedCoordinator` on the CLI `runtime` tier (and dispose it in `disposeThoth`).
- **M2 (Moderate) — `preflight()` double-counts pre-migration backup space & `invalidate()` orphans old `embedding_index_dirty` rows (`libs/backend/memory-curator/src/lib/reembed-coordinator.ts:604,624-629`, `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:325-344`):** `openAndMigrate()` already creates the 1.78 GB pre-migration backup before `ReembedCoordinator` starts, yet `preflight()` reserves an additional `backup` (1.78 GB) + `max(wal, 256 MiB)` (1.8 GB) + 320 MiB + destination (~200 MiB) ≈ 4.1 GB free, falsely failing with `'low-disk'` on machines with 2–4 GB free. Also, `invalidate()` deletes `code_vector_keys` for a superseded local `owner` but leaves `embedding_index_dirty` rows for that old `namespaceId` behind.
- **M3 (Moderate) — Unbounded 10 s ONNX inference loop on mismatched `code_symbols.text_hash` (`libs/backend/memory-curator/src/lib/code-vector-keys.ts:63`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:539-551,568-590`):** If any `code_symbols` row has `text_hash !== textHash(text)` after `hashing` (e.g. corrupt row or older peer binary), `gaps` enqueues it, `infer()` embeds it, `publish()` returns `false`, and `advance()` defers `'busy'`—re-running ONNX inference on the same row every 10 s forever. Either normalize the row's `text_hash` or cap consecutive publish retries per key and fail cleanly.
- **m1 (Minor) — False mismatch instead of `rebuilding` when `handle` exists without a job row (`libs/backend/memory-curator/src/lib/diagnostics.service.ts:112-113`):** `if (!handle || (stage && stage !== 'ready'))` should be `if (!handle || stage !== 'ready')`.
- **m2 (Minor) — `busy()` helper ignores `better-sqlite3` `error.code` and `SQLITE_LOCKED` (`libs/backend/memory-curator/src/lib/reembed-coordinator.ts:64-72`):** Checking `error.code` (`SQLITE_BUSY*`) in addition to `error.message` prevents misclassifying extended busy errors as terminal `'failed'`.

---

## Failure modes

### FM1. Self-inflicted `checkpoint-pressure` livelock on >512 MiB WAL
- **Trigger:** `ptah.sqlite-wal` > 512 MiB with an open reader (search worker / session) while `ReembedCoordinator` runs.
- **Symptom:** Progress stalls indefinitely at `waiting (checkpoint-pressure)`; WAL grows forever from repeated `claim()` / `release()` writes every 10 s.
- **Evidence:** `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:287-292,361,383-392,605-609`
- **Current handling:** Claims lease before `preflight()`, does not update `checkedAt` on `'checkpoint-pressure'`, and releases lease (writing WAL) in `defer()`.
- **Recommendation:** Run `preflight()` before `claim()`, update `checkedAt`, and measure WAL growth over a window without self-inflicted lease churn.

### FM2. 469k-row FTS5 rewrite storm during `normalizeCodeHashes`
- **Trigger:** First PR 4 boot on an existing DB with 469k `code_symbols` rows.
- **Symptom:** Hundreds of MB of WAL writes, heavy main-thread jank across 1,833 zero-delay batches, and cascading `checkpoint-pressure` deferral.
- **Evidence:** `libs/backend/memory-curator/src/lib/code-vector-backfill.ts:120-149`, `libs/backend/persistence-sqlite/src/lib/migrations/0013_code_symbols.ts:42-45`
- **Current handling:** Unconditional `UPDATE code_symbols SET text_hash=?` fires `AFTER UPDATE ON code_symbols` FTS5 trigger on every row.
- **Recommendation:** Narrow `code_symbols_au` to `AFTER UPDATE OF text ON code_symbols` and skip rows whose `text_hash` already matches.

### FM3. Infinite `waiting (busy)` loop after `db:reloadVec`
- **Trigger:** Boot without `sqlite-vec` on fresh/pre-0019 DB, then recover via `db:reloadVec` without restarting.
- **Symptom:** Coordinator claims/releases lease every 10 s forever, showing `waiting (busy)`; vector search never recovers.
- **Evidence:** `libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:453-467`, `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:163-168,230`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:444-447`
- **Current handling:** `reloadVecExtension()` skips `runVecCatchUp()`; `ensure()` returns `null`; coordinator maps `null` to `defer('busy')`.
- **Recommendation:** Run vec catch-up in `reloadVecExtension()` and return a typed status from `ensure()`.

### FM4. Two-host `SQLITE_BUSY` boot failure during migration `0098`
- **Trigger:** Electron and CLI open the 469k-row DB concurrently on first PR 4 upgrade.
- **Symptom:** Second host hits `busy_timeout = 5000` while first host builds two 469k-row composite indexes under `BEGIN IMMEDIATE`, entering `PERSISTENCE OFFLINE`.
- **Evidence:** `libs/backend/persistence-sqlite/src/lib/migrations/0098_embedding_index_meta.ts:52-53`, `libs/backend/persistence-sqlite/src/lib/migration-runner.ts:340-371`
- **Current handling:** Synchronous `BEGIN IMMEDIATE` in `openAndMigrate()` with 5 s busy timeout.
- **Recommendation:** Drop redundant index creation or reduce index-build hold time and raise migration lock wait tolerance.

### FM5. 4.8 s search stall per query while index is `pending`
- **Trigger:** User searches memory or code while 294 MB models download or `code` hashes normalize.
- **Symptom:** Every search blocks up to 4.8 s on query embedding, then throws away the vector and falls back to BM25.
- **Evidence:** `libs/backend/memory-curator/src/lib/memory-search.service.ts:266-275`, `libs/backend/memory-curator/src/lib/search-worker-runtime.ts:206-214`, `libs/backend/memory-curator/src/lib/search-worker-host-embedder.ts:111-120`
- **Current handling:** `lookup()` returns `'pending'` routes; `resolve()` is only checked after `embed()`.
- **Recommendation:** Check `resolve(route)` before invoking `embed()`.

### FM6. 3x redundant embedding and 30 s degraded search on every normal memory write
- **Trigger:** Any `insertMemoryWithChunks`, `upsertInPartitionTx`, or `appendChunks` when index is `'ready'`.
- **Symptom:** `stage` flips to `'dirty'` for up to 30 s (disabling rerank + cache), then coordinator re-embeds the chunk twice more and flashes UI progress.
- **Evidence:** `libs/backend/memory-curator/src/lib/memory.store.ts:753-774`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:514-538`
- **Current handling:** Unconditional `markDirty()` even after writing the vector inline; dirty drain does not advance `cursor`.
- **Recommendation:** Mark dirty only on missed/deferred vector writes, and avoid re-embedding rows that already have valid vectors.

### FM7. Bulk dirty-table flooding and spurious re-parses in `isFileUnchanged()` while pending
- **Trigger:** Boot workspace index scan runs while `code` namespace is `pending`/`hashing` or `vec` is offline.
- **Symptom:** Thousands of unchanged files each open a write transaction inserting all symbol hashes into `embedding_index_dirty`; `SQLITE_BUSY` causes unnecessary full tree-sitter re-parses.
- **Evidence:** `libs/backend/memory-curator/src/lib/code-symbol.store.ts:440-450,693-719`
- **Current handling:** `handle && missingOnly` is false when `!handle`, falling back to marking all hashes dirty.
- **Recommendation:** Return `true` without writing dirty rows when `!handle`.

### FM8. Unhandled rejection crashes embedder worker on load timeout/stall/dispose
- **Trigger:** Network stall > 120 s, download > 10 min, or worker disposal during `mod.pipeline(...)`.
- **Symptom:** `embedder-worker.ts` crashes with unhandled rejection; repeated timeouts trip 30 s crash-loop backoff.
- **Evidence:** `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts:191,203`
- **Current handling:** `Promise.race([initialize(), timeout])` leaves `initialize()` unobserved after `timeout` rejects.
- **Recommendation:** Swallow post-expiry errors inside `initialize()` (or attach `.catch(() => undefined)`).

### FM9. Stuck `downloading: true` UI state & missing `'offline'` reasonCode
- **Trigger:** Machine is offline during coordinator warmup, OR embedder loads while reranker fails during `warmup()`.
- **Symptom:** Contradictory `"Indexing failed"` + `"Embedding model download 0%"` bar, or permanent `"Reranker download 0%"` bar with no error/Retry button; `'offline'` text never shown.
- **Evidence:** `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts:235-242`, `libs/backend/memory-curator/src/lib/embedder/embedder-status.service.ts:208-242`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:294-313,439`
- **Current handling:** Reranker warmup failure is silently caught; coordinator failure emits `'failed'` without clearing `EmbedderStatusService.downloading`.
- **Recommendation:** Emit terminal failure progress from worker on load rejection, classify network errors as `'offline'`, and clear `downloading` on coordinator warmup failure.

### FM10. Singleton `ReembedCoordinator` permanently dead after `dispose()`
- **Trigger:** Workspace closes (triggering `bootThothRuntime` disposal) before another workspace opens in the same Electron process.
- **Symptom:** Background indexing, `memory:rebuildIndex`, and main-process `CodeSymbolStore.vecSearchSymbols()` permanently fail.
- **Evidence:** `libs/backend/thoth-runtime/src/lib/boot-thoth-runtime.ts:273-290`, `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:81,176-183,209-243`
- **Current handling:** `dispose()` aborts readonly `this.controller` permanently and leaves `this.started = true`.
- **Recommendation:** Support stop/restart lifecycle on the singleton and decouple `query()` from the background loop's `AbortController`.

### FM11. Manual `memory:rebuildIndex` fails to clear orphaned `memory_chunks_vec` rows
- **Trigger:** Orphaned vector rows exist in `memory_chunks_vec` and user runs `memory:rebuildIndex`.
- **Symptom:** Rebuild returns `{ rebuiltFts: true, rebuiltVec: true }`, yet `MemoryDiagnosticsService` still reports `coherent: false`.
- **Evidence:** `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:407-419,555-568`, `libs/backend/memory-curator/src/lib/diagnostics.service.ts:184-196`
- **Current handling:** Memory `gaps` only checks missing vectors, not orphaned vectors.
- **Recommendation:** Delete orphaned `memory_chunks_vec` rowids during memory reconciliation.

### FM12. Lease expiry during slow (>120 s) cold model download
- **Trigger:** Two hosts share the DB while Host A downloads 294 MB models over a slow link (>2 min).
- **Symptom:** Host A's lease expires at 120 s; Host B claims the lease and starts a duplicate download/rebuild.
- **Evidence:** `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:44,435-442`, `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts:128`
- **Current handling:** Lease is renewed only once per `processIndex()` tick, not during `await this.embedder.warmup?.()`.
- **Recommendation:** Warm up before claiming the lease or renew the lease on a timer while warming up.

---

## Data flow

1. **Boot & migration (`bootThothRuntime` → `openAndMigrate` → `0098_embedding_index_meta`):**
   - `backupBeforeMigration` takes 1.78 GB backup → OK (worker-backed).
   - `0098` creates meta/jobs/dirty/keys tables → OK.
   - `0098` creates two 469k-row composite indexes synchronously under `BEGIN IMMEDIATE` → **GAP (S1: main-thread stall + two-host `SQLITE_BUSY` boot failure)**.
2. **Coordinator startup (`bootThothRuntime` → `coordinator.start()` → `step()`):**
   - Schedules `setTimeout(..., 0)` immediately during boot → **GAP (S1: main-thread `COUNT(DISTINCT)` scans on startup)**.
   - Singleton disposed on workspace close cannot restart → **GAP (S5)**.
   - Claims lease *before* `preflight()` → **GAP (B1: self-inflicted `checkpoint-pressure` livelock on >512 MiB WAL)** and **GAP (M2: double-counted backup reserve)**.
3. **Code hash normalization (`processIndex` → `normalizeCodeHashes`):**
   - Keyset scan of 256 rows → OK.
   - Unconditional `UPDATE code_symbols SET text_hash=?` fires `code_symbols_au` FTS5 trigger on 469k rows → **GAP (B2: massive FTS5/WAL churn)**.
4. **Model warmup (`processIndex` → `embedder.warmup()` → `embedder-worker.ts`):**
   - Deduplicates concurrent loads and validates 768-d finite output → OK.
   - Lease not renewed during up-to-10-min download → **GAP (S4/FM12)**.
   - Timeout/cancel leaves `initialize()` unhandled → **GAP (S4/FM8: worker crash)**.
   - Offline/reranker failure leaves `EmbedderStatusService.downloading = true` and omits `'offline'` reasonCode → **GAP (S4/FM9)**.
5. **Physical `vec0` replacement (`processIndex` → `VectorIndexSchemaService.ensure()`):**
   - Validates dim, verifies `vec_length`, drops old 384-d table + trigger, recreates `FLOAT[768]` + trigger atomically with rollback → OK for data safety.
   - After `db:reloadVec`, `schema_migrations_vec_pending` stays non-empty → `ensure()` returns `null` → **GAP (B3: infinite `busy` loop)**.
   - Drops 1.25 GB `code_symbols_vec` synchronously on main thread; freed pages wait for daily 128 MiB retention reclaim → **GAP (S1, M2)**.
6. **Page backfill & publication (`page()` → `read*Page` → `infer` → `publish*Page` → `gaps` → `ready`):**
   - Releases read lock before inference, revalidates source/owner/root/hash + lease in short publish transaction → OK.
   - Memory `gaps` does not prune orphan `memory_chunks_vec` rowids → **GAP (S6)**.
   - Mismatched `code_symbols.text_hash` loops infinitely → **GAP (M3)**.
7. **Live writes (`MemoryStore.writeChunks`, `CodeSymbolStore.writeSymbols`, `isFileUnchanged`):**
   - Source transactions stay intact on embed/vec failure → OK.
   - Unconditional `markDirty()` after inline vector write triggers 30 s degradation + 3x memory embedding → **GAP (S2)**.
   - `isFileUnchanged()` floods `embedding_index_dirty` when `!handle` → **GAP (S2)**.
8. **Live search (`MemorySearchService`, `CodeSymbolStore`, `SearchWorkerRuntime`, `SearchWorkerHostCalls`):**
   - Ownership, workspace scope, quarantine filtering, snapshot pinning, and worker anti-spoofing → **OK**.
   - Pending routes still invoke `embed()` before `resolve()` → **GAP (S3: up to 4.8 s stall per query)**.

---

## Requirements fulfilment

| Requirement (PR 4 plan)                                              | Status   | Gap                                                                                           |
| -------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------- |
| Forward-only `0098` relational migration + vec-optional ordering     | PARTIAL  | Dual 469k-row index build stalls main thread & risks two-host `SQLITE_BUSY` (S1).             |
| Runtime `vec0` 384→768 replacement + trigger preservation            | PARTIAL  | `db:reloadVec` never drains `schema_migrations_vec_pending`, wedging `ensure()` (B3).         |
| Local ModernBERT 768-d CLS q8 + reranker q8 + 30 min idle + watchdogs| PARTIAL  | Unhandled rejection in `Promise.race` crashes worker; reranker failure sticks `downloading` (S4). |
| D10 shared `code_vector_keys` deduplication & final-ref cleanup      | PARTIAL  | Deduplication/cleanup works, but `normalizeCodeHashes` triggers 469k FTS5 rewrites (B2) and `isFileUnchanged` floods dirty rows when pending (S2). |
| Resumable coordinator with WAL/disk preflight & lease fencing        | PARTIAL  | `checkpoint-pressure` livelock on >512 MiB WAL (B1); lease expires during slow download (S4); singleton bricked on dispose (S5). |
| Preserve fast BM25 fallback during rebuild; keep caches clean        | PARTIAL  | Pending routes stall searches up to 4.8 s on `embed()` before `resolve()` (S3); routine writes degrade search for 30 s (S2). |
| Ownership, scoping, quarantine isolation & worker binding            | COMPLETE | Verified across `MemorySearchService`, `CodeSymbolStore`, `scoped-vector-search`, `SearchWorkerHostCalls`. |
| Manual `memory:rebuildIndex` coalescing & repair                     | PARTIAL  | Does not remove orphaned `memory_chunks_vec` rows (S6).                                       |
| Progress RPC + Angular settings panel                                | PARTIAL  | UI/RPC wiring is clean, but backend never emits `'offline'` and sticks `downloading: true` on failure (S4). |
| Shared-host compatibility (Electron + CLI)                           | PARTIAL  | `cli-engine` never starts `ReembedCoordinator`, silently leaving CLI on BM25-only (M1).       |

**Implicit requirements not addressed:** Narrowing `code_symbols_au` before bulk `text_hash` updates (B2); draining `schema_migrations_vec_pending` on runtime vec reload (B3); restartable coordinator lifecycle across workspace close/open (S5).

---

## Edge cases

| Case                                        | Handled | How                                                                       | Concern                                                               |
| ------------------------------------------- | ------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Empty DB (0 chunks, 0 symbols)              | YES     | Publishes `ready` with `0/0` without embedding                            | None                                                                  |
| Real 1.8 GB WAL DB                          | **NO**  | `preflight()` checks `wal > this.walBytes > 512 MiB` after `claim()`      | Guaranteed livelock + unbounded WAL growth (B1)                       |
| 469k `code_symbols` hash normalization      | **NO**  | 1,833 batches of 256 `UPDATE`s firing `code_symbols_au` FTS5 trigger      | Hundreds of MB WAL churn + main-thread freeze (B2)                    |
| Crash/restart mid-migration                 | YES     | `embedding_index_meta` + `embedding_index_jobs` cursor resume cleanly     | None (after B1/B2 fixed)                                              |
| Two hosts open DB concurrently during `0098`| **NO**  | `0098` builds 2 indexes on 469k rows under `BEGIN IMMEDIATE`              | Peer exceeds `busy_timeout = 5000` → `PERSISTENCE OFFLINE` (S1)       |
| Two hosts race on rebuild lease             | PARTIAL | `claim()` CAS fences peers                                                | 120 s lease expires during >2 min cold model download (S4)            |
| `sqlite-vec` offline at boot → `reloadVec`  | **NO**  | `reloadVecExtension()` skips `runVecCatchUp()`                            | Infinite 10 s `waiting (busy)` loop (B3)                              |
| Machine offline / model download fails      | **NO**  | Worker `Promise.race` leaks unhandled rejection; status keeps `downloading: true` | Worker crash + contradictory UI + missing `'offline'` reasonCode (S4) |
| Workspace close → reopen in Electron        | **NO**  | `coordinator.dispose()` permanently aborts readonly `AbortController`     | Breaks re-embed, manual rebuild, and code vector search (S5)          |
| Search during model download / `pending`    | **NO**  | `LocalQueryResolver` / `HostBridgeEmbedder` embed before `resolve()`      | Up to 4.8 s stall per query before BM25 fallback (S3)                 |
| Search ownership / quarantine / multi-root  | YES     | Pre-filtered KNN + in-snapshot recheck + worker `QueryBinding` validation | Pre-existing `getById` after `rerankFused` (not PR 4 regression)      |
| Manual `memory:rebuildIndex` with orphans   | **NO**  | Only re-embeds live chunks; never deletes orphan `memory_chunks_vec` rows | Diagnostics stays `coherent: false` (S6)                              |

---

## Verification evidence

All checks run serially in this worktree with disposable `HOME` (zero edits to source, zero writes to `~/.ptah`):

- `npx tsc --noEmit` on `persistence-sqlite`, `memory-curator`, `thoth-runtime`, `rpc-handlers`, `shared`, `frontend/chat` — **exit 0** (all 6 projects clean).
- Focused Jest (`--runInBand --coverage=false --runTestsByPath`):
  - `persistence-sqlite` (`migration-runner.spec.ts`, `vector-index-schema.service.spec.ts`, `vector-index-registry.spec.ts`): **3 suites, 62 tests passed**.
  - `memory-curator` (10 suites: `reembed-coordinator`, `code-vector-keys`, `code-vector-backfill`, `memory-vector-backfill`, `scoped-vector-search`, `code-symbol.store`, `memory-search.service`, `quarantine.round-trip`, `embedder-status.service`, `embedder-worker-client`): **10 suites, 215 tests passed**.
  - `thoth-runtime` (`reembed-bridge.spec.ts`, `diagnostics.spec.ts`): **2 suites, 12 tests passed**.
  - `rpc-handlers` (`embedder-rpc.handlers.spec.ts`): **1 suite, 8 tests passed**.
  - `frontend/chat` (`memory-index-progress.component.spec.ts`, `memory-index-status.service.spec.ts`): **2 suites, 10 tests passed**.

Note why all 307 focused tests passed despite the 3 blocking and 6 serious defects above: the test fixtures run on tiny temp databases (~0 MB WAL, <200 rows) with mock embedders, never exercising a >512 MiB WAL across two `preflight()` intervals, never measuring FTS5 trigger amplification on `normalizeCodeHashes`, never calling `reloadVecExtension()` with a populated `schema_migrations_vec_pending` table, and never driving `ReembedCoordinator` + `EmbedderStatusService` + `embedder-worker` together under offline/timeout/workspace-reopen conditions.

---

## Verdict

- **Recommendation:** **REVISE**
- **Confidence:** **HIGH**
- **Top risk:** On the real 1.8 GB WAL / 469k-symbol user database, `normalizeCodeHashes` triggers a 469k-row FTS5 rewrite storm into the WAL and `ReembedCoordinator` immediately enters a self-inflicted `checkpoint-pressure` livelock that never finishes rebuilding while growing the WAL forever.
- **What a robust implementation would add (required before approval):**
  1. Fix B1: run `preflight()` before `claim()`, update `checkedAt` on deferral, and avoid lease churn when backing off on WAL pressure.
  2. Fix B2: narrow `code_symbols_au` to `AFTER UPDATE OF text ON code_symbols`, skip already-normalized hashes in `normalizeCodeHashes`, and drop the redundant `idx_code_symbols_text_hash`.
  3. Fix B3: run pending vec migration catch-up on `reloadVecExtension()` and separate precondition unavailability from lease contention in `ensure()`.
  4. Fix S1–S6: defer coordinator boot scan + avoid redundant index/scan work at startup; stop marking already-embedded memory chunks dirty and stop `isFileUnchanged()` from flooding dirty keys while `!handle`; check `resolve(route)` before `embed()` in query resolvers; prevent unhandled rejections in `embedder-worker.ts`, clear `downloading` on failure/reranker error, emit `'offline'` for network errors, and renew or defer lease across cold downloads; make singleton `ReembedCoordinator` restartable across workspace close/reopen; and clean up orphaned `memory_chunks_vec` rows during memory reconciliation.


---

## Re-review

### Summary

| Metric | Value |
| --- | --- |
| Scope | `git diff HEAD~1..HEAD -- libs` (commit `cbe8c9670f`, plus fix reports `phase4-fix-a-report.md` and `phase4-fix-b-report.md`) |
| Verdict | **REVISE** (`NEEDS_REVISION`) |
| Previous findings fixed | 12 of 14 cleanly fixed (B1, B2, B3*, S2, S3, S4/FM9 & FM12, S5, S6, M1, M2, M3, m1, m2) |
| Disputed claim (S4 / FM8) | **Upheld in favor of Fix B** (`Promise.race` does not cause an unhandled rejection) |
| New / remaining defects | **2 Blocking**, **1 Serious**, **2 Moderate** |

Commit `cbe8c9670f` cleanly resolves almost every defect from the initial review—B1, B2, B3, S2–S6, M1–M3, and m1–m2 are verified in the code—and Fix B is right on the disputed `Promise.race` mechanism. **However**, the new `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts` worker introduced for S1 creates two blocking defects and one serious lifecycle defect on packaged Electron and large production databases: it breaks unconditionally inside packaged Electron's `app.asar`, its second-connection `BEGIN IMMEDIATE` + `DROP TABLE code_symbols_vec` still synchronously blocks main-thread writes for up to 5 s (and causes user `SQLITE_BUSY` failures), and it spawns unowned, ref'd `Worker` threads with no abort/termination path at shutdown.

---

### Verification of previous findings

| Finding | Status | Verified evidence |
| --- | --- | --- |
| **B1 / FM1** (`checkpoint-pressure` livelock) | **Fixed** | `reembed-coordinator.ts:314-318,404-420,722-726`: `preflight()` now runs before `register()`/`claim()`, updates `checkedAt` and `walBytes` on deferral, uses a 32 MiB growth delta above 512 MiB, and `defer('checkpoint-pressure')` skips `this.release()` so zero WAL frames are written while pressure persists. |
| **B2 / FM2** (`code_symbols_au` FTS5 storm) | **Fixed** | `0098_embedding_index_meta.ts:53-57` narrows `code_symbols_au` to `AFTER UPDATE OF text ON code_symbols WHEN old.text IS NOT new.text`. `code-vector-backfill.ts:25,44-45` selects `text_hash`, skips already-matching rows, and tolerates concurrent deletes/replacements without aborting the batch. |
| **B3 / FM3** (`db:reloadVec` stuck on pending migrations) | **Fixed** *(see R5)* | `sqlite-connection.service.ts:465-481` calls `migrationRunner.catchUpAfterReload(MIGRATIONS)`; `migration-runner.ts:451-530` handles archive preflight for version 57 and rechecks `schema_migrations_vec_pending` inside `BEGIN IMMEDIATE` so a peer catch-up cannot trigger a destructive replay of `0007`. `reembed-coordinator.ts:374-377,518-521` fails fast with `'unavailable'` when `!schema.available()`. (See R5 for diagnostic loss on failure.) |
| **S1 / FM4** (startup stall & two-host `SQLITE_BUSY`) | **Regressed** *(see R1–R3)* | Boot-path fixes are solid: `0098_embedding_index_meta.ts:52` removes both 469k-row composite indexes (existing `idx_code_symbols_text_hash` from `0077` covers backfill/gap/cleanup queries), `boot-thoth-runtime.ts:278` and `cli-engine/src/lib/bootstrap/thoth-runtime.ts:159` defer startup with `coordinator.start(5000)`, and `reembed-coordinator.ts:729-738` replaces `COUNT(DISTINCT)` with O(1) `max(rowid)` in `preflight()`. However, offloading `installLocal`/`countSources`/`localGaps` to `vector-maintenance.ts` introduces R1, R2, and R3. |
| **S2 / FM6–7** (3x memory embed, dirty rerank, `isFileUnchanged` flood) | **Fixed** | `memory.store.ts:644-656,748-785` skips `markDirty` on valid inline vector writes and trigger-covered deletions; `memory-search.service.ts:545,693-701,902` allows reranking when `stage === 'dirty'` while keeping both LRUs uncached; `reembed-coordinator.ts:601-624` short-circuits empty dirty drains and skips already-covered rows during normal `embedding`; `code-symbol.store.ts:441-450,472-490` skips `missingOnly` writes when `!handle`, acknowledges dirty keys under the publication fence, and returns `stage` to `'ready'` when the dirty queue is covered (`vector-index-registry.ts:196-220,303-315`). |
| **S3 / FM5** (4.8 s search stall while `pending`) | **Fixed** | `memory-search.service.ts:266-270`, `search-worker-runtime.ts:206-216`, `code-symbol.store.ts:1242-1243`, and `reembed-coordinator.ts:227-228` all verify `reader.resolve(route)?.kind === kind` before dispatching query inference. |
| **S4 / FM8** (`Promise.race` unhandled rejection — **disputed**) | **Dispute upheld (no bug)** | See dedicated adjudication below. Fix B is right on JS semantics, and the refactored loader/disposal in `embedder-worker.ts:193-239` is clean. |
| **S4 / FM9 & FM12** (stuck `downloading: true`, `'offline'`, warmup lease) | **Fixed** | `embedder-worker-protocol.ts:100-106`, `embedder-worker.ts:203,282-300`, `embedder-status.service.ts:197-208`, and `reembed-coordinator.ts:296-301,491-508` emit terminal `'failed'` progress (clearing `downloading` while keeping embedder ready on reranker failure), preserve allowlisted network error codes across the wire to classify `'offline'`, and renew the lease every 40 s during warmup with abort/`finally` cleanup. |
| **S5 / FM10** (singleton dead after `dispose()`) | **Fixed** | `reembed-coordinator.ts:77,183,229-231,243-261,286,294,304` recreates `AbortController` on `start()`, resets scheduling flags while preserving singleton listeners, captures per-run `signal` in `run()`, and decouples `query()` from the background controller. |
| **S6 / FM11** (`memory:rebuildIndex` leaves orphans) | **Fixed** | `vector-index-schema.service.ts:261-268` and `reembed-coordinator.ts:464-470,681-704` reconcile both missing chunks and up to 32 orphan `memory_chunks_vec_rowids` per pass under the lease with a live `memory_chunks` rowid recheck. |
| **M1** (CLI-only runtime never starts coordinator) | **Fixed** | `libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.ts:151-163,198-200` starts `coordinator.start(5000)` on the `runtime` tier (skipping `oneshot`) and disposes it in `disposeThoth()`. |
| **M2** (`preflight()` backup double-count & orphan dirty rows) | **Fixed** | `reembed-coordinator.ts:729-741` removes the duplicate `backup` and existing `wal` reserves, capping destination headroom at 65,536 rows; `vector-index-schema.service.ts:114-117` deletes `embedding_index_dirty` rows in `retirement()`. |
| **M3** (mismatched `text_hash` infinite ONNX loop) | **Fixed** | `reembed-coordinator.ts:631-657` normalizes mismatched `code_symbols.text_hash` rows under the lease before inference and marks the corrected hash dirty so the run converges. |
| **m1** (missing job row misclassified in diagnostics) | **Fixed** | `diagnostics.service.ts:113` checks `if (!handle || stage !== 'ready')`. |
| **m2** (extended SQLite busy/locked codes) | **Fixed** | `reembed-coordinator.ts:56-68` checks both `error.code` and `error.message` against `/SQLITE_(BUSY|LOCKED)\|database (?:table )?is locked/i`. |

---

### Adjudication of the disputed `Promise.race` claim (S4 / FM8)

**Verdict: Fix B is correct; the original review's unhandled-rejection claim was inaccurate.**

Under ECMA-262 `PerformPromiseRace`, `Promise.race([initialize(), timeout])` synchronously invokes `.then(resolveCapability, rejectCapability)` on **every** input promise before awaiting settlement. Once `timeout` rejects first and settles the outer race promise, `initialize()` already has an attached rejection handler (the settled `rejectCapability`, which is a no-op when invoked later). A subsequent rejection from `mod.pipeline(...)` or `if (!active) throw new Error('Model load expired')` therefore does **not** emit Node's `unhandledRejection` event (re-verified empirically under Node).

Fix B's defensive rewrite in `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts:193-239`—mapping `initialize()` to a settled `{ pipeline } | { error }` outcome before racing, emitting `{ status: 'failed' }` on catch, and awaiting `pending.catch(...)` in `dispose()` before disposing a resolved pipeline—is clean, keeps late disposal failures contained, and fixes the genuine stuck-progress and disposal-ordering defects.

---

### New / remaining defects (all verified in code)

#### Blocking

##### R1. `vector-maintenance.ts` fails unconditionally in packaged Electron (`app.asar`), permanently bricking local index installation
- **Severity:** Blocking
- **Locations:**
  - `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts:26,56-62`
  - `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:174-180,295-301,514-516`
  - `apps/ptah-electron/electron-builder.yml:14,65`
  - `apps/ptah-electron/esbuild.config.cjs:66`
- **Failure scenario:**
  1. Packaged Electron ships with `asar: true` and `asarUnpack: ['node_modules/better-sqlite3/**']` (`electron-builder.yml:14,65`), with `main.mjs` inside `resources/app.asar/main.mjs` and an ESM banner `const require = __ptah_createRequire(import.meta.url)` (`esbuild.config.cjs:66`).
  2. For every file-backed database where `sqlite-vec` loaded, `ReembedCoordinator.file` (`reembed-coordinator.ts:174-180`) is defined, so `processIndex()` calls `schema.installLocal(this.file, ...)` -> `runMaintenance(...)`.
  3. `vector-maintenance.ts:61` sets `driver: require.resolve('better-sqlite3')` (compiled by `esbuild --format=esm` to `__require.resolve("better-sqlite3")`) **without** rewriting `app.asar` to `app.asar.unpacked` via `toUnpackedAsarPath(...)` (`vec-load-diagnostic.ts:74-86`).
  4. In packaged Electron, `createRequire(import.meta.url).resolve('better-sqlite3')` resolves through Electron's main-process ASAR `fs` patch to `.../resources/app.asar/node_modules/better-sqlite3/lib/index.js`.
  5. Inside `new Worker(source, { eval: true })`, Node's `worker_threads` thread does **not** receive Electron's ASAR `fs` patch (which is why every other SQLite worker in `apps/ptah-electron`—`integrity-worker.mjs`, `wal-checkpoint-worker.mjs`, `search-worker.mjs`, `usage-import-worker.mjs`—runs as a bundled `utilityProcess`, not an inline `worker_threads` eval script). Calling `require(data.driver)` at `vector-maintenance.ts:26` hits the OS filesystem where `app.asar` is a regular file and fails with `MODULE_NOT_FOUND` / `ENOTDIR` (and `node_modules/better-sqlite3/lib/binding.js:44` resolves `../prebuilds/<target>.node` relative to `__dirname`, which also requires the unpacked tree).
  6. `ReembedCoordinator.run()` (`reembed-coordinator.ts:295-301`) classifies the resulting error as neither `busy` nor `offline` and calls `this.fail('failed', error)`. Every packaged Electron user fails permanently on the first `installLocal()` call and never gets 768-d local vector indexes.
  7. **Secondary ESM bundle fragility:** Verified directly via `esbuild --format=esm --platform=node --bundle --external:better-sqlite3`: `require.resolve('better-sqlite3')` compiles to `__require.resolve("better-sqlite3")`. That only works in bundles whose esbuild banner injects a real `const require = createRequire(import.meta.url)`; any ESM bundle without that banner gets esbuild's fallback proxy where `__require.resolve` is `undefined` (`TypeError: __require.resolve is not a function`).
- **Required fix:** Stop spawning an ad-hoc `new Worker(eval)` with raw `require.resolve('better-sqlite3')`. Either route maintenance through the existing Electron `utilityProcess` / CLI `worker_threads` bundled worker architecture (matching `integrity-worker` / `wal-checkpoint-worker`), or—if `worker_threads` is retained only for non-ASAR hosts—rewrite `driver` with `toUnpackedAsarPath` and verify under Electron's packaged ASAR runtime.

##### R2. Second-connection DDL (`DROP TABLE code_symbols_vec` under `BEGIN IMMEDIATE`) still freezes the main thread up to 5 s, causes user `SQLITE_BUSY` failures, and starves on its 100 ms timeout
- **Severity:** Blocking
- **Locations:**
  - `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts:27,31-41`
  - `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:130-136,361-367`
  - `libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:112`
  - `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:258,395-403`
- **Failure scenario:**
  1. SQLite WAL mode allows **at most one writer** across all connections to `ptah.sqlite`. Moving `installLocal()` to a second connection in a worker thread does not avoid writer-lock contention with the main thread.
  2. Inside `install.immediate()` (`BEGIN IMMEDIATE`), the worker executes `DROP TABLE IF EXISTS code_symbols_vec; CREATE VIRTUAL TABLE code_symbols_vec USING vec0(embedding FLOAT[768])`. On the target 1.78 GB database (~1.25 GB `code_symbols_vec`, 469k rows, ~320k pages across `*_vector_chunks00` shadow tables), freeing those pages onto the freelist and writing freelist/schema pages to the WAL holds the single database-wide write lock for seconds.
  3. **Main-thread freeze & user `SQLITE_BUSY`:** `BackgroundWorkAdmission` (`reembed-coordinator.ts:395-403`) only checks admission before `step()` starts; it does not block subsequent user or background writes on the main thread. The main connection uses `PRAGMA busy_timeout = 5000` (`sqlite-connection.service.ts:112`) and executes synchronous `better-sqlite3` writes on the Electron main loop (chat/session writes, memory writes, `code_symbols` updates, `markDirty`, cron, gateway). Any main-thread write arriving while the worker holds `BEGIN IMMEDIATE` **blocks the Electron main thread synchronously inside C++ `sqlite3_busy_timeout` for up to 5,000 ms**—defeating the off-main goal—and fails with `SQLITE_BUSY` if the `DROP TABLE` exceeds 5 s (cold disk, large WAL, Windows AV).
  4. **Shutdown freeze:** If `ReembedCoordinator.dispose()` runs while the worker holds `BEGIN IMMEDIATE`, `dispose()` synchronously calls `this.release()` on the main thread (`reembed-coordinator.ts:258`), blocking shutdown up to 5,000 ms on the worker's lock.
  5. **Worker starvation:** Conversely, the worker opens with `timeout: 100` (`vector-maintenance.ts:27`), so any >100 ms main-thread write or off-main WAL checkpoint aborts `install.immediate()` with `SQLITE_BUSY`, forcing `defer('busy')` + lease release/re-claim backoff up to 10 s.
- **Required fix:** Never hold a multi-second `BEGIN IMMEDIATE` write lock across gigabytes of vec0 shadow pages on a live DB. Drain legacy `vec0` rows in small bounded transactions (e.g., deleting chunks of rowids from the old 384-d table in a leased `dropping`/`retiring` stage while yielding between slices so each write lock lasts milliseconds, before the final near-instant `DROP TABLE` + `CREATE VIRTUAL TABLE`), or coordinate the brief table swap through an explicit exclusive-write gate (`ISqliteExclusiveAccess`). Keep off-main workers strictly read-only (`countSources`, `localGaps`) unless coordinated with main-thread writes.

#### Serious

##### R3. Unowned, ref'd `Worker` lifetime at shutdown, workspace dispose, and `db:reset`
- **Severity:** Serious
- **Locations:**
  - `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts:48-74`
  - `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:243-261,465,515,527,681,705`
  - `libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.ts:198-232`
- **Failure scenario:**
  1. `runMaintenance()` accepts no `AbortSignal`, never calls `worker.unref()`, and never calls `worker.terminate()`. All five call sites in `ReembedCoordinator` only call `signal.throwIfAborted()` *after* `runMaintenance()` settles.
  2. When `ReembedCoordinator.dispose()` runs (CLI exit via `disposeThoth()`, Electron `will-quit`, workspace close/reopen, or `db:reset`), `dispose()` aborts `this.controller` and returns synchronously while any in-flight `countSources` (469k-row scan), `localGaps`, or `installLocal` worker remains running.
  3. Because Node `Worker` threads are ref'd by default, the orphaned worker keeps the CLI/Node process alive until the full scan or DDL completes. Meanwhile `disposeThoth()` / Electron shutdown calls `sqliteConnection.close()` while the worker still holds an open `better-sqlite3` handle to `ptah.sqlite` (blocking file rename/unlink on Windows during `db:reset`).
  4. If an `installLocal` worker had already passed `guard` before `dispose()` ran `this.release()`, it commits `DROP TABLE` + `CREATE VIRTUAL TABLE` + `schema_state='ready'` *after* `dispose()` returned—and can overlap with a newly started `coordinator.start()` cycle after a workspace switch.
- **Required fix:** Pass `AbortSignal` into `runMaintenance()`, track active workers, `unref()` when appropriate, and terminate (and await termination with a bounded shutdown budget, matching `TsDiagnosticsWorker` and `shutdown.ts`) on abort / `dispose()` before `SqliteConnectionService.close()`.

#### Moderate

##### R4. End-of-transaction lease expiry in `installLocal` permanently fails indexing instead of deferring
- **Severity:** Moderate
- **Locations:**
  - `libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts:36,44,64-65`
  - `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:292-302`
- **Failure scenario:** If `now >= data.expires` triggers after `DROP TABLE` completes (e.g., slow disk or OS sleep/resume mid-DDL), `vector-maintenance.ts:36` throws `Error('Vector lease expired')` (rolling back the transaction cleanly, so no partial DDL is committed). However, `installLocal()` rejects with that error rather than returning `null`, and `ReembedCoordinator.run()` only retries `busy(error)` (`SQLITE_BUSY|LOCKED`), so it enters `this.fail('failed', error)` and permanently stops background indexing until manual Retry—contradicting start-of-transaction expiry in `guard`, which returns `false` -> `null` -> `defer('busy')`.
- **Required fix:** Return `false` (or catch a dedicated expired sentinel in `installLocal()` and return `null`) after rollback so `ReembedCoordinator` defers and re-claims a fresh lease automatically.

##### R5. Failed `catchUpAfterReload` wipes `vecDiagnostic.attemptedPath` and hides failure cause
- **Severity:** Moderate
- **Locations:**
  - `libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:465-481`
  - `libs/backend/rpc-handlers/src/lib/handlers/persistence-rpc.handlers.ts:240-250`
- **Failure scenario:** During `db:reloadVec`, `this.loadVecExtension(db)` succeeds and populates `this.vecDiagnostic.attemptedPath` and `fsExists`. If `this.migrationRunner.catchUpAfterReload(MIGRATIONS)` then throws (e.g., transient `SQLITE_BUSY` from a peer host, archive I/O error, or conflicting DDL), lines 473–478 replace `this.vecDiagnostic` with `buildBaseDiagnostic({ ok: false, reason: 'load-failed', error: { message: 'Deferred vector migration failed' } })`, wiping `attemptedPath` (breaking `db:openBindingFolder`) and masking the underlying cause (`SQLITE_BUSY` vs DDL conflict). Note also that partial per-migration commits leave `vec0` loaded in SQLite while `this.vecLoaded = false` (safe because `schema_migrations_vec_pending` remains non-empty so `VectorIndexReader.available()` stays `false`, and a subsequent `db:reloadVec` retry succeeds).
- **Required fix:** Preserve `attemptedPath`, `fsExists`, and `packageName` from the successful load diagnostic when building the catch-up failure diagnostic, and include a sanitized cause classification (e.g. `SQLITE_BUSY` retry hint vs migration conflict).

---

### Re-review verification evidence

Run serially with disposable `HOME` (zero source edits, zero git writes, zero writes to `~/.ptah`):
- `ptah_get_diagnostics` on `vector-maintenance.ts`, `vector-index-schema.service.ts`, `sqlite-connection.service.ts`, `migration-runner.ts`, `reembed-coordinator.ts`, `embedder-worker.ts`: **0 errors, 0 warnings**.
- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts libs/backend/persistence-sqlite/src/lib/sqlite-connection.realbinary.spec.ts`: **2 suites, 14 tests passed**.
- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-status.service.spec.ts libs/backend/memory-curator/src/lib/code-symbol.store.spec.ts libs/backend/memory-curator/src/lib/code-vector-backfill.spec.ts libs/backend/memory-curator/src/lib/diagnostics.service.spec.ts`: **6 suites, 128 tests passed**.
- In-memory `esbuild.buildSync({ entryPoints: ['libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts'], bundle: true, platform: 'node', format: 'esm', external: ['better-sqlite3'], write: false })`: confirmed `require.resolve('better-sqlite3')` emits `__require.resolve("better-sqlite3")` and does not apply `toUnpackedAsarPath`.
- Empirical Node probe for `Promise.race([lateRejectingInit, fasterTimeout])`: confirmed zero `unhandledRejection` events.

---

### Re-review Verdict

- **Verdict:** **REVISE** (`NEEDS_REVISION`)
- **Required before approval:**
  1. **Fix R1 (Blocking):** Eliminate the packaged Electron `app.asar` breakage in `vector-maintenance.ts` (and remove implicit ESM banner coupling for `require.resolve('better-sqlite3')`).
  2. **Fix R2 (Blocking):** Remove multi-second `BEGIN IMMEDIATE` DDL (`DROP TABLE code_symbols_vec`) from a contending second connection—either drain legacy `vec0` rows in small bounded transactions before the table swap or gate the swap through exclusive SQLite access so main-thread writes cannot freeze for up to 5 s or fail with `SQLITE_BUSY`.
  3. **Fix R3 (Serious):** Give maintenance workers an `AbortSignal` / `terminate()` / shutdown drain lifecycle so no ref'd worker outlives `ReembedCoordinator.dispose()` or `SqliteConnectionService.close()`.
  4. **Fix R4 & R5 (Moderate):** Treat post-DDL lease expiry in `installLocal` as retryable (`null` -> `defer('busy')`) instead of terminal `'failed'`, and preserve `attemptedPath` / failure classification in `reloadVecExtension()` when `catchUpAfterReload` throws.
