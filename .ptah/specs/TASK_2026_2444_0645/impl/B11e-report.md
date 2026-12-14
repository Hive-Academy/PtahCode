# B11e session usage account ledger

## Files changed and contracts

- `session-store-migrations.ts` registers static, additive migration `S0014_usage_turn_accounts` in the session ledger. Both table definitions use `CREATE TABLE IF NOT EXISTS`.
  - `session_usage_turn_accounts(session_id TEXT NOT NULL, producer TEXT NOT NULL, event_key TEXT NOT NULL, account_ref TEXT NOT NULL, PRIMARY KEY (session_id, producer, event_key))`
  - `codex_import_key_scope(route_fingerprint TEXT NOT NULL PRIMARY KEY, legacy_keys INTEGER NOT NULL, claimed_at INTEGER NOT NULL)`
- `session-usage-sink.interface.ts` adds optional `SessionUsageContribution.accountRef?: string`.
- `session-stats-repository.ts` validates an optional 1–128 character reference and inserts a named or scoped ambient account in the turn transaction with `ON CONFLICT (session_id, producer, event_key) DO NOTHING`. An absent reference or the literal `ambient` produces no account row.
- `provider-turn-queries.ts` exposes `hasWorkspaceCodexRun(store, workspaceKey, nativeThreadId, accountRef, fromMs, untilMs)`. Both arms left join the account table by `(session_id, producer, event_key)` and bind `COALESCE(a.account_ref, 'ambient') = ?`. The repository exposes `hasWorkspaceCodexRun(workspaceKey, nativeThreadId, accountRef, fromMs, untilMs)` and accepts the existing four-argument form with an implicit `ambient` reference.
- The named migration and query spec paths were absent in this worktree. Created both at the authorized paths. The migration tests cover a fresh v14 ledger, runner and raw SQL reruns, and an upgrade preserving the original schema and full legacy turn row. Query tests exercise both live producers with a shared native thread in separate windows and account A, account B, and ambient filters.

## Verification

- Focused Jest command passed 3 suites and 128 tests with 0 failures, including the unchanged `session-stats-repository.spec.ts`.
- TypeScript passed 3 of 3 projects with 0 reported errors. Checked the persistence-sqlite library and spec configurations and the platform-core library configuration.
- ESLint passed all 6 changed TypeScript files with 0 errors and 0 warnings.
- Scoped Ptah diagnostics reported 0 errors and 0 warnings.

## Repository cases for B11h

- Use the new `session-stats-repository.account-ref.spec.ts` assigned to B11h. Verify that a named profile and an `ambient:<fingerprint>` reference each store the correct opaque reference by the complete event key. Verify that an explicitly ambient event and an event with no reference create zero account rows.
- Verify one account row for a multi-model turn, key isolation across events and sessions, and rejection of differing explicit references within one multi-model event. Include an event where only a later model carries the reference.
- Verify a duplicate or stale revision cannot reassign the account, a newer accepted revision with a different reference keeps the first recorded account, and a later ambient or omitted reference preserves that account. Verify that a named revision cannot add an account row to an event whose first write had no reference (D-21: the first write fixes the account).
- Check rejection at 0 and 129 characters and acceptance at 1 and 128. Force a failure after the first event in a multi-event transaction and verify it rolls back the model rows and the account row together.
- Exercise both repository call signatures against persisted rows. The four-argument signature finds ambient rows, and the five-argument signature finds only the supplied account.

## Decisions

- Keep the first stored explicit account for a turn. The alternative was replacement on an accepted revision. The plan gives all model rows one account, and usage revisions update measurements for the same turn, so replacement could reassign historical usage. This is reversible at the code level by changing the conflict action. Reassigning existing data would require a separate decision.
- Preserve the old four-argument repository signature alongside the account-first form in the plan. A trailing optional argument was also compatible with existing callers, but it would change the planned argument order for B11d. The compatibility form can be removed once its callers migrate.
- Use the single explicit reference in a multi-model event when some rows omit it. Reject differing explicit references in the same event. This preserves old contributions that omit the field and avoids model-order-dependent attribution. The input rule can be tightened independently if all contributors begin supplying the field uniformly.

## Remaining work

- No caller must change to compile. B11d still needs its planned account-aware call and cache key in `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:530` and `:536`.
- The live contribution adapter requires an out-of-set change before named checkpointer and lane contributions can reach this repository. In `libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts:19`, the strict schema currently rejects the new field. The row adapters at `:271`, `:304`, and `:342` must also carry it through.
- The replay contribution adapter requires an out-of-set change. In `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.ts:80`, the replay schema currently strips the new field and the row adapter at `:105` must forward it.
- The product guard still needs account-aware ledger deduplication for identical Codex thread IDs across accounts. The existing write-side lane and replay demotions in `session-stats-repository.ts:394`, `:415`, and `:452` and the shared overlap predicate in `libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts:96` currently correlate by thread and provider. The shared predicate drives both replay demotion at `session-stats-repository.ts:73` and the analytics read filter at `usage-analytics-sql.ts:127`. Coordinate these changes together and cover both live-first and replay-first order, plus live checkpoint and lane overlap for the same and different accounts. The account-aware run lookup in B11e covers report matching only.
- An unrun out-of-set spec has a stale expectation. `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts:92` and `:110` expect migration only through v13. Its expected applied versions need to include v14. The three requested suites passed. The write set and verification commands excluded the cursor suite.
- B11h owns the legacy scope claim repository, service registration, and the separate account-row repository spec.
