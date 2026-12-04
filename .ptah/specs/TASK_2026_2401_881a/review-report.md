# Code Logic Review — `TASK_2026_2401_881a`

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 6/10 |
| Assessment | REVISE |
| Blocking issues | 0 |
| Serious issues | 1 |
| Moderate issues | 3 |
| Failure modes found | 4 |

New writes, the tier-dialog key path, the SQL alias CASE, and Codex disk-vs-ledger overlap for rows that are processed again are wired the way D1–D6 describe. The score stays out of the 7–8 band because an existing ledger that already stored both the live row and the replay row as billable still adds both amounts, and the new read-time merge hides that under one provider. It stays out of the 3–4 band because the happy path for a new event does canonicalise, dedupe, and price the display ids the specs name.

`ptah_lsp_references` on `canonicalUsageProviderId` failed: it resolved `C:/projects/PtahCode/libs/shared/src/lib/providers/usage-attribution.ts`, which is not in the main checkout. Usages below are from `ptah_grep` on this worktree. No `code-style-review.md` was present. Jest suites named in the batch reports were not re-run here.

## Five logic questions

### 1. How does this fail silently?

An existing workspace whose live row and replay row are both still `billable = 1` under two spellings of the same vendor (`claude` and `anthropic`, `codex` and `openai-codex`) is grouped into one provider and one cost. `getWorkspaceUsageGroups` sums every billable row (`session-stats-repository.ts:819-828`). The overlap `UPDATE` that clears `billable` runs only inside `writeEventInTransaction` (`session-stats-repository.ts:481-527`). Nothing revisits rows that were both marked billable before this change. `UsageAnalyticsService` keeps live and replay as separate facts (`usage-summary.service.ts:85` includes `row.source` in the key) and `foldUsageSummary` adds those costs (`usage-summary-fold.ts:155-186`). The dashboard shows one Anthropic or Codex total that is the sum of both copies. Batch A records the same limit (`batch-A-report.md:89-91`).

### 2. What user action produces unexpected behaviour?

Opening Usage after this build, without a new turn that rewrites the old event, shows the merged provider with the doubled spend. A top-session card can name `__session_residual__` / `__unattributed__` as the session model (`session-stats-repository.ts:889-902`) while the chat sidebar refuses those ids (`session-stats-ledger-reader.ts:36`). The plan-limits header can still count a last-known near-limit card (`plan-limits-panel.component.ts:198-199`) after limit-reached counts started ignoring `lastKnown` (`plan-limits-panel.component.ts:195-196`).

### 3. What input data produces a wrong answer?

- Two billable copies of the same usage, already stored, as above.
- A display id the shared formatter emits for a legacy Claude id. `formatClaudeModelDisplayName('claude-3-5-haiku')` is `Haiku 3.5` (`pricing.utils.ts:738-742`). `normalizePricingModelId('Haiku 3.5')` returns `claude-haiku-3-5` (`pricing.utils.ts:246-247`). The rate card key is `claude-3-5-haiku`, not `claude-haiku-3-5`, so the lookup misses and the cost stays null. Modern `Opus 5.5` / `Sonnet 5.5` round-trip onto `claude-opus-5-5` / `claude-sonnet-5-5` and are priced. This is a miss, not a cheaper card.
- A parenthetical effort suffix on an id that is not `Family N.N` and not a Gemini id. `normalizePricingModelId` computes the stripped form and then returns the original tail when the Claude display regex does not match (`pricing.utils.ts:243-247`). `findModelPricing` only retries the stripped id when the base starts with `gemini-` (`pricing.utils.ts:193-197`). `claude-sonnet-4-5 (medium)` and `kimi-k2.5 (high)` therefore miss the catalog through this helper. The Antigravity ledger and `UsagePricingService` have a second fallback, so the profile path still prices `claude-sonnet-5-5-medium` and `Opus 5.5 (medium)`.

Checked and not a wrong-price match: `Opus 4.5` maps to `claude-opus-4-5` ($5/$25), not `claude-opus-4` ($15/$75). `Sonnet 5` stays null because `claude-sonnet-5` is absent; `Sonnet 5.5` hits `claude-sonnet-5-5`. Haiku 5.5 stays unpriced until `contextTokens` is present (`anthropic-rate-card.ts:33-38`), which the ledger spec asserts.

SQLite `GLOB` for `claude[-_.]*` and the opus/sonnet/haiku prefix checks match `canonicalUsageProviderId`'s JavaScript regex on the cases compared (including NBSP and U+1680). `sqlLiteral` escapes quotes (`session-stats-repository.ts:14-18`). Every `canonicalProviderSql` call site passes a fixed alias (`t`, `live`, `replay`, `lane`, `checkpoint`, `session_usage_turns`).

### 4. What happens when a dependency fails?

`CliInstanceModelsLoader.listModels` throws when `ptahCli:listModels` is not a success (`cli-instance-models-loader.service.ts:18-19`). The modal catch keeps the request token and sets `status: 'error'` (`cli-tier-mapping-modal.component.ts:226-238`). A persisted list from `ptahCli:listModels` omits `error` (`ptah-cli-rpc.handlers.ts:376-390`), so `savedModelListNotice` still runs and the template takes the notice branch, not the error alert (`cli-tier-mapping-modal.component.html:38-60`). A newer request increments `catalogueRequest` before the await, and the stale response returns without writing. OpenRouter pricing failures are swallowed and the bundled card is used (`usage-pricing.service.ts:21-34`). Kimi with no `costUsd` is estimated as `covered-by-subscription` because the profile `kimi` is subscription (`provider-session-usage-ledger.ts:52-64`). A reported `costUsd` still wins, via the `api-key` short-circuit in `priceTurn` (`provider-session-usage-ledger.ts:385-403`), so subscription mode does not drop a provider-reported cost.

### 5. What is missing that the requirements never mentioned?

No one-shot pass over rows that are already both billable. D2 asks for replay/live dedup of old rows; the code does that only when an event is written again. External disk facts other than the ledger are not passed through `canonicalUsageProviderId` before the fact key (`usage-summary.service.ts:232`). Codex is safe because `CodexSource` now emits `providerId: 'openai-codex'` while `sourceId` stays `codex` (`codex.source.ts:73`), and `hasWorkspaceCodexRun` matches historical `codex` rows through the CASE (`session-stats-repository.ts:762`). `kimi` → `kimi-cli` is an orchestrator addition beyond the D2 alias list (see Decisions). Sentinel rows stay `unknown` when the event provider is unknown, because inference looks at that row's model id (`sqlite-session-usage-sink.ts:281`, `318`). D3 only infers Claude model ids, so that part matches the decision.

## Failure modes

### Doubled spend under the merged provider

- Trigger: live and replay (or `codex` and `openai-codex`) rows for the same usage were both stored `billable = 1` before canonical ids existed, and no later write touches those event keys.
- Symptom: one Anthropic or Codex cost that is the sum of both copies. The old split across "Unknown" / "Claude" is gone, so the inflation is harder to see.
- Evidence: `session-stats-repository.ts:481-527` and `:819-828`; `usage-summary.service.ts:85-95`; `usage-summary-fold.ts:155-186`.
- Current handling: dedup on the next `writeEventInTransaction` only. Read aggregation sums billable rows.
- Recommendation: run the existing overlap `UPDATE` once for stored rows (same canonical provider, thread or session, overlapping coverage), or apply that predicate in `getWorkspaceUsageGroups` so a replay row covered by a billable live row is not summed. Add a fixture that inserts both rows as already billable and asserts a single cost without writing a new event.

### Top session model is the sentinel

- Trigger: `__session_residual__` or `__unattributed__` has the highest `known_cost` in the session.
- Symptom: Usage top sessions show "Session overhead" or "Unattributed model" as the session's model. The chat sidebar still picks a real model.
- Evidence: `session-stats-repository.ts:889-902` ranks every `model_id`. `session-stats-ledger-reader.ts:36` filters `isUsageSentinelModelId`. The dashboard only relabels (`usage-summary.view-model.ts:311-312`).
- Current handling: label helper, no rank filter on the analytics query.
- Recommendation: exclude sentinel model ids in the `ranked_models` CTE, matching the sidebar reader.

### Legacy and parenthetical ids miss the rate card

- Trigger: model id `Haiku 3.5` / `Sonnet 3.5` (the formatter's own legacy display), or `claude-sonnet-4-5 (medium)` / `kimi-k2.5 (high)` through `findModelPricing` without the Antigravity fallback.
- Symptom: cost stays null (`—`) even though the base id is on the card.
- Evidence: `pricing.utils.ts:243-247`, `pricing.utils.ts:193-197`, `pricing.utils.ts:738-742`.
- Current handling: Antigravity `priceTurn` and `UsagePricingService` strip effort again for that profile (`provider-session-usage-ledger.ts:416-423`, `usage-pricing.service.ts:17-33`). Other `findModelPricing` callers do not.
- Recommendation: when the effort strip changes the id, return that stripped id from `normalizePricingModelId`. Map legacy `Family G.S` display names back onto `claude-<gen>-<sub>-<family>` before the modern `claude-<family>-<major>-<minor>` form.

### Last-known near-limit still counts as current

- Trigger: an owner with no source and no `readAt`, status not `available`, whose recorded window is near the limit.
- Symptom: the card says "Last known: …" but the panel's near-limit count includes it. The limit-reached count does not include the sibling case.
- Evidence: `provider-limit-card.view-model.ts:456-463`; `plan-limits-panel.component.ts:195-199`.
- Current handling: `reachedCount` checks `!card.lastKnown`. `nearCount` does not.
- Recommendation: apply the same `!card.lastKnown` filter to `nearCount`.

## Blocking issues

None.

## Serious issues

### Existing billable duplicates are summed after the alias merge

- File: `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:481` and `:819`
- Scenario: both the live row and the replay row (or both provider spellings) are already `billable = 1`. The user opens Usage and no new event rewrites those keys.
- Impact: spend for that usage is counted twice under the canonical provider. D2's dedup does not repair rows until they are written again.
- Fix: one reconciliation pass, or a read-time exclusion, as in the failure mode above. Cover it with a repository spec that does not call `writeEvent` between the two inserts and the group query.

## Moderate and minor issues

- Moderate: analytics top-session rank includes sentinel model ids. `session-stats-repository.ts:889-902` versus `session-stats-ledger-reader.ts:36`.
- Moderate: `normalizePricingModelId` drops a non-matching effort strip and inverts legacy Claude display names. `pricing.utils.ts:243-247`, `pricing.utils.ts:738-742`.
- Moderate: `nearCount` still counts last-known cards. `plan-limits-panel.component.ts:198-199`.

No signal misuse. `catalogueRequest` is a plain counter checked after `await` (`cli-tier-mapping-modal.component.ts:226-230`). The plan-limits provider `effect` reads `activeProviderId` and loads inside `untracked` (`plan-limits-panel.component.ts:222-225`). `groupProviderAccounts` marks one owner key selected (`provider-account-grouping.model.ts:36-42`).

## Data flow

1. Tier dialog calls `ptahCli:listModels` with the instance id (`cli-instance-models-loader.service.ts:14-17`). OK for the instance key. Persisted lists omit `error`, so the saved-list notice still shows.
2. SDK `beginRun` stores `providerProfile.providerId ?? capacityRoute.providerId` (`sdk-agent-adapter.ts:1180-1186` and the resume / relaunch sites in the same diff). OK.
3. Sink and replay cursor write `canonicalUsageProviderId` per row (`sqlite-session-usage-sink.ts:249`, `usage-cursor-repository.ts:65`). OK for new rows. Sentinel model ids do not infer Anthropic when the provider is unknown. That matches D3.
4. `writeEventInTransaction` dedupes with `canonicalProviderSql` (`session-stats-repository.ts:441-527`). OK for events processed now. Gap: rows already both billable.
5. `session_stats.provider_id` is `first.providerId` (`session-stats-repository.ts:567`). New sink rows are already canonical, so a single-provider event is fine. A mixed event (unknown provider, one Claude model and one other) stores the first row's provider on the session row. Analytics does not read that column; it reads turn groups.
6. `getWorkspaceUsageGroups` groups by the CASE (`session-stats-repository.ts:819-828`). OK for merging labels. Sums every billable row, so step 4's gap becomes one inflated total.
7. Codex disk facts use `openai-codex` / source `codex`. `hasWorkspaceCodexRun` uses the CASE, so a historical `codex` ledger row still suppresses the disk copy (`usage-summary.service.ts:218-224`, `session-stats-repository.ts:753-766`). OK.
8. Dashboard fold canonicalises again (`usage-summary-fold.ts:140`). Idempotent. It also adds the doubled facts from step 6.
9. Provider-session `priceTurn` prices `Opus 5.5 (medium)` at `claude-opus-5-5` and subscription-estimates Kimi when the profile is `kimi` (`provider-session-usage-ledger.ts:56`, `:379-423`). Reported `costUsd` stays authoritative. Gap: legacy display ids and non-Gemini parenthetical ids through `findModelPricing` alone.
10. Plan limits: one selected account; owners with no source and no read time render "Last known". Gap: near-limit tally.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| D1 tier dialog lists models with the instance key | COMPLETE | Stale-request guard and saved-list notice still behave as the modal spec describes |
| D2 one canonical provider id on write, read, and dedup | PARTIAL | Write and read merge ids. Dedup does not repair rows already both billable |
| D3 unknown + Claude model → anthropic; other unknown → Unattributed | COMPLETE | SQL and JS inference agree on the cases compared. Sentinels stay unknown |
| D4 SDK passes the resolved provider into the stats owner | COMPLETE | New session, resume, and relaunch `beginRun` sites pass it |
| D5 sentinel labels in dashboard and sidebar | PARTIAL | Labels exist. Analytics top-session rank can still select the sentinel |
| D6 Kimi subscription billing and display-id pricing | PARTIAL | Antigravity display ids and subscription authority match the specs. Legacy display ids and a discarded effort strip do not |
| Plan limits: one Selected account, stale owner as "Last known" | PARTIAL | One selected key. Last-known status matches the no-reading case. `nearCount` still treats that card as current |
| D7 Admin usage API out of scope | COMPLETE | Not implemented |

Implicit requirements not addressed: a backfill or read-time suppression for historical double billing.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Empty provider, Claude model id | YES | `canonicalUsageProviderId` and the SQL CASE | Sentinel model id on the same event stays `unknown` |
| `claude` / `claude-cli` / `codex` already stored | YES for labels | CASE at read | Costs still double while both rows are billable |
| Codex disk + ledger, either arrival order | YES | CASE in `hasWorkspaceCodexRun` and the write overlap | Needs a write to clear old billable flags |
| Persisted model list with `failureReason` and no `error` | YES | Handler omits `error`; modal shows the notice | Transport failure still clears the list |
| Stale `listModels` response | YES | `catalogueRequest` | |
| Haiku 5.5 without context tokens | YES | Unpriced, not the low tier | |
| `Opus 4.5` vs `Opus 4` | YES | Distinct catalog keys | |
| Kimi `costUsd` present | YES | Reported cost wins over the subscription estimate | |
| Two accounts for the selected provider | YES | One key, current reading then newest | |
| Last-known near limit | NO | Count includes it | `plan-limits-panel.component.ts:198` |
| Legacy `Haiku 3.5` as a model id | NO | Maps to `claude-haiku-3-5` | Misses `claude-3-5-haiku` |

## Decisions

- Treat `kimi` → `kimi-cli` and `antigravity-cli` → `antigravity` as intended. `batches.md` records the orchestrator adding those aliases after D2. `providerDisplayName('kimi')` therefore reads "Kimi", and the `kimi: 'Kimi Code'` entry in `usage-formatting.ts:249` is unreachable. Options were keep the products split (C2) or fold them (later alias). Evidence: `usage-attribution.ts:29` and `batches.md`. Reversible by deleting the alias.
- Do not call the historical double-count out of scope. Batch A disclosed it, and D2 still asks for dedup of old rows. The review treats the missing pass as a defect.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Top risk: existing live/replay pairs that are both billable become one inflated provider total.
- What a robust implementation would add: a one-time or read-time overlap suppression with a spec that never rewrites the event; sentinel exclusion in `getWorkspaceTopSessions`; `normalizePricingModelId` keeping the stripped id and the legacy Claude display form; `nearCount` ignoring `lastKnown`.
