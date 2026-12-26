# Decisions

| ID | Decision | Evidence |
| --- | --- | --- |
| D1 | Fix the shared classification, not the lane score, so limits UI and routing agree. | `window-state.ts` is the single source for both. |
| D2 | `provider-unofficial` counts as provider-reported. Exhaustion and near-limit rules already trust it. | `activeWindowExhaustion`, `hasUnofficialPoolNearLimit`. |
| D3 | The coordinator implemented the change: one bounded edit in one function. | Orchestration skill, bounded edit rule. |
| D4 | An Ollama Cloud lane with no own key uses the main Ollama Cloud key. The daemon stays for a setup with no key. | User request 2026-12-23; `usesOllamaSignInFallback` already meters that key. |
| D5 | The lane ignores `provider.ollama-cloud.baseUrl`, as it did before and as the meter does. | `buildAuthEnv` never read the override. |
| D5a | D5 is corrected. With a custom URL set, a lane with no own key uses that URL with the placeholder and never the main key. The main chat does the same (`ProviderEnvResolver`). A lane with its own key still goes to ollama.com, as on `main`. | PtahCode Review, Major finding held locally: the borrowed key would send code and the key to ollama.com. |
| D5b | No other shared connection is affected. The Claude API connection has no custom URL in the main chat. | `provider-env-resolver.ts` direct Anthropic branch. |
| D6 | Limit-source trust is an exhaustive table, so a new source must state its answer. | User asked how to avoid the defect for new lanes. |
| D7 | Review finding fixed: positive usage below 0.05% reads 0.1%, not 0%. | `code-logic-review.md`. |
| D8 | Deferred (Moderate, older than this change): Ollama Cloud model discovery uses the main key even for a lane with its own key. It loses no data and breaks no lane; only the listed models can differ. | `code-logic-review-final.md`; `provider-models.service.ts` `catalogCredentialFor`. |
| D10 | A launch approved on a Pi card uses the lane's own key or the local daemon, as on the Pi branch. It never uses the main key or the custom URL. Follow-up: show the effective source and address on the card, bind the approval to them, and then allow both. | `approval-card-review.md`, Serious: one identical card covered three different accounts or addresses. |
| D9 | Follow-up, not changed here (as on `main`): a lane with its own Ollama Cloud key goes to ollama.com even when `provider.ollama-cloud.baseUrl` is set. A later task must decide if the custom URL also applies to it. | `buildAuthEnv`; `code-logic-review-url.md`. |
