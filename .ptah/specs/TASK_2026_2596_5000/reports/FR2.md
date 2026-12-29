# FR2 Report — Renderer Review Round 2 (`TASK_2026_2596_5000`)

## Files changed (all within FR2 write set)
- `libs/frontend/core/src/lib/services/cli-setup.service.ts`, `.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/cli-setup/cli-setup-action.component.ts`, `.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-add-more-strip.component.ts`, `cli-orchestration-matrix.component.ts`, `.spec.ts`
- `libs/frontend/onboarding/src/lib/ready/ready-connection-step.page.ts`, `.spec.ts`, `provider-panel.component.ts`

## Findings fixed and test evidence
| ID | Fix summary | Test (spec & name) |
| --- | --- | --- |
| R1 | Split `manualRecheck` from automatic `recheck` in `CliSetupActionComponent` and `LanesAddMoreStripComponent` (auto deduplicated once per `runId`, manual always emits); queue `afterInstall` in `CliOrchestrationMatrixComponent` even for the active row; simplified strip state to 2 sets (`checkedRuns`, `finishedAtMount`) + 1 `recheckMode` map | `cli-setup-action.component.spec.ts`: `refreshes state before emitting recheck on Check again...`; `cli-orchestration-matrix.component.spec.ts`: `R1: lets Check again on a lane card run a second detection after a failed automatic check and queues afterInstall for the active row` |
| R2 | Drain `queuedRechecks` in `ReadyConnectionStepPage` via constructor `effect` when `!recheckBusy() && !store.rechecking()` (including after `recheckCodex()`) | `ready-connection-step.page.spec.ts`: `R2: empties a queued provider check when store.rechecking becomes false after recheckCodex` |
| R3 | Defer `settleActionFocus` in `ProviderPanelComponent` while `checking()` is true (preserving `actionOwnedFocus` and `prevPhase`); when checking ends, focus the action button if `phase() !== null`, else emit `settledFocus` | `ready-connection-step.page.spec.ts`: `R3: waits through checking before settling focus to Continue, Sign in, or restored Install after Cancel` |
| R4 | Added local `recheckBusy` signal set before the first `await` and checked in both `recheck()` and `recheckProvider()` | `ready-connection-step.page.spec.ts`: `R4: blocks a second Check all and queues card checks while refreshState is pending before store.rechecking rises` |
| R5 | Bound `(refused)="onActionRefused()"` in `ProviderPanelComponent` to route `no-installer` through `scheduleSettledFocus(false)` onto the radio | `ready-connection-step.page.spec.ts`: `R5: moves focus to the provider radio when Install is refused with no-installer by keyboard` |
| R6 | `manualRecheck` bypasses `finishedAtMount` so user `Check again` on a pre-mount `kill-failed` run focuses `Test` when detected | `cli-orchestration-matrix.component.spec.ts`: `R6: moves focus to Test when user presses Check again for a kill-failed run finished at mount` |
| R7 | In `CliSetupService.refreshState`, call `refreshRunningProviders(generation, id)` on the first proof of capability (`!capabilityConfirmed()`) and skip duplicate call in `probe()` | `cli-setup.service.spec.ts`: `R7: refreshes other running providers when refreshState proves capability during a probe retry wait` |

## Checks (all through `node scripts/verify.mjs --exec`)
- `FR2-jest-core`: `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/cli-setup.service.spec.ts` -> **1 suite passed, 20 tests passed**.
- `FR2-jest-chat`: `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (4 cli-setup/lanes specs + `cli-orchestration-matrix.writes.spec.ts` + `provider-setup-wizard.component.spec.ts` unchanged) -> **6 suites passed, 180 tests passed**.
- `FR2-jest-onboarding`: `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (4 ready specs) -> **4 suites passed, 66 tests passed**.
- `FR2-ngc-chat`: `npx ngc --noEmit --project libs/frontend/chat/tsconfig.lib.json` -> **exit 0** (0 errors; 8 pre-existing warnings outside FR2 write set).
- `FR2-ngc-onboarding`: `npx ngc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json` -> **exit 0** (0 errors; 8 pre-existing warnings outside FR2 write set).
- `FR2-tsc-core`: `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` -> **exit 0**.
- `FR2-eslint`: `npx eslint <19 FR1/FR2 write-set files>` -> **exit 0** (0 errors; 12 pre-existing warnings in unchanged lines).

## Open points
- None within FR2 scope.
