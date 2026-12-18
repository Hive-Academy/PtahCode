# Batch C — Triage item 18

Both scenarios now check visible content after settling in each theme, before capture. Fixture data, production code and screenshot paths are unchanged.

## Analytics

`plan-limits-cards.shot.ts` checks the first `provider-limit-card` inside `ptah-plan-limits-panel`, then checks a visible inner `plan-limit-card` for each of the five mocked owners. Each has a distinct `data-provider` value (codex, anthropic, codex-api, grok, gemini-api).

- `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts` defines the panel selector and the host test ID and provider attribute at lines 51 and 159–166.
- `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts` defines the inner card test ID at lines 133–135.

**Coordinator check** — An unselected Grok owner with `cli-unavailable` and no readings can render as a compact `provider-limit-chip`. See `provider-account-grouping.model.ts` lines 77–97, `provider-limit-card.view-model.ts` lines 561–569 and the panel lines 242–265 and 285–289. The requested five-card check will fail in that case. It deliberately does not accept chips.

## Rail

`plan-limits-rail.shot.ts` checks a visible `[data-testid="limit-cell"][data-provider-id="session-provider"]` inside `ptah-inspector-limits-lanes` and exact visible text under `limit-cell-name` for the current owner. This excludes other providers and an unresolved Session placeholder.

- Under `libs/frontend/chat-ui/src/lib/molecules/session/`, `inspector-stats/inspector-limits-lanes.component.ts` defines the section host and session row ID at lines 16 and 75–81. `plan-limits/inspector-limits-dials.component.ts` defines the cell and name at lines 31–32 and 111–119.
- Expected names follow `sessionProviderLabel` in `plan-limits/stats-limit-view-model.ts` and `libs/shared/src/lib/providers/connection-display-names.ts`.

## Checks

- `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.json` exited 0. The project has empty files and include lists and references the spec config.
- `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` exited 0. No diagnostics. The spec include patterns omit src/design-preview, so these TypeScript checks do not establish type safety of the edited shots.
- `npx eslint apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.shot.ts apps/ptah-electron-e2e/src/design-preview/plan-limits-rail.shot.ts` exited 0. No lint errors. ESLint skipped @nx/enforce-module-boundaries for both files because no cached project graph was available.

Electron captures were left to the coordinator as requested.
