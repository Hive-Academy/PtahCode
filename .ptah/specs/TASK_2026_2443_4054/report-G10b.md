# Report G10b — Gemini gate fixes, frontend (TASK_2026_2443_4054, #1732)

Findings 4 and 5 of `report-review-G.md` are fixed. No commit and no push. No file in `libs/backend/**` was edited.

## Changes

### Finding 4 — hidden `planAccounts()` failure

- `ProvidersSettingsStateService` has a new signal, `planAccountsStatus`: `loading`, `error` or `ready`. It reads `loadError` and `snapshot` of `PlanLimitsStore`.
- "API key usage" now shows for a listed `gemini-api` or `codex-api` connection while the status is `loading` or `error`.
- `error`: the section shows the unavailable copy and "Retry usage" (`state.refresh()`). If old rows exist, they stay and the copy adds "Showing the last reading." The rows do not show a second Retry button.
- `loading`: the section shows "Loading usage…".
- `ready`: a confirmed empty record shows "No spend recorded…".

### Finding 5 — two usage mappers

- The new pure mapper `readApiSpend` is in `libs/frontend/core/src/lib/services/api-spend-usage.ts`. `chat` and `dashboard` already import `core`, so there is no new library edge.
- The dashboard card and Settings both call it. It also owns `formatSpendUsd` and `API_SPEND_UNAVAILABLE`.
- Settings now uses the dashboard behavior:
  - Cumulative events count as recorded, also when all periods are empty.
  - "No spend recorded since <instant>" appears after a reset start. Otherwise it is "No spend recorded yet."
  - The USD value uses the dashboard rounding.
- The dashboard behavior did not change. Its existing specs pass without edits.
- The Settings clock now also runs for a `codex-api` connection, because the usage rows use it.

## Changed files

- `libs/frontend/core/src/index.ts`
- `libs/frontend/core/src/lib/services/api-spend-usage.ts` (new)
- `libs/frontend/core/src/lib/services/api-spend-usage.spec.ts` (new, includes cumulative events with empty periods)
- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
- `libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` (status test)
- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`

## Checks

| Check | Result |
| --- | --- |
| Jest core: `api-spend-usage`, `plan-limits.store`, `providers-settings-state.service` specs | 3 suites, 212 tests passed |
| Jest dashboard: `provider-limit-card.view-model`, `plan-limits-panel.component` specs | 2 suites, 59 tests passed (run again after the last edit) |
| Jest chat: `providers-settings.component.spec.ts` | 1 suite, 129 tests passed |
| `tsc` lib tsconfig: core, dashboard, chat | 0 errors each |
| `tsc` spec tsconfig: core / dashboard / chat | 117 / 12 / 395 errors, equal to the baseline |
| `eslint` on the changed files | 0 errors. 2 `max-lines` warnings (Settings component, state service) |

The first `eslint` run also found two unused symbols in the dashboard view model. I removed them. A second `eslint` run on that file was clean.

## Open items

- The coordinator must run `typecheck-templates`, because the Settings template changed.
- I did no visual check in Electron.
- `prettier --check` reports the Settings component, its spec and the dashboard view model. The `HEAD` versions of these three files also fail the check, so I did not reformat them.
