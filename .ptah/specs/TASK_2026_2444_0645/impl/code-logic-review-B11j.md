# Code logic review: B11j (Codex account deduplication)

Task: TASK_2026_2444_0645 (GitHub #1733). Rule: D-20 (c), D-21.

## Verdict

**APPROVED.** Score: **8/10.**

The batch has no Critical, Serious or Moderate defects. All thread-keyed Codex paths compare accounts on both sides. Both write orders give the same `billable` state. The SQL for non-Codex paths did not change.

The score is not 9 because two test gaps remain (L-1, L-2). The score is not 7 because I found no logic defect.

Scope: the uncommitted changes in `libs/backend/persistence-sqlite/src/lib/session-store/`:

- `session-stats-repository.ts`
- `usage-analytics-sql.ts`
- `usage-analytics-sql.spec.ts`
- `session-stats-repository.account-dedup.spec.ts` (new)

I read the full write transaction (`session-stats-repository.ts:270-485`) and the full `usage-analytics-sql.ts:1-140`. I did not read only the diff.

## Checks

### 1. Every Codex thread-keyed path compares accounts

| Path | Location | Account guard |
| --- | --- | --- |
| Affected live sessions SELECT | `session-stats-repository.ts:395-399` | Row account = `storedAccount` |
| Lane demotion, outer scope | `:416-419` | Lane account = `storedAccount` |
| Lane demotion, inner checkpoint | `:408` | Checkpoint account = lane account |
| Replay sessions SELECT | `:420-423` | Replay account = `storedAccount` |
| Replay demotion, outer scope | `:438-439` | Replay account = `storedAccount` |
| Replay demotion, inner live | `:432` | Live account = replay account |
| Live-first overlap SELECT and UPDATE | `:459-479` | Replay account = `storedAccount` when `codexThread !== null && isCodex` |
| Read predicate, thread branch, checkpoint | `usage-analytics-sql.ts:125-128` | `checkpointAccount` (account check when the replay provider is a Codex id) |
| Read predicate, thread branch, Codex lane | `usage-analytics-sql.ts:129` | `sameAccount` |
| Read predicate, run-id branch | `usage-analytics-sql.ts:131-132` | `checkpointAccount` (was `1`) |

No thread-keyed path still pools account A and account B.

`checkpointAccount` tests `normalizedProviderSql(replay) IN (CODEX_PROVIDER_IDS_SQL)`. This is the same as `canonicalProviderSql(replay) = 'openai-codex'`. The reason: `canonicalProviderSql` maps a provider to `openai-codex` only through the alias list. Its model fallback maps only to `anthropic`. An empty provider becomes `unknown`, which is not in the Codex list.

`storedAccount` (`:389-393`) is read after the first-write insert (`:379-383`). The insert runs only when `prior.revision === null` (D-21). Thus a revision always uses the account of the first write. A missing row gives `'ambient'`. The `'ambient'` value is never stored, so legacy ambient and scoped `ambient` (not stored) compare as equal. A scoped `ambient:<hash>` ref is stored and is different from legacy ambient. The spec covers this case.

### 2. Order independence

I traced each case by hand. The new spec also tests each case.

- Replay R(A) first, then checkpoint CP(A): the loop restricts to account A, so R(A) becomes 0. Live first: REPLAY_DEMOTION_SQL demotes R(A) through `checkpointAccount`. Same result.
- R(B) and CP(A), either order: the loop and the overlap block touch only account A rows. The read predicate does not match. R(B) stays 1.
- Lane LN(A) and CP(B), either order: the lane UPDATE touches only lanes of the incoming account. The inner checkpoint must have the lane account. LN(A) stays 1.
- Revision of CP(A) with a different incoming ref: `storedAccount` stays A. A coverage extension demotes R(A). A coverage reduction restores R(A) through `ELSE 1` in the loop. That loop re-evaluates every replay row of account A on the thread.
- Revision of a replay row with a different incoming ref: the account row stays from the first write. REPLAY_DEMOTION_SQL uses the stored account.
- Thread change in a revision: `priorCodexThreads` adds the old thread to the loop. The account does not change, so `storedAccount` is correct for the old thread too.

### 3. Stale demotions

- The code never deletes `session_usage_turns` rows by session. The only DELETE (`:312`) removes model rows of the same event. The account row is per event, so it stays correct.
- The S0014 account table is not on `main` (`git show main:...session-store-migrations.ts` has no S0014). Thus no released database has a cross-account demotion from the old logic. A backfill is not necessary.
- In the new logic, a write for account A cannot demote a row of account B. Thus no new stale cross-account demotion can occur.

### 4. Non-Codex paths

- The session-ownership branch and the native-id branch of `overlappingLiveUsageSql` are unchanged (`usage-analytics-sql.ts:133-139`).
- The native-id half of the thread branch is unchanged (`:130`).
- `accountOwnership` is an empty string when `codexThread === null`, so the native-owner and session SQL text and their arguments are unchanged.
- The `canonicalProviderSql` refactor moves the whitespace literal into `PROVIDER_WHITESPACE_SQL`. The generated SQL text is the same.
- The spec case "native-id provider with different accounts" (grok) proves that native-id dedup still ignores accounts.

### 5. Indexes and performance

- The four `INDEXED BY` choices are kept. The account guard is in the `ownership` argument of `owns()`. It runs after the indexed key, the coverage window and the token test.
- `turnAccountRefSql` is a correlated scalar subquery on the primary key `(session_id, producer, event_key)` of `session_usage_turn_accounts`. Each lookup is one B-tree probe.
- The query-plan assertions in `usage-analytics-sql.spec.ts:62-65` pass.
- The implementer's numbers are plausible: Codex p95 121.6 ms against 120.6 ms before. I confirmed these values in `.ptah/tmp/b11j-perf-after-optimized.log`. The perf ledger has no account rows, so every lookup is a miss. A miss costs about the same as a hit on a primary key, so the number stays representative.

### 6. Parameter binding

| Statement | `?` count | Arguments |
| --- | --- | --- |
| `storedAccount` SELECT | 3 | sessionId, producer, eventKey |
| Affected SELECT | 3 | thread, thread, storedAccount |
| Lane UPDATE | 2 | thread, storedAccount |
| Replay SELECT | 2 | thread, storedAccount |
| Replay UPDATE | 2 | thread, storedAccount |
| Overlap, Codex | 1 + 1 + 4 + 2 = 8 | codexThread, storedAccount, 4 coverage values, sessionId, eventKey |
| Overlap, session | 3 + 4 + 2 = 9 | No account argument (`accountOwnership` is empty) |
| Overlap, native owner | 4 + 4 + 2 = 10 | No account argument |

The account argument is in the correct position: after `ownership`, before the coverage values. All counts match.

### 7. Tests

- `session-stats-repository.account-dedup.spec.ts` covers checkpoint+replay and checkpoint+lane in both orders. For each, it covers 5 account pairs. It checks the stored `billable` value, the account row count and `getWorkspaceUsageGroups` totals. It also has 2 revision cases for checkpoint coverage and 1 replay revision case.
- `usage-analytics-sql.spec.ts` forces replay rows to `billable = 1`. Then it tests the read predicate alone, for the checkpoint thread probe, the run-id fallback and the lane probe.
- `session-stats-repository.spec.ts` is not changed (`git status` shows no change) and passes.

## Defects

No Critical, Serious or Moderate defects.

### L-1 (Low): The write path has no run-id fallback test

- Location: `session-stats-repository.account-dedup.spec.ts:18-24`. The `checkpoint` fixture always sets `nativeThreadId`.
- Evidence: the write path uses `COALESCE(native_thread_id, run_id)` (`session-stats-repository.ts:407`, `:429-430`) and `nativeThreadId ?? runId` (`:385`, `:446`). Only the read predicate spec tests a checkpoint with `nativeThreadId: null`. The logic is correct by inspection.
- Fix: add one case with `nativeThreadId: null` on the checkpoint, for different accounts, in both orders.

### L-2 (Low): No test with three parties on one thread

- Location: `session-stats-repository.account-dedup.spec.ts`.
- Evidence: each case has one live row and one other row. No case has CP(A), R(A) and R(B) together, or a CP(A) revision that reduces coverage and must restore only R(A). By inspection, the loop scope by `storedAccount` handles these cases correctly.
- Fix: add one case: CP(A), R(A), R(B). Then revise CP(A) to remove the overlap. Expect R(A) to become 1 again and R(B) to stay 1 throughout.

## Notes

- N-1: The session-ownership branch (`idx_session_usage_live_session`) has no account check. A live `provider-session` or `sdk-owner` Codex row can own a Codex replay row with the same `session_id`. This is not thread-keyed and is outside D-20 (c). The write path (`sessionOwnership`) and the read predicate agree, so the order stays independent. The session id of a Codex replay row is the Codex thread id, so the session of a live Ptah row and a replay row of another account should not be equal.
- N-2: The loop's replay UPDATE (`ELSE 1`) can restore a Codex replay row that the session branch demoted. This behavior existed before this batch.
- N-3: `storedAccount` costs one extra primary key SELECT per Codex live write. The cost is not significant.

## What I ran

All commands ran from the worktree. Logs are in `.ptah/tmp/`.

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath` with the 8 suites from the report | 8 suites passed, 217 tests passed (`b11j-review-jest.log`) |
| `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json` | Exit 0 (`b11j-review-tsc-lib.log`) |
| `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json` | Exit 0 (`b11j-review-tsc-spec.log`) |
| `npx eslint` on the 4 changed files | Exit 0 (`b11j-review-eslint.log`) |

I did not run the opt-in perf spec again. I read the implementer's log instead. I did not run `nx` or `npm run verify`. I did not edit source files.
