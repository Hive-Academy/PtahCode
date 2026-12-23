# Decisions

| ID | Decision | Evidence |
| --- | --- | --- |
| D1 | Fix the shared classification, not the lane score, so limits UI and routing agree. | `window-state.ts` is the single source for both. |
| D2 | `provider-unofficial` counts as provider-reported. Exhaustion and near-limit rules already trust it. | `activeWindowExhaustion`, `hasUnofficialPoolNearLimit`. |
| D3 | The coordinator implemented the change: one bounded edit in one function. | Orchestration skill, bounded edit rule. |
