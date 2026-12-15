# Brief G10a — Gemini gate fixes, backend (TASK_2026_2443_4054, #1732)

Source: `report-review-G.md` findings 1, 2 and 3 (grok phase review). Read the report and the files it cites first.

## Findings to fix

1. **Major — `gemini-api` model listing.** `ProviderModelsService.fetchModels` sends every Gemini id to `fetchSharedCatalog`, which lists through the agy CLI fetcher with no key. A key-only user (saved key, no agy sign-in) gets `not-signed-in`. `registerDynamicFetcher` also drops a `gemini-api` fetcher when the CLI one is registered.
   - Keep one shared catalogue (design: "Same models as Antigravity").
   - For `gemini-api`, an agy sign-in failure must NOT become the `gemini-api` result. Return the shared catalogue (persisted/saved list if one exists) with a reason that is not about CLI sign-in (use an existing non-sign-in reason such as `no-live-source` if the type has one; else report the type gap). If no key is saved, `no-key` stays correct.
   - The `antigravity-cli` result does not change.
   - Do NOT add a new network endpoint or send the key anywhere in this fix. If a key-backed official listing would need a new HTTP surface, report it as a follow-up.
   - Update `provider-models.service.spec.ts` (the case at ~1318-1329 asserts the old behavior) and the `provider:listModels` handler spec if the reason reaches it.
2. **Major — G2c refusal not asserted.** Add tests: `assertSdkAuthProvider('gemini-api')` refuses with the provider-session message (`auth-required.error.spec.ts`), and one SDK build or `runOneShot` path refuses `gemini-api` before an env is built (pick the narrowest existing spec: `sdk-query-options-builder` or `sdk-query-runner.service`). Keep the Codex cases. Confirm the test fails if `gemini-api` is removed from the provider-session ids (mutation run, then restore).
3. **Minor — second `NativeApiKeyAccess`.** `ApiKeyMethods` (`rpc-handlers/.../auth/api-key-methods.ts:77-80`) builds its own instance when none is injected. Require the injected singleton (no fallback construction). Update every constructor call and spec harness that omits it (search the `rpc-handlers` and `ptah-electron` sources). If a host (VS Code, CLI) has no binding, report it; do not construct one silently.

## Write set

Files in `libs/backend/auth-providers`, `libs/backend/agent-sdk` and `libs/backend/rpc-handlers` (and `apps/ptah-electron/src` only for a constructor call) that these three fixes need, with their specs. List every changed file in the report. Do not touch `libs/frontend/**` (batch G10b runs there in parallel).

## Rules

D-12: four providers, one credential each, NO fallback. Official surfaces only. Never enter, print or log real keys; tests use sentinel values and assert they stay out of results and logs.
