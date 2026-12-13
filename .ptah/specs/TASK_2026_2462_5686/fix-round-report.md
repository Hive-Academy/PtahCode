# Fix-round report — TASK_2026_2462_5686

## Items

| Item | Status | Files touched |
| --- | --- | --- |
| 1 | fixed | `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts`<br>`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts`<br>`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts`<br>`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts`<br>`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts`<br>`libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts` |
| 2 | fixed | `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts`<br>`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts` |
| 3 | fixed | `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts` |
| 4 | fixed | `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts` |
| 5 | fixed | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`<br>`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` |

## What changed, per item

1. The inspector handles `no-usage-source` before either reason field. The provider row uses the card’s existing explanation. Session tiles retain “No usage source” and their explanatory detail. Other statuses prefer the typed status reason.
2. A no-session fallback with windows keeps the windows and card notice without an Unavailable tile. Failure details add a period only when needed.
3. The snapshot header includes the 12-second deadline for stored Claude accounts.
4. Both timed-out owners in the strict RPC expectation carry `cli-timeout`.
5. Selected-provider discovery defaults to a direct cloud owner lookup when the aggregate path’s cached lookup is absent. Both paths use the same cloud decision and return a known missing-key snapshot without scheduling a read.

## Tests changed or added

### `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts`

- “keeps the Grok no-source explanation beside a live hit” checks the machine-usage sentence and a visible hit. The former “keeps a no-session explanation beside a live hit” expected a misleading session notice and reason.
- “prefers the credential reason over no session” retains the credential assertion on a service failure. Its old no-source fixture would now incorrectly test that a credential label overrides the provider explanation.

### `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts`

- “explains Grok without quota or invented usage” still expects usage only, no pools and no percentage. The previous fixture omitted the no-session reason and missed the production failure.
- “explains a Grok CLI store with or without a matching lane and never shows a percentage” checks one row, matching card and row reasons, no session warning or percentage, and the short session tile with detail.
- “keeps the signed-out lane note separate from the no-source plan tile and provider” retains the sign-in lane note. The former “uses the typed signed-out reason in the plan tile, provider and lane note” expected the prompt everywhere, overriding the no-source status and making the tile value a sentence.

### `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts`

- “keeps the generic no-source wording for a Grok CLI store without an open session and untracked for an unowned lane” preserves the unowned lane assertion and excludes a session warning, meter and percentage. The former “without a reason” fixture used an account and omitted the production fallback.
- “shows owned Grok as usage only even with a signed-out reason” checks the short no-source notice and excludes the prompt and percentage. The former signed-out test expected the sign-in notice to supersede no-source.

### `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts`

- “shows last-known windows without an unavailable tile in the session summary” checks the exact tile kinds and the preserved session card notice.

### `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts`

- “reads owners in parallel, each bounded by its provider deadline” previously omitted the typed timeout cause for Codex and Ollama Cloud. Full equality now includes both causes, matching the snapshot used for explanation and retry.

### `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`

- “returns a known keyless cloud decision from discoverSelectedProvider” checks a single owner lookup and a known unsupported configuration with the missing-key reason.

## Checks run

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts` passed (exit 0, 132 tests).
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.accounts.spec.ts` passed (exit 0, 86 tests).
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` passed (exit 0).
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` passed (exit 0).
- `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts` passed (exit 0, 107 tests).
- `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` passed (exit 0).
- `npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` passed (exit 0, 0 errors and one existing max-lines warning in the discovery service).

The supplemental ptah_get_diagnostics check exceeded its 1024 MB memory limit and left 11 files unchecked. The requested project tsc commands completed independently.

## Decisions

The summary regression exercises the view model that supplies planTiles. The component test checks the rendered Angular DOM without starting the application. All three workspace skills were available, including angular-developer in the hidden workspace skills directory.

## Left undone / risks

Finding 3 remains a separate follow-up. No store, dashboard, shared contract or RPC handler implementation changes were made in this round. No live application or network provider checks were run.

## Clarifications Needed

None
