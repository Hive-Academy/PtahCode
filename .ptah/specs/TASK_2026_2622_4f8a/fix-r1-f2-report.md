# Fix Round 1 — Lane F2 Report (S5, M1, M3)

## Summary of Changes

All edits are strictly within the F2 write set (`libs/backend/persistence-sqlite/src/lib/session-store/**` with no schema/migration changes, `libs/backend/usage-analytics/src/**`, their specs, and this report).

Changed files:
- `libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts`
- `libs/backend/persistence-sqlite/src/lib/session-store/session-store-database.ts`
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts`
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts`
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts`
- `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts`
- `libs/backend/usage-analytics/src/lib/usage-summary.perf.spec.ts`

---

## Finding S5 — Usage summary blocks the main thread while the ledger is written

### Cause
`SessionStatsRepository.readWorkspaceUsageSnapshot` previously retried chunked reads on the primary connection at most twice (`MAX_CHUNKED_ATTEMPTS = 2`) when concurrent writes changed `readLedgerChangeToken`, and then fell back to a single synchronous `BEGIN DEFERRED ... COMMIT` transaction across the entire `[from, until)` range. On a 100,000-row 90-day ledger with concurrent writes between slices, both chunked attempts aborted early and the synchronous full-range fallback stalled the event loop (`eldMax = 287.6 ms`, `tickGapMax = 291.2 ms`, `sqlMax = 170.4 ms`).

### Change
- `libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts:16-25`: Added `ReadOnlyUsageConnection` and optional `UsageStore.openReadOnlyConnection?()`.
- `libs/backend/persistence-sqlite/src/lib/session-store/session-store-database.ts:38,65-122,152-160`: Added `SessionStoreDatabase.openReadOnlyConnection()` using the existing `dbPath` and `factory` (no factory changes needed outside `session-store/**`). It verifies `PRAGMA journal_mode` is `'wal'` (returning `null` for `:memory:` or non-WAL), enforces `PRAGMA query_only = ON` and `PRAGMA busy_timeout = 5000`, tracks active handles in `readOnlyConnections`, and closes them all on `SessionStoreDatabase.close()`.
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:138-145,216-360`:
  - Removed the synchronous full-range fallback completely.
  - Added optional `signal?: AbortSignal` to `readWorkspaceUsageSnapshot`.
  - For multi-slice reads (`chunks.length > 1`), prefers `store.openReadOnlyConnection?.()` and reads all UTC-day slices inside one `BEGIN DEFERRED` WAL read transaction across `setImmediate` yields (`readSnapshotOnReadOnlyConnection`), releasing the transaction and closing the connection in `finally` on completion, `AbortSignal` abort, slice error, or store disposal.
  - When a store cannot open a WAL read-only connection (`openReadOnlyConnection` absent or returning `null`), runs bounded retries (`MAX_CHUNKED_ATTEMPTS = 3`) with increasing `setTimeout` backoff (`25 ms * (attempt + 1)`, abort-aware) and throws `UsageSnapshotContentionError` (`code: 'USAGE_SNAPSHOT_CONTENTION'`) instead of running a full-range synchronous transaction.
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:55-62,113,470-475,557-583,771-790`:
  - Passes `signal` to `readWorkspaceUsageSnapshot`.
  - Tracks `lastCompleteSummaries` (LRU capped at 16) and, on `USAGE_SNAPSHOT_CONTENTION`, aborts pending source budgets and returns the matching previous complete summary marked `claude-ledger` `status: 'partial'` (`reasonCode: 'importing'`) without caching the fallback.

### Failing Spec First
1. `libs/backend/usage-analytics/src/lib/usage-summary.perf.spec.ts` — `reads one consistent 90d snapshot with zero discarded passes and bounded event-loop delay while another connection commits between slices (S5)`:
   - Before fix (`f2-red-perf`): failed at `expect(commitCount).toBe(30)` (`Received: 3`) because attempts 1 and 2 aborted on slice 1 and fell back to one 90-day synchronous query (`wall=2114.6ms sqlMax=170.4ms eldMax=287.6ms tickGapMax=291.2ms slices=3 commits=3`).
2. `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` — 3 new S5 specs (`reads multi-slice WAL snapshots in one read-only connection across yields without discarding passes on concurrent writes`, `releases the read-only snapshot connection on abort, slice error, and store dispose`, `never falls back to a full-range synchronous transaction when a fallback store has concurrent writes between slices`).
3. `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` — `returns the last complete summary marked as partial when snapshot contention prevents a consistent read (S5)`:
   - Before fix (`f2-red-service`): failed at `expect(second.facts).toEqual(first.facts)` (`Received: []`).

### Measurements (`usage-summary.perf.spec.ts`, 100k rows, 90d range, mid-flight commits between slices)

| Metric | Before Fix (`f2-red-perf`) | After Fix (`f2-usage-specs-final`) |
|---|---:|---:|
| Largest event-loop delay (`eldMax`) | **287.6 ms** | **24.6 ms** |
| Max 5 ms timer gap (`tickGapMax`) | **291.2 ms** | **24.6 ms** |
| Max single SQL statement (`sqlMax`) | **170.4 ms** (90d full-range sync fallback) | **6.8 ms** (3d slice) |
| Discarded passes | **2** (both chunked attempts discarded before full-range fallback) | **0** |
| Snapshot slices executed / mid-flight commits | 3 (`1 + 1 + 1` full-range) / 3 commits | **30** slices / **30** commits |
| Active connections after completion | 1 | **1** (`openedConns=3` across run, read-only connections closed) |
| Snapshot consistency | Full-range fallback blocked event loop | `summary.facts` and `summary.sources` equal pre-write `referenceLegacyRepository` snapshot; subsequent `summarize` reflects all 30 mid-flight commits |

Note on existing perf cache tests in `usage-summary.perf.spec.ts`: the two pre-existing cache/coalescing tests previously stubbed `UsagePricingService` with `getPricing: async () => null`, which left `pricing.source === 'unavailable'` because the synthetic model names are either unbundled or carry `cache_write_tokens = 800` (triggering `hasUnknownCacheCreationTtl`). Under M1, `pricing.source === 'unavailable'` is no longer cached, so those two test fixtures were updated to provide a mock catalog price (and range `90` in test 2 so target-workspace rows are in window) so they continue to verify unchanged-ledger caching and invalidation. All three existing parity checks (`7d`, `30d`, `90d` vs `referenceLegacyRepository`) pass unmodified.

---

## Finding M1 — Summary cache retains partial or stale data for the UTC day

### Cause
`UsageAnalyticsService.summarize` cached entries for the whole UTC day without a TTL (`CachedSummary` had no `storedAtMs`), and `hasTransientDegradation` in `computeSummary` checked only `time-budget` and `source-failed` on `sources`, omitting `valuation-partial`, repository `valuationPartialReason` / `worktreeTotalsUnavailableReason`, and `pricing.source === 'unavailable'`.

### Change
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:55,64-71,160-176`: Added `SUMMARY_CACHE_TTL_MS = 60_000` and `storedAtMs` on `CachedSummary`; expired entries (`now - cached.storedAtMs >= SUMMARY_CACHE_TTL_MS`) are deleted and recomputed.
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:757-791`: Excluded summaries from `summaryCache` whenever `checked.pricing.source === 'unavailable'`, any source has `reasonCode === 'valuation-partial'`, or any repository has `valuationPartialReason` / `worktreeTotalsUnavailableReason` (in addition to `time-budget` and `source-failed`).

### Failing Specs First (`f2-red-service` on `usage-summary.service.spec.ts`)
- `does not cache summaries with valuation-partial status (M1)`: failed `expect(repo.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(2)` (`Received: 1`).
- `does not cache summaries when pricing source is unavailable (M1)`: failed `expect(repo.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(2)` (`Received: 1`).
- `expires cached summaries after 60 seconds (M1)`: failed `expect(repo.readWorkspaceUsageSnapshot).toHaveBeenCalledTimes(2)` (`Received: 1`).

---

## Finding M3 — New caller can receive an earlier caller's aborted result

### Cause
In `UsageAnalyticsService.summarize`, when the last active caller aborted, `releaseCaller` called `entry.controller.abort()` while `entry` stayed in `this.inFlight` until `entry.promise`'s `.finally()` callback ran asynchronously. Any new caller arriving in that window joined the aborted `entry` and received its `time-budget` partial summary.

### Change
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:195-206`: In `releaseCaller`, when `aborted && entry.activeCallers === 0`, deletes `flightKey` from `this.inFlight` (when `this.inFlight.get(flightKey) === entry`) before calling `entry.controller.abort()`.

### Failing Spec First (`f2-red-service` on `usage-summary.service.spec.ts`)
- `removes the in-flight entry before aborting so a new caller does not receive the aborted result (M3)`: failed `expect(callCount).toBe(2)` (`Received: 1`).

---

## Verification Results (All Run After Final Edits)

1. **`persistence-sqlite` focused Jest specs** (`node scripts/verify.mjs --exec --task f2-sqlite-specs-final`, log `.ptah/tmp/f2-sqlite-specs-final.log`):
   - Command: `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-store.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-ref.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-dedup.spec.ts`
   - Result: **6/6 suites passed, 221/221 tests passed** (3.091 s).
2. **`usage-analytics` focused Jest specs** (`node scripts/verify.mjs --exec --task f2-usage-specs-final`, log `.ptah/tmp/f2-usage-specs-final.log`):
   - Command: `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.perf.spec.ts libs/backend/usage-analytics/src/lib/repository-usage.spec.ts libs/backend/usage-analytics/src/lib/usage-source-gating.spec.ts libs/backend/usage-analytics/src/lib/usage-summary-status.spec.ts libs/backend/usage-analytics/src/lib/codex-warm-retry.spec.ts`
   - Result: **6/6 suites passed, 148/148 tests passed** (28.373 s).
3. **TypeScript type-checks** (`.ptah/tmp/f2-types-lint.log`):
   - `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json` — **0 errors**
   - `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json` — **0 errors**
   - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` — **0 errors**
   - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json` — **0 errors**
4. **ESLint on changed files** (`.ptah/tmp/f2-types-lint.log`):
   - `npx eslint` on all 7 changed `.ts` / `.spec.ts` files — **0 errors** (2 pre-existing `max-lines` warnings on `session-stats-repository.ts` and `usage-summary.service.ts`).

---

## Open Risks

1. **Other multi-slice queries outside `readWorkspaceUsageSnapshot`**: `getWorkspaceTopSessions`, `getWorkspaceSessionCount`, `getWorkspaceMessageCount`, `getAnalyticsValuationRows`, `getGrokReplayCostEvidence`, `getRepositoryUsageTotals`, and `getRepositoryWorktreeTotals` read slice-by-slice with `setImmediate` yields on the primary connection rather than sharing the read-only WAL transaction. They do not block the event loop, though concurrent writes landing between `readWorkspaceUsageSnapshot` and `getWorkspaceMessageCount` can be observed in `messageCount` / `topSessions` (as observed in the S5 perf spec where `messageCount` reflected the 30 mid-flight commits while `facts` matched the pre-write WAL snapshot).
2. **`openReadOnlyConnection()` uses `this.factory(this.dbPath)` + `PRAGMA query_only = ON`**: Because `SqliteDatabaseFactory` in `libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts` takes only `(filePath: string)` and was outside the write set, `openReadOnlyConnection()` relies on `PRAGMA query_only = ON` after `SessionStoreDatabase.ready()` has opened and migrated the file in WAL mode rather than OS-level `O_RDONLY`. On a database directory where the primary connection already opened read-write, this is safe and enforces read-only queries in SQLite; if an external filesystem became read-only mid-session, `openReadOnlyConnection()` would fail to open and propagate the error unless `SqliteDatabaseFactory` adds a `readonly` flag in a future change.
3. **Long-held WAL read-mark during a slow summary**: Holding one WAL read transaction across all 30 slices prevents WAL checkpointing past that read-mark for the ~2.4 s duration of `readWorkspaceUsageSnapshot`, which is bounded by the RPC signal/deadline and released immediately on abort, error, or store close.
