# Fix-round 2 report — TASK_2026_2462_5686

## What changed

- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts` preserves explicit status reasons for no-source cards, ignores the session fallback and updates the comment example.
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts` uses the explicit status label for both tile value and notice, defaulting to “No usage source”.
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts` exercises a synthetic Grok credential with both reason fields.
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts` covers API-key messages across views and restores the signed-out assertions.
- `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts` restores the explicit sign-in notice expectation.

The provider row already uses the card’s usage-only reason, so its implementation needed no edit.

## Behaviour table

| Owner shape | Reason text |
| --- | --- |
| Grok CLI store, no source, no open session, no status reason | “Grok does not report plan limits. Showing usage from this machine.” The tile reads “No usage source”. |
| Grok API-key credential, no source, explicit quota reason | “No subscription quota for API-key login; local usage only” on the card, row and tile, even with the no-session fallback. |
| Ollama Cloud, missing key | “Missing API key” |
| Stale Claude, CLI timeout | “Usage read did not respond in time” alongside the previous reading. |
| Unavailable Claude with windows and only the no-session fallback | “No open session to read this account’s usage from.” The card keeps this notice alongside the windows with no extra Unavailable tile. |

## Tests changed or added

### `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts`

- “prefers the credential reason over no session” previously checked only the notice on a service failure. It now checks the exact API-key label in the notice and usage-only reason for a no-source credential with both fields.

### `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts`

- “shows the Grok API-key reason on the card, provider row and session tile” is new. It checks the provider message, both card notices and the tile value and reason.
- “uses the typed signed-out reason in the plan tile, provider and lane note” previously expected generic tile and provider text with a specific lane note. All three now use the explicit reason.
- “explains a Grok CLI store with or without a matching lane and never shows a percentage” remains unchanged. It checks generic wording, a short tile and no false session warning or percentage.

### `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts`

- “shows the signed-out reason for owned Grok as usage only, with no meter or invented percent” previously required “No usage source” and excluded the sign-in prompt. It now requires the supplied sign-in prompt and excludes generic wording, meters and percentages.

## Checks run

- `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts` passed (exit 0, 108 tests in 4 suites).
- `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` passed (exit 0, no type errors).
- `npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts` passed (exit 0, no lint findings).

## Left undone / risks

No outstanding work within this correction. The signed-out fixture exercises explicit reason handling synthetically. The CLI-store and API-key tests cover the two production shapes.

## Clarifications Needed

None
