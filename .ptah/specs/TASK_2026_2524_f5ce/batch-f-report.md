# Batch F · Orchestra and Analytics

## Changes

- 14a. In `plan-limit-tiles.ts`, an available owner with no snapshot windows and a recorded `apiKeyUsage` reading gets a Spend meter. The existing core `readApiSpend` supplies today's cost, including ≥, Not priced and small amounts. Empty or unreadable records produce no spend tile. The same Antigravity exclusions as Analytics apply. The status ID prefix passes the existing lane filter. `inspector-limit-presentation.ts` routes it to extra tiles and removes the redundant status notice. The existing Dials meter uses `--base-content` and `--dial-muted`. Expansion shows Today, 7 days and 30 days with request counts.
- 14b. The exact discriminator is `snapshot.unknownReason === 'missing-api-key'`. It takes precedence over the fixture's simultaneous `unavailableReason === 'no-open-session'`. A route failure alone retains the CLI reason. The single production string lives in `MISSING_API_KEY_LABEL` in `libs/shared/src/lib/utils/plan-limits/plan-limit-reason-labels.ts`, exported via the plan-limits and utils indexes. Dials takes that tile reason alone. Analytics uses it for the reason and summary, with no primary cost or Retry. API connections retain Settings. Other unreadable spend still uses `API_SPEND_UNAVAILABLE` and Retry. Core and shared UI code are unchanged.
- Tests cover priced, partial and unpriced spend, absent evidence, stale and windowed owners, route-only failure, combined missing-key failure and both API connections. Updated the historical Claude assertion in the affected reasons spec to include the failure cause required by the parallel stale-card change. No Claude behavior changed here.

## Coordinator visual check

Use the five-state preview in Electron in both themes. Bind each rail session owner separately. No running app was accessed in this lane.

1. For `codex-api:key`, locate `ptah-inspector-limits-dials [data-testid="limit-cell"][data-provider-id="session-provider"] button.meter[data-testid="limit-meter"][data-tile-id="plan-status:spend:codex-api:key"]`. Expect `<span class="meter-value">$1.23</span><span class="gauge-cap">Spend</span>`, matching Analytics Today. Check narrow width, no empty dial or duplicate notice. Click and check `p[data-testid="plan-extra-tile"][data-tile-id="plan-status:spend:codex-api:key"]` for three periods at $1.23 and 4 requests each.
2. For `gemini:nokey`, check `ptah-inspector-limits-dials p.dial-notice[data-testid="limits-dials-reason"][data-provider-id="session-provider"]`. Expect the provider prefix followed once by “API key missing. Add it in Settings.” with no route text. Within `[data-testid="plan-limit-card"][data-provider="gemini-api"]`, check `span[data-testid="plan-limit-usage-reason"]` for that exact sentence and `button[data-testid="plan-limit-action"]` for Settings only. No Retry or `[data-testid="plan-limit-usage-empty"]`.

## Focused checks

```sh
npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts
npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts
npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json
npx eslint libs/shared/src/lib/utils/plan-limits/plan-limit-reason-labels.ts libs/shared/src/lib/utils/plan-limits/index.ts libs/shared/src/lib/utils/index.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-dials.component.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts
```

All final commands exited 0. Chat UI passed 50/50 across two suites after correcting two stale-notice expectations on the first run. Dashboard passed 42/42. Both library type checks were clean. ESLint skipped `@nx/enforce-module-boundaries` because no cached project graph was available.

## Coordination

The other lane's `stats-limit-view-model.spec.ts` still expects /missing API key/i for Ollama Cloud at last inspection. It needs the new word order. The underlying `provider-limit-card-vm.ts` can also append the generic route cause to the supplied notice. Dials explicitly prefers the missing-key tile to prevent this on screen. The coordinator was notified about both files, which are outside this write set.
