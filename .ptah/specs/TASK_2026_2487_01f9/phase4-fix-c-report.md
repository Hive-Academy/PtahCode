# PR 4 round 2 coordinator fixes

## R1–R3

Removed vector-maintenance.ts and its eval worker, driver resolution, second writer and shutdown lifetime. Installation and retirement use the host connection and restore its busy timeout after each short transaction. The writer uses a 20 ms lock wait for maintenance. No additional host bootstrap or packaging changes are required.

Validated kind and namespace id select the table. A repaired or reactivated namespace includes its generation in the name to keep stale tables separate. Initial creation does not drop the old table. The same transaction installs the memory delete trigger and detaches its predecessor. A durable list records superseded generations. The two historical names serve as their own retirement markers. The lifecycle guard recognizes both trigger formats when vec is unavailable. Diagnostics query resolved tables and retain the existing public field names. Graph, store, search and worker reads already use resolved handles. Updated their real database fixtures.

The coordinator admits one retirement transaction per tick through the governor and WAL preflight. Retirement reads up to 128 rowids from the shadow index, deletes through the virtual table and yields early after 10 ms of deletes. DROP happens on a separate tick after the index empties. The bundled binary released one vector chunk per 1,024 contiguous row deletions in a two-chunk probe. No shadow writes or defensive-mode override are needed. Superseded dirty and code key cleanup is limited to 256 keys per batch.

Count and coverage scans use keyset pages of 256, queue at most 32 repairs per publication and release the read snapshot before yielding. Hash iteration uses indexed seeks past duplicate occurrences. Scan cursors are in memory and restart on a new lease. Committed embedding cursors and retirement progress survive restarts.

## R4 and R5

The schema writer checks the original lease deadline again before commit. Expiry rolls back and returns null so the coordinator defers and reclaims. A failed deferred vec reload retains the successful binary diagnostic, including attemptedPath and fsExists. The existing load-failed wire reason carries the SQLite error code from the direct or wrapped cause, with MIGRATION_FAILED as fallback, and the migration message.

## Measurements and recovery

Real better-sqlite3 and sqlite-vec in WAL mode on a disposable file, 8,192 rows per historical 384-d table, with new 768-d tables present. The timed run took **130 transactions, mean 1.727 ms, maximum 3.688 ms**, including the final drops. A peer with zero busy timeout wrote after every transaction. After checkpoint the database file stayed at 29,007,872 bytes and freelist_count rose from 0 to 6,248 reusable pages. No VACUUM. Timings are host-specific and the time budget cannot interrupt an individual SQLite operation.

The test injects a failure before COMMIT and verifies rollback, then closes and reopens the writer after batches 3, 41 and 93, discarding all service state while a peer stays connected. This simulates interrupted work without killing a host process. The active vector survives and its cascade trigger still works. The WAL pin test uses a relational-only peer because loading the same native vec extension through two SQLite implementations in one process reproduced a segmentation fault.

## Files

- libs/backend/memory-curator/src/lib/code-symbol.store.spec.ts
- libs/backend/memory-curator/src/lib/code-vector-backfill.ts
- libs/backend/memory-curator/src/lib/diagnostics.service.spec.ts
- libs/backend/memory-curator/src/lib/diagnostics.service.ts
- libs/backend/memory-curator/src/lib/memory-graph.spec.ts
- libs/backend/memory-curator/src/lib/memory-search.service.spec.ts
- libs/backend/memory-curator/src/lib/memory-vector-backfill.spec.ts
- libs/backend/memory-curator/src/lib/memory.store.spec.ts
- libs/backend/memory-curator/src/lib/quarantine.round-trip.spec.ts
- libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts
- libs/backend/memory-curator/src/lib/reembed-coordinator.ts
- libs/backend/memory-curator/src/lib/retention/memory-bot-retention.participant.spec.ts
- libs/backend/memory-curator/src/lib/retention/memory-lifecycle.store.spec.ts
- libs/backend/memory-curator/src/lib/retention/memory-lifecycle.store.ts
- libs/backend/memory-curator/src/lib/retention/retention-sqlite.test-support.ts
- libs/backend/memory-curator/src/lib/search-worker-runtime.spec.ts
- libs/backend/memory-curator/src/lib/vector-coverage.ts
- libs/backend/persistence-sqlite/src/lib/sqlite-connection.realbinary.spec.ts
- libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts
- libs/backend/persistence-sqlite/src/lib/vector-index-registry.spec.ts
- libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts
- libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts
- libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts (deleted)

## Focused checks

- Jest with project config, --runInBand --coverage=false --runTestsByPath, disposable HOME. Persistence-sqlite passed 22 tests across 3 suites (vector-index-schema.service, vector-index-registry, sqlite-connection.realbinary). Memory-curator passed 373 tests across 14 suites (reembed-coordinator, memory-vector-backfill, code-vector-backfill, diagnostics.service, memory-graph, retention/memory-bot-retention.participant, retention/memory-lifecycle.store, code-symbol.store, memory.store, memory-search.service, quarantine.round-trip, search-worker-runtime, retention/memory-retention.integration, scoped-vector-search).
- npx tsc --noEmit --project <project>/tsconfig.lib.json passed for persistence-sqlite and memory-curator.
- npx eslint on the 22 changed TypeScript files still present passed with zero warnings or errors.
- No build, Nx, verify wrapper, host launch or Git writes. Packaged Electron and other hosts were not exercised directly. The typescript-advanced-types CLI skill was unavailable in this lane. No UI changes.

