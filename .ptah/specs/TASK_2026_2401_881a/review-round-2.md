# Review round 2 — TASK_2026_2401_881a fix round 1

## Verdict

REVISE

One Serious regression remains in the new read-time overlap predicate. The other three findings from `review-report.md` are resolved. No source files were edited. Jest was not re-run; the predicate bug is visible in the SQL and is not covered by the new fixtures. `fix-round-1-report.md` records 290 passing tests on the touched specs.

## Findings

### Serious: non-Codex cli-lane live rows hide other replay in the same session

- File: `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:49-53`
- Why: `overlappingLiveUsageSql` treats every non-Codex `cli-lane` live row as covering the whole session. The arm is `live.producer = 'cli-lane' AND canonical provider <> 'openai-codex'`, inside `live.session_id = replay.session_id`, with no native-thread check. `billableAnalyticsUsageSql` (`:59-62`) applies that predicate to workspace groups (`:841`), repository totals (`:309`, `:315`), session-range model and event reads (`:802`, `:815`), top sessions (`:892`), and the workspace session and message counts (`:940`, `:956`).
- The write path does not do this. For a non-Codex lane, `codexThread` stays null and the overlap `UPDATE` keeps `session_id = ? AND (native_thread_id IS ? OR ? IS NULL)` (`:515-517`). A live lane whose `native_thread_id` is `T1` clears only replay whose `native_thread_id` is `T1`. Replay on `T2`, or replay with a null thread, stays billable.
- Scenario: one billable `cli-lane` / `anthropic` (or `claude`) row on session `S`, thread `T1`, coverage `[80, 100]`, with tokens. A billable replay row on session `S`, thread `T2`, `occurred_at_ms` 90, is omitted from every analytics aggregate above. The stored `billable` flag stays 1, so the loss is only on read. Live rows are not dropped (`source <> 'replay'`). A replay row whose canonical provider differs does not match (`:40`).
- The new spec does not catch this. `excludes stored billable overlap` uses producer `sdk` and `codex-checkpoint` (`session-stats-repository.spec.ts:459-489`). Those producers use the thread-aware arm (`:50-51`) or the Codex thread arms (`:45-48`).
- Fix: delete the session-wide cli-lane arm. Use the same ownership as the write for every non-Codex producer, including `cli-lane`: same session, and `live.native_thread_id IS replay.native_thread_id OR live.native_thread_id IS NULL`. Keep the Codex checkpoint and Codex cli-lane arms as they are. Add a direct-insert fixture: non-Codex `cli-lane` live on thread `T1` with a coverage window, replay on `T1` inside the window excluded, replay on `T2` inside the window kept, replay on `T1` outside the window kept, and a live row of another canonical provider kept.

## Prior findings

| Finding | Status | Evidence |
| --- | --- | --- |
| Both-billable live and replay summed after the alias merge | Fixed for the aggregates that call `billableAnalyticsUsageSql`, with the regression above | Read exclusion leaves rows billable (`session-stats-repository.spec.ts:490-491`). Same canonical provider is required (`session-stats-repository.ts:40`). Coverage end is exclusive of a later replay at ms 101 when live coverage ends at 100 (`spec:486-489`). Cross-session replay is still summed: `repository-usage.spec.ts:51-57` inserts live session `a` and replay session `b` and still expects both token totals. Codex `codex` / `openai-codex` is one of the two direct-insert cases (`spec:461`). |
| Top session ranks `__session_residual__` or `__unattributed__` | Fixed | `ranked_models` excludes both ids (`session-stats-repository.ts:913`). A sentinel-only session stays in the list as model `unknown` with its cost (`spec:497-515`). Sentinel cost remains inside the session total (`1050` = 150 + 900). |
| Legacy Claude display names and parenthetical effort miss the rate card | Fixed for the ids named in the review | `Haiku 3.5` / `Sonnet 3.5` / `Opus 3` become `claude-3-5-haiku`, `claude-3-5-sonnet`, `claude-3-opus` because generation `< 4` stays generation-first (`pricing.utils.ts:251-252`, `pricing.utils.spec.ts:53-59`). `Opus 5.5` stays `claude-opus-5-5`. `claude-sonnet-4-5` and `claude-opus-4-5` do not match the spaced display regex, so modern catalog ids are unchanged. `Opus 5.5 (medium)` and `claude-sonnet-4-5 (medium)` strip the parenthetical and hit `claude-opus-5-5` / `claude-sonnet-4-5` (`spec:47-63`). `Haiku 5.5` still needs context tokens (`spec:66-69`). `kimi-k2.5 (high)` resolves to the `moonshotai/kimi-k2.5` rate, and an exact `gemini-4-hydrogen-high` rate is not replaced by the cheaper base (`spec:72-85`). `Opus 4.5` is `claude-opus-4-5`, not `claude-opus-4`. |
| `nearCount` includes last-known cards | Fixed | `nearCount` uses the same `!card.lastKnown` filter as `reachedCount` (`plan-limits-panel.component.ts:195-199`). The panel spec renders one current near-limit badge and still shows `Last known: near limit` on the stale card (`plan-limits-panel.component.spec.ts:98-110`). `lastKnown` is still `status !== 'available' && source === undefined && readAt === undefined` (`provider-limit-card.view-model.ts:456-459`). The new computed only reads `cards()`. |

## Checked, not a new defect

- Live rows and `estimated` rows stay in the aggregate because the exclusion is `source <> 'replay' OR NOT EXISTS`.
- Replay outside a non-null coverage window stays. Null coverage still means unbounded, which matches the write `UPDATE` (`:502-503` and `:521-523`).
- A different canonical provider does not satisfy the `EXISTS`.
- Workspace groups, repository totals, and session-range reads all use the shared predicate. Stored `billable` is not rewritten by those reads.
- `getUsageDimensionTotals` (`:863`) and the `session_stats` rollup (`:557`, `:584`) still sum `billable = 1` with no overlap predicate. That is the pre-fix behaviour, not a new exclusion. The Usage summary path reads `getWorkspaceUsageGroups` and `getRepositoryUsageTotals` (`usage-summary.service.ts:70`, `:145`), which do use the predicate.
- Hyphen effort suffixes such as `claude-sonnet-4-5-medium` are still not stripped. `normalizePricingModelId` strips effort only when the id ends in `)` (`pricing.utils.ts:245`). The review's named misses were parenthetical (`claude-sonnet-4-5 (medium)`, `kimi-k2.5 (high)`), and those resolve. An exact hyphen effort key such as `gemini-4-hydrogen-high` still wins over the base rate.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Remaining Serious: `session-stats-repository.ts:49-53` drops non-overlapping non-Codex replay that the write overlap leaves billable.
