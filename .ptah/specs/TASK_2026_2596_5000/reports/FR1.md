# FR1 Report — Renderer Review Findings (`TASK_2026_2596_5000`)

## Files changed (all within FR1 write set)
- `libs/frontend/core/src/lib/services/cli-setup.service.ts`, `.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/cli-setup/cli-setup-action.component.ts`, `.spec.ts`, `cli-setup-guide.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-add-more-strip.component.ts`, `.spec.ts`, `cli-orchestration-matrix.component.ts`, `.spec.ts`
- `libs/frontend/chat/src/settings-embed.ts`
- `libs/frontend/onboarding/src/lib/ready/ready-connection-step.page.ts`, `.spec.ts`, `provider-panel.component.ts`, `.spec.ts`, `connection-choice.component.ts`, `.spec.ts`, `setup-strip.component.ts`, `.spec.ts`

## Findings fixed and test evidence
| Finding | Fix summary | Test (spec & name) |
| --- | --- | --- |
| S1 | Allow Continue for `Not verified` when `authenticationCheckedOnOpen === true`; strip stays `Not verified` | `ready-connection-step.page.spec.ts`: `S1: allows Continue for saved Antigravity with authenticationCheckedOnOpen while keeping Not verified in the strip` |
| S2 | `ready`/`signed-out`/`unverified` wins over finished `kill-failed`; Check again calls `refreshState(id)` then detects; offers `Retry` once checked still `missing`; blocks `Retry` while `running` | `cli-setup-action.component.spec.ts`: `refreshes state before emitting recheck on Check again...`; `provider-panel.component.spec.ts`: `lets ready win over a finished kill-failed run...`; `ready-connection-step.page.spec.ts`: `S2: offers Retry after Check again...` |
| S3 | Queue 1 follow-up check per provider in Connect and Lanes; `succeeded` in phase `missing` renders `Check again` | `cli-setup-action.component.spec.ts`: `shows Check again for a succeeded run while phase is still missing`; `ready-connection-step.page.spec.ts`: `S3: queues a second provider recheck...`; `cli-orchestration-matrix.component.spec.ts`: `queues a second lane install recheck...` |
| S4 | Focus Test only if `activeElement` was `body` or inside that card's action when run ended; skip runs finished at mount | `cli-orchestration-matrix.component.spec.ts`: `does not steal focus to Test when the user focused another lane while an install ran or when finished at mount` |
| S5 | `other` shows `Set in Providers` with neutral `CircleDashed` icon, hides Continue, shows reason `You can manage <name> in Providers.` | `setup-strip.component.spec.ts`: `shows Set in Providers with a neutral icon...`; `ready-connection-step.page.spec.ts`: `S5: shows Set in Providers with a neutral icon and reason text...` |
| S6 | Bounded probe retries (`1s, 2s, 4s`), cleared on disconnect/destroy; `ngOnInit` refreshes every phase; Codex in-app Sign in ungated from `service.available` | `cli-setup.service.spec.ts`: `retries failed capability probes with bounded backoff and stops on disconnect or destroy`; `cli-setup-action.component.spec.ts`: `keeps Codex in-app Sign in available when CliSetupService capability probe failed...` |
| S7 | Restore focus after keyboard Cancel/install settle per `design-spec.md:386-393` (`Sign in`, `Retry`, `Continue`, else radio) only when `activeElement` is `body` | `cli-setup-action.component.spec.ts`: `restores focus to Install after keyboard Cancel...`; `ready-connection-step.page.spec.ts`: `S7: moves focus from a settled install action to Continue when saved and ready...` |
| M1 | In `legacy()` mode, `cancelRun` blocks only while `stopping` | `cli-setup-guide.component.spec.ts`: `allows a second Cancel in full mode after an unconfirmed stop while blocking concurrent presses` |
| M2 | Renamed `CliInstallStopStore` -> `CliInstallStateStore` with shared `refused` (`no-installer`) state; deleted `laneSetupService` proxy and `LaneInstallerAvailability`; added `refused` output | `lanes-add-more-strip.component.spec.ts`: `keeps Windows Copilot guide-only across remounts after no-installer and moves focus to Guide` & `hides Install in Lanes...`; `ready-connection-step.page.spec.ts`: `M2: hides Install and Retry across remounts on Connect after no-installer` |
| N1 | Cancelled lane install does not emit `Still not found...` toast | `cli-orchestration-matrix.component.spec.ts`: `does not announce Still not found after cancelling a lane install` |
| N2 | Clear `startFailure` when a newer run snapshot arrives or already arrived while `install()` awaited | `cli-setup-action.component.spec.ts`: `lets a live run snapshot override a timed-out start reply` |
| N3 | Updated notice 7 text to `Press Check all to read them again.` | `connection-choice.component.spec.ts`: `state 7: saved refresh failed` |
| N4 | Refresh non-`claude-cli` `running` snapshots on reconnect and clear pre-disconnect `running` state if host reports `null` | `cli-setup.service.spec.ts`: `refreshes non-claude running snapshots after disconnect and reconnect` |

## Checks (all through `node scripts/verify.mjs --exec`)
- `FR1-jest-core`: `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/cli-setup.service.spec.ts` -> **1 suite passed, 19 tests passed**.
- `FR1-jest-chat`: `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (4 changed specs + `cli-orchestration-matrix.writes.spec.ts` + `provider-setup-wizard.component.spec.ts` unchanged) -> **6 suites passed, 178 tests passed**.
- `FR1-jest-onboarding`: `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (4 changed specs) -> **4 suites passed, 62 tests passed**.
- `FR1-ngc-chat`: `npx ngc --noEmit --project libs/frontend/chat/tsconfig.lib.json` -> **exit 0** (0 errors; 8 pre-existing warnings outside FR1 write set).
- `FR1-ngc-onboarding`: `npx ngc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json` -> **exit 0** (0 errors; 8 pre-existing warnings outside FR1 write set).
- `FR1-tsc-core`: `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` -> **exit 0**.
- `FR1-eslint`: `npx eslint <19 FR1 write-set files>` -> **exit 0** (0 errors; 12 pre-existing warnings in unchanged lines).

## Open points
- Reason text chosen for S5 (`selection.kind === 'other'`): `You can manage <name> in Providers.` (matches existing text in `connection-choice.component.ts`).
- Missing CLI skills noted per policy: `ui-ux-designer` and `angular-frontend-patterns` are not available in this session's skill catalog.
- M3 (`provider-setup-wizard.component.ts`) and N5 (e2e spec) were intentionally left untouched per FR1 scope.
