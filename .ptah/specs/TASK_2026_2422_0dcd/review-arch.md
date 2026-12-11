VERDICT: REVISE

# Gate 2 review — implementation plan (TASK_2026_2422_0dcd)

Read-only review of `implementation-plan.md` against the Gate-1 task description (32 ACs), with
source spot-checks. The plan is strong and traceable; the findings below need a plan change.

## Findings

1. **Blocking — live-only `getWorkspaceCoverage` throws on replay-only coverage rows.** (Component
   3, D-3; plan `:123-124`, `:253`.) Coverage is written for every billable write, replay included
   (`session-stats-repository.ts:678-683`); S0012 backfills `live_*` only from `source='live'`, so a
   replay-only workspace (existing Codex rollout rows) keeps `live_first/live_last = NULL`. The
   reader parses the row as non-null (`:274-277`, `safeInteger` `:113`) at `:1065-1071`, so the live
   SELECT throws; `usage-summary.service.ts:117` is inside the ledger `try`, and the catch at
   `:266-273` drops all ledger facts, top sessions and counts for that workspace.
   Fix: return `null` unless both live columns are non-null (`WHERE live_first_captured_at_ms IS NOT
   NULL AND live_last_captured_at_ms IS NOT NULL`), or make the schema nullable and branch at
   `:262`; add a replay-only coverage-row test.

2. **Serious — `consumedBytes` is never consumed, so the byte budget cannot bound the OpenCode DB
   import.** (Component 5, D-1/D-2; plan `:76`, `:106-107`, `:281`.) `scanFile` still adds
   `chunk.next.byteOffset - cursor.byteOffset` (`usage-reconciliation.service.ts:258-264`); the pass
   budget sums that at `:231-234`. For SQLite `byteOffset` is a rowid high-water mark, so a 500-row
   page adds ~500 "bytes" and `consumedBytes = rows × 512` is ignored. `PASS_BYTE_BUDGET` (4 MiB,
   `:50`) then allows millions of rows in one pass; the file/discovery budgets do not help because
   the DB is one file. AC 1.10's budget claim fails for OpenCode.
   Fix: `bytes += chunk.consumedBytes ?? (chunk.next.byteOffset - (cursor?.byteOffset ?? 0))` in
   `scanFile`; bind the plan's "SQLite-style collector with `consumedBytes` bounded" test to it.

3. **Moderate — Grok keys can embed file mtime, so AC 1.5 rewrite/truncate re-keys and duplicates.**
   (Component 6, D-2; plan `:97`.) `grok.source.ts:59` falls back to mtime when a record has neither
   `timestamp` nor `_meta.agentTimestampMs`, and the reused key (`:72`) includes that `timestampMs`.
   The fingerprint is sha256 of the first line (D-2 `:94-95`), which a rewrite can keep; after the
   cursor resets to 0 the re-read derives new keys from the new mtime and inserts new rows.
   Fix: never put mtime in the key; use `prompt_id`, else the line's byte offset, and keep mtime only
   for `occurred_at`. Add a no-timestamp rewrite fixture asserting an unchanged row count.

4. **Moderate — Per-repository worktree totals have no time budget, so AC 2.8's "time budget" outcome
   is unimplemented.** (Component 7, D-8; plan `:330-336`, `:204-205`; AC 2.8
   `task-description.md:261-265`.) `getRepositoryWorktreeTotals` is added inside the per-repository
   loop (`usage-summary.service.ts:275-298`), which checks `signal.aborted` only between repositories
   and gives each query no deadline (`takeBudget` at `:71-75` is used only for valuation). Up to ~100
   extra 90-day aggregates can run after the 24 s handler abort; the catch sets
   `worktreeTotalsUnavailableReason` only for thrown errors, not for a timeout.
   Fix: give the query a deadline (`takeBudget(...)` or a per-repo `AbortSignal.timeout`), map a
   timeout to `worktreeTotalsUnavailableReason` while still returning repository totals (D-8), and
   test that path.

5. **Moderate — Component 1 is unassigned in the split {2..8} / {9,10,11}, but both lanes depend on
   it.** (Component 1; plan `:209-227`.) `rpc-analytics.types.ts` and its spec are the contract the
   backend producers and the frontend view-model/components compile against (`worktrees`,
   `worktreeCount`, `severity`, `reasonCode`). Neither listed set owns it.
   Fix: assign component 1 to the backend lane as its first batch (or a preceding shared batch), and
   state that the frontend lane starts after it merges.

6. **Minor — The collector-id ↔ provider-id mapping for import statuses is implicit.** (Components
   6/7, D-3/D-7; plan `:303-312`, `:326-332`.) `usage_import_status.source_id` is the collector id
   (`grok-updates`, `kimi-wire`, `opencode-db`, `antigravity-transcript`), while
   `UsageSourceStatusSchema.sourceId` and `providerDisplayName` (`usage-formatting.ts:235-253`) need
   provider ids; a status emitted as `grok-updates` renders as "Grok Updates".
   Fix: define one `IMPORT_STATUS_TO_PROVIDER` table (or store both ids), emit provider ids, test it.

7. **Minor — `repository-usage.spec.ts` is claimed by components 3 and 7 and its fixture lacks the
   new schema.** (Plan `:263`, `:339`.) Component 3's seam says "`repository-usage.spec.ts:44`
   extended"; component 7 lists the file. Its fixture hand-creates only `sessions`, `session_stats`,
   `session_usage_turns` (`repository-usage.spec.ts:6-17`) with no `session_usage_coverage` or
   `usage_import_status`. Fix: give the spec to component 3, update its fixture there, and let
   component 7 cover summary/status behaviour in `usage-summary.service.spec.ts`.

## Traceability (AC → plan)

- 1.1/1.2 → 6 + 7. Covered. 1.3 → 3 + D-4, both orders (`session-stats-repository.ts:586-620`).
- 1.4/1.5 → 6 + D-2. Covered except the Grok mtime key (finding 3).
- 1.6 → 2/3/7 + D-3. Covered, but finding 1 breaks the `claude-ledger` half.
- 1.7-1.9, 1.13 → 6/7 + D-7. Covered; chunk exclusion and workspace-map skip match the ACs.
- 1.10/1.11 → 5/4. Atomic commit holds (`usage-cursor-repository.ts:141-164`); budget does not (2).
- 1.12 → 3/7 + D-5. Covered. 1.14 → 5/7 + D-6. Covered.
- 2.1-2.10 → 8/9/10 + D-8. Covered except the time-budget outcome (4); 2.9 fallback is handled.
- 3.1-3.8 → 7/9/10 + D-7. Covered; AC 3.5's importing-note lifecycle has no explicit test in
  `:367` — add one with the finding-6 mapping test.

## Boundaries, contracts, budgets

- Nx: no new edge. `usage-analytics` already imports `platform-core`
  (`usage-reconciliation.service.ts:5`), `persistence-sqlite` and `agent-sdk`; `better-sqlite3` is
  external (`usage-analytics/project.json:22`). Collectors stay `scope:extension`.
- DI: `registerUsageAnalytics` (`usage-analytics/src/lib/di/registration.ts:8-13`) is the right home;
  hosts add only the `REFRESH` alias at `phase-2-libraries.ts:300-317` and
  `cli-engine/src/lib/container.ts:737-754`. `expected-resolvable.ts:177-181` lists the service, not
  the collector tokens, so the "if listed" assumption holds; keep the smoke assertion.
- Contract: additions are optional and `.strict()`-compatible; an older summary parses. Both
  consumers (`usage-vitals.cache.ts:95` and the dashboard) share `@ptah-extension/shared` and ship
  together, so rejecting a new summary in an old renderer is acceptable and not claimed.
- Dedupe: D-4's native-id clause is sound in both orders. Both live producers carry a coverage window
  (`lane-completion-outcome.ts:270-271`, `provider-session-usage-capture.ts:100-101`) and the guard
  (`session-stats-repository.ts:55-56`) bounds it to the turn; outside-window replay stays billable.
  Provider-session rows keep the Ptah UUID in `session_id` and the native id in `native_thread_id`, so
  `live.native_thread_id = replay.native_thread_id` is the only correct match; cli-lane keeps
  `cliSessionId ?? runId` (`lane-completion-outcome.ts:229`). OpenCode relies on the adapter's
  reported `sessionID` being the DB `message.session_id` (`opencode-cli.adapter.ts:27-28`); pair the
  synthetic both-orders spec with one fixture that derives both ids from the same DB.
- Ordering: `discoveryKeySchema` is `source: max(1)` (`usage-reconciliation.service.ts:55`); appending
  imports after Codex and widening to `collectors.length - 1` keeps persisted `source: 1` valid.

## File split {2..8} / {9,10,11}

Cross-lane ownership is clean: backend owns persistence-sqlite, usage-analytics and both host DI
files; frontend owns `libs/frontend/dashboard` and `apps/ptah-electron-e2e`. No shared source file
crosses the lanes. The gaps are component 1 (finding 5) and intra-backend ordering: 2 → 3/4 → 5 → 6
→ 7 → 8 (5 before 6 for the `ImportCollector` type, 3 before 7 for the repository methods, 6 before
8 for DI). With component 1 scheduled first, both lanes run without collision.

## Residual risks to verify before implementation

- `hasReplay` is set only from rows that survive overlap (`usage-summary.service.ts:209`); confirm the
  `claude-ledger` "Historical replay included" reason is not emitted when every replay row was
  deduped, or AC 3.6's healthy state carries a false caveat.
- `caught-up` bookkeeping must record which collectors were enumerated. A resumed cycle skips earlier
  indexes (`usage-reconciliation.service.ts:203-204`); those were fully visited before the budget
  return, so "no error and no pending file" is sound only if a prior `error` is not cleared.
- OpenCode read-only under WAL (`opencode.source.ts:34`) can fail when the WAL needs recovery; AC 1.9
  accepts this only if the failure is retried to `partial`/`unavailable` and existing rows remain. Add
  the locked/WAL case to the collector spec.

Tooling note: `ptah_search_files` returned 0 hits for `lane-completion-outcome.ts`,
`provider-session-lane-handle.ts`, `repository-usage.spec.ts` and `expected-resolvable.ts`; native
`glob` located each, and the cited reads came from those paths.
