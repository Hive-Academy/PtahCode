# Brief G10b — Gemini gate fixes, frontend (TASK_2026_2443_4054, #1732)

Source: `report-review-G.md` findings 4 and 5 (grok phase review). Read the report, report-G9d.md, report-G9e.md and report-G9f.md first.

## Findings to fix

4. **Minor — hidden `planAccounts()` failure.** Settings "API key usage" (`providers-settings.component.ts`, G9d) shows only when `apiUsage().length > 0` and never reads the store `loadError`. A failed first read hides the section; a later failure keeps old rows silently. Expose the load state to Settings (for example a status signal next to `planAccounts()` in `providers-settings-state.service.ts`, read from `plan-limits.store.ts`) and show the section for an API connection with the same unavailable copy and the existing Retry action when the read failed. Keep loading, error and confirmed-zero distinct.
5. **Minor — two usage mappers already disagree.** The dashboard `apiKeyUsageOnly` (`dashboard/.../plan-limits/provider-limit-card.view-model.ts:375-423`) reads cumulative events and anchors "no spend" to `cumulative.startAt`; the Settings copy (`providers-settings.component.ts:159-207`) reads only `periods`. Move one pure mapper to a library that both `chat` and `dashboard` already import (prefer `@ptah-extension/core`; check the dependency graph and `validate-deps` rules first; do not add a new library edge that the graph forbids). Both surfaces call it. Settings keeps its own title chrome. Keep the dashboard behavior; Settings adopts it. Move or keep the existing mapper specs and add a case for cumulative events with empty periods.

## Write set

`libs/frontend/chat`, `libs/frontend/core` and `libs/frontend/dashboard` files these two fixes need, with their specs. List every changed file in the report. Do not touch `libs/backend/**` (batch G10a runs there in parallel). Template change: the coordinator runs typecheck-templates.

## Rules

No raw key, key prefix or owner key in any label. Tests use sentinel values only. D-12: four providers, one credential each, NO fallback.
