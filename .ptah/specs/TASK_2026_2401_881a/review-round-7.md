# Review round 7 — pricing and usage providers

Verdict: **REQUEST_CHANGES**

Scope: uncommitted `git diff` on `fix/pricing-usage-providers` plus untracked `kimi.source.ts`, `kimi.source.spec.ts`, `openrouter-rate-card.ts`, `pricing-model-inventory.ts`, and `pricing-coverage.spec.ts`. `.ptah/specs` files were context only. No source files were edited. Jest, `tsc`, and eslint were not re-run; the findings below are from the diff and the writers those queries call. The new Kimi spec would still pass, because it plants the wire prompt id into `turnId`.

Skills: `ui-ux-designer` and `angular-frontend-patterns` are not available in this session. The dashboard change is a small template and grouping change and was reviewed from source only. No rendered screenshot was taken. `ptah_web_search` has no provider key, so the new published rates were not re-checked against OpenRouter or the vendor pages.

## Findings

### High — Kimi disk usage is counted again beside the ledger

`hasWorkspaceKimiPrompt` treats a disk row as a duplicate only when `turn_id` equals the wire prompt id and the session id matches `native_thread_id`, or `session_id` when the native thread is null.

```832:842:libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts
  async hasWorkspaceKimiPrompt(workspaceKey: string, sessionId: string, promptId: string): Promise<boolean> {
    // ...
        AND (t.native_thread_id = ? OR (t.native_thread_id IS NULL AND t.session_id = ?)) AND t.turn_id = ?
```

The summary calls that with `contribution.sessionId` and `contribution.nativePromptId` (`usage-summary.service.ts` around lines 265–272). `KimiSource` sets `sessionId` to the `~/.kimi-code` session id and `nativePromptId` to the wire `promptId` (`kimi.source.ts` lines 208–262).

Neither writer stores that pair:

- CLI lanes store `turnId: info.turnSeq` (a Ptah sequence) and `sessionId: info.cliSessionId ?? runId` (`lane-completion-outcome.ts` lines 215–219). `nativeThreadId` is whatever the caller passed, not the wire prompt id.
- Provider sessions store `turnId: turn.turnId` and the Ptah `sessionId`, and they do not set `nativeThreadId` (`provider-session-usage-capture.ts` lines 66–70).

A Kimi turn that Ptah recorded and that also exists under `~/.kimi-code/sessions/**/agents/main/wire.jsonl` therefore survives dedupe. Token totals and the D11 estimate are added twice. Prompts with no `promptId` skip the check entirely, because `nativePromptId` is omitted.

The new spec hides this. It records `turnId: 'ledger'` equal to `nativePromptId` (`usage-summary.service.spec.ts` lines 627–648). That is not the id `recordLaneUsageOutcome` or `providerSessionUsageContribution` writes.

Fix: persist the wire session id and prompt id on the Kimi ledger row (a dedicated column or the existing `native_thread_id` / `turn_id` pair), and match those. Add a regression that records through `recordLaneUsageOutcome` (or the provider-session contribution) with `turnSeq` / the provider turn id and still expects one copy. Until that identity exists, do not drop disk rows.

### Medium — Kimi dedupe ignores the summary window

`hasWorkspaceCodexRun` requires `occurred_at_ms >= ? AND occurred_at_ms < ?` (`session-stats-repository.ts` lines 856–864). `hasWorkspaceKimiPrompt` (lines 835–842) does not. Once the prompt key is fixed, a ledger row outside the selected range still suppresses a disk prompt inside the range, and the ledger row is not in the summary. The spend disappears.

Fix: take the same `fromMs` / `untilMs` bounds as the Codex probe, and reject a non-increasing range.

### Medium — the 20,000-row valuation budget includes other worktrees

`getAnalyticsValuationRows` keeps the newest `ANALYTICS_VALUATION_LIMIT` rows that match this workspace **or** any of its repository ids (`session-stats-repository.ts` lines 822–825). `valueLedgerRows` prices only the first 20,000 and sets `partial` when the query returns one more (`usage-summary.service.ts` inside `valueLedgerRows`).

A busier worktree of the same repository can fill that window. This workspace's older unpriced rows stay unpriced, while the foreign rows' estimates show up only on the repository rollup (`getRepositoryUsageTotals` applies the same overrides and does not filter by workspace). The status text becomes `Stored usage valuation is partial` and replaces the coverage reason.

Fix: limit valuation candidates to the workspace being summarized. Price other worktrees only inside the repository-total query, with a separate cap.

### Medium — Kimi cache-creation tokens drop the whole D11 estimate

`KimiSource` maps `inputCacheCreation` to `cacheWriteTokens` (`kimi.source.ts` lines 257–260). The bundled `moonshotai/kimi-k2.7-code` card has a cache-read rate and no cache-write rate (`openrouter-rate-card.ts` lines 12–14). `pricesCacheTokens` then rejects any row with a positive cache write (`pricing.utils.ts` lines 384–388), and `UsagePricingService.price` returns `unpriced` for the entire turn (`usage-pricing.service.ts` lines 47–48).

The source spec's default bucket has `inputCacheCreation: 3`, but the pricing example uses `inputCacheCreation: 0` (`kimi.source.spec.ts` lines 12 and 164–178). Ordinary wire turns that created cache stay at no cost, including input and output that do have rates.

Fix: put a published cache-write rate on the K2.7 Code card, or price the input, output, and cache-read buckets and keep only the write portion unpriced. Cover a non-zero `inputCacheCreation` in the pricing spec.

### Low — `state.json` is read with no size cap

`wire.jsonl` goes through `FileFactsCache` (64 MB, oversize files contribute nothing). `session_index.jsonl` is capped at 64 MB (`kimi.source.ts` lines 12 and 89–96). `state.json` is `readFile`'d in full (line 173). A huge or hostile `state.json` is loaded into the usage-summary process. A `wire.jsonl` over 64 MB is skipped entirely, so that session's usage is missing rather than truncated.

Fix: stat `state.json` and skip or mark partial above the same cap. For an oversize wire file, keep the partial status and do not pretend the session had no usage.

### Low — duplicate lookup arm

`modelPricingLookupKeys` checks `model === 'gpt-oss-120b'` twice (`pricing.utils.ts` lines 270–271). The second arm is dead. Delete it.

## Checked, not filed

- Codex CLI lane input is gross. `codex-event-translator.ts` `counters()` defines uncached as `inputTokens - cachedInputTokens - cacheWriteInputTokens`, and `laneUsage` stores that gross `inputTokens` plus the cache columns. `analyticsInputSql` applies the same split only for `producer = 'cli-lane'` and canonical provider `openai-codex`, and only when both cache columns are non-null. The current translator writes cache write as `0`, not null. Checkpoints already store a net input (`codex-rollout-usage.reader.ts`) and are left alone. The review-lane expectation change from 150 to 140 matches a gross 100 with 10 cached tokens. It is not a weakened assertion.
- Read-time overrides do not rewrite the ledger. `analyticsCostSql` fills a cost only when `known_cost_micro_usd` is null and `cost_authority` is `unpriced`. The valuation spec reads the groups again without overrides and still sees `unpriced`.
- Codex model backfill stays unset when disk evidence disagrees (`codexSessionModels` writes `null`, and `null ?? undefined` does not override). One agreeing model is applied. Disk copies of a billable native thread are still dropped by `hasWorkspaceCodexRun`, now matched on `native_thread_id` as well as `session_id`.
- `CodexLaneEvents` keeps `usageModelId` when the terminal arrives before the usage event and puts that model on the turn-scoped segment (`codex-lane-events.ts` lines 98–105 and 250–278).
- Hour slices line up with UTC day bounds (`since` is a multiple of 86,400,000, and the slice is 3,600,000), so `byHour.get(cursor)` hits the override bucket on the signal path.
- D11 aliases `kimi-for-coding` and `kimi-for-coding-highspeed`, with or without a `kimi-code/` or `kimi-cli/` prefix, resolve only to `moonshotai/kimi-k2.7-code` at 0.63 / 3.5 / 0.15 USD per million. The 1,000,000-token fixture at 4.28 USD matches that card. `kimi-code/k3.1-pro` stays unpriced.
- Haiku 5.5 with missing, non-integer, or non-positive context uses the base tier and can understate prompts above 100,000 tokens. The rate card says so, and the tests were updated to that rule rather than loosened.
- `gemini-pro-orchestrator` and the Grok inventory ids remain in `KNOWN_UNPRICED_MODELS`. Grok 4.7 is still unpriced offline; the inventory records that the bundled map has no Grok tier selector.
- An unresolved Claude owner (`identityKind: 'unknown'`, no account, source, read time, or windows) is removed from `activeAccountKey` and is not marked Selected (`provider-account-grouping.model.ts` lines 37–40). The card status is `No recent reading` and the source line is omitted so the badge is not repeated. This was not checked in a browser.
- The settings e2e fixture answers `ptahCli:listModels` for a known CLI id. That is fixture scope only.

## Unmet

Grok usage is still explicitly unpriced. Kimi overlap dedupe does not key off a value the ledger stores, so the double-count fix is not in effect for production rows.
