# Implementation Plan - TASK_2026_2422_0dcd

## Inputs and constraints

- Requirements used: `task-description.md` (Gate 1 approved, ACs 1.1-1.14, 2.1-2.10, 3.1-3.8),
  `parity-inventory.md` (rows 15-36), `context.md` (Antigravity on-disk layout), `decisions.md`
  (D1-D12; D8-D11 settle this plan's former open decisions), `review-arch.md` (Gate 2 round 1,
  7 findings applied — see Revision log). Review history `review-plan.md` / `review-plan-r2.md` was not re-litigated; the approved
  task description is the authority.
- Corrections applied (source wins over the task description):
  - The task description says Ptah `cli-lane` rows carry Ptah's session UUID. Source shows
    `cli-lane` rows use `sessionId: info.cliSessionId ?? runId` (`lane-completion-outcome.ts:229`)
    and `nativeThreadId` = `sdkHandle.getObservedNativeThreadId()`
    (`agent-process-manager.service.ts:4819`). Only `provider-session` chat rows carry Ptah's UUID
    as `session_id` with the native id in `native_thread_id`
    (`provider-session-turn-stream.ts:259`). The dedupe design below covers both.
  - Line numbers in the task description for the coverage write (`:673-683`) and live-first
    overlap (`:590-620`) are re-cited from current source: coverage upsert
    `session-stats-repository.ts:678`, live-first ownership `:593`, replay-first `:615`.
- Design handoff used: none (no `design-spec.md` / `design-handoff.md`). UI follows existing
  `usage-dashboard.component.html` patterns (`ptahBadge`, buttons) and the loaded
  `angular-frontend-patterns` skill (signals, `input()`, `computed()`, OnPush, pure view-model).
- Missing decision-critical input: none. The Antigravity identity question (ACP session id vs
  `brain/<conversationId>`) was resolved by the orchestrator against the real session store
  (`decisions.md` D8): they are equal; no fallback clause is built.

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| Collector contract is hard-typed to two ids | `usage-reconciliation.service.ts:16-23`; duplicate in `agent-sdk/.../usage-collector.interface.ts:12-19` | Widen `ReconciliationCollector.sourceId` in usage-analytics; agent-sdk's narrower type stays assignable, no agent-sdk change |
| Service takes exactly two collectors by token, stores `[claude, codex]` | `usage-reconciliation.service.ts:81-89` | Add an optional third injection (import collectors list) so existing tests and hosts compile unchanged |
| Discovery key schema caps source index at 1 | `usage-reconciliation.service.ts:55` (`source: max(1)`) | Must widen to `collectors.length-1`; appending keeps persisted keys valid |
| Roots/files come from `ReconciliationSources` only for Claude/Codex | `usage-reconciliation.service.ts:32-38,171,208` | New collectors carry their own `listRoots/listFiles`; `ReconciliationSources` and both hosts' factories stay unchanged |
| Byte accounting uses `next.byteOffset - cursor.byteOffset`; pass budget sums `result.bytes` | `usage-reconciliation.service.ts:263`, `:231-234` | A SQLite cursor is not bytes: add optional `consumedBytes` to the collect result and make `scanFile` count it |
| Grok live key falls back to file mtime when a record has no timestamp | `sources/grok.source.ts:59,72` | Replay keys must not reuse this shape verbatim (mtime changes on rewrite) |
| Summary already has a per-call deadline helper | `usage-summary.service.ts:72-75` (`takeBudget`) | Reuse it to bound per-repository worktree queries |
| Coverage reader parses the row as non-null integers | `session-stats-repository.ts:1066-1071` | Live columns are NULL for replay-only workspaces; the reader must return `null` instead of throwing |
| Budgets and timers | `usage-reconciliation.service.ts:47-54`; first pass `setTimeout(0).unref()` `:100-104` | Reused verbatim for AC 1.10/1.11 |
| `enqueue` deliberately no-op | `usage-reconciliation.service.ts:115-118` | Freshness trigger must be a separate, rate-limited refresh (D-6) |
| Cursor commit writes rows + cursor in one `BEGIN IMMEDIATE` | `usage-cursor-repository.ts:141-164` | Crash-safe resume (AC 1.11) holds for new collectors for free |
| Replay rows must be `producer:'transcript-replay'`, `source:'replay'` | `usage-cursor-repository.ts:38-54` | New collectors emit the same shape as Codex (`codex-rollout-usage.reader.ts:169-183`) |
| Cursor fields are generic (`byteOffset` safe integer, `lastEventKey`) | `usage-cursor-repository.ts:7-14,27-30` | SQLite collectors reuse `byteOffset` as a rowid high-water mark |
| Upsert key `(session_id,event_key,model_id)`, equal/older revision ignored | `session-stats-repository.ts:444-457,483` | Content-derived event keys give idempotent re-import (AC 1.4/1.5) |
| Event key owned by one producer | `session-stats-repository.ts:448-450` | Replay keys must be provider-prefixed so they never collide with `cli-lane` keys `${runId}:${completedAt}` (`lane-completion-outcome.ts:193`) |
| Read-time overlap only matches native id for Codex; other providers by `session_id` | `session-stats-repository.ts:38-57,60-62` | Extend with a native-id clause for grok/kimi-cli/opencode/antigravity |
| Live-first write ownership: non-Codex uses `session_id = ?` | `session-stats-repository.ts:593-598` (grep-verified) | Same extension at write time; else provider-session live rows never mark replay rows |
| Replay-first write path reuses `overlappingLiveUsageSql` | `session-stats-repository.ts:615-620` | Extending the SQL function fixes both orders |
| Coverage upsert widens on every billable write incl. replay | `session-stats-repository.ts:678` | Live coverage must be tracked separately (D-3) |
| Coverage reader | `session-stats-repository.ts:1066-1071` | Switch to live-only columns |
| Grok/Kimi lanes and Antigravity lanes use provider-session lane handle; `getObservedNativeThreadId = session.getSessionId()` | `grok-cli.adapter.ts:251`, `kimi-cli.adapter.ts:158`, `antigravity-cli.adapter.ts:401`, `provider-session-lane-handle.ts:889-891` | Lane `native_thread_id` = ACP session id for these three |
| OpenCode lane reports no native thread; session id via `getSessionId` | `opencode-cli.adapter.ts:956-978` (no `getObservedNativeThreadId`) | OpenCode lane identity is `session_id = cliSessionId`, `native_thread_id IS NULL` |
| Existing matchers already equate disk session id with ledger native id | Kimi `session-stats-repository.ts:882-906` (COALESCE native_thread_id, `detail_json.$.providerSessionThread.nativeSessionId`, session_id); Grok `:915-947` (`native_thread_id = ? OR session_id = ?`) | Grok/Kimi identity mapping is established precedent (Verified by precedent) |
| `native_thread_id` index exists | `session-store-migrations.ts:162` | Extended EXISTS stays index-backed |
| Migrations list ends at version 11 | `session-store-migrations.ts:220-231` | New migration is `S0012` |
| Workspace key normalised at write | `session-stats-repository.ts:526` (`ledgerWorkspaceKey`) | Collectors pass raw absolute cwd, like Codex |
| Repository totals + `DISTINCT worktree_path` | `session-stats-repository.ts:363-392` | Add grouped per-worktree query beside it |
| Summary live sources and ids | `usage-summary.service.ts:24-25,35-44` | Present-mode source list shrinks to Codex + Ollama stub |
| Grok reported-cost pricing reads the live Grok scan | `usage-summary.service.ts:194,471-519` | Re-feed from stored replay rows (D-5) |
| `claude-ledger` always `partial` | `usage-summary.service.ts:262-265` | Classified per D-7 |
| Repository payload slicing | `usage-summary.service.ts:275-298` (`slice(0, 1000)` at `:286`) | Extend with worktree totals; keep the yield |
| OpenCode reader opens `better-sqlite3` read-only via dynamic `require` | `sources/opencode.source.ts:11-12,33-34,90` | Precedent: usage-analytics may open foreign SQLite read-only with no new Nx edge |
| Grok disk layout, workspace decode, key | `sources/grok.source.ts:17-36,72` | Reuse in collector |
| Kimi index record `{sessionId, sessionDir, workDir}` | `sources/kimi.source.ts:17,26,116,151` | Workspace attribution for Kimi collector |
| `UsageSourceStatusSchema`, `UsageRepositoryTotalsSchema`, `UsageSummarySchema` are `.strict()` | `rpc-analytics.types.ts:42-77` | Additive optional fields only |
| Second consumer parses the same schema | `usage-vitals.cache.ts:95` | Parse test with a new-shape summary required |
| usage-analytics tags | `libs/backend/usage-analytics/project.json:6` (`scope:extension`, `type:feature`) | No new project or tag; collectors live in this lib |
| `registerUsageAnalytics` registers service singletons | `usage-analytics/src/lib/di/registration.ts:8-13` | Default import collectors are registered here, so both hosts get them without host edits |
| Hosts register tokens after `registerUsageAnalytics` | `phase-2-libraries.ts:300-317`; `cli-engine container.ts:737-754` | Only a `REFRESH` alias line is added per host |
| Analytics RPC handler calls `summarize` | `rpc-handlers/.../analytics-rpc.handlers.ts:57,109` | Refresh is requested from the summary service, not the handler (no new handler dependency) |
| Label bug | `usage-formatting.ts:135-140` | `.git` last segment → use parent segment |
| View-model coverage and partial | `usage-summary.view-model.ts:299-340` | Replace `claude-ledger`-only coverage with per-source classification |
| Chart unknown-day input | `stacked-bar-chart.component.ts:92,172,177,223,264,305` | Add a parallel "not recorded" input, distinct styling |

## Architecture decision

### D-1 Collector generalisation (AC 1.1, 1.10, 1.11)
- Requirement: import four new formats with the existing cursor, budget and timer machinery.
- Chosen: extend `ReconciliationCollector` into `ImportCollector` (adds `listRoots()`,
  `listFiles(root, startAfter?)`, optional `consumedBytes` in the result). Inject
  `USAGE_RECONCILIATION_TOKENS.IMPORT_COLLECTORS` (optional, default `[]`) and append to the ordered
  collectors list `[claude, codex, ...imports]`. One ordered discovery key; schema `source` bound
  becomes `collectors.length - 1`. Claude/Codex keep reading roots from `ReconciliationSources`.
- Evidence: `usage-reconciliation.service.ts:55,81-89,171,201-247`.
- Rejected: per-collector discovery keys with round-robin budgets — fairer on first run but
  rewrites the tested resume logic; Claude/Codex are already caught up on existing installs, so
  appended collectors start within the first pass. Rejected: four new hard tokens — repeats the
  two-token shape that this task is generalising.
- Effect: `usage-reconciliation.service.ts` modified; `ReconciliationSources` and agent-sdk /
  cli-agent-runtime collectors untouched.
- Failure: a collector whose root is missing marks its import status `missing` and is skipped
  (`isMissing` already exists `:57-60`); any other collector error is caught per root (`:242-245`)
  and recorded as that provider's `lastError`; other collectors continue.

### D-2 Cursor models (AC 1.4, 1.5, 1.9, 1.13)
- JSONL (Grok `updates.jsonl`, Kimi `agents/main/wire.jsonl`, Antigravity
  `brain/<id>/.system_generated/logs/transcript_full.jsonl` only — never `logs/chunks/**`):
  byte-offset cursor exactly as Codex (`codex-rollout-usage.reader.ts:119-128`), fingerprint =
  sha256 of first line, reset to 0 when fingerprint differs or `byteOffset > size`. Event keys are
  content-derived so a re-read after rewrite upserts instead of duplicating:
  Grok `grok:<session>:<prompt_id | "@" + line byte offset>:<model>` — never a timestamp, because
  `grok.source.ts:59` falls back to file mtime and the live key (`:72`) embeds it; a rewrite that
  keeps the first line would otherwise re-key every record. mtime is used only for
  `occurredAtMs` when the record has no timestamp;
  Kimi `kimi:<sessionId>:<record key used by kimi.source.ts>` (Assumption A-2);
  Antigravity `agy:<conversationId>:<step_index>`.
- SQLite (OpenCode `opencode.db`): `sourcePath` = db path, `byteOffset` = rowid high-water mark of
  a contiguous prefix of settled rows (message has completion time, or `time_created` older than
  1 h); unsettled rows are re-read next pass. Event key `opencode:<message id>`, revision = a
  monotonic value from the message (completion time ms) so updates upsert. Fingerprint = id of
  the lowest-rowid message; a mismatch or `MAX(rowid) < byteOffset` resets to 0. Opened
  `{ readonly: true, fileMustExist: true }` like `opencode.source.ts:34`, closed in `finally`,
  page size ≤ 500 rows, parameterised queries only. `consumedBytes` = rows × 512 (nominal) so the
  pass byte budget still bounds work. This only holds because `scanFile`
  (`usage-reconciliation.service.ts:263`) changes to
  `bytes += chunk.consumedBytes ?? Math.max(0, chunk.next.byteOffset - (cursor?.byteOffset ?? 0))`;
  JSONL collectors omit `consumedBytes` and keep today's accounting.
- Antigravity workspace map: `conversation_summaries.db` read-only, cached per pass keyed by
  file mtime; `workspace_uris` parsed with `fileURLToPath`; fallback `history.jsonl`
  `{conversationId, workspace}`. Conversations with no workspace and steps without token fields
  are skipped and counted.
- Rejected: `time_updated` cursor for OpenCode — column not verified in source.

### D-3 Coverage (AC 1.6, 3.1, 3.2)
- Chosen: (a) new table `usage_import_status` (one row per collector `source_id`): `state`
  (`importing|caught-up|missing|error`), `window_start_ms`, `first_pass_started_at_ms`,
  `caught_up_at_ms`, `last_pass_at_ms`, `last_error` (≤500 chars, no paths beyond provider root),
  `malformed_records`, `skipped_records`, `updated_at_ms`. `window_start_ms` is set once, on the
  first completed full pass, to `first_pass_started_at_ms − 90 days` (`IMPORT_HORIZON_MS`), and never
  moves later. A completed import therefore covers its 90-day window even with no usage on most
  days. (b) Live coverage: add `live_first_captured_at_ms` / `live_last_captured_at_ms` columns to
  `session_usage_coverage`; the write at `session-stats-repository.ts:678` updates them only from
  `source = 'live'` rows; `getWorkspaceCoverage` returns the live columns. Migration backfills them
  with one `GROUP BY` over live billable rows. Existing columns keep their current behaviour.
  Replay-only workspaces (e.g. existing Codex rollout rows) have a coverage row with both live
  columns NULL; `getWorkspaceCoverage` selects with
  `WHERE workspace_key = ? AND live_first_captured_at_ms IS NOT NULL AND live_last_captured_at_ms IS NOT NULL`
  and returns `null` when no row matches, so the existing non-null `coverageRowSchema`
  (`session-stats-repository.ts:1070`) never sees NULL and the summary's ledger `try` is not
  aborted for that workspace.
- Per-provider coverage start reported by the summary: Claude (`claude-ledger`) =
  `MIN(live_first_captured_at_ms, claude-jsonl window_start when caught up)`; each imported
  provider = its `window_start_ms` when caught up.
- Rejected: replacing the existing column values — destructive; rejected: per-workspace import
  coverage — imports examine all roots, so coverage is per provider.
- Test seam: AC 1.6 tests in `session-stats-repository.spec.ts` (old Grok replay leaves live
  coverage unchanged; replay-only workspace → `getWorkspaceCoverage` returns `null`, no throw) and
  `usage-summary.service.spec.ts` (caught-up 90-day window, usage only on day 80, no pre-coverage
  days; replay-only workspace still returns its ledger facts, top sessions and counts).

### D-4 Dedupe identity (AC 1.3), both write orders
- Replay rows: `sessionId = runId = nativeThreadId = <provider native session id>` (Grok session
  dir name, Kimi `sessionId`, OpenCode `message.session_id`, Antigravity `conversationId`).
- Extend `overlappingLiveUsageSql` with one clause for canonical providers
  `('grok','kimi-cli','opencode','antigravity')` and `live.producer IN ('cli-lane','provider-session')`:
  `live.native_thread_id = replay.native_thread_id OR (live.native_thread_id IS NULL AND live.session_id = replay.native_thread_id)`.
  The existing coverage-window guard (`:55-56`) still applies. Provider list is a fixed literal
  set built like `ALIAS_WHEN_CLAUSES` (no user input in SQL).
- Live-first write path (`:593-598`): for those providers, ownership becomes
  `native_thread_id = ?` with `first.nativeThreadId ?? first.sessionId` (cli-lane), or
  `first.nativeThreadId` (provider-session; skip when null).
- Replay-first path (`:615-620`) needs no change beyond the SQL function.
- Legacy `provider-session` rows that kept the native id only in `sessions.detail_json`
  (`:897-900`): migration `S0012` backfills `native_thread_id` from
  `json_extract(detail_json,'$.providerSessionThread.nativeSessionId')` where null, so the hot
  EXISTS stays index-backed and JSON-free.
- Antigravity: same rule (lane `native_thread_id` = ACP session id = `brain/<conversationId>`).
  Verified by the orchestrator against the real session store (`decisions.md` D8: cli-lane
  `native_thread_id` values equal agy brain directory names; a provider-session native id exists
  under `~/.gemini/antigravity-cli`). No workspace + time-window fallback clause is built.
- Rejected: rewriting replay `session_id` to the Ptah UUID — the importer cannot know it.

### D-5 Grok reported cost (AC 1.12)
- Chosen: the Grok collector stores disk-reported cost on replay rows (`knownCostMicroUsd`,
  `costAuthority: 'provider-reported'`). New repository method
  `getGrokReplayCostEvidence(workspaceKey, fromMs, untilMs)` returns, per unpriced live Grok row,
  the matched replay rows (same native id rule as D-4, inside the live coverage window, any
  `billable` value) with tokens and cost. `priceLedgerGrokTurns` consumes that instead of a disk
  read and keeps `coversGrokTurn` and the override shape unchanged.
- Rejected: keeping a live Grok scan only for pricing — violates AC 1.2.
- Live fallback (no repository) keeps the current code path.

### D-6 Freshness (AC 1.14)
- Chosen: `UsageReconciliationService.requestRefresh()` — non-blocking; if not running and the
  last pass ended ≥ 60 s ago (`REFRESH_MIN_INTERVAL_MS`), schedule `requestPass()` on an unref'd
  `setTimeout(0)`; otherwise no-op. Exposed by token `USAGE_RECONCILIATION_TOKENS.REFRESH`, injected
  optionally into `UsageAnalyticsService` and called fire-and-forget at the start of
  `summarize`. The summary never awaits it.
- Rejected: calling from `enqueue` (explicitly forbidden `:115-118`); calling from the RPC
  handler (adds a new handler dependency for the same effect).

### D-7 Source status semantics (AC 1.2, 1.7-1.9, 3.3-3.6)
- Present mode (`SessionStatsRepository` present): live sources are Codex and
  `CliSessionSource('ollama-cloud')` only. Grok, Kimi, OpenCode and Antigravity statuses come from
  `usage_import_status`. `usage_import_status.source_id` holds the collector id; the summary maps
  it to a provider id through one exported constant `IMPORT_STATUS_PROVIDER_IDS`
  (`grok-updates → grok`, `kimi-wire → kimi-cli`, `opencode-db → opencode`,
  `antigravity-transcript → antigravity`), defined once beside the collectors and used for every
  emitted `UsageSourceStatus.sourceId` (so `providerDisplayName`, `usage-formatting.ts:235-253`,
  resolves). An unknown collector id is ignored, not emitted.
  - no row / `importing` → `partial`, `reasonCode:'importing'`, `severity:'actionable'`, plus
    `coverageStart` once known.
  - `caught-up` → `complete`, `coverageStart` = window start day; with `malformed_records > 0` →
    `partial`, `reasonCode:'malformed-records'`, `malformedRecords`.
  - `missing` → `unavailable`, `reasonCode:'no-local-history'`, `severity:'info'`.
  - `error` (locked DB, driver missing) → `partial` when rows exist else `unavailable`,
    `reasonCode:'source-unreadable'`, `severity:'actionable'`, reason from `last_error`.
- `claude-ledger`: `complete` when nothing actionable (no time-budget, fact-limit or valuation
  partial); its permanent caveat text stays in `reason` with `reasonCode:'permanent-caveat'`,
  `severity:'info'`. Otherwise unchanged codes with `severity:'actionable'`.
- `ollama-cloud`: `unavailable`, `reasonCode:'no-dated-source'`, `severity:'info'`.
- Fallback mode (no repository): unchanged live behaviour; statuses get `severity` by the same
  mapping (`time-budget`/`fact-limit` → actionable; missing store → info).

### D-8 Worktree totals and paging (AC 2.1-2.10)
- Normalised key (SQL and TS, same rule): Windows-style path (`^[A-Za-z]:` or `\\` prefix) →
  `\` → `/`, lower-case, trailing `/` trimmed; other paths → trailing `/` trimmed only, case kept.
- Server: `getRepositoryWorktreeTotals(repositoryId, from, until, overrides)` groups billable rows
  by key, display path = `MIN(worktree_path)` in group, orders
  `knownCostMicroUsd IS NULL, knownCostMicroUsd DESC, tokens DESC, key`, `LIMIT 1000`, and returns
  `COUNT(DISTINCT key)` as the true total. `worktreePaths` is also de-duplicated by the same key.
- Paging is client-side (page size 10): the payload is already bounded (≤1000 worktrees per
  repository, ≤100 repositories, `rpc-analytics.types.ts:53,70`), the real case is ~91 rows, and
  server paging would add a new RPC method plus allowlist and surface-spec changes for no gain.
- Time budget: each repository's worktree query runs under `takeBudget(WORKTREE_TOTALS_BUDGET_MS)`
  (`usage-summary.service.ts:72-75`; a fixed constant, e.g. 2 s, combined with the handler
  signal), and the loop stops issuing worktree queries once the handler signal is aborted. The
  repository method accepts that `AbortSignal` and checks it before executing and between the
  count and rows statements (better-sqlite3 is synchronous, so the deadline bounds the sequence of
  repositories, not a single statement).
- Failure: per-worktree query errors, deadline expiry or abort leave `worktrees` absent and set
  `worktreeTotalsUnavailableReason` (deadline → "worktree totals stopped after their time budget";
  error → short error text); repository totals and `worktreePaths` are still returned.

## Component specifications

### 1. Analytics contract additions (shared)

- Ownership: first unit of the backend set; the frontend set (9-11) starts only after this lands.
- Purpose: carry worktree totals, true worktree count and status classification additively.
- Responsibilities: add to `UsageSourceStatusSchema` optional
  `severity: z.enum(['actionable','info'])`,
  `reasonCode: z.enum(['time-budget','fact-limit','importing','malformed-records','source-unreadable','no-local-history','no-dated-source','permanent-caveat','valuation-partial','source-failed'])`.
  New strict `UsageWorktreeTotalsSchema { path (1..4096), inputTokens, outputTokens,
  cacheReadTokens, cacheWriteTokens (count), knownCostMicroUsd count.nullable(), hasUnknownTokens }`.
  Add to `UsageRepositoryTotalsSchema` optional `worktrees: array(UsageWorktreeTotalsSchema).max(1000)`,
  `worktreeCount: count`, `worktreeTotalsUnavailableReason: string.max(500)`.
- Verified contracts: `rpc-analytics.types.ts:42-77`.
- Dependencies: zod only (existing).
- Integration: backend summary producer; dashboard view-model; `UsageVitalsCache` (`usage-vitals.cache.ts:95`).
- Failure: an older summary parses (all fields optional). A newer summary in an older renderer is
  rejected by `.strict()` — not supported (ships together), not claimed.
- Verification seam: shared schema spec (old and new shape both parse; unknown fields still
  rejected); `usage-vitals.cache` parse test with a new-shape summary.
- Files: MODIFY `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\shared\src\lib\types\rpc\rpc-analytics.types.ts`;
  MODIFY or CREATE its spec beside it (Assumption: locate existing spec with `ptah_search_files rpc-analytics*.spec.ts`).

### 2. Session store schema migration S0012 (persistence-sqlite)

- Purpose: storage for import status and live-only coverage; index-friendly dedupe identity.
- Responsibilities: `CREATE TABLE usage_import_status (...)` (D-3 columns, `source_id TEXT PRIMARY KEY`);
  `ALTER TABLE session_usage_coverage ADD COLUMN live_first_captured_at_ms INTEGER` and
  `live_last_captured_at_ms INTEGER`; backfill both from
  `session_usage_turns t LEFT JOIN sessions s` where `t.source='live' AND t.billable=1`, keyed by
  `COALESCE(s.ledger_workspace_key, t.workspace_key)` (same key expression as `:521-524`);
  backfill `native_thread_id` for `producer='provider-session'` rows from `sessions.detail_json`
  where null and `json_valid`.
- Verified: migration list `session-store-migrations.ts:220-231`; coverage table `:95-99`.
- Failure: migration runs in the existing migration transaction; failure aborts startup as for
  other migrations (no partial schema).
- Verification seam: migration spec (fresh DB and upgraded v11 DB with seeded live+replay rows).
- Files: MODIFY `...\libs\backend\persistence-sqlite\src\lib\session-store\session-store-migrations.ts`
  and its existing spec (locate via `ptah_search_files session-store-migrations*.spec.ts`).

### 3. SessionStatsRepository changes (persistence-sqlite)

- Purpose: dedupe, live coverage, per-worktree totals, import status read, Grok cost evidence.
- Responsibilities:
  - `overlappingLiveUsageSql` extended per D-4 (native-id clause only; no Antigravity fallback, D8).
  - Live-first ownership at `:593-598` extended per D-4.
  - Coverage upsert at `:678` additionally maintains live columns only for live rows; old columns unchanged.
  - `getWorkspaceCoverage` (`:1066`) returns live columns (field names unchanged for callers) and
    returns `null` when either live column is NULL (replay-only coverage row), per D-3.
  - `getRepositoryUsageTotals` de-duplicates `worktreePaths` by normalised key.
  - NEW `getRepositoryWorktreeTotals(repositoryId, fromMs, untilMs, overrides, signal?)` → `{ total, rows }` per D-8 (throws an abort error when `signal` is aborted before or between statements), using `overridesSql`, `analyticsInputSql`, `analyticsCostSql`, `billableAnalyticsUsageSql` (same as `:372-381`).
  - NEW `getUsageImportStatuses()` → validated rows of `usage_import_status`.
  - NEW `getGrokReplayCostEvidence(workspaceKey, fromMs, untilMs)` per D-5, bounded `LIMIT ANALYTICS_VALUATION_LIMIT`.
  - Export a pure `worktreePathKey(path)` helper for tests and the SQL `CASE` builder (one place).
- Dependencies: unchanged (`@ptah-extension/shared`, platform-core types).
- Integration: summary service (component 6); cursor repository (component 4) shares `writeEventInTransaction`.
- Failure: all inputs zod-validated as today; SQL parameterised; provider literals fixed.
- Quality: every aggregate keeps one `billableAnalyticsUsageSql` call so AC 1.3 holds across facts, top sessions, counts, repository and worktree totals.
- Verification seam: `session-stats-repository.spec.ts` — per provider (grok, kimi-cli, opencode, antigravity) × both write orders × {facts, top sessions, session/message counts, repository totals, worktree totals}: counted once; AC 1.6 coverage test; replay-only coverage row → `getWorkspaceCoverage` returns `null` without throwing; worktree dedupe (`C:/a` vs `C:\A\`, POSIX case-distinct kept apart); unpriced sorted last; pre-aborted signal → worktree method throws abort. `usage-analytics/src/lib/repository-usage.spec.ts` is owned by this component: its hand-built fixture (`:6-17`, today only `sessions`, `session_stats`, `session_usage_turns`) gains `session_usage_coverage` with the live columns and `usage_import_status`, and its repository-totals case (`:44`) is extended for worktree totals and `worktreePaths` de-duplication.
- Files: MODIFY `...\libs\backend\persistence-sqlite\src\lib\session-store\session-stats-repository.ts`, `session-stats-repository.spec.ts`, `...\libs\backend\usage-analytics\src\lib\repository-usage.spec.ts`.

### 4. Cursor store import-status writes (persistence-sqlite)

- Purpose: persist per-collector import progress next to cursors.
- Responsibilities: add to `SqliteUsageCursorRepository` `loadImportStatus(sourceId)` and
  `saveImportStatus(sourceId, patch)` (upsert; `window_start_ms` written only when null). Widen
  `cursorSchema.byteOffset` semantics in a comment only (already a safe integer).
- Verified: `usage-cursor-repository.ts:91-165`.
- Integration: called by the reconciliation service through optional methods on `ReconciliationCursorStore` (keeps spec doubles valid, like `loadDiscoveryKey?` at `usage-reconciliation.service.ts:28-29`).
- Failure: write errors propagate to the pass's catch (logged; pass continues next time).
- Verification seam: cursor repository spec (window start set once, never moved later).
- Files: MODIFY `...\libs\backend\persistence-sqlite\src\lib\session-store\usage-cursor-repository.ts` and its spec (locate `usage-cursor-repository*.spec.ts`).

### 5. UsageReconciliationService generalisation (usage-analytics)

- Purpose: run Claude, Codex and four import collectors under one budgeted scheduler.
- Responsibilities: D-1 interface/ordering; discovery schema bound; `scanFile` byte accounting
  `bytes += chunk.consumedBytes ?? Math.max(0, chunk.next.byteOffset - (cursor?.byteOffset ?? 0))`
  (`:263`), so the pass budget at `:231-234` bounds SQLite collectors; per-cycle
  bookkeeping: on full-cycle completion (`discoveryKey = null`, `:248`), each collector without an
  error or pending file in this cycle → `caught-up` (first time: set window start); collectors with
  missing roots → `missing`; errored → `error` with a short reason; malformed/skipped counts
  accumulated from collector results (add optional `malformed`/`skipped` to the collect result).
  First observation of a collector → `importing` with `first_pass_started_at_ms`. `requestRefresh()`
  per D-6. New tokens `IMPORT_COLLECTORS`, `REFRESH` in `USAGE_RECONCILIATION_TOKENS`.
- Verified: `usage-reconciliation.service.ts:16-55,81-89,131-161,163-278`.
- Dependencies: unchanged imports; new collectors are injected.
- Integration: hosts (component 8); summary (component 6) via `REFRESH`.
- Failure: unchanged pass isolation; `stop()` also cancels a pending refresh timer.
- Quality: per pass ≤ `PASS_FILE_BUDGET`/`PASS_BYTE_BUDGET`/`PASS_DISCOVERY_BUDGET`, `yieldImmediate` between units (`:240,269`). A summary RPC during a pass completes within 24 s (test).
- Verification seam: `usage-reconciliation.spec.ts` — persisted legacy discovery key with `source: 1` still loads; appended collector processed after Codex; SQLite-style collector whose `next.byteOffset` advances by a small rowid delta but reports `consumedBytes` large enough that the pass stops at `PASS_BYTE_BUDGET` with a pending discovery key (fails against today's `:263` accounting); status transitions incl. the AC 3.5 importing lifecycle (no row → first observation `importing` with `first_pass_started_at_ms` → full cycle `caught-up` with window start set → later cycle keeps window start); refresh rate limit; restart resumes from committed cursor (AC 1.11).
- Files: MODIFY `...\libs\backend\usage-analytics\src\lib\usage-reconciliation.service.ts`, `usage-reconciliation.spec.ts`, `...\usage-analytics\src\index.ts` (export `ImportCollector` type).

### 6. Import collectors (usage-analytics)

- Purpose: one collector per format, producing `SessionUsageContribution` replay events.
- Responsibilities (shared rules): `producer:'transcript-replay'`, `source:'replay'`,
  `sessionId = runId = nativeThreadId = native id`, provider-prefixed content-derived `eventKey`,
  `workspaceKey = worktreePath = absolute cwd` (null when unresolved → skipped and counted),
  `billable: true`, cost only when the provider reports it. Never persist prompt/response text.
  - `GrokUpdatesCollector` (`sourceId:'grok-updates'`): roots `$GROK_HOME|~/.grok/sessions`;
    files `<encoded>/<session>/updates.jsonl` in sorted order with `startAfter`; parsing rules of
    `grok.source.ts:44-80`; reported cost stored provider-reported. Event key per D-2: `prompt_id`,
    else the line's starting byte offset from the chunk reader; never `timestampMs` (whose mtime
    fallback at `:59` changes on rewrite). The extracted shared parser returns the record's own
    timestamp separately from the mtime fallback so the collector can keep keys mtime-free.
  - `KimiWireCollector` (`'kimi-wire'`): root `~/.kimi-code`; files from `session_index.jsonl`
    (`kimi.source.ts:17,26`), workspace = `workDir`; parsing reused from `kimi.source.ts`.
  - `OpenCodeDbCollector` (`'opencode-db'`): one "file" (the db); D-2 SQLite cursor; field
    mapping of `opencode.source.ts:44-81` (`modelId = provider/model`, reported cost when > 0).
  - `AntigravityTranscriptCollector` (`'antigravity-transcript'`): root
    `~/.gemini/antigravity-cli/brain`; files `<id>/.system_generated/logs/transcript_full.jsonl`;
    only `source:'MODEL'` steps with token fields; workspace from D-2 map.
  - `IMPORT_STATUS_PROVIDER_IDS` (D-7): the single collector-id → provider-id table, exported from
    `collectors/index.ts`; each collector's `sourceId` is a key of it (typed so a new collector
    without a mapping fails typecheck).
  - Extract shared JSONL line reader (yields each line with its starting byte offset) (bounded chunk, partial-line cap like
    `codex-rollout-usage.reader.ts:63-64,193-198`) into one helper used by the three JSONL collectors.
  - Refactor parsing out of `grok.source.ts` / `kimi.source.ts` / `opencode.source.ts` into pure
    functions both the live source (fallback mode) and the collector call; no duplicated parsers.
- Dependencies: node `fs/promises`, `zod`, dynamic `better-sqlite3` (precedent `opencode.source.ts:33`), `platform-core` types. No new Nx edge.
- Failure: ENOENT/ENOTDIR → root missing; DB open failure → throw typed `SourceUnreadableError` (status `error`, retried next pass, AC 1.9/1.13); malformed lines counted (AC 1.8); oversized line discarded.
- Quality: reads bounded by `budgetBytes`; SQLite page ≤ 500 rows; handles closed in `finally`.
- Verification seam: one spec per collector with temp-dir fixtures: append, rewrite (fingerprint change → no duplicates after commit through a fake store), malformed lines, missing root, locked/missing DB, Antigravity chunk copies ignored, steps without tokens skipped, no-workspace conversation skipped. Grok: fixture with records lacking `timestamp`, `_meta.agentTimestampMs` and `prompt_id`, rewritten with the same first line and a new mtime → row count unchanged after re-import, keys contain no mtime.
- Files: CREATE under `...\libs\backend\usage-analytics\src\lib\collectors\`: `jsonl-chunk-reader.ts`, `grok-updates.collector.ts`, `kimi-wire.collector.ts`, `opencode-db.collector.ts`, `antigravity-transcript.collector.ts`, `antigravity-workspace-map.ts`, `index.ts`, and a `.spec.ts` per collector; MODIFY `sources\grok.source.ts`, `sources\kimi.source.ts`, `sources\opencode.source.ts` (extract pure parsers).

### 7. Usage summary changes (usage-analytics)

- Purpose: read imported providers from storage; classify statuses; worktree totals.
- Responsibilities: present-mode source list `[codex, ollama-cloud stub]` and matching ids;
  append import-derived statuses (D-7) for `opencode`, `grok`, `kimi-cli`, `antigravity` in the
  existing order, mapping `usage_import_status.source_id` through `IMPORT_STATUS_PROVIDER_IDS`
  only (emitted `sourceId` is always the provider id); remove present-mode use of `findWorkspaceGrokTurn`/`hasWorkspaceKimiTurn` live
  skip paths; re-feed `priceLedgerGrokTurns` from `getGrokReplayCostEvidence` (D-5); per-provider
  coverage (D-3); `claude-ledger` classification (D-7); per repository call
  `getRepositoryWorktreeTotals` after totals, inside the existing yield loop (`:289-293`), under a
  per-repository `takeBudget(WORKTREE_TOTALS_BUDGET_MS)` signal (D-8); set `worktrees`,
  `worktreeCount`, or `worktreeTotalsUnavailableReason` (timeout/abort and error both map here;
  once the handler signal is aborted, remaining repositories get the reason without a query);
  fire `requestRefresh()`.
  Fallback mode unchanged except `severity`/`reasonCode` tagging.
- Verified: `usage-summary.service.ts:19-44,194,255-300,423-440,471-519`.
- Failure: import status read failure → those four providers `partial` `source-failed`
  (actionable); worktree failure per D-8; abort honoured between repositories.
- Quality: no provider file IO in present mode (spy test on fs); RPC within 24 s.
- Verification seam: `usage-summary.service.spec.ts` (all summary/status behaviour lives here, not in `repository-usage.spec.ts`) — present mode never constructs/reads Grok/Kimi/OpenCode/Antigravity live sources; status mapping table; collector-id → provider-id mapping (a `grok-updates` status row is emitted as `sourceId:'grok'`, never `'grok-updates'`; unknown collector id not emitted); AC 3.5 importing-note lifecycle (no row → `importing`/actionable; `importing` with known window → `coverageStart` set; `caught-up` → `complete` and the importing note is gone); AC 1.12 (unpriced live Grok row priced from replay evidence); AC 1.6 two tests plus replay-only workspace keeps its ledger facts; repository worktree fields; worktree query exceeding its deadline (repository double that blocks past the budget or honours a pre-aborted signal) → `worktrees` absent, `worktreeTotalsUnavailableReason` set, repository totals present; fallback mode unchanged. Remove or port `cli-session.source` Antigravity stub usage.
- Files: MODIFY `...\libs\backend\usage-analytics\src\lib\usage-summary.service.ts`, `usage-summary.service.spec.ts`, `cli-session.source.ts` (Antigravity id remains only for fallback).

### 8. DI wiring (usage-analytics + both hosts)

- Purpose: both hosts resolve the service with new collectors and refresh alias.
- Responsibilities: `registerUsageAnalytics` registers `IMPORT_COLLECTORS` with a factory returning
  the four collectors (no host-specific dependency). Electron
  `phase-2-libraries.ts` and cli-engine `container.ts` each add
  `container.register(USAGE_RECONCILIATION_TOKENS.REFRESH, { useToken: UsageReconciliationService })`
  next to the TRIGGER line (`:317` / `:754`). `UsageAnalyticsService` injects `REFRESH` with
  `{ isOptional: true }` (pattern at `usage-summary.service.ts:39`).
- Failure: unregistered `REFRESH` → summary works without refresh.
- Verification seam: `surface-composition.spec.ts:65-75` extended to assert the service resolves and `REFRESH` resolves to the same singleton; `usage-analytics/src/lib/di/registration.spec.ts`; Electron `container.smoke.spec.ts` / `expected-resolvable.ts` if the token must be listed (Assumption: check `expected-resolvable.ts` lists `USAGE_RECONCILIATION_TOKENS`).
- Files: MODIFY `...\libs\backend\usage-analytics\src\lib\di\registration.ts`, `registration.spec.ts`; `...\apps\ptah-electron\src\di\phase-2-libraries.ts`; `...\apps\ptah-electron\src\di\expected-resolvable.ts` (if listed); `...\libs\backend\cli-engine\src\lib\container.ts`; `...\libs\backend\cli-engine\src\lib\surface-composition.spec.ts`.

### 9. Dashboard view-model and formatting (frontend dashboard)

- Purpose: pure derivation of coverage markers, status groups and worktree pages.
- Responsibilities:
  - `repositoryDisplayName`: last segment `.git` (case-insensitive) → parent segment; otherwise unchanged (AC 2.1).
  - `worktreePathKey` (same rule as D-8) and `worktreeLabel` (last path segment).
  - View-model repository entry gains `worktreeCount` (`worktreeCount ?? dedupedPaths.length`), `worktreeRows` (from `worktrees`, else de-duplicated `worktreePaths` sorted by path without numbers), `worktreeCapped` (count > rows), `worktreeUnavailableReason`.
  - Source classification: `actionableSources` and `infoSources`, using `severity` when present, else the legacy heuristic (complete → none; `time-budget`/`fact-limit` → actionable; `ollama-cloud`, reasons containing "missing"/"No dated local" → info; `claude-ledger` with only caveat text → info; other → actionable). `reasonText(source)` maps codes to plain sentences (AC 3.4), e.g. `time-budget` → "stopped after its 10 s time budget; totals may be low".
  - Range before coverage: a source with `coverageStart > fromDay` and not info → actionable entry "recorded since <day>".
  - `notRecordedDays: ('none'|'partial'|'full')[]` and `notRecordedProviders: string[][]` per chart day from relevant sources (non-info with `coverageStart`): full when every relevant source starts after the day, partial when some do.
  - `isPartial` = `actionableSources.length > 0` (replaces `status !== 'complete'`, AC 3.6); remove the `claude-ledger`-only `coverageStartDay` text in favour of per-source entries; keep "Usage before <day> was not captured" empty-state text.
- Verified: `usage-formatting.ts:135-140`; `usage-summary.view-model.ts:124,152-154,299-340`.
- Failure: absent fields → today's output (AC 2.9, 3.7).
- Verification seam: `usage-formatting.spec.ts:49` (+ `.git` cases); `usage-summary.view-model.spec.ts:627` older-summary cases plus new: severity mapping, legacy heuristic, markers full/partial/none, healthy Claude-only state has no markers and `isPartial` false.
- Files: MODIFY `...\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-formatting.ts`, `usage-formatting.spec.ts`, `usage-summary.view-model.ts`, `usage-summary.view-model.spec.ts`.

### 10. Dashboard components (frontend dashboard)

- Purpose: render compact worktree section, status lists and chart markers.
- Responsibilities:
  - CREATE `UsageWorktreeListComponent` (OnPush, standalone, dumb): `input.required` rows, count, capped, unavailableReason; internal `signal` expanded (default false) and page (10 per page); `computed` page slice and "Showing X-Y of N"; clamps page when rows shrink (AC 2.6) via `computed` over a stored page index, not an `effect`. Expand control is a `<button aria-expanded aria-controls>`; prev/next are buttons with accessible names, disabled at bounds. Rows: label, `title` = full path, tokens, cost or "unpriced/partial" marker using existing formatters. Capped note (AC 2.7); unavailable reason line (AC 2.8). Collapsed card height independent of row count (AC 2.10).
  - Repository card: heading `title` = full id; remove the always-visible raw id line (parity row 18); worktree section rendered only when count > 0, via the new component. State survives refresh because the component instance is keyed by `track repositoryId`.
  - Status area in meta row: visible list of actionable sources (`role="list"`, display name + plain reason, AC 3.3/3.8); header partial badge only when actionable exist; collapsed `<details>` "Info" for info sources.
  - Stacked bar chart: new `notRecordedDays` and `notRecordedProviders` inputs; distinct hatched marker class (not the unknown-day style), tooltip text "Not yet recorded: Grok, Kimi"; `aria` description per marked column.
- Verified: `usage-dashboard.component.html:2-24,149-203`; `usage-dashboard.component.ts:112-116,165-169`; `stacked-bar-chart.component.ts:92`.
- Failure: missing inputs default to empty arrays → no markers.
- Verification seam: `usage-dashboard.component.spec.ts` (update `:137-140` per AC 2.2; new collapsed/expanded/paging/keyboard; status list vs info; healthy state); new `usage-worktree-list.component.spec.ts`; `stacked-bar-chart.geometry.spec.ts` for marker geometry; template typecheck target.
- Files: CREATE `...\usage-dashboard\usage-worktree-list.component.ts`, `usage-worktree-list.component.spec.ts`; MODIFY `usage-dashboard.component.html`, `usage-dashboard.component.ts`, `usage-dashboard.component.spec.ts`, `stacked-bar-chart.component.ts`, `stacked-bar-chart.component.html`, `stacked-bar-chart.geometry.ts`, `stacked-bar-chart.geometry.spec.ts`.

### 11. Design-preview fixture (Electron e2e)

- Purpose: visual review input.
- Responsibilities: add a repository with `C:\projects\PtahCode\.git`, 25+ worktrees incl. `/` vs `\` duplicates, `worktrees` totals, one capped repository, statuses with actionable and info sources, and coverage start inside the range.
- Verified: `usage-dashboard.fixtures.ts:124-150`.
- Files: MODIFY `...\apps\ptah-electron-e2e\src\design-preview\usage-dashboard.fixtures.ts`.

## Integration architecture

- Data flow: provider logs/DBs → `ImportCollector.collect` (bounded) → `SqliteUsageCursorRepository.commit` (rows + cursor, one transaction) → `session_usage_turns` (replay) with overlap exclusion at write and read → `usage_import_status` updated by the service per cycle → `analytics:spendSummary` → `UsageAnalyticsService.summarize` (fires refresh, reads ledger facts, import statuses, worktree totals, Grok cost evidence) → `UsageSummarySchema` → dashboard view-model → components; `UsageVitalsCache` parses the same summary.
- State: cursors and import status live in the session store DB for the app's lifetime; refresh/idle timers are owned by the service and released by `stop()` (`apps/ptah-electron/src/di/container.ts:68-69`, `cli-engine container.ts:424`). Worktree expand/page state is per component instance, released with the view.
- External boundaries: provider files and foreign SQLite DBs are untrusted. Paths come only from fixed roots plus directory listings; every record is zod-parsed; numbers must be finite non-negative safe integers; strings length-capped by the cursor schema; foreign DBs opened read-only with `fileMustExist`; only usage fields persisted.
- Failure and rollback: each chunk commit is atomic; a crash loses at most the uncommitted chunk and re-reads it (content keys make it idempotent). Collector failure is isolated per root and surfaced as status. Migration is transactional.
- Observability: `logger.warn` per failed root (existing pattern `:244`); `usage_import_status.last_error` and counts surfaced as source statuses; degradation comments (`degradation-audit:`) on swallowed parse errors as the codebase requires (`codex-rollout-usage.reader.ts:239`).

## Architecture-level quality requirements

- Functional: ACs 1.1-1.14, 2.1-2.10, 3.1-3.8 each map to a verification seam above.
- Performance: summary RPC < 24 s with a pass running; present mode does zero provider file IO; per-pass budgets unchanged; SQLite pages ≤ 500 rows; worktree query ≤ 1001 rows per repository.
- Security: parameterised SQL; fixed provider literal sets; read-only foreign DB opens; no transcript content stored; error strings capped at 500 chars.
- Maintainability: no new Nx project or dependency edge; collectors in usage-analytics (`scope:extension`); parsers shared between live fallback and collectors; agent-sdk / cli-agent-runtime collectors untouched; no `vscode-core` additions beyond the existing logger import.
- Testability: both-write-order dedupe per provider across all aggregates; coverage independence; idempotent re-import after append/rewrite/restart; older-summary rendering in both consumers.

## Settled decisions

1. Antigravity dedupe identity — `decisions.md` D8: native id = `brain/<conversationId>`, verified
   read-only against `~/.ptah/state/sessions.sqlite` and `~/.gemini/antigravity-cli`. Native-id
   rule only; the workspace + coverage-window fallback is dropped (D-4, component 3).
2. `claude-ledger` becomes `complete` when only permanent caveats apply; caveat text stays in
   `reason` — `decisions.md` D9 (D-7).
3. Migration S0012 backfills `native_thread_id` on legacy `provider-session` rows from
   `sessions.detail_json` (derived identity column only) — `decisions.md` D10 (D-4, component 2).
4. Codex keeps its live scan; retiring it via the import-status path is a follow-up task —
   `decisions.md` D11.

## Assumptions

- A-1: Verified (`decisions.md` D8) — Antigravity ACP session id equals the `brain/<conversationId>` directory name.
- A-2: Kimi wire records expose a stable per-turn key already used by `kimi.source.ts`. Check: read `kimi.source.ts:116-160` key construction; if none, use `kimi:<sessionId>:<timestamp>:<model>`.
- A-3: OpenCode `message.data.time.completed` marks settled messages. Check: `opencode.source.ts` zod schema around `:40-80`; else settle by age only.
- A-4: `expected-resolvable.ts` may need the `REFRESH` token. Check by reading it.
- A-5: Canonical provider ids are `grok`, `kimi-cli`, `opencode`, `antigravity` (`usage-attribution.ts:28-29`, `EXTERNAL_SOURCE_IDS` `usage-summary.service.ts:25`). Check `canonicalUsageProviderId('opencode', ...)`.
- A-6: `provider-session` rows carry coverage windows; if null, the overlap treats them as unbounded and may hide outside-Ptah turns of the same native session. Check `provider-session-usage-capture.ts:42-72`; if absent, set `coverageStartMs/EndMs` from turn start/end there (agent-sdk, small change).

## Team-leader handoff

- Recommended executors: backend-developer for components 1-8 — component 1 (shared contract) is the backend set's first unit, since both sides compile against it (SQL, migrations, scheduler, DI follow); frontend-developer for components 9-11 (Angular signals, a11y), starting only after component 1 lands; senior-tester for the cross-aggregate dedupe matrix and AC 1.6 tests.
- Complexity: HIGH — four foreign formats, read/write-path SQL changes in a hot aggregate, a migration, scheduler generalisation, and new UI with paging and coverage markers.
- Dependencies and ordering: 1 first (owned by the backend set) and before 7 and 9-11; 2 before 3 and 4; 3 and 4 before 5 and 7; 6 before 7 (`IMPORT_STATUS_PROVIDER_IDS`) and before 8's factory. Frontend 9-11 depend only on 1. (A-1 is verified, D8; no pre-step.)
- Parallel-safe work: backend set {1,2,3,4,5,6,7,8} (libs/shared/** contract, libs/backend/**, apps/ptah-electron/src/di/**) and frontend set {9,10,11} (libs/frontend/dashboard/**, apps/ptah-electron-e2e/**) are file-disjoint after 1 lands. Within backend, 6 (new `collectors/` files + source parser extraction) is disjoint from 3/4 (persistence-sqlite).
- Files affected:
  - CREATE: `libs/backend/usage-analytics/src/lib/collectors/{jsonl-chunk-reader,grok-updates.collector,kimi-wire.collector,opencode-db.collector,antigravity-transcript.collector,antigravity-workspace-map,index}.ts` + specs; `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-worktree-list.component.ts` + spec.
  - MODIFY: `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts`; `libs/backend/persistence-sqlite/src/lib/session-store/{session-store-migrations,session-stats-repository,usage-cursor-repository}.ts` + specs; `libs/backend/usage-analytics/src/lib/{usage-reconciliation.service,usage-summary.service,cli-session.source}.ts`, `usage-reconciliation.spec.ts`, `usage-summary.service.spec.ts`, `repository-usage.spec.ts`, `sources/{grok,kimi,opencode}.source.ts`, `di/registration.ts` + spec, `src/index.ts`; `apps/ptah-electron/src/di/phase-2-libraries.ts` (+ `expected-resolvable.ts` if needed); `libs/backend/cli-engine/src/lib/{container,surface-composition.spec}.ts`; `libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.spec.ts` (new-shape parse test; locate spec); `libs/frontend/dashboard/src/lib/components/usage-dashboard/{usage-formatting,usage-summary.view-model,usage-dashboard.component,stacked-bar-chart.component,stacked-bar-chart.geometry}.ts`, `usage-dashboard.component.html`, `stacked-bar-chart.component.html` + specs; `apps/ptah-electron-e2e/src/design-preview/usage-dashboard.fixtures.ts`.
  - Possibly MODIFY (A-6): `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts`.
- Verification points (per CLAUDE.md, inner loop only; lanes use focused jest/tsc/eslint):
  - `npm run verify -- --related -p shared,persistence-sqlite,usage-analytics,cli-engine,ptah-electron,dashboard,chat`
  - `npm run verify -- -t lint,typecheck -p shared,persistence-sqlite,usage-analytics,cli-engine,ptah-electron,dashboard,chat`
  - `npm run verify -- -t typecheck-templates -p ptah-extension-webview` after template changes.
  - Confirm: `surface-composition.spec.ts` resolves the service in the CLI host; Electron container smoke spec passes; no new entries in Nx project graph edges for usage-analytics; Electron design-preview visual review of the repository card, status list and chart markers.

## Revision log (Gate 2 round 1)

- F1 (Blocking, replay-only coverage rows): Codebase evidence (coverage reader row); D-3 (b) reader `WHERE live_* IS NOT NULL` → `null`, test seam; Component 3 responsibilities + verification seam; Component 7 verification seam (replay-only workspace keeps ledger facts).
- F2 (Serious, `consumedBytes` unused): Codebase evidence (byte accounting row); D-2 SQLite paragraph; Component 5 responsibilities (`scanFile` formula) + verification seam (budget-bound test that fails on today's accounting).
- F3 (Moderate, Grok mtime in key): Codebase evidence (Grok mtime row); D-2 Grok key (`prompt_id` else line byte offset); Component 6 Grok collector, shared JSONL reader (yields byte offsets), verification seam (no-timestamp rewrite fixture).
- F4 (Moderate, worktree totals time budget): Codebase evidence (`takeBudget` row); D-8 time budget + failure mapping; Component 3 method signature (`signal?`) + seam; Component 7 responsibilities + seam (deadline → `worktreeTotalsUnavailableReason`, repository totals kept).
- F5 (Moderate, component 1 unassigned): Component 1 ownership line; Team-leader handoff executors, ordering, parallel-safe sets.
- F6 (Minor, collector-id mapping + AC 3.5): D-7 `IMPORT_STATUS_PROVIDER_IDS`; Component 6 responsibilities; Component 7 responsibilities + seam (mapping test, AC 3.5 importing-note lifecycle); Component 5 seam (importing → caught-up transitions); handoff ordering (6 before 7).
- F7 (Minor, `repository-usage.spec.ts` ownership): Component 3 seam + files (fixture gains `session_usage_coverage` live columns and `usage_import_status`); Component 7 files/seam (summary behaviour in `usage-summary.service.spec.ts` only).
- Orchestrator decisions D8-D11: Inputs (missing input → none); D-4 Antigravity (fallback dropped, verified); Component 3 (no fallback); "Decisions needing the orchestrator" replaced by "Settled decisions"; A-1 marked Verified.
