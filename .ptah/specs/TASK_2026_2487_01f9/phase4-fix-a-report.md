# Phase 4 review fix A

## Dispositions

| Finding | Disposition and evidence |
|---|---|
| B1 / FM1 | Fixed. The previous order allowed claim and release to create the growth that blocked the next pass. Preflight now precedes registration and acquisition, records deferred samples and retains the current lease without renewal or release during pressure. The threshold is 32 MiB of growth above a previous 512 MiB baseline. A pinned second SQLite reader and sparse 1,800–1,850 MiB WAL test checks total_changes(), file size and completion. A separate test checks two successive zero-write deferrals before the first claim. |
| B2 / FM2 | Fixed. Unpublished 0098 limits code_symbols_au to actual text changes. A hash update increases total_changes() by exactly one and a text edit updates FTS results. Normalization skips matching hashes and tolerates replaced/deleted rows under the text and identity guard. A trigger rejects redundant writes in the regression. The existing 0077 single-column index remains necessary because both proposed composite builds were removed. |
| B3 / FM3 | Fixed. Reload now finishes deferred migrations before returning success, including archive preflight where required. A lock-time ledger recheck prevents replay after peer catch-up. Failure returns an unavailable diagnostic. The coordinator checks migration availability before claiming or warming up and after unsuccessful installation. Tests boot without vec, recover versions 7, 13 and 19, check failure on conflicting DDL and verify no download or job for pending migrations. The existing RPC already refreshes status after reload. |
| S1 / FM4 | Fixed for the reviewed startup path. Migration 0098 builds no occurrence indexes. Shared and CLI runtime startup allow five seconds for boot. Disk estimates use indexed rowid maxima. For file-backed hosts the coordinator moves exact counts, coverage scans and local vec0 replacement to short-lived Node workers with a separate connection, a 100 ms busy timeout, and the loaded extension path. Installation uses an immediate transaction guarded by generation, lease, selection, current owner and migration state. Worker tests cover stale lease, rollback preserving 384-d DDL, replacement and owner swap. In-memory fixtures retain synchronous support. |
| S2 / FM6–7 | Fixed. Valid inline vectors and trigger-covered deletions keep memory ready. Dirty-only repair avoids a second scan and normal backfill skips covered rows. Code writes enqueue misses, skip pending unchanged-file repairs and acknowledge observed revisions under the publication fence. Publication rechecks the queue before readiness. The ten-root concurrency test caught a revision race during inference, fixed by reading revisions immediately before revalidation. Tests cover inline and deferred memory writes, shared code fills, unchanged files and pending routes. |
| S3 / FM5 | Fixed in CodeSymbolStore. Fallback requires a resolved code handle before query embedding. The pending-route test verifies no extra inference. Lane B covers the other search paths. |
| S4 / FM8–9, FM12 | Fixed coordinator classification of network codes and fetch failures as offline, plus a 40-second heartbeat during model warmup with abort/finally cleanup. Tests simulate 160 seconds, deny a competing claim and verify release, timer cleanup and redaction. The proposed Promise.race unhandled rejection mechanism is disputed because race installs rejection handlers on its inputs. Lane B tested late rejection and handled terminal progress in the worker and status service. |
| S5 / FM10 | Fixed. Restart creates a fresh cancellation controller and resets scheduling state. Old continuations check their original signal. Singleton subscriptions survive restart and query inference is independent of background cancellation. Tested dispose, restart, manual rebuild and query on the same instance. |
| S6 / FM11 | Fixed. Memory reconciliation checks both directions and deletes up to 32 orphans at a time through fenced publication with a live rowid recheck. A manual rebuild with 34 orphans retains the one valid vector. |
| M1 | Fixed in CLI thoth-runtime. Runtime starts and disposes maintenance, with no startup on the oneshot tier. Covered by the CLI tier spec. |
| M2 | Fixed. Disk checks reserve incremental WAL, weights and a rolling destination window capped at 65,536 rows. The existing backup and allocated WAL consume space already reflected in statfs. Tests cover 1 GiB available with a large WAL, low disk and dirty-row cleanup on owner invalidation. |
| M3 | Fixed. A mismatched representative is normalized under the lease before inference and the corrected hash is queued even behind the cursor. A late legacy hash reaches ready with one inference. |
| m1 | Fixed. An installed handle with no job is rebuilding. The diagnostics test then installs a ready job and verifies actual corruption detection. |
| m2 | Fixed. Busy handling checks the SQLite code and message. Tests cover SQLITE_BUSY_SNAPSHOT and SQLITE_LOCKED_SHAREDCACHE with opaque messages. |

## Changed files

- libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.spec.ts
- libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.ts
- libs/backend/memory-curator/src/lib/code-symbol.store.spec.ts
- libs/backend/memory-curator/src/lib/code-symbol.store.ts
- libs/backend/memory-curator/src/lib/code-vector-backfill.spec.ts
- libs/backend/memory-curator/src/lib/code-vector-backfill.ts
- libs/backend/memory-curator/src/lib/diagnostics.service.spec.ts
- libs/backend/memory-curator/src/lib/diagnostics.service.ts
- libs/backend/memory-curator/src/lib/memory.store.ts
- libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts
- libs/backend/memory-curator/src/lib/reembed-coordinator.ts
- libs/backend/persistence-sqlite/src/lib/migration-runner.ts
- libs/backend/persistence-sqlite/src/lib/migrations/0098_embedding_index_meta.ts
- libs/backend/persistence-sqlite/src/lib/sqlite-connection.realbinary.spec.ts
- libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts
- libs/backend/persistence-sqlite/src/lib/vector-index-registry.ts
- libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts
- libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts
- libs/backend/thoth-runtime/src/lib/boot-thoth-runtime.ts
- libs/backend/persistence-sqlite/src/lib/vector-maintenance.ts

## Focused verification

All checks ran serially with disposable HOME. Jest used the project config, --runInBand --coverage=false --runTestsByPath. CLI uses jest.config.cjs. The initial .ts config attempt did not find a config and was rerun with the actual path.

| Project | Suites | Passed |
|---|---|---:|
| persistence-sqlite | vector-index-registry, vector-index-schema.service, sqlite-connection.service, sqlite-connection.realbinary, migration-runner | 101 |
| memory-curator | reembed-coordinator, code-symbol.store, code-vector-backfill, memory-vector-backfill, diagnostics.service, memory.store, retention/memory-bot-retention.participant, code-vector-keys, memory.store.ownership | 243 |
| thoth-runtime | reembed-bridge, diagnostics | 12 |
| cli-engine | bootstrap/thoth-runtime | 21 |

All 377 tests passed across 17 suites. Focused npx tsc --noEmit --project runs passed for the four tsconfig.lib.json files. npx eslint on the 20 listed files exited 0 with six warnings, two store file lengths, three existing migration exception causes and a native-test probe assignment.

## Limits

The large WAL tests use sparse files and real SQLite connections on disposable fixtures. They exercise file length, pressure transitions and reader pinning. They do not benchmark replay of 1.8 GB of actual WAL frames or retirement of a production-sized 469k-row database. The worker still needs an exclusive SQLite writer window for atomic replacement. Native Node worker paths were exercised in Jest. Packaged Electron, VS Code and CLI were not launched. No live user database, builds, Nx, workspace verification wrappers or git writes were used.
