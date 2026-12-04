# Pricing coverage for TASK_2026_2401_881a

134 provider/model pairs, 98 with a bundled text rate and 36 with a documented exception. The table comes from the same source inventory and lookup used by the guard.

## Scope and behavior

- The inventory imports provider-registry defaults and the existing Anthropic and Codex rate cards. It also includes Claude display labels, dated legacy examples, and concrete model IDs from repo captures of the CLI and provider-session surfaces. Claude's `supportedModels()`, Codex's `model/list`, Kimi and Copilot's ACP options, Cursor's SDK catalog, and OpenCode's CLI catalog can change outside the repository.
- Copilot has no concrete static production model catalog. Its ACP adapter forwards the signed-in catalog and the repo's synthetic entries use test IDs. Cursor's Composer IDs and OpenCode's configured-model examples appear in the table. Catalog coverage measures available token rates. OpenCode and Copilot provider-session turns can still have unknown billing, and any profile can return valid provider-reported cost without a catalog rate.
- Antigravity uses the exact ID first, then the base ID for a recognized effort suffix. The provider-session ledger values measured subscription usage at equivalent API rates and retains the published key in provenance. Kimi already used this billing mode under the `kimi` profile. Existing provider attribution aliases stay in effect.
- Haiku 5.5 uses the published base tier for unknown context. The input/output rates rise from $0.10/$0.50 to $0.50/$2.50 per million past 100,000 context tokens. The fallback can understate cost if the actual request exceeded that threshold. The native path labels cost as estimated, and the subscription path labels it as API-equivalent value covered by the plan. Explicit variant tags still require their own tariff.
- Analytics uses the same normalized catalog keys and bundled fallback when it prices contributions. Persisted Antigravity turns feed the dashboard through the SQLite ledger. The external CLI placeholder does not supply those rows. Historical grouped ledger facts already saved with null cost still show unavailable. The report `live-real-data-findings.md` documents that pre-existing gap.
- Evidence from `kimi-grok-usage-research.md` and TASK_2026_2379_60cb shows a live Kimi reply with no `PromptResponse.usage` and a `usage_update` containing only context used/size. The generic ACP runtime accepts both prompt-response usage shapes and emits valid counters on the terminal event. The adapter persists that event, as the synthetic Kimi round trip verifies. A context-only notification has no turn-owned billing buckets. Native wire files hold actual buckets and use the `kimi-code/kimi-for-coding*` aliases. Wire ingestion and deduplication require separate work.
- Dashboard model rows show an em dash with “No price for this model”. Its aggregation labels a known subtotal when some rows are unpriced. Chat inspector shows an em dash with “Not priced” on its focused Cost tooltip, and finite zero uses the numeric branch. Verified from the existing components, regression assertions and the dashboard capture in `live-real-data-findings.md`.

## Sources consulted

- Exact standard text prices and cache reads for Gemini 4, Gemini 3.8 Flash, Kimi API IDs and GPT-OSS 120B, retrieved 2026-12-04. [OpenRouter model endpoint](https://openrouter.ai/api/v1/models)
- Sonnet 5, Opus 5 and both Haiku 5.5 tiers, checked 2026-12-04. [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- Gemini developer tariffs and separate context storage, checked 2026-12-04. [Google AI Studio pricing](https://aistudio.google.com/docs/pricing)
- Kimi API inference and the distinct Kimi Code alias and quota documentation, checked 2026-12-04. [Kimi API pricing](https://platform.kimi.ai/docs/pricing/chat) [Kimi Code model configuration](https://www.kimi.com/en/help/kimi-code/models)
- Grok 4.7 has published speed and long-context tiers. The flat map has no identified CLI speed tier, and the captured mini ID lacked a matching rate. [Grok model pricing tiers](https://docs.grok.com/build/agents-window/help/models-and-usage/available-models)
- Existing dated Codex card and its provider model links. The `gpt-5.6-sol` entry is marked promotional through 2026-11-21 in that card and needs a separate rate refresh. [OpenAI pricing](https://platform.openai.com/docs/pricing)

## Files changed

- Shared pricing and coverage under `libs/shared/src/lib/utils/` — `anthropic-rate-card.ts`, `openrouter-rate-card.ts`, `pricing.utils.ts`, `pricing-model-inventory.ts`, `pricing-coverage.spec.ts`, `pricing.utils.spec.ts` and `pricing-review-regressions.spec.ts`.
- Backend regression coverage — `provider-session-usage-ledger.spec.ts` and `usage-pricing.service.spec.ts`.
- `libs/shared/src/testing/index.ts` exposes the inventory to the ledger matrix test.
- This report.

## Open risks

- The exception rows below identify the unpriced families. Usage with an unsupported cache bucket stays unpriced even when input/output prices are available. The retrieved Kimi K2.5 entry had no cache-read price. Gemini storage fees require evidence beyond text-token counts.
- The inventory covers static repo evidence. Models newly advertised by providers and manually configured IDs can still need runtime catalog hydration, explicit reported cost or future rate-card updates. Source-level and existing UI regression evidence covers unavailable-versus-zero rendering.

## Verification

| Focused check | Result |
|---|---|
| Shared pricing guard and pricing regression specs | 3 suites, 340 tests passed |
| Agent SDK ledger and provider-session chat adapter specs | 2 suites, 149 tests passed, including 55 inventory-based ledger cases |
| Analytics pricing and summary specs | 2 suites, 41 tests passed |
| Dashboard usage table rows spec | 15 tests passed |
| Chat inspector session stats spec | 23 tests passed |
| `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` | Passed |
| `npx eslint` on the 10 changed TypeScript files | Passed, 0 errors and 0 warnings |

568 focused tests passed across 9 suites. The UI checks used existing component specs and the prior Electron dashboard capture.

## Inventory

| Provider | Model ID | Input / output / cache read per MTok (USD) | Source or unpriced reason |
|---|---|---:|---|
| z-ai | `glm-5.2` | — | Native Z.AI plan and OpenRouter routes have separate tariffs. |
| z-ai | `glm-5.3` | — | Native Z.AI and OpenCode tariffs are separate from OpenRouter routing prices. |
| z-ai | `glm-5.3-flash` | — | Native Z.AI and OpenCode tariffs are separate from OpenRouter routing prices. |
| openai-codex | `gpt-6-sol` | 2 / 10 / 0.2 | [Published](https://platform.openai.com/docs/models/gpt-6-sol) |
| openai-codex | `gpt-6.1-sol` | 2 / 10 / 0.1 | [Published](https://platform.openai.com/docs/models/gpt-6.1-sol) |
| openai-codex | `gpt-6-luna` | 0.1 / 0.5 / 0.01 | [Published](https://platform.openai.com/docs/models/gpt-6-luna) |
| ollama | `qwen3:8b` | — | Local Ollama uses a route-level zero API cost. |
| ollama | `devstral` | — | Local Ollama uses a route-level zero API cost. |
| ollama | `qwen3:32b` | — | Local Ollama uses a route-level zero API cost. |
| ollama-cloud | `gpt-oss:20b-cloud` | — | Ollama Cloud gets usage and pricing from its own account route. |
| ollama-cloud | `kimi-k2.6:cloud` | — | Ollama Cloud gets usage and pricing from its own account route. |
| ollama-cloud | `glm-5.3:cloud` | — | Ollama Cloud gets usage and pricing from its own account route. |
| claude-cli | `claude-opus-5-5` | 4 / 20 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| claude-cli | `claude-sonnet-5-5` | 2 / 10 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| claude-cli | `claude-haiku-5-5` | 0.1 / 0.5 / 0.01 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| sakana | `fugu` | — | Sakana does not publish a token tariff in its model discovery API. |
| sakana | `fugu-ultra` | — | Sakana does not publish a token tariff in its model discovery API. |
| opencode-zen | `claude-sonnet-5` | 2 / 10 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| opencode-zen | `claude-opus-5` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| opencode-zen | `claude-haiku-4-5` | 1 / 5 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| opencode-go | `glm-5.3` | — | Native Z.AI and OpenCode tariffs are separate from OpenRouter routing prices. |
| opencode-go | `kimi-k3` | 0.192 / 15.9 / 0.182 | [Published](https://openrouter.ai/api/v1/models) |
| opencode-go | `glm-5.3-flash` | — | Native Z.AI and OpenCode tariffs are separate from OpenRouter routing prices. |
| anthropic | `claude-opus-5-5` | 4 / 20 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-sonnet-5-5` | 2 / 10 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-fable-5-2` | 8 / 40 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-fable-5-1` | 10 / 50 / 0.25 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-opus-4-8` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-opus-4-7` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-opus-4-6` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-opus-4-5` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-opus-4-1` | 15 / 75 / 1.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-opus-4` | 15 / 75 / 1.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-sonnet-4-6` | 3 / 15 / 0.3 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-sonnet-4-5` | 3 / 15 / 0.3 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-sonnet-4` | 3 / 15 / 0.3 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-haiku-4-5` | 1 / 5 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-sonnet-5` | 2 / 10 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-opus-5` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-haiku-5-5` | 0.1 / 0.5 / 0.01 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-haiku-4-5-20251001` | 1 / 5 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `claude-3-5-sonnet` | — | Legacy model without a bundled exact tariff in the current card. |
| anthropic | `claude-3-5-sonnet-latest` | — | Legacy moving alias without an independently identified tariff. |
| anthropic | `claude-3-5-sonnet-20241022` | — | Retired snapshot omitted by the current Anthropic pricing table. |
| anthropic | `opus` | — | Claude CLI selection alias whose resolved model depends on the account and version. |
| anthropic | `sonnet` | — | Claude CLI selection alias whose resolved model depends on the account and version. |
| anthropic | `haiku` | — | Claude CLI selection alias whose resolved model depends on the account and version. |
| anthropic | `Opus 5.5` | 4 / 20 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Sonnet 5.5` | 2 / 10 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Opus 4.8` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Opus 4.7` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Opus 4.6` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Opus 4.5` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Opus 4.1` | 15 / 75 / 1.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Opus 4` | 15 / 75 / 1.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Sonnet 4.6` | 3 / 15 / 0.3 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Sonnet 4.5` | 3 / 15 / 0.3 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Sonnet 4` | 3 / 15 / 0.3 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Haiku 4.5` | 1 / 5 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Sonnet 5` | 2 / 10 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Opus 5` | 5 / 25 / 0.5 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Haiku 5.5` | 0.1 / 0.5 / 0.01 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Claude Opus 5.5` | 4 / 20 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Claude Sonnet 5` | 2 / 10 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Claude Haiku 5.5` | 0.1 / 0.5 / 0.01 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| anthropic | `Fable 5.2` | 8 / 40 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| openai-codex | `gpt-6-astra` | 10 / 50 / 1 | [Published](https://platform.openai.com/docs/models/gpt-6-astra) |
| openai-codex | `gpt-5.6-sol` | 4 / 20 / 0.4 | [Published](https://platform.openai.com/docs/models/gpt-5.6-sol) |
| openai-codex | `gpt-5.6-terra` | 2 / 12 / 0.2 | [Published](https://platform.openai.com/docs/models/gpt-5.6-terra) |
| openai-codex | `gpt-5.6-luna` | 0.2 / 1.2 / 0.02 | [Published](https://platform.openai.com/docs/models/gpt-5.6-luna) |
| openai-codex | `gpt-5.3-codex` | — | Published ordinary rates omit an exact cache-write rate used by Codex. |
| openai | `gpt-4o` | 2.5 / 10 / — | Existing bundled OpenAI rate |
| openai | `gpt-4o-mini` | 0.15 / 0.6 / — | Existing bundled OpenAI rate |
| openai | `gpt-4-turbo` | 10 / 30 / — | Existing bundled OpenAI rate |
| openai | `gpt-4` | 30 / 60 / — | Existing bundled OpenAI rate |
| openai | `gpt-3.5-turbo` | 0.5 / 1.5 / — | Existing bundled OpenAI rate |
| openai | `openai/gpt-oss-120b` | 0.03 / 0.187 / 0.03 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-neon-low` | 3 / 15 / 0.15 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-neon-medium` | 3 / 15 / 0.15 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-neon-high` | 3 / 15 / 0.15 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-neon-xhigh` | 3 / 15 / 0.15 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-hydrogen-low` | 1.5 / 7.5 / 0.075 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-hydrogen-medium` | 1.5 / 7.5 / 0.075 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-hydrogen-high` | 1.5 / 7.5 / 0.075 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-hydrogen-xhigh` | 1.5 / 7.5 / 0.075 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-carbon` | 4 / 20 / 0.2 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-carbon-low` | 4 / 20 / 0.2 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-carbon-medium` | 4 / 20 / 0.2 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-carbon-high` | 4 / 20 / 0.2 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-argon` | 4 / 20 / 0.2 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-argon-low` | 4 / 20 / 0.2 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-argon-medium` | 4 / 20 / 0.2 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-argon-high` | 4 / 20 / 0.2 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-3.8-flash` | 0.825 / 4.125 / 0.0825 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-3.8-flash-low` | 0.825 / 4.125 / 0.0825 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-3.8-flash-medium` | 0.825 / 4.125 / 0.0825 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-3.8-flash-high` | 0.825 / 4.125 / 0.0825 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `claude-opus-5-5` | 4 / 20 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `claude-opus-5-5-low` | 4 / 20 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `claude-opus-5-5-medium` | 4 / 20 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `claude-opus-5-5-high` | 4 / 20 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `claude-sonnet-5-5` | 2 / 10 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `claude-sonnet-5-5-low` | 2 / 10 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `claude-sonnet-5-5-medium` | 2 / 10 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `claude-sonnet-5-5-high` | 2 / 10 / 0.1 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `gemini-4-neon` | 3 / 15 / 0.15 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-4-hydrogen` | 1.5 / 7.5 / 0.075 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `gemini-pro-orchestrator` | — | Internal Antigravity route without a published API tariff. |
| antigravity | `gemini-pro-orchestrator-neon` | — | Internal Antigravity route without a published API tariff. |
| antigravity | `gemini-pro-orchestrator-argon` | — | Internal Antigravity route without a published API tariff. |
| antigravity | `gpt-oss-120b-medium` | 0.03 / 0.187 / 0.03 | [Published](https://openrouter.ai/api/v1/models) |
| antigravity | `Opus 5.5 (medium)` | 4 / 20 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `Sonnet 5` | 2 / 10 / 0.2 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| antigravity | `Haiku 5.5` | 0.1 / 0.5 / 0.01 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| kimi-cli | `kimi-k2.5` | 0.6 / 3 / — | [Published](https://openrouter.ai/api/v1/models) |
| kimi-cli | `kimi-k2.6` | 0.65 / 3.41 / 0.15 | [Published](https://openrouter.ai/api/v1/models) |
| kimi-cli | `kimi-k2.7-code` | 0.63 / 3.5 / 0.15 | [Published](https://openrouter.ai/api/v1/models) |
| kimi-cli | `kimi-k2-turbo-preview` | — | Legacy preview without a matching rate in the current catalogs checked. |
| kimi-cli | `kimi-k3` | 0.192 / 15.9 / 0.182 | [Published](https://openrouter.ai/api/v1/models) |
| kimi-cli | `kimi-k3.1-pro` | 0.253 / 8.8 / 0.18 | [Published](https://openrouter.ai/api/v1/models) |
| kimi-cli | `kimi-for-coding` | — | Kimi Code rolls this ID across model versions and publishes subscription quota. |
| kimi-cli | `kimi-for-coding-highspeed` | — | Kimi Code HighSpeed has its own quota and no matching per-token rate. |
| kimi-cli | `kimi-code/kimi-for-coding` | — | Native Kimi wire ID uses the rolling, quota-billed Kimi Code alias. |
| kimi-cli | `kimi-code/kimi-for-coding-highspeed` | — | Native Kimi wire ID has no published matching per-token rate. |
| kimi-cli | `k3` | — | Kimi Code quota ID can route to K2.8 when thinking is disabled. |
| kimi-cli | `k3-256k` | — | Kimi Code short-context quota ID can route to K2.8 when thinking is disabled. |
| kimi-cli | `k3.1-pro` | — | Kimi Code selector lacks a confirmed matching API tariff for its CLI usage. |
| kimi-cli | `kimi-code/k3.1-pro` | — | Kimi ACP selector lacks a confirmed matching API tariff for its CLI usage. |
| grok | `grok-4.7` | — | Published rates depend on context and speed tier; the bundled map has no Grok tier selection. |
| grok | `grok-4.7-mini` | — | No matching tier published by xAI or listed by OpenRouter. |
| cursor | `composer-2` | — | Cursor controls Composer usage and does not provide a matching shared catalog rate. |
| cursor | `composer-2.5` | — | Cursor controls Composer usage and does not provide a matching shared catalog rate. |
| opencode | `anthropic/claude-sonnet-4-5` | 3 / 15 / 0.3 | [Published](https://platform.claude.com/docs/en/about-claude/pricing) |
| opencode | `openai/gpt-4o` | 2.5 / 10 / — | Existing bundled OpenAI rate |
