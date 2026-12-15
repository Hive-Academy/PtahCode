# Code-logic review — flatten provider id (ed16665bb2)

Verdict: **REVISE**

Checked against plan sections 1–5, 8, and 9. Producers (`toActiveAuth`, `AuthManager.resolveProviderAndStrategy`, `buildProfile` / `buildSetupProfile`, `ProviderEnvResolver.resolveUncached`, `connectionCheckKind`, `activationAuth`) keep `apiKey` → stored key on `anthropic` and `claudeCli` → empty env on `claude-cli`. `claudeCli` as a provider id is rejected by the env resolver. Resume / carry-over use `sameStoredProvider` only on the stored side; the live re-check at `chat-carry-over.service.ts:283` stays exact. No data migration is required for the derived id.

## Findings

1. **Serious — settings admission reads the other Claude connection’s credentials.**
   `decideConsumerAdmission` (`libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts:122-140`) looks up `eligibility.facts` and `eligibility.cells` by `toBackgroundMatrixProviderId`, which maps both `anthropic` and `claude-cli` to `claude-cli` (`libs/shared/src/lib/providers/background-role-matrix.ts:214-219`). `getEligibility` only asks for matrix keys (`libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts:137-166`), so `facts['anthropic']` is never loaded. The facts adapter already splits evidence (`background-eligibility-facts.adapter.ts:57-65`: stored key vs CLI check). `decideRole` uses that split (`background-eligibility.service.ts:123-131`). The settings rows do not.
   A main agent on the API key (`AuthStateService.activeProviderId` → `anthropic`) is therefore admitted with the CLI login’s facts. CLI signed-out marks the API connection signed-out (no fallback at `provider-consumer-rows.ts:359-362`). CLI checked-on-open marks a missing API key as ready. The spec locks the collapse in (`provider-consumer-rows.eligibility.spec.ts:241-263`).
   **Fix:** Keep the matrix id only for the shared cell definition. Key facts and cell entries by the connection id. Include `anthropic` in the `getEligibility` id list. Replace the “Anthropic uses Claude CLI admission” spec with API-only, CLI-only, and both.

2. **Serious — a legacy `anthropic` setup pin validates models against the API catalogue before it knows which connection won.**
   `resolveSetSetup` (`libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts:894-937`) sets `catalogueProviderId = mapped?.providerId ?? provider`. A bare `anthropic` pin leaves `mapped` unset (`:899-900`), so `getCachedModelIds('anthropic')` runs before `disambiguateDirectAnthropic` (`:943-957`). Explicit `claude-cli` is fine (`workspace-llm-resolver.spec.ts:1295-1314`, tier aliases skip the list). A stored `anthropic` pin that then resolves to `claude-cli` does not: a populated API catalogue that lacks a CLI-only concrete id returns `model-stale`; an id present only on the API list is accepted and sent to the CLI.
   **Fix:** Disambiguate first. Pass `activeAuth.providerId` to `getCachedModelIds`. Do not use `toCatalogueProviderId` for this list.

## Not defects

- `ProviderEnvResolver` (`provider-env-resolver.ts:255-274`): `anthropic` / `apiKey` inject the stored key; `claude-cli` is registry `cli` and returns an empty env.
- `assertBackgroundQuota` folding cooldown to `anthropic` matches plan §8.5 and `background-target-resolver.spec.ts:126-142`. Snapshot cooldown stays on the exact id (`workspace-llm-resolver.ts:1056-1058`).
- Symmetric `sameStoredProvider` on resume and carry-over eligibility matches D-10a. Live pins stay exact.
- `skill-synthesis` model keys stay on the auth-method slot `provider.claudeCli.selectedModel`, not the provider id.
