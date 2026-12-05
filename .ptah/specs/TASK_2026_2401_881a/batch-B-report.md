# Batch B-B provider-session pricing

Implemented R2 and D6. Kimi Code turns use the same subscription valuation as Antigravity and Grok. Pricing uses compatible catalog keys for Claude display labels, Gemini effort variants, and Kimi model IDs. Existing provider attribution aliases were preserved.

## Files changed

| Path | Change |
| --- | --- |
| `libs/shared/src/lib/utils/pricing.utils.ts` | Shares display-name normalization, bounded reasoning-effort stripping, and vendor-qualified catalog candidates. Exact lookup preserves variant precedence and the strict context-tag check. Haiku 5.5 uses the native context-dependent tariff for subscription estimates when request context is available. |
| `libs/shared/src/lib/utils/pricing.utils.spec.ts` | Covers Opus and Sonnet display names, conditional Haiku pricing, exact Gemini effort-rate precedence, Gemini base fallback, and Moonshot catalog keys. |
| `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts` | Marks the `kimi` profile used by `kimi-cli` as subscription billing, uses the shared effort fallback for Antigravity, and passes observed request context to strict valuation. |
| `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts` | Checks subscription billing, Gemini base pricing from a Google-qualified entry, and Opus and Haiku display-label pricing. |
| `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts` | Exercises a Kimi turn from a usage-bearing terminal event through sidebar stats and the durable usage sink. |
| `libs/backend/usage-analytics/src/lib/usage-pricing.service.ts` | Uses shared model candidates for OpenRouter and bundled lookups, retains the original contribution ID, and applies cache-write TTL checks to the normalized model. |
| `libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts` | Checks that normalized Antigravity Gemini, Claude Opus, and Kimi contributions resolve qualifying OpenRouter rates. |
| `.ptah/specs/TASK_2026_2401_881a/batch-B-report.md` | Records changes, focused check counts, and remaining pricing gaps. |

## Usage capture and valuation

- `calculateExactMessageCost` values subscription tokens at published API rates with basis `covered-by-subscription`. Provider-session persistence records those estimates as `model-priced`. Provider-reported cost still takes precedence with authority `provider-reported`.
- OpenRouter hydration registers catalog IDs and their unqualified tails through `registerProviderPricing`. The lookup also tries explicit `google/`, `moonshotai/`, and `anthropic/` keys so it can resolve a qualified-only registration.
- `ProviderSessionChatAdapter` creates the durable usage persistence in its constructor. `acp-session-runtime.ts` reads ACP `PromptResponse.usage` and `_meta.usage` in `reportedUsage` and requires both input and output token counters. Valid counters reach the turn stream via the usage or terminal event, and `provider-session-turn-stream.ts` then writes the usage contribution. Without those counters, `reportedUsage` returns undefined and the stream skips the usage write. Ordinary `usage_update` is session-scoped context and cost telemetry in `createHandlers`, without reliable turn ownership or separate input and output counts.
- The Kimi profile has no vendor-specific usage extension. The repository contains a gated live probe and no captured Kimi prompt usage payload confirming which counters a real CLI sends. The synthetic adapter test confirms capture when standard turn counters exist. This batch makes no inference from context-only notifications.
- Antigravity main-chat usage already reaches Analytics through the SQLite provider-session ledger. The external `CliSessionSource('antigravity')` has no dated local token records to add.

## Verification

All commands ran sequentially from the worktree root. The final result was 343 tests passed across 7 suites, with 0 failures and all 3 TypeScript checks passing.

```powershell
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/pricing.utils.spec.ts libs/shared/src/lib/utils/pricing-review-regressions.spec.ts libs/shared/src/lib/utils/anthropic-spend-regressions.spec.ts libs/shared/src/lib/utils/anthropic-rate-card.spec.ts
```

4 suites passed, 244 tests passed, 0 failed.

```powershell
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts
```

2 suites passed, 89 tests passed, 0 failed.

```powershell
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts
```

1 suite passed, 10 tests passed, 0 failed.

```powershell
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
```

Passed, 0 TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
```

Passed, 0 TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json
```

Passed, 0 TypeScript errors.

```powershell
npx eslint libs/shared/src/lib/utils/pricing.utils.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.ts libs/shared/src/lib/utils/pricing.utils.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts
```

Exit 0 on 7 files. ESLint reported 0 errors and 1 pre-existing unused-import warning in `usage-pricing.service.spec.ts`. The Nx module-boundary rule skipped checks because its cached project graph was unavailable.

Jest emitted nonfatal config-loader warnings for Shared and Agent SDK and the expected missing-rate warning in the analytics unknown-model test.

## Unpriced models and open risks

- `gemini-4-neon`, `gemini-4-hydrogen` and effort variants, `kimi-k2*`, and `kimi-for-coding` have no bundled rates in the repository. They require a matching runtime catalog key or provider-reported cost. Test rates are fixtures. A model alias such as `kimi-code/k3.1-pro` still requires its own catalog match.
- `Sonnet 5` resolves to `claude-sonnet-5`, which has no bundled rate. `Sonnet 5.5` resolves to the distinct bundled `claude-sonnet-5-5` rate. `Haiku 5.5` remains unpriced without request context for the conditional tariff.
- Existing unpriced SQLite rows are read with their stored cost and authority. There is no retrospective repricing, and live Electron and Kimi CLI validation were outside the focused checks.
