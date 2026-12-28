# Phase 1 SQLite maintenance

The worker now tries to shrink a caught-up WAL, retention can reach later steps during sustained contention, and successful startup rotates pre-migration images. No changes were made to live data or backups.

## Files changed

Under `libs/backend/persistence-sqlite/src/lib/`

- `sqlite-connection.service.ts`
- `sqlite-connection.service.spec.ts`
- `backup.service.ts`
- `backup.service.spec.ts`
- `migration-runner.ts`
- `migration-runner.spec.ts`
- `migration-runner.timing.spec.ts`
- `wal-checkpoint/wal-checkpoint-worker-runtime.ts`
- `wal-checkpoint/wal-checkpoint-worker-runtime.spec.ts`
- `wal-checkpoint/wal-checkpoint-worker-protocol.ts`
- `wal-checkpoint/wal-checkpoint-scheduler.ts`
- `wal-checkpoint/wal-checkpoint-scheduler.spec.ts`
- `wal-checkpoint/wal-checkpoint-worker.ts`

Under `libs/backend/memory-curator/src/lib/retention/` (the requested retention exception)

- `retention-run-budget.ts`
- `retention-run-budget.spec.ts`
- `memory-retention.service.spec.ts`

No other libraries changed. Additional reads included CLAUDE.md, the task and context, the persistence Jest config, backup retention and integrity worker, session-store connection, checkpoint client, retention config, service and lifecycle, code-symbol.store.ts, search-worker.ts, and vscode-core's background-work-governor.ts.

## Largest tables

On 2026-12-16 the SQLite CLI was unavailable. Node better-sqlite3 opened `~/.ptah/state/ptah.sqlite` with `readonly: true`. The file listing showed about 2.3 GiB database and 606 MiB WAL at inspection time. The query measures allocated bytes by physical table including internal free space. It excludes separate indexes, freelist and WAL. Virtual-table storage appears as individual shadow tables.

```sql
SELECT name, pgsize, unused FROM dbstat
WHERE aggregate = 1
  AND name IN (SELECT name FROM sqlite_schema WHERE type = 'table')
ORDER BY pgsize DESC LIMIT 10;
```

| Table | Allocated bytes |
| --- | ---: |
| code_symbols_vec_vector_chunks00 | 1,253,650,432 |
| code_symbols | 367,550,464 |
| observation_queue | 195,469,312 |
| code_symbols_fts_data | 50,614,272 |
| code_symbol_files | 18,345,984 |
| task_specs | 13,504,512 |
| code_symbols_vec_rowids | 9,068,544 |
| code_symbols_vec_chunks | 6,946,816 |
| code_symbols_fts_docsize | 6,230,016 |
| memory_chunks_vec_vector_chunks00 | 3,149,824 |

## Retention

A governor timeout previously granted one minimum batch. The next busy check stopped the run, including after an empty queue scan. Ledger and reclaim checks without a batch kind could never proceed on timeout. This explains repeated partial runs even with no expired observations.

The first wait remains up to five seconds. During continued contention each step checks admission again with up to 250 ms of deferral, capped by remaining time. Row batches shrink to at most 50, ledger pruning runs once and reclaim retains its step and page caps. Existing cancellation, power, foreground, event-loop yields, row limits and 60-second deadline still apply. Large backlogs can span runs.

Read-only counts found 21,942 processed and 25,136 pending observations. A separate check found zero rows processed more than seven days ago. The existing default seven-day processed-row policy remains. Pending observations are preserved. CodeSymbolStore already handles stale roots, missing files and orphan vectors. No direct shadow-table deletes, task expiry or new memory deletion policy were added.

## Decisions

- Use a 64 MiB journal_size_limit on the main connection and checkpoint worker. Search and integrity sources open read-only. The session store uses a separate database. The limit applies on WAL reset and cannot cap active pinned frames.
- After a non-busy, nonnegative, fully copied PASSIVE result, attempt TRUNCATE once per five minutes per worker. Restore the worker's 1,000 ms schema timeout after the 250 ms lock wait. Retry later on busy to avoid a second blocking attempt. Debug logs distinguish both modes and include busy, log, checkpointed and elapsed milliseconds. Three consecutive busy truncations trigger one warning. Lock timeout does not bound disk I/O time.
- Keep two pre-migration rollback images using the existing filename matcher and rotation service. Rotation previously kept one and ran only on a successful backup before migration. It now runs after migration and vector catch-up, including current-schema boots. Preserve recovery points on migration failure or failed backup. Daily and reset counts are unchanged.
- Keep mmap_size at 256 MiB. This is a mapping ceiling. The snapshot provides no measurement of resident mapped pages or read latency at 64 MiB. The main connection documents the larger mapping for large-workspace reads. A reduction remains reversible after representative Electron RSS and read measurements.

## Verification

- Follow-up restored rotation start and finish logs after migration and verified ordering and isolated duration. Focused Jest ran all 42 persistence suites matching migration-runner, backup or openAndMigrate with 596 tests passed, 2 skipped and 0 failed. Changed-file diagnostics were clean and ESLint reported four existing warnings and no errors.
- Focused Jest with the persistence config, --runInBand --coverage=false --runTestsByPath and the five listed persistence specs passed 185 tests. A temporary SQLite database held a read snapshot during TRUNCATE, returned busy, skipped an early retry and reached zero WAL bytes on the next eligible poll. Scheduler tests verified debug logging and repeated-busy warning. Backup tests covered keeping two and rotation on current-schema boots.
- The same command with the two retention specs and --roots ../memory-curator/src/lib/retention passed 74 tests. The explicit root was needed because the persistence config otherwise skipped both files. The sustained-busy test completed ten minimum batches and reached ledger pruning.
- Changed-file ptah_get_diagnostics reported zero errors or warnings. npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json passed.
- npx eslint on the 15 changed TypeScript files reported zero errors and seven warnings on untouched assignments and error handling. @nx/enforce-module-boundaries skipped because the project graph was uncached. Ptah dependency indexing was still building during impact checks, so targeted Ptah searches supplied usage evidence.

## Remaining work

No live checkpoint, backup deletion, application restart, or Electron benchmark was performed. The live WAL can remain large while readers hold snapshots. Verify sustained disk usage and contention after rollout. A smaller main database is not guaranteed because most allocated space belongs to the active code index.

## Fix round 1

All five review findings were addressed. These changes supersede the earlier timing and logging descriptions.

1. **Retention under sustained contention.** After the initial deferral of up to 5 seconds, RetentionRunBudget allows 10 seconds of paced work before returning `governor-busy`. Slow batches and reclaim steps increase the next wait to at least one second or the measured duration, capped by the remaining budgets. The service uses the 64-page minimum for paced reclaim. Updated the configuration comment. The budget spec checks backoff and deadline clipping. The service spec verifies that a slow backlog stops early and an empty scan still reaches ledger prune and reclaim in steps of 64 and 1 pages. A synchronous SQLite call already in progress can finish past the deadline.
2. **WAL size and writer contention.** The worker checks the physical WAL size after a caught-up PASSIVE result. It skips TRUNCATE below 64 MiB or when size is unavailable and uses a 50 ms busy timeout for eligible attempts. The runtime spec checks one byte below the boundary, eligibility at the boundary, pragma order and a pinned SQLite reader. The busy timeout limits waiting for locks, not overall operation duration.
3. **Idle retry.** The worker throttle is 290 seconds, leaving 10 seconds of margin before the default idle poll. The SQLite test starts the worker at 300 ms, skips the 30-second retry and verifies a zero-byte WAL at 300 seconds after reader release.
4. **Checkpoint visibility.** The scheduler warns on the first worker failure and logs either mode at info from 500 ms. Both modes use `walFrames` and `checkpointedFrames`. Scheduler tests cover the first warning, both slow modes, fast debug logging and repeated busy warnings.
5. **Cleanup after TRUNCATE failure.** The worker guards timeout restoration before closing the connection. Runtime tests throw on TRUNCATE with both successful and failing restores, checking the original error, restore attempt and close.

### Focused verification

- Jest with the persistence-sqlite config, in-band execution, coverage disabled and explicit spec paths passed 194 tests in six persistence suites and 91 tests in three retention suites. Retention used `--roots ../memory-curator/src/lib/retention`. The suites covered the WAL scheduler and runtime, backups, migrations and timing, SQLite connection, retention budget, retention service and lifecycle service.
- `npx tsc --noEmit --project` passed for both libraries' tsconfig.lib.json files. ESLint passed on all nine TypeScript files edited this round. Ptah diagnostics reported zero errors and warnings.
- No live Electron benchmark or production database operations were performed. No matching SQLite or retention CLI skill was available.
