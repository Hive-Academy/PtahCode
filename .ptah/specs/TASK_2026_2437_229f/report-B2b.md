# B2b auth-providers consumers

Setup, memory curator and enhancement resolve explicit API and CLI pins to the winning connection. Bare `anthropic` keeps legacy workspace preference and fallback. Stored `claudeCli` is accepted on read. CLI logins reject API key drafts and configuration. Shared tiers preserve native aliases. Live lists and cooldowns keep exact connection IDs, while quota checks and owner keys use the `anthropic` prefix.

## Files changed

Under `libs/backend/auth-providers/src/lib/`

- `auth/workspace-llm-resolver.ts`
- `auth/workspace-llm-resolver.spec.ts`
- `auth/background-target-resolver.ts`
- `auth/background-target-resolver.spec.ts`
- `auth/stored-model-offer.ts`
- `auth/stored-model-offer.spec.ts`
- `auth/draft-verification.service.ts`
- `auth/draft-verification.service.spec.ts`
- `auth/strategies/api-key.strategy.ts`
- `auth/strategies/api-key.strategy.spec.ts`
- `auth/strategies/cli.strategy.spec.ts`
- `quota/provider-owner.resolver.ts`
- `quota/provider-owner.resolver.spec.ts`
- `quota/plan-usage.service.ts`
- `quota/plan-usage.service.spec.ts`

## Final focused checks

- Jest with the eight listed specs, run in band without coverage, passed 8 suites and 412 tests, 0 failed. Coverage includes all 27 role, pin and credential combinations, a conflicting API and CLI catalogue, CLI capacity, recorded quota and connection cooldowns. Node emitted a Jest config module-loading warning and Jest completed.
- TypeScript no-emit passed both tsconfig.lib.json and tsconfig.spec.json, 2 passed and 0 failed.
- ESLint passed on 15 files with 0 errors and 2 warnings. The existing warnings concern workspace-llm-resolver.ts length and the unused _error in plan-usage.service.ts. The Nx boundaries rule skipped because no cached project graph was available.
- Logs are in `.ptah/tmp/B2b-{jest,lib,spec,eslint}.log`.

## Open issues

No known B2b failures. No migration or capability removal. The quota test uses the real ProviderQuotaStore with an anthropic rate-limit record. It does not exercise a live upstream 429.

## Needs from others

No code change requested. The context window registry lives in libs/shared/src/lib/utils/pricing.utils.ts and is populated dynamically by ProviderModelsService. The conflicting-catalogue test verified 200,000 tokens from provider-reported CLI evidence. Keep the exact CLI route ID in agent-sdk. The coordinator's regular integration checks should cover module boundaries.
