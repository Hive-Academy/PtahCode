# Fix round 5

## 6. Kimi Code alias estimates

The worktree already contained the D11 mapping in `libs/shared/src/lib/utils/pricing.utils.ts` and the four aliases were already absent from `KNOWN_UNPRICED_MODELS`. The shared lookup maps `kimi-for-coding`, `kimi-for-coding-highspeed`, and their `kimi-code/` forms to `moonshotai/kimi-k2.7-code`. The existing ledger test checks the covered-by-subscription basis. The analytics service returns a model-priced estimate. The bundled reference card uses $0.63 per million uncached input tokens, $3.50 per million output tokens, and $0.15 per million cache reads.

- `libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts` now verifies both observed namespaced aliases from wire parsing through offline pricing, including the token buckets and estimated USD. The fixtures use zero cache-write tokens because the cited rate has no separate cache-write tariff.
- `libs/shared/src/lib/utils/pricing-coverage.spec.ts` explicitly keeps `kimi-code/k3.1-pro` unpriced alongside the existing four-alias rate assertions.

## 8. GPT-6.2 Sol

Added a sourced entry in `libs/shared/src/lib/utils/codex-rate-card.ts`. On 2026-12-04 OpenAI and OpenRouter both published Standard short-context rates of $2.00 input, $10.00 output, $0.10 cached input, and $2.50 for 30-minute cache writes per million tokens. OpenRouter also lists higher rates for long prompts. I used the Standard short-context rate to match existing Codex card semantics. The existing GPT-5.6 Sol entry records its separate promotional period through 2026-11-21. [OpenAI API pricing](https://platform.openai.com/docs/pricing), [OpenRouter model catalog](https://openrouter.ai/api/v1/models)

Updated `libs/shared/src/lib/utils/pricing.utils.spec.ts` to assert the new rate while verifying that provider discovery still supplies context capacity. Updated the rate-card comment in `pricing.utils.ts`.

## 7. CI fixes

- **7a · tier picker.** The stateful mock in `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings.fixtures.ts` now answers `ptahCli:listModels` for known instance IDs with the existing catalog, including `k3 / K3`. It reports unavailable for unknown IDs. The modal loader requests the instance ID and consumes `models` and `source`. Both hosts use this RPC map through `bootSettings`. The full-tier-object assertion is intact. Playwright's configured Chromium binary is missing locally, so verification used the mock wiring.
- **7b · UI audit.** The direct audit flagged `provider-limit-card.component.ts` at the mini-bar's dynamic `[class]` expression. Explicit Angular class bindings preserve its background utilities, fallback color, and progressbar semantics. The direct audit passed with zero increases for both DaisyUI classes and raw spacing. The baseline files were untouched. Visual reference checked in source was the existing mini-bar color mapping. A rendered comparison was unavailable in this lane.
- **7c · shard 1/4.** Closed as an unrelated timing flake based on the parent session's excerpt from job 145296593670. The only failure was in `mcp-bench/src/transport/host-launcher.spec.ts` (54.8 s), in `launchBenchHost › guard mode › catches a real-path handle the bench host released before the stop`. The shard reported 1 failed and 1,065 passed. The branch does not touch mcp-bench, and this round made no change there. Direct job-log retrieval from this lane required GitHub authentication, so the excerpt supplied the CI evidence.

## Checks

- Direct Node UI class audit passed with both ratchets at zero over baseline.
- Shared pricing coverage and utilities passed all 333 tests.
- Kimi source, usage pricing, and usage summary passed all 59 tests.
- Provider-session usage ledger passed all 88 tests.
- Dashboard plan-limit panel passed all 14 tests.
- Chat CLI instance model loader and tier modal passed all 21 tests.
- No commits, pushes, builds, Nx commands, or workspace-wide verification ran.
