# Review round 3 — TASK_2026_2401_881a fix round 2

## Verdict

APPROVE

The read predicate `overlappingLiveUsageSql` now uses the same ownership rule as the live-insert overlap `UPDATE`. The round-2 Serious bug is gone: a non-Codex `cli-lane` live row no longer hides every replay row in the session. Codex thread arms are unchanged. The new direct-insert fixture matches that predicate. No source files were edited.

Checked at commit `0ba09ebe48` on `fix/pricing-usage-providers`.

## Predicate vs write path

Write overlap is `SessionStatsRepository.writeEventInTransaction` at `session-stats-repository.ts:507-534`. For a non-Codex live row, `codexThread` stays null (`:510-513`) and ownership is:

```text
session_id = ? AND (native_thread_id IS ? OR ? IS NULL)
```

(`:514-518`), with inclusive coverage (`:521-522`), the same canonical provider, `source = 'replay'`, `billable = 1`, and at least one token column (`:520-527`).

The read predicate (`:37-56`) now matches that for every non-Codex producer, including non-Codex `cli-lane`:

- Same canonical provider (`:40`).
- Live row is `source = 'live'`, `billable = 1`, and has a token column (`:41-43`).
- Same session, and `live.native_thread_id IS replay.native_thread_id OR live.native_thread_id IS NULL` (`:49-50`).
- Producer is not `codex-checkpoint`, and is not a Codex `cli-lane` (`:51-52`). Those stay on the Codex arms (`:45-48`).
- Inclusive coverage on `replay.occurred_at_ms` (`:54-55`): start `>=`, end `<=`, null bound means unbounded.

`IS` is null-safe, same as the bound `IS` in the `UPDATE`.

| Replay row | Live non-Codex row | Write `UPDATE` | Read predicate |
| --- | --- | --- | --- |
| Same session, same thread, inside window | thread set | clears | excludes |
| Same session, other thread, inside window | thread set | keeps | keeps |
| Same session, null thread, inside window | thread set | keeps | keeps |
| Same session, any thread, inside window | thread null | clears (null live thread is session-wide) | excludes |
| Same session, same thread, `occurred_at_ms` equal to either bound | window set | clears (`>=` / `<=`) | excludes |
| Same session, same thread, outside window | window set | keeps | keeps |
| Other session, same thread | any | keeps | keeps |
| Other canonical provider, same session and thread | any | keeps | keeps |

Codex arms (`:45-48`) still match the Codex replay `UPDATE` (`:492-505`) and the Codex branch of the general overlap (`codexThread !== null` → `native_thread_id = ?` only, `:514-519`):

- `codex-checkpoint` matches `native_thread_id`, or `run_id` when `native_thread_id` is null (`COALESCE(native_thread_id, run_id)`).
- Codex `cli-lane` matches `native_thread_id` only. A Codex `cli-lane` with a null thread still matches nothing, which is the write skip at `:508`.
- No session predicate on those arms, so a Codex replay in another session with the same thread is still covered. That is the write path, not a new cross-session exclusion.
- A non-Codex `codex-checkpoint` still uses thread ownership, because the write sets `codexThread` from the producer before the `isCodex` check (`:510-511`).

`billableAnalyticsUsageSql` (`:59-60`) still drops only `source = 'replay'` rows that hit this `EXISTS`. Live and `estimated` rows stay in the aggregate.

## Fixture

`session-stats-repository.spec.ts:497-526` inserts one Anthropic `cli-lane` live row on `thread-a` with coverage `[80, 100]` and cost 150. Replay provider `claude` canonicalises to `anthropic` (`usage-attribution.ts:22`).

| Row | Expected | Why |
| --- | --- | --- |
| Replay `thread-a` at 90, cost 1000 | excluded | session, thread, and inclusive window all match |
| Replay `thread-b` at 90, cost 25 | kept | other thread; live thread is not null |
| Replay `thread-a` at 101, cost 40 | kept | `101 > 100` |
| Live Antigravity `sdk` on `thread-a`, cost 75 | kept | other canonical provider, and `source = 'live'` |

Workspace groups are the three kept buckets (Anthropic live 150, Anthropic replay 25+40 = 65, Antigravity live 75). Repository totals are cost 290 and 80 input tokens (four kept rows × 20). Message count is 4. Those assertions fail if the old session-wide arm returns.

The fixture does not insert a null-thread replay, another session, or a Codex row. Those cases are decided by the SQL above. The existing `excludes stored billable overlap` cases still cover Codex checkpoint and `sdk` (`:459-495`).

## Check

`npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts`

61 passed, 0 failed, exit 0. Includes `keeps replay outside an Anthropic CLI lane thread or coverage window billable in analytics`.

## Findings

None.

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Round-2 Serious (`overlappingLiveUsageSql` session-wide non-Codex `cli-lane` arm): fixed at `session-stats-repository.ts:49-52`.
