# Decisions

| ID | Decision | Evidence |
| --- | --- | --- |
| D1 | Fix the shared classification, not the lane score, so limits UI and routing agree. | `window-state.ts` is the single source for both. |
| D2 | `provider-unofficial` counts as provider-reported. Exhaustion and near-limit rules already trust it. | `activeWindowExhaustion`, `hasUnofficialPoolNearLimit`. |
| D3 | The coordinator implemented the change: one bounded edit in one function. | Orchestration skill, bounded edit rule. |
| D4 | An Ollama Cloud lane with no own key uses the main Ollama Cloud key. The daemon stays for a setup with no key. | User request 2026-12-23; `usesOllamaSignInFallback` already meters that key. |
| D5 | The lane ignores `provider.ollama-cloud.baseUrl`, as it did before and as the meter does. | `buildAuthEnv` never read the override. |
| D6 | Limit-source trust is an exhaustive table, so a new source must state its answer. | User asked how to avoid the defect for new lanes. |
| D7 | Review finding fixed: positive usage below 0.05% reads 0.1%, not 0%. | `code-logic-review.md`. |
| D8 | Deferred (Moderate, older than this change): Ollama Cloud model discovery uses the main key even for a lane with its own key. It loses no data and breaks no lane; only the listed models can differ. | `code-logic-review-final.md`; `provider-models.service.ts` `catalogCredentialFor`. |
