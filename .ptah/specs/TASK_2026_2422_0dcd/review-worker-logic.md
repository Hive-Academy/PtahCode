# Worker-phase logic review - TASK_2026_2422_0dcd

Range: `2429ce4976^..c8fa39d77e`. Read-only review; no specs were run. I read these in full: `usage-reconciliation.service.ts`, `usage-import-worker-runtime.ts`, `usage-import-worker-client.ts`, `usage-import-start.ts`, `usage-import-worker-composition.ts`, the worker entry, `usage-cursor-repository.ts`, `session-aggregate-rebuild.ts`, `prepared-statement-cache.ts`, `usage-source-gating.ts`, `opencode-db.collector.ts`, and the write path of `session-stats-repository.ts`. I read only parts of `usage-summary.service.ts` (`ledgerHoldsTurn`, the source loop), `usage-summary-status.ts` and `provider-turn-queries.ts`.

I did not read the Kimi, Grok and Antigravity collectors, `jsonl-chunk-reader.ts`, or the `usage-analytics-sql.ts` fragments beyond `overlappingLiveUsageSql`. Findings for those providers are therefore not covered.

## Summary

No Blocking defects. The data path is sound in design: the cycle-start watermark, the 10 min tail overlap, and sticky `caughtUpAtMs`/`lastPassAtMs` on errors are all correct. Three Moderate defects and several Minor ones remain.

## Verified as correct (checked, no finding)

- **S0013 partial indexes.**
  - Each index predicate (`source='live' AND billable=1`, plus `producer='codex-checkpoint'` for the run index) appears literally in every `INDEXED BY` branch of `overlappingLiveUsageSql` (`usage-analytics-sql.ts:97-118`), so SQLite can use the indexes.
  - Each branch leads with the indexed leading column.
- **`overlappingLiveUsageSql` rewrite.** I compared the split version with the old monolithic OR (`session-stats-repository.ts@2429ce4976^:65-88`) branch by branch. The result set is the same. The native-thread/session-id halves of the native-id rule split cleanly. The provider-equality and coverage predicates are kept in every branch.
- **Batched commit versus one-at-a-time.**
  - The session aggregate upsert and the `finalize_*` transitions are idempotent functions of the final row set, so the end state is equal.
  - The per-session provider id follows "last event touching the session wins", the same as before (`session-aggregate-rebuild.ts:125-132`).
  - No per-event step reads `session_stats`, so deferring the rebuild is safe.
- **Statement cache.** A closed connection is replaced by a new object, so its statements are dropped. better-sqlite3 re-prepares automatically on schema change. The cap bounds the one variable-shape statement.
- **`INDEXED BY` and the schema.** The schema is migrated on the main connection before the worker forks (`usage-import-start.ts:141-143`), and the runner refuses newer schemas. A missing index is not a realistic runtime path.
- **Corrupt discovery key.** `loadDiscoveryKey` is parsed in a try block, the key is cleared, and a new cycle starts (`usage-reconciliation.service.ts:~336-351`).
- **Worker lifecycle.**
  - Shutdown during `composing` is handled by the `stopping` state.
  - Dispose during the start delay clears the timer and the client.
  - Dispose during the `await init()` in `spawn` is guarded by the `disposed` re-check.
  - A stale child's `exit` and `message` events are ignored.
  - Backoff, the failure window and the healthy reset behave as documented.
- **Watermark race direction.** The import status is read before the ledger groups, so a commit in between only makes ledger and tail overlap. That overlap is deduped, not double counted.

## Findings

### M1 - Moderate - Worker shutdown closes the DB while a pass is in flight; the next `ready()` silently reopens it

- File: `usage-import-worker-runtime.ts:192-204`, `session-store-database.ts` (`close()` sets `database = null`; `ready()` reopens).
- Scenario:
  1. `shutdown` while a pass is awaiting `collector.collect`.
  2. The runtime calls `service.stop()`, then immediately `composition.close()` and posts `stopped`.
  3. The in-flight `scanFile` resumes and calls `cursors.commit`, which calls `store.ready()`.
  4. `ready()` opens a new connection and re-runs the migration runner.
  5. The commit executes on a connection nobody will close. `wal_autocheckpoint` is back at the default there.
  6. The entry calls `process.exit(0)` on `setImmediate` after `stopped`, so the exit usually wins the race. If it does not, the host kills the process after 2 s, possibly mid-write.
- Impact: usually benign (SQLite rolls back a killed write, per the comment in `shutdown.ts`). It still violates "shutdown ordering against SQLite close", and in the lost race it writes after the worker said it had stopped. Also, a failed read caused by close is recorded as `file:` failure via `recordImportError`, which would flip the import status to `error`. That write is itself a `ready()` reopen.
- Fix:
  - Have the runtime wait for the running pass before closing. For example, give the service `stop(): Promise<void>` that resolves when `running` is false.
  - Alternatively, make the worker composition's store throw once closed instead of reopening. Wrap `ready` so that after `close()` it rejects.
  - Either way, `scanFile` and `scan` should treat "stopped" as a clean abort, not as `failure`.

### M2 - Moderate - A reappearing provider stays `missing` for the whole first cycle

- File: `usage-reconciliation.service.ts:~503-508` (`completeCycle` unresolved branch: `state: stored?.state ?? 'importing'`). Also `observeImports`, which only writes `importing` when no row exists.
- Scenario:
  1. A provider's cycle completes as `missing` because its directory is absent.
  2. The user installs the provider. The next cycle sees its files, but the big history takes many 4 MiB passes. The collector is `unresolved` because of `cycleIncomplete` or `cycleErrors`, so `completeCycle` keeps `stored.state`, which is `missing`.
  3. `noteFileResult` and `clearImportError` only flip state out of `error`, never out of `missing`.
- Impact:
  - Antigravity is ledger-only, so its status stays "No local history found" (`usage-summary-status.ts:79`) while ledger rows already accumulate. The totals and the status contradict each other.
  - For gated providers, `caughtUpAtMs` stays null, so the live reader serves and totals are right. The status row is still wrong.
- Fix: when a collector has enumerated files (`cyclePresent`) and `stored.state === 'missing'`, save `{state: 'importing'}`. `importedProviderStatus` already treats `importing` with a null `caughtUpAtMs` as "importing".

### M3 - Moderate - A cycle resumed after restart forgets errors and incomplete files from before the restart

- File: `usage-reconciliation.service.ts:~125-131, 336-343` (`cycleErrors`, `cycleIncomplete`, `cycleEnumerated` and `cyclePresent` are memory-only; only the position and `cycleStartedAtMs` are persisted).
- Scenario:
  1. The cycle starts at T0. File A is skipped (read error, or left incomplete after the 4-pass cap).
  2. The app or worker restarts. The key resumes at file B, with `cycleStartedAtMs = T0`.
  3. The rest of the cycle succeeds. `completeCycle` sees no errors.
  4. The provider becomes `caught-up` with `lastPassAtMs = T0`, though file A was never read after T0.
  5. The tail only covers `T0 - 10 min` onward, so A's older rows are neither imported nor read live.
- Stored `error` states partly mitigate this: `erroredCollectors` is loaded and blocks completion until a read clears it. But a successful read of any other file clears it (`clearImportError` removes the key and deletes the collector from the set once no keys remain), and the `cycleIncomplete` case has no persisted trace at all.
- Impact: undercount of a provider's older rows until the next full cycle (15-60 min), and then again on every cycle if A keeps failing.
- Fix: persist `cycleIncomplete` and the unresolved flag in the discovery key (a boolean per collector). Or, on a resumed key, mark every collector at or before `key.source` as unresolved, so the first cycle after restart does not claim `lastPassAtMs = T0`.

### m1 - Minor - OpenCode: a page spent entirely on open-row re-reads is reported as complete

- File: `opencode-db.collector.ts:183-201`, with `usage-reconciliation.service.ts:~539`.
- When `limit - rowsRead <= 0` the code sets `more = true` and does not advance the scan. `scanFile` then sees an unchanged `byteOffset` and sets `complete = true`.
- The open-row re-read can eat the page only when the remaining pass budget is below about `open_rows * 512 B`. That is rare.
- If it happens, the cycle can be declared caught up with unread rows. They are older than the tail only if they were created more than 10 min before the watermark.
- Fix: return `consumedBytes` and let `scanFile` treat "no progress and `more`" as incomplete. Or guarantee at least one new row per chunk: `limit = Math.max(limit, openCount + 1)`.

### m2 - Minor - OpenCode: more than 50 open messages hold the scan with `more = false`

- File: `opencode-db.collector.ts:191-195`.
- The chunk is "complete", but rows after the held one are not read. Messages stay open at most 1 h, so the hold is bounded, but they are outside the tail if created more than 10 min before the watermark.
- Fix: report the file as incomplete (`more = true` with no offset change would also be misread, see m1). Better, add an explicit `incomplete` flag to `CollectResult` that feeds `cycleIncomplete`.

### m3 - Minor - Tail rows timed by file mtime are dropped until the next cycle

- File: `usage-summary.service.ts:381`.
- If the worker is `failed` or `backing-off`, such rows are never counted. The status note says "newer usage read live", which is not true for these rows.
- Fix: add a note when `health` is not `running`, or count them with a 'time-budget'-style partial status.

### m4 - Minor - Transient `SQLITE_BUSY` on a ledger commit is recorded as an import `error`

- File: `usage-reconciliation.service.ts:545-552` (`scanFile` catch), `usage-cursor-repository.ts:215`.
- `BEGIN IMMEDIATE` waits up to 5 s for a main-thread writer. A timeout becomes `File read failed (SQLITE_BUSY)` and flips `usage_import_status` to `error`, with the "Import retrying" note, until the next successful read.
- Impact: noise only; `caughtUpAtMs` and `lastPassAtMs` are kept.
- Fix: treat `SQLITE_BUSY` like `isFileChanged` (debug log, no `failure`).

### m5 - Minor - Coverage widening differs from per-event for sessions demoted later in the same batch

- File: `session-aggregate-rebuild.ts:150-157`.
- Widening now runs from the final billable rows. If a later event in the batch demotes replay rows of the same session, the coverage window no longer includes them. The per-event version widened first.
- Unsure whether coverage should include demoted rows. It only matters when a live row demotes replay rows of its own session id. Mention only for parity.

### m6 - Minor - `ROLLBACK` in a commit's catch can mask the original error

- File: `usage-cursor-repository.ts:229-232`, `session-stats-repository.ts:217-220`.
- If SQLite already rolled the transaction back (for example on disk full), `db.exec('ROLLBACK')` throws and replaces the real error, so `failureReason` reports a different code. It is not a new pattern, but the worker now makes it routine.
- Fix: wrap the rollback in its own try block.

### m7 - Minor - Summary reads are not snapshot-consistent with the worker

- File: `usage-summary.service.ts:244` vs `:382`.
- The ledger groups are aggregated before the tail's `ledgerHoldsTurn` runs. A worker commit between the two makes a tail row look held, so it is dropped, but the ledger sum had already been taken without it. The total is short by that row for one summary. The next summary is correct.
- Fix, if worth it: run the hold-checks and the ledger read in one read transaction, or accept it.

## Edge cases checked

| Case | Result |
| --- | --- |
| Shutdown during compose | OK (`stopping` state) |
| Dispose during start delay | OK |
| `init-failed` repeated 5 times in an hour | Respawn stops; health `failed` (summary notes "not running") |
| Roots changed mid-cycle | Handled by `roots` message; a new root sorting after the key is skipped this cycle, but the tail covers it |
| Empty or missing OpenCode DB | OK (`ENOENT` becomes `missing`) |
| Canonical ids (anthropic/claude, openai-codex/codex) in the S0013 queries | OK, same `canonicalProviderSql` on both sides |
| Dedupe `live` vs `any` | OK in design: live mode matches live rows only, tail matches all billable rows |

## Verdict: REVISE

M1 to M3 should be fixed before merge; the Minor findings are optional. I did not review the Kimi, Grok or Antigravity collectors or `jsonl-chunk-reader.ts`, so the "double or under count per provider" question is only covered for OpenCode and for the shared gating and dedupe logic.
