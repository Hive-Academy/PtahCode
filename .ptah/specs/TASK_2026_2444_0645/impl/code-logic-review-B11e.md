# Code logic review: B11e (session usage account ledger)

Verdict: APPROVED
Review family: claude (implementer: codex)
Score: 8/10

Scope: the uncommitted diff of `libs/backend/persistence-sqlite` and `libs/backend/platform-core`
(5 modified files, 2 new specs). I read the full `writeEventRows` body in
`session-stats-repository.ts`, the migration runner transaction rules, the session delete path,
the plan sections that the brief names (R1-G "Ledger account table", "Match", "Data and
migration", row B11e) and decisions E-6 and D-20. The three D-20 gaps (live sink, replay
adapter, thread-only dedup) are out of scope and are not reported again.

The score is 8 and not 9: there is one real (low-impact) reassignment path and one unvalidated
query input. It is not 6: no finding causes data loss, double counting on today's data, or a
migration hazard.

## Defects

### 1. Low: a turn with no account row can move to a named account on a later revision

- Location: `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:378-382`
- Failure scenario: event E is written first with `accountRef` absent or `'ambient'`. No account
  row is written, so E counts as `'ambient'` (legacy owner). A later accepted revision of E
  (higher `revision`, or the same revision that replaces an `aborted-before-result` row) carries
  `accountRef: 'profile-x'`. The `INSERT ... DO NOTHING` finds no conflict and inserts the row.
  E moves from the ambient bucket to `profile-x`. `hasWorkspaceCodexRun(..., 'ambient', ...)`
  now returns false for E. The same applies to a turn that existed before S0014, so a revision
  can change the account attribution of a pre-S0014 row (AC-41, P-3 intent).
  Because "absent" and "explicit `'ambient'`" both write no row, the code cannot tell a legacy
  caller apart from an explicit legacy-owner claim. The "first value kept" rule therefore holds
  only for a first named value.
- Impact today: none, because no writer can deliver `accountRef` yet (D-20 a/b). After B11b and
  B11i, the path needs a caller bug or a home change in the middle of one turn. Low.
- The implementer report records this as intended ("a named revision can supply a reference on
  an event whose account row was previously absent"). I report it because the brief asks that
  revision paths cannot reassign, and this one can.
- Proposed fix (choose one, then record it as a decision):
  - Write the account row only for a new turn: add `prior.revision === null` to the condition
    at `:378`. A turn keeps the account of its first accepted write, ambient included.
  - Or keep the repair path, but document it in `decisions.md` as an accepted exception to
    "first value kept", and let B11h add a test for it.

### 2. Low: `hasWorkspaceCodexRun` does not validate `accountRef`

- Location: `libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.ts:194-223`
- Failure scenario: the function parses `nativeThreadId`, `workspaceKey` and the range, but it
  binds `accountRef` unchanged. A caller that passes `''`, or `undefined` through an `as`
  cast or plain JavaScript (for example `contribution.accountRef` without the planned
  `?? 'ambient'` fallback at `usage-summary.service.ts:530-536`), gets
  `COALESCE(...) = ''` or `= NULL`. That is always false. The importer then thinks no live run
  holds the thread and counts the imported turn a second time. The failure is silent.
- Proposed fix: parse `accountRef` with the same rule as the contribution schema
  (`z.string().min(1).max(128)`) before the query, so that a bad value throws instead of
  returning false.

### Notes (no change required)

- N1. `ON CONFLICT ... DO NOTHING` drops a different later account without a log line. This
  agrees with D-20 ("first stored account kept"). A debug log would help to find caller bugs.
- N2. The account-row write path has no test in this batch. The plan gives those tests to B11h
  (`session-stats-repository.account-ref.spec.ts`). B11h must include the cases from the B11e
  report, and also the finding-1 case in the form that the coordinator selects.
- N3. `CREATE TABLE IF NOT EXISTS` keeps a table of the same name with a different shape (for
  example from a development build). Risk is very low and agrees with the idempotent style of
  this file.

## Answers

1. S0014 (`session-store-migrations.ts:288-301,317`). It is additive and static (one SQL
   string, no `run()`), and it has no ALTER, no index change and no data change. The columns
   and primary keys agree exactly with the plan:
   `session_usage_turn_accounts(session_id, producer, event_key, account_ref)` with
   `PRIMARY KEY (session_id, producer, event_key)`, and
   `codex_import_key_scope(route_fingerprint PK, legacy_keys INTEGER NOT NULL, claimed_at INTEGER NOT NULL)`.
   The runner applies it in one `BEGIN IMMEDIATE` transaction with the bookkeeping
   (`migration-runner.ts:258-264`). A rerun is a no-op twice over: the runner skips version 14,
   and the raw SQL uses `IF NOT EXISTS`. The new spec proves that a populated v13 ledger keeps
   its rows (by `rowid`) and its schema, and that a raw rerun changes nothing. E-6 raises
   `usage-cursor-repository.spec.ts:92,110` to `[5..14]`, and that suite passes.
2. Account row write. It runs in the same transaction as the turn rows, because it is in
   `writeEventRows`, which runs only inside `recordEvent` (`BEGIN IMMEDIATE`) or a caller
   transaction through `writeEventsInTransaction`. A failure in any later event rolls back the
   turn rows and the account row together. No row is written for `'ambient'` or for an absent
   value. A conflict keeps the first stored value. The early `return` for a stale or duplicate
   revision (`:286-291`) comes before the insert, so a skipped write adds no account row.
   Orphans: the turn rows of an event are never all deleted (the pruning `DELETE` at `:312`
   keeps the incoming models, and an event is never empty). `sessions` delete
   (`sqlite-session-record-repository.ts:98`) also keeps the turn rows, because there is no
   foreign key. So the account rows stay in step with the turn rows. Different explicit values
   in one event throw before any write (`:278-281`). Exception: finding 1 (absent to named).
3. `hasWorkspaceCodexRun`. Both arms use
   `LEFT JOIN session_usage_turn_accounts a ON (session_id, producer, event_key)` and
   `COALESCE(a.account_ref, 'ambient') = ?`. The bind order (`thread, accountRef, workspace,
   from, until` twice) agrees with the placeholders. Legacy rows match only `'ambient'`, and the
   spec covers both producers. The 4-argument repository form maps to `'ambient'`
   (`session-stats-repository.ts:201-208`). For a single-home user the result is the same as
   before: today no writer can produce an account row (D-20 a/b), so every row has
   `COALESCE(...) = 'ambient'` and the extra predicate is always true. After B11i lands, a
   4-argument caller does not see named or `ambient:<fp>` rows. The only caller
   (`usage-summary.service.ts:536`) is changed by B11d in the same PR, so that is an ordering
   rule for the PR and not a defect of B11e.
4. Contribution schema. `accountRef: z.string().min(1).max(128).optional()` is in the zod
   schema (`session-stats-repository.ts:38`) and in the interface
   (`session-usage-sink.interface.ts:34-35`). The schema is a plain `z.object`, so existing
   contributions parse as before. The field is optional, so existing callers compile without a
   change. There is no trim, so a whitespace-only value is accepted. That is acceptable because
   the resolver (B4c) is the only source.
5. Performance. The join key is exactly the primary key of the account table, so each
   candidate turn row costs one index lookup. The query still starts from the existing turn
   predicates (producer, thread, workspace, time), so there is no new scan. The account table
   holds at most one row per named turn. There is no performance hazard.

## Decisions

- Severity of finding 1: Low and not a blocker. Options: block (REVISE) or approve with a
  follow-up. Evidence: no writer can deliver `accountRef` before B11i, and the implementer
  recorded the behavior as intended. Reversible: yes (one condition at `:378`). The coordinator
  selects the fix form.

## What I ran

- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  with `session-store-migrations.spec.ts`, `provider-turn-queries.spec.ts`,
  `session-stats-repository.spec.ts` and `usage-cursor-repository.spec.ts`:
  4 suites passed, 143 tests passed, 0 failed (log: `.ptah/tmp/b11e-review-jest.log`).
- `npx tsc --noEmit --project` for `libs/backend/persistence-sqlite/tsconfig.lib.json`,
  `libs/backend/persistence-sqlite/tsconfig.spec.json` and
  `libs/backend/platform-core/tsconfig.lib.json`: exit 0, 0 errors for each.
- I made no source edits and no git writes.
