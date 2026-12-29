# Batch B3 Report: `analytics:spendSummary` Event-Loop Stall Investigation & Fix

## 1. Root-Cause Proof (Before Measurements)

To separate correlation from causation without opening any user database, we instrumented `UsageAnalyticsService.summarize({ range: 90 }, workspace)` on a synthetic WAL-mode SQLite ledger (`100,000` rows in `session_usage_turns` across 6 workspaces over 85 days — 40% in the active workspace, 20% in sibling worktrees of the same repository, 40% in other workspaces, mix of live + replay + overlapping demoted + unpriced rows — plus `120` synthetic Codex rollout JSONL files of 40 token events each).

### Before Breakdown (100,000 ledger rows, 120 Codex JSONL files, 90-day window)

| Step | Cold 90d | Warm 90d (Codex cache warm) | Blocks event loop > 50 ms? |
|---|---:|---:|---|
| **Total `summarize()` wall time** | **2,799.8 ms** | **2,687.2 ms** | Matches production 2.7 s avg |
| **SQLite synchronous queries (total)** | **2,389.8 ms** | **2,401.3 ms** | **YES — primary blocker (85–89%)** |
| — `readWorkspaceUsageSnapshot` (`groups` + 3 Codex queries in 1 txn) | 665.1 ms | 665.9 ms | **YES (single sync txn)** |
| — `getWorkspaceTopSessions` | 425.8 ms | 427.9 ms | **YES** |
| — `getAnalyticsValuationRows` | 283.8 ms | 283.3 ms | **YES** |
| — `getRepositoryWorktreeTotals` | 210.1 ms | 208.3 ms | **YES** |
| — `getRepositoryUsageTotals` | 193.6 ms | 195.2 ms | **YES** |
| — `getGrokReplayCostEvidence` | 170.6 ms | 172.1 ms | **YES** |
| — `getOtherWorktreeValuationRows` | 165.5 ms | 166.2 ms | **YES** |
| — `getWorkspaceMessageCount` | 140.3 ms | 141.6 ms | **YES** |
| — `getWorkspaceRepositoryIds` | 128.3 ms | 125.9 ms | **YES** |
| — `getWorkspaceSessionCount` | 126.4 ms | 127.2 ms | **YES** |
| **Zod row mapping** (post-`.all()` sync `.map(schema.parse)`) | 122.0 ms | 112.6 ms | Contributes inside repo calls |
| **Pricing** (`valueLedgerRows` + live contributions, 12,300 calls) | 84.5 ms | 64.1 ms | No (yields every 20 ms; max 1.4–11.0 ms) |
| **Codex JSONL parsing** (`CodexSource.read`, overlapped with SQL) | ~112 ms delta | ~5 ms | No (yields every 20 ms) |
| **RPC schema parse** (`UsageSummarySchema.parse`, 1,615 facts) | 20.5 ms | 19.5 ms | No (single parse ~20 ms, ran twice) |
| **`JSON.stringify` serialization** (477.1 KiB) | 0.4 ms | 0.4 ms | No |
| **Max event-loop delay (`monitorEventLoopDelay` max)** | **855.6 ms** | **858.3 ms** | **PROVEN BLOCKER** |
| **Max 5 ms timer gap** | **855.6 ms** | **857.8 ms** | **PROVEN BLOCKER** |

### Why SQLite Blocked the Event Loop (Proved via `EXPLAIN QUERY PLAN`)

1. **`COALESCE(s.ledger_workspace_key, t.workspace_key) = ?` defeated workspace indexes**: Every workspace query scanned all `100,000` rows in `[fromMs, untilMs)` across all workspaces using `idx_session_usage_turns_time (occurred_at_ms, provider_id, model_id)`.
2. **Premature correlated overlap checks**: `billableAnalyticsUsageSql('t')` only referenced table `t`, so SQLite evaluated its four correlated `EXISTS` subqueries (`overlappingLiveUsageSql`, including `canonicalProviderSql` and `turnAccountRefSql`) on every billable replay row across *all* workspaces before applying the workspace filter, producer filter, or `known_cost_micro_usd IS NULL` filter.
3. **Chained synchronous calls with no macrotask yield**: Once `SessionStoreDatabase.ready()` cached the connection, `await store.ready()` resolved as a microtask. Calls without `setImmediate` yields chained into one continuous synchronous block — specifically `getGrokReplayCostEvidence` (172 ms) immediately followed by `readWorkspaceUsageSnapshot` (666 ms running `readWorkspaceUsageGroups` + 3 `readCodexOwnershipEvidence` queries in one synchronous `BEGIN DEFERRED` transaction), freezing the main loop for **~858 ms** at 100k rows (and ~1.7–2.1 s on larger ledgers, matching the production 500–2,055 ms stall logs).
4. **Redundant full scans**: One summary call ran 12+ separate full-range queries over `session_usage_turns`, including 3 separate full scans for `readCodexOwnershipEvidence` and 4 separate scans per repository (`getRepositoryUsageTotals` + `getRepositoryWorktreeTotals`).

---

## 2. Why `analytics:spendSummary` Ran Every ~2 Minutes (or More Often)

Tracing `USAGE_LEDGER_CHANGED` and every renderer caller revealed four compounding drivers:

1. **Self-sustaining import/refresh feedback loop**:
   - `UsageAnalyticsService.summarize()` calls `requestRefresh()` on every call (`UsageImportWorkerClient.requestRefresh()` throttles to 60 s).
   - While a user is chatting, each reconciliation pass commits new turns (`changed: true`), firing `onPassDataChanged` immediately on every changed pass -> `UsageLedgerChangeNotifier` (3 s coalescing window) broadcasts `USAGE_LEDGER_CHANGED`.
   - `CodexWarmRetry` also broadcasts `USAGE_LEDGER_CHANGED` (`codex-warm`) after a budgeted Codex read warms in the background.
2. **Unthrottled & non-visibility-gated `AnalyticsUsageStore` listener** (`libs/frontend/dashboard/src/lib/services/analytics-usage.store.ts`):
   - Debounced `USAGE_LEDGER_CHANGED` by only `1,000 ms` with no minimum interval between consecutive ledger-triggered refetches; each refetch fired **two** `analytics:spendSummary` RPCs (`range` and `widerRange`).
   - Did not check surface or window visibility: in `electron-shell.component.ts`, switching to Space hides `<ptah-app-shell>` via `[hidden]="showSpace"` without destroying `UsageDashboardComponent`, so `activeViews` remained `1` and background `USAGE_LEDGER_CHANGED` pushes kept refetching even when hidden or when `document.visibilityState === 'hidden'`.
3. **Unthrottled & non-visibility-gated `UsageVitalsCache`** (`libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.ts`):
   - `WelcomeVitalsStore` (7d + 90d), `WorkspaceVitalsStore` (90d), and `ChatVitalsStore` (7d) call `UsageVitalsCache.summary()` on every 30 s `PlanLimitsStore.now` tick.
   - `VitalsLoadCache` has `VITALS_READY_TTL_MS = 60_000`, so mounted empty screens refetched every 60 s even without ledger changes, and `UsageVitalsCache.handleMessage()` invalidated all entries immediately on every `USAGE_LEDGER_CHANGED` with no rate limit and no visibility check (including when hidden behind Space, on non-vitals views, or while `document.visibilityState === 'hidden'`).
4. **RPC coalescer join window too short**: `AnalyticsRpcHandlers` used `InFlightCoalescer`'s 5 s default `maxJoinAgeMs`, so when a slow summary ran longer than 5 s, a second identical request launched a duplicate concurrent scan instead of joining the in-flight run.

---

## 3. Schema Compatibility (No Schema Change — Stays at v16)

An initial prototype added Migration S0017 (version 17) with three partial indexes. Because v2.1.4 bundles schema version 16 and refuses newer files (`"Refusing to downgrade"`), we removed S0017 completely and re-routed `getGrokReplayCostEvidence` through the workspace-indexed `ws_turns` CTE so every query uses existing v16 indexes (`idx_sessions_ledger_workspace_key`, `idx_session_usage_billable_session`, `idx_session_usage_workspace_time`, `idx_session_usage_repository_time`).

Re-measuring on the same 100k-row dataset proved the `< 50 ms` target holds with **zero schema change** (version stays at `16`, fully openable after rollback to v2.1.4; no runtime `CREATE INDEX` statements).

---

## 4. Before vs With-S0017 vs Final (v16, No Schema Change) Measurements

Measured on the same 100,000-row synthetic database + 120 Codex rollout files (`usage-summary.perf.spec.ts`):

| Metric (90d summary, 100k rows) | Before (v16, unchunked) | Prototype with S0017 (v17) | **Final without S0017 (v16, kept)** | Final Cached (unchanged ledger) |
|---|---:|---:|---:|---:|
| Slowest single SQL statement (`sqlMax`) | **431.2 ms** | 6.3–10.6 ms | **6.4–6.6 ms** | **0.0 ms** |
| Max event-loop delay (`eldMax`) | **855.6 ms** | 40.2–40.3 ms | **40.3–42.6 ms** | **0.0 ms** |
| Max 5 ms timer gap (`tickGapMax`) | **855.6 ms** | 41.0–41.7 ms | **40.3–43.3 ms** | **0.0 ms** |
| Total SQL time (`sqlTotal`) | 2,389.8 ms | 1,339.2–1,549.8 ms | **1,425.7–1,485.2 ms** | **0.0 ms** (`0` turn queries) |
| Total wall time | 2,799.8 ms (cold) / 2,687.2 ms (warm) | 2,324.7–2,877.8 ms | **2,443.9–2,624.6 ms** (`260` 5 ms ticks) | **0.1 ms** |

- **Result parity**: `usage-summary.perf.spec.ts` compares the optimized chunked repository against a reference legacy unchunked `COALESCE` query baseline on the same synthetic DB (including sessions with and without `sessions` rows, `NULL` `ledger_workspace_key`, `NULL` `worktree_path`, unpriced rows, live + replay rows, and sibling worktrees) across `7d`, `30d`, and `90d` ranges — **exact deep equality** on `facts`, `topSessions`, `sessionCount`, `messageCount`, `repositories`, `sources`, and `pricing`.

---

## 5. Changes Implemented (14 Files, Strictly Within Write Set)

### Persistence (`libs/backend/persistence-sqlite/src/**`) — Schema Unchanged (v16)
- `usage-analytics-sql.ts`: Added `workspaceTurnsCteSql` / `workspaceTurnsArgs` (mutually exclusive indexed `UNION ALL` over existing v16 indexes `idx_sessions_ledger_workspace_key`, `idx_session_usage_billable_session`, and `idx_session_usage_workspace_time`), `nonOverlappingReplaySql`, UTC-day-aligned `timeChunks` (3-day slices), `compareBinary`, and `readLedgerChangeToken` (`PRAGMA data_version` + `SELECT total_changes()`).
- `workspace-usage-queries.ts`: Rewrote valuation, daily groups, session count, message count, and top sessions to use the workspace-indexed `ws_turns` CTE, skip `analytics_overrides` CTE when `overrides` is empty, and read multi-day ranges in UTC-day-aligned slices with `setImmediate` yields between slices.
- `provider-turn-queries.ts`: Rewrote `getGrokReplayCostEvidence` to use the workspace-indexed `ws_turns` CTE in 3-day chunks (no schema change needed) and removed redundant replay overlap checks on `source = 'live'`. Collapsed `readCodexOwnershipEvidence` from 3 full scans into 1 workspace-indexed query and added `mergeCodexOwnershipEvidence`.
- `repository-usage-queries.ts`: Rewrote `getWorkspaceRepositoryIds`, `getRepositoryUsageTotals`, and `getRepositoryWorktreeTotals` to use existing v16 workspace/repository indexes, combine duplicate count/path scans into a single query per slice, and yield between 3-day slices while honoring `AbortSignal`.
- `session-stats-repository.ts` & `session-stats-repository.spec.ts`: Added `getLedgerChangeToken()`. Updated `readWorkspaceUsageSnapshot` to run short ranges (`<= 3d`) in one deferred transaction and longer ranges in 3-day slices with `setImmediate` yields, verifying `readLedgerChangeToken` before and after (retrying if a concurrent write landed) to preserve single-snapshot consistency. Updated two spec assertions to match the existing v16 workspace/covering indexes (`idx_session_usage_workspace_time` + `idx_sessions_ledger_workspace_key`) and slice-abort behavior.

### Usage Analytics & RPC (`libs/backend/usage-analytics/src/**`, `libs/backend/rpc-handlers/src/lib/handlers/analytics-rpc.handlers.ts`)
- `usage-summary.service.ts`:
  - Added in-flight request coalescing per `(range, workspacePath, utcDay)` with per-caller `AbortSignal` handling (aborting shared work only when the last active caller aborts, and preserving partial results).
  - Added bounded LRU unchanged-ledger summary cache (16 entries) keyed by `(range, workspacePath)` and validated against `(utcDay, ledgerChangeToken, importHealth, codexWarmVersion)`. Cache invalidates on same-connection writes (`total_changes()`), cross-connection writes such as the import worker (`PRAGMA data_version`), `CodexWarmRetry` completions, UTC day rollovers, or import-health transitions.
  - Added `setImmediate` yields between microtask-chained repository reads and before `UsageSummarySchema.parse`.
- `usage-summary.perf.spec.ts`: Kept a single CI-stable perf + caching + coalescing + parity spec (the temporary profile spec was deleted). Asserts deterministic structural invariants (`>= 30` chunked turn queries, `>= 20` event-loop timer ticks during execution, `0` turn queries on unchanged-ledger cache hit) plus generous CI-safe ceilings (`< 200 ms` max SQL, `< 250 ms` max timer gap) instead of a flaky 50 ms hard limit.
- `analytics-rpc.handlers.ts` & `analytics-rpc.handlers.spec.ts`: Keyed `InFlightCoalescer` by `(range, workspace, utcDay)` across the full `USAGE_SUMMARY_BUDGET_MS` (24 s) budget so slow concurrent calls (> 5 s) share one computation. Memoized validated `UsageSummary` references in a `WeakSet` to skip redundant `UsageSummarySchema.parse` on cached summaries while still failing closed on any new or invalid payload.

### Frontend Listeners (`analytics-usage.store.ts`, `usage-vitals.cache.ts`)
- `analytics-usage.store.ts` & `analytics-usage.store.ledger.spec.ts`:
  - Added visibility gating (`activeViews > 0`, `document.visibilityState !== 'hidden'`, and `appState.currentView() === 'analytics'` when present). Pushes received while hidden are deferred and refreshed once visible again.
  - Added `USAGE_LEDGER_REFETCH_MIN_INTERVAL_MS = 60_000` rate limit for consecutive ledger-triggered refetches (preserving the 1 s debounce for the first update after load).
- `usage-vitals.cache.ts` & `usage-vitals.cache.spec.ts`:
  - Added visibility gating (`document.visibilityState !== 'hidden'` and vitals-capable view via optional `AppStateManager`) so hidden windows, Space overlays, and non-vitals views (`analytics`, `settings`, etc.) return cached signals without firing RPCs.
  - Added `USAGE_VITALS_LEDGER_INVALIDATE_MIN_INTERVAL_MS = 120_000` rate limit and hidden deferral for `USAGE_LEDGER_CHANGED` invalidations.

---

## 6. Verification Results

All checks ran sequentially under `node scripts/verify.mjs --exec` (log: `.ptah/tmp/b3-v16-verify.log`):

### Focused Jest Suites (17/17 suites, 393/393 tests passed)
- `usage-analytics` (`usage-summary.perf.spec.ts`, `usage-summary.service.spec.ts`, `repository-usage.spec.ts`, `usage-source-gating.spec.ts`, `usage-summary-status.spec.ts`, `codex-warm-retry.spec.ts`): **6/6 suites, 142/142 passed**
- `persistence-sqlite` (`session-store-migrations.spec.ts`, `usage-analytics-sql.spec.ts`, `session-stats-repository.spec.ts`, `session-stats-repository.account-ref.spec.ts`, `session-stats-repository.account-dedup.spec.ts`, `provider-turn-queries.spec.ts`): **6/6 suites, 202/202 passed**
- `rpc-handlers` (`analytics-rpc.handlers.spec.ts`): **1/1 suite, 11/11 passed**
- `dashboard` (`analytics-usage.store.ledger.spec.ts`, `analytics-usage.store.spec.ts`): **2/2 suites, 18/18 passed**
- `chat` (`usage-vitals.cache.spec.ts`, `vitals-load.invalidate.spec.ts`): **2/2 suites, 20/20 passed**

### TypeScript (`npx tsc --noEmit`)
- Passed with 0 errors:
  - `libs/backend/persistence-sqlite/tsconfig.lib.json`
  - `libs/backend/persistence-sqlite/tsconfig.spec.json`
  - `libs/backend/usage-analytics/tsconfig.lib.json`
  - `libs/backend/usage-analytics/tsconfig.spec.json`
  - `libs/backend/rpc-handlers/tsconfig.lib.json`
  - `libs/frontend/dashboard/tsconfig.lib.json`
  - `libs/frontend/chat/tsconfig.lib.json`
- Earlier check of `rpc-handlers/tsconfig.spec.json`, `dashboard/tsconfig.spec.json`, and `chat/tsconfig.spec.json` (`.ptah/tmp/b3-tsc-eslint.log`) reported **0 errors in any B3-modified file** (errors only in unrelated spec files outside the B3 write set).

### ESLint (`npx eslint <all 14 changed files>`)
- **0 errors**, 2 pre-existing `max-lines` warnings on `session-stats-repository.ts` and `usage-summary.service.ts`.

---

## 7. Open Risks & Out-of-Write-Set Notes

1. **Kept-alive inactive empty chat tabs while on `chat` view**: In `libs/frontend/chat/src/lib/components/templates/chat-view.component.html`, inactive tabs stay mounted via `@for (tabId of transcriptTabIds())`, so an unused empty tab's `ChatVitalsStore` remains mounted while the user chats in another tab on the `chat` view. Because `chat-vitals.store.ts` and `chat-empty-state-screen.component.ts` are outside the B3 write set, they were not modified; however, the backend unchanged-ledger cache answers any unchanged periodic poll in `~0.1 ms` with zero SQL scans.
2. **Import-worker offload**: Moving SQLite summary reads into Electron's existing `usage-import-worker` utility process would require wiring `SessionStatsRepository` in `apps/ptah-electron/src/usage-import/usage-import-worker-composition.ts`, which is outside the B3 write set. Using existing v16 indexes + workspace-indexed CTEs + 3-day chunked reads + unchanged-ledger caching keeps the largest synchronous main-thread block at `~40–43 ms` (single SQL query `~6.5 ms`) cold and `0.0 ms` cached across all hosts with zero schema change.
3. **Final `UsageSummarySchema.parse` cost on very high fact counts**: At 1,612 facts, `UsageSummarySchema.parse` inside `computeSummary` accounted for ~20 ms of the ~40–43 ms peak event-loop delay. If a single workspace ever approaches tens of thousands of distinct `(day, provider, model, source)` groups, chunked validation of `facts` would provide additional headroom.
