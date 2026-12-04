# Review round 8 — pricing and usage providers

Verdict: **APPROVE**

Scope: uncommitted diff on `fix/pricing-usage-providers` versus `78be3624f1`, checked against the six findings in `review-round-7.md`. Source was read at the writers and the SQL probes. Specs were context only and were not edited. No source file was edited.

Skills: `ui-ux-designer` and `angular-frontend-patterns` are not in this session. The round-7 findings are ledger, pricing, and the Kimi disk reader. The dashboard files in the same diff were not part of those findings and were not reviewed as UI. No rendered screenshot was taken.

Checks: `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` — 2 suites, 47 tests, 0 failed. `tsc` and eslint were not re-run.

## Round 7 findings

### High — Kimi disk usage counted beside the ledger — fixed

The provider-session writer now stores the ACP native session id on the ledger row and keeps Ptah's turn id in `turnId`. Coverage is the turn's wall-clock interval.

- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts:257-268` passes `nativeThreadId: session.nativeSessionId` with `startedAtMs` / `endedAtMs`.
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts:72` and `:98-99` persist that id and `coverageStartMs` / `coverageEndMs`.
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:846-868` (`hasWorkspaceKimiTurn`) treats a disk prompt as owned when the native session id matches and the disk completion time falls inside that coverage. The id is `native_thread_id`, else `sessions.detail_json` `providerSessionThread.nativeSessionId` for `producer = 'provider-session'`, else `session_id` (the CLI-lane native id when that is what the lane stored).
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:269-278` calls that probe with the disk session id and `timestampMs`. Rows with no `promptId` are included. A match drops only the disk copy.

The regression would fail on the old prompt-id join. `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:634-696` reads a real wire file, writes `providerSessionUsageContribution`, and uses a Ptah turn id (`24ae080a-…`) distinct from the wire prompt id (`82ef0fad-…`). The in-range case expects disk input `10` (the second prompt only) plus one ledger fact of input `7`. The old `turn_id = promptId` predicate would have kept both disk prompts (`17`) and the ledger row. Legacy metadata (no `nativeThreadId` column, id only in `detail_json`) is a separate case and expects the same single copy. A non-billable marker that covers the second prompt does not suppress it.

Rows that have neither `native_thread_id` nor a provider-session metadata binding still keep their disk usage. That matches the recorded production shape: Kimi `cli-lane` rows are non-billable coverage markers, so `billableAnalyticsUsageSql` does not let them swallow disk facts.

### Medium — Kimi dedupe ignores the summary window — fixed

`hasWorkspaceKimiTurn` (`session-stats-repository.ts:852` and `:863-865`) returns false for a non-increasing window and for a disk timestamp outside `[fromMs, untilMs)`. The ledger row must also have `occurred_at_ms` inside that half-open window.

The out-of-range case in `usage-summary.service.spec.ts:661-694` places the ledger completion on the summary's exclusive end (`today + 1 day`, `usage-summary.service.ts:44-47`). Coverage still spans both wire prompts. Without the ledger window predicate those prompts would be dropped and the ledger row would also be outside the summary, so the tokens would disappear. The test expects disk input `17`, one fact, and no ledger fact.

### Medium — the 20,000-row valuation budget includes other worktrees — fixed

`getAnalyticsValuationRows` (`session-stats-repository.ts:808-809` and `:818-820`) keeps the workspace predicate only: `COALESCE(s.ledger_workspace_key, t.workspace_key) = ?`. Other worktrees of the same repository go through `getOtherWorktreeValuationRows` (`:812-813`), which adds `scope IS NOT ? AND t.repository_id = ?` and its own `LIMIT ANALYTICS_VALUATION_LIMIT + 1`. `usage-summary.service.ts:116` prices the workspace set. `:218-222` prices foreign rows per repository and passes those overrides only into `getRepositoryUsageTotals`.

`usage-summary.service.spec.ts:590-607` inserts a newer foreign row and expects workspace candidates `[timestampMs]` only. The old `workspace OR repository_id` query would have returned the foreign timestamp as well. The repository total `482_000` micro-USD is the workspace estimates plus that foreign estimate (`141_000 + 200_000 + 141_000`). Stored groups are read back without overrides and stay `unpriced`.

### Medium — Kimi cache-creation tokens drop the D11 estimate — fixed

The bundled `moonshotai/kimi-k2.7-code` card still has input `0.63`, output `3.5`, and cache-read `0.15` per million tokens and no cache-write rate (`libs/shared/src/lib/utils/openrouter-rate-card.ts:14`).

`UsagePricingService.price` (`usage-pricing.service.ts:43-55`) zeros `cacheCreation` only for a D11 alias when the resolved card has no cache-write rate, then prices input, output, and cache read. `calculateExactMessageCost` (`pricing.utils.ts:529-563`) does the same for subscription billing: `omitKimiCacheWrites` keeps a cost, sets `pricingCoverage: 'partial'`, and adds no write term.

`kimi.source.spec.ts:164-178` prices a wire turn with `inputCacheCreation: 3_000` and expects `model-priced` cost `(11_000 * 0.63 + 22_000 * 0.15 + 4_000 * 3.5) / 1e6`. The old `pricesCacheTokens` rejection would have returned `unpriced` and `costUsd: null`. Including the 3,000 writes in the formula would also fail the assertion. `provider-session-usage-ledger.spec.ts:166-180` expects `4.28` and `pricingCoverage: 'partial'` for 1,000,000 input, output, and cache-read tokens plus 50,000 cache-write tokens. `4.28` is `0.63 + 3.5 + 0.15`; a fully unpriced turn would be `null`.

Token counts still include the write bucket. Only its dollars are omitted, which matches D11 (alias estimated at the published K2.7 Code rate; the card has no write rate).

### Low — `state.json` read with no size cap — fixed

`kimi.source.ts:173-188` stats `state.json`, skips the body above `MAX_METADATA_BYTES` (64 MB, `:12`), and caps the stream with `end: MAX_METADATA_BYTES`. A file that grows past the cap during the read is not parsed. Either path sets `partial` and still allows the session-index fallback. An oversized `wire.jsonl` still returns `partial: true` from `FileFactsCache.read` (`libs/backend/usage-analytics/src/lib/sources/file-facts.ts:20`), and `kimi.source.ts:220` folds that into the source status.

`kimi.source.spec.ts:181-186` expects `partial` and no contributions for a 64 MB+1 `state.json` and `wire.jsonl`. The wire half fails if the cache stops reporting `partial`. The state half does not fail on the old `readFile` path: padding the fixture to 64 MB+1 also makes `JSON.parse` fail, and a missing session index already yields `partial` and no contributions. The cap is in the reader, not locked by an assertion that the unbounded read would violate.

### Low — duplicate `gpt-oss-120b` lookup arm — fixed

`modelPricingLookupKeys` (`pricing.utils.ts:270-274`) has one `model === 'gpt-oss-120b'` arm. The second arm is gone.

## New findings

### Low — foreign valuation overflow is not reported

`usage-summary.service.ts:218-222` ignores `foreign.partial`. A repository with more than 20,000 other-worktree rows that still need a price, or a foreign valuation aborted by the source budget, keeps the newest priced overrides and leaves the rest unpriced. `knownCostMicroUsd` on the repository total has no partial flag, and the workspace ledger status no longer says `Stored usage valuation is partial` for those rows. That status was the old, wrong signal; the workspace budget itself is no longer shared.

Suggested fix: when `foreign.partial` is true, set a partial reason on that repository total, or fold one ledger status that names the repository cap. Do not put foreign rows back into `getAnalyticsValuationRows`.

## Checked, not filed

- Kimi ownership is native session id plus coverage, not the wire prompt id. Provider-session coverage is one turn's `[startedAtMs, endedAtMs]` (`provider-session-turn-stream.ts:171` and `:253-267`). Wire `time` is epoch milliseconds on the same machine, written before Ptah records `endedAtMs`, so the completed turn falls inside its own ledger row. A second prompt in the same session is outside that interval and stays on disk unless its own billable row covers it. The spec's second prompt has no prompt id and is kept.
- A billable CLI-lane row can match through `session_id` when `native_thread_id` is null. Current Kimi CLI-lane rows are non-billable `no-usage-event` markers, so they do not hide disk usage. New chat turns go through the provider-session writer, which stores `nativeThreadId`.
- Read-time overrides still do not rewrite the ledger. The valuation spec reads `getWorkspaceUsageGroups` without overrides and still sees `cost_authority: 'unpriced'`.
- D12 Grok pricing was not part of this round.
