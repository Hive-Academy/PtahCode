# Re-review — fix 7942ec04b5 (findings 1–2)

Verdict: **APPROVED**

Checked `git show 7942ec04b5` against `review-final-grok.md` and plan §1 and §9. No source edits. UI skills `ui-ux-designer` and `angular-frontend-patterns` are present; this pass did not need them.

## Finding 2 — resolved

`resolveSetSetup` (`workspace-llm-resolver.ts:894-950`) resolves a bare `anthropic` pin with `disambiguateDirectAnthropic` before any catalogue read. `not-signed-in` is returned when neither connection is ready. The list is `getCachedModelIds(activeAuth.providerId)` (`provider.${id}.modelCatalog`), so the winner’s cache is used: `anthropic` for API, `claude-cli` for CLI. `toCatalogueProviderId` is not used on this path.

Explicit pins are unchanged: `directPinMethod` (`:96-99`) still maps `apiKey`, `claudeCli`, and `claude-cli` and skips disambiguation. Tier aliases still skip the list (`tierAlias ? null`). The new table (`workspace-llm-resolver.spec.ts:1295-1314`) pins `setup.provider` to `anthropic`, enables only the winning credential, and expects `set` vs `model-stale` against that connection’s ids. `catalog()` is a live schema-2 record, so a null cache cannot satisfy the `invalid` rows.

## Finding 1 — resolved

`getEligibility` (`background-eligibility.service.ts:138-168`) adds `anthropic` to the id list, loads facts with `readFacts(providerIds)`, and stores both facts and cells under the connection id. `cellFor` (`:174-179`) uses `toBackgroundMatrixProviderId` only to copy the shared matrix cell. The facts adapter (`background-eligibility-facts.adapter.ts:57-65`) still splits stored-key vs CLI evidence. `normalizeFacts` makes a missing key `signed-out` and a failed CLI check `checked-on-open`, which is what the adapter spec asserts (`background-eligibility-facts.adapter.spec.ts:102-104`).

`decideConsumerAdmission` (`provider-consumer-rows.ts:118-166`) looks up facts and cells with `connectionId` (`apiKey` / `claudeCli` only; `anthropic` and `claude-cli` stay themselves) and `Object.hasOwn`. The RPC type stays `Partial<Record<string, …>>` (`rpc-background-roles.types.ts:27-33`). `isBackgroundEligibilityResult` only requires each role-cell map to be a record. `apps/` has no eligibility consumer. Remaining `toBackgroundMatrixProviderId` call sites are the matrix lookup, target-resolver cell status, and the spec helper that copies the definition onto the connection id. A payload with no `anthropic` key does not throw; that row is unsupported. An extra `anthropic` key is ignored by readers that do not ask for it.

## Specs

The changed specs assert the split they name: per-connection catalogue outcomes, separate API/CLI dispatch, and normalized auth for key present/absent and CLI verified/failed. Cell equality in `background-eligibility.service.spec.ts:145-148` is the shared matrix cell plus the same SDK host, not shared credentials.

## New findings

None.
