# PR #1533 review fixes, round 1 revision

## Defects addressed

1. **Lost-backend retry** — `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts:1272` uses the result workspace to identify the owner of the unknown backend run. An owning workspace rechecks the existing run even after the watcher drops its running flag. A different workspace resumes through its normal path. `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts:378` removes the impossible running flag from “[CR6] retry re-checks a lost backend run instead of resuming it”. The regression at line 396 is “resumes the current workspace when a different workspace owns the unknown backend run”.
2. **Skill review interrupted by workspace switch** — `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts:78` treats a `WizardRpcError` with `UNAUTHORIZED_WORKSPACE` as an interruption, even while the renderer still reports the original workspace. The coordinator resolves to `null` and uses the same state recovery as a stale reply. Regression at `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:2097`, “interrupts on a backend workspace mismatch before the renderer workspace switches”.
3. **Busy rerun notice** — `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts:1137` checks runner availability before attempting the rerun, uses the existing busy message, and consumes the rerun URL intent. Regression at `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts:489`, “shows the busy notice when rerunning while another workspace owns the runner”.
4. **Skill-review workspace comparison** — `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1185` checks alternate absolute spellings with the existing realpath comparator. Both handlers keep using the trusted active root for storage. Regressions at `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts:2090,2126`, “accepts trailing separators and symlink spellings of the active root” and “rejects a workspace spelling that escapes through a symlink and parent segment”.

## Checks run

**Jest — 359 tests passed across five suites, zero failed in the final runs.**

- Onboarding, 2 suites, 66 tests, exit 0.
  `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.render.spec.ts`
- Setup Wizard, 2 suites, 186 tests, exit 0.
  `npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.spec.ts`
- RPC handlers, 1 suite, 107 tests, exit 0.
  `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts`

The first onboarding run reported 65 passes and one fixture failure (exit 1). The retry test now initializes the page and waits for the Setup model before invoking retry. The rerun above passed.

**TypeScript — all five library checks exited 0.** Chat state and shared are included because they changed in round 1.

- `npx tsc --noEmit -p libs/frontend/onboarding/tsconfig.lib.json`
- `npx tsc --noEmit -p libs/frontend/setup-wizard/tsconfig.lib.json`
- `npx tsc --noEmit -p libs/backend/rpc-handlers/tsconfig.lib.json`
- `npx tsc --noEmit -p libs/frontend/chat-state/tsconfig.lib.json`
- `npx tsc --noEmit -p libs/shared/tsconfig.lib.json`

**ESLint — exit 0 with zero errors and 17 existing warnings.**

`npx eslint libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts`

**Prettier — exit 0 for all six files and the follow-up on the updated fixture.**

`npx prettier --write libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts`

`npx prettier --write libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts`

The scoped `ptah_get_diagnostics` call timed out after 45 seconds. Native project checks completed as shown above. The onboarding render suite ran under Jest. Live Electron and screenshot verification were outside the requested check commands.

