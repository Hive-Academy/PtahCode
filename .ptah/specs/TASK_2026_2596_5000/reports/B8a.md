# B8a frontend core

Implemented the additive core contracts. Project is a step type only. The existing URL builders, legacy parsers and boolean `available` getter retain their signatures.

## Changed files

Under `libs/frontend/core/src/lib/`:

- `routing/onboarding-routes.ts`, `routing/onboarding-routes.spec.ts`, `routing/index.ts`
- `services/app-state.service.ts`, `services/app-state.service.spec.ts`
- `services/cli-setup.service.ts`, `services/cli-setup.service.spec.ts`

## Acceptance evidence

- `onboarding-routes.spec.ts` / `resolveReadyLink › resolves %j` covers 13 query cases, including both key orders, missing, repeated and unknown values. The result is a CLI destination or Settings Providers with an optional Claude Accounts drawer. Existing parser and target-builder specs pass.
- `app-state.service.spec.ts` / `cancels only its own drawer request and return target` proves a late cancellation leaves the replacement alone. Pass the original object to `cancelSettingsTabRequest`.
- `keeps an unavailable drawer for retry and consumes the opened request once` covers both settled results. `requestSettingsTab(target, returnTo?)` sets the in-memory return signal. An ordinary request clears it. The guard, Settings UI, focus restoration and navigation lifecycle wiring belong to later batches.
- `cli-setup.service.spec.ts` / `probes once on connect and accepts a null snapshot as capability evidence` checks readiness before the reply, the exact read-only RPC and immediate loss of availability on disconnect.
- `keeps Install unavailable for a missing method and retries on refresh` covers a host without cliSetup. `never probes or installs on remote Electron` also verifies zero RPCs. `ignores a successful probe from a disconnected host after reconnect` fences stale replies.
- `keeps progress that arrives before the capability probe settles` covers the first-connection race. Existing action and timer specs pass.
- No caller was edited. The core library type-check passes. Downstream compilation was outside the assigned checks.

## Checks

```sh
npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/routing/onboarding-routes.spec.ts libs/frontend/core/src/lib/services/app-state.service.spec.ts libs/frontend/core/src/lib/services/cli-setup.service.spec.ts
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
npx eslint libs/frontend/core/src/lib/routing/onboarding-routes.ts libs/frontend/core/src/lib/routing/onboarding-routes.spec.ts libs/frontend/core/src/lib/routing/index.ts libs/frontend/core/src/lib/services/app-state.service.ts libs/frontend/core/src/lib/services/app-state.service.spec.ts libs/frontend/core/src/lib/services/cli-setup.service.ts libs/frontend/core/src/lib/services/cli-setup.service.spec.ts
```

Jest passed 265 tests across 3 suites. TypeScript exited 0 with zero diagnostics. ESLint exited 0 with zero errors and one max-lines warning in the already oversized app-state.service.ts. ESLint skipped @nx/enforce-module-boundaries because there was no cached project graph.

## Skills and deviations

angular-developer was unavailable in the worktree and installed skill directories. Loaded angular-frontend-patterns and ui-ux-designer. No dependency or rendered UI changed. No implementation deviation.
