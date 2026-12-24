# Integration part S: Settings handoff. DONE (code), not tested in a running app

## Files
- core `app-state.service.ts`: `PendingSettingsDrawer` (`claude-accounts` | `codex-credentials`), `returnToSetup()`, optional return record in `openSettingsTab`. When the user leaves Settings, core clears `settingsReturn` and an unopened drawer request.
- `settings.component.{ts,html}`: drawer link, "Back to setup" in the page header at each width, Retry and Back to setup when Claude accounts are not available.
- new `settings/restore-setup-focus.ts`: after the return, moves the focus to the `data-focus-key` control. It waits 5 s at most and stops when the user moves the focus.
- `providers-settings.component.ts`: output `requestedDrawerSettled`. The guard compares the request object, not a text key.
- `provider-setup-wizard.component.ts`: M3.
- `lanes-add-more-strip.component.ts` + spec, `lanes-table.component.{ts,html}`, `cli-provider-grid.component.ts`, `cli-orchestration-matrix.component.ts`: AJ2, AJ3, AL7.

Changed lines in the files of PR 1974: wizard 872, 1840-1841. `providers-settings.component.ts` 35, 894-899, 1564-1565, 1570-1581, 1598.

## Points (code reading and type checks only, except where a test is named)
| Point | Result |
| --- | --- |
| Drawer opens one time, also before the data arrives and after a disconnected restore | The request stays in core until `opened`, then it is consumed. A new Settings instance repeats a request that did not open |
| No Claude connection | Alert with Retry and Back to setup, focus on the h1 |
| Focus | The CDK dialog of the drawer takes the focus. Back to setup returns it to the opening control, else the h1 |
| Standalone Settings | No return control, because `settingsReturn` is null |
| Return does not open the drawer again | Request and record are cleared |
| M3 | `cliSetupAvailable` is a `computed` |
| AJ1 | `codex-credentials` opens the Codex drawer on Credentials. A missing Codex connection keeps the existing "Connect Codex" button |
| AJ2 | "Check Claude account" sends a return record when the current view is onboarding. Checked in the existing spec |
| AJ3 | `codexSettingsRequested` emits the focus key of the lane row actions |
| AL7 | `min-h-6` on the Details button, set from the card |

## Deviations
- `requestedDrawerSettled` can fire two times for one request: `unavailable` for a failed list, then `opened` if "Retry providers" loads the list.
- Closing a deep-linked drawer does not go back to setup. The user selects "Back to setup".

## Open points
- R must send `{ tab: 'providers', drawer: 'codex-credentials' }` and pass the emitted key as `focusKey` in `ready-cli-tools.component.ts` + spec. Until then Codex from setup opens the wizard (AJ1 open there). The direct message to R failed; it was sent to the coordinator.
- Text not in the design: "Claude accounts are not available". The position of "Back to setup" is also not in the design.
- No test covers the new drawer, return and focus behavior (AM4). `settings`, `providers-settings`, `lanes-table`, matrix, wizard and `app-state` specs were not run.
- No visual check was done.

## Checks (through `node scripts/verify.mjs --exec`)
- `npx ngc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: exit 0, warnings only
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json`: exit 0
- `npx eslint` on the changed files: 0 errors, 11 warnings (`max-lines`, non-null assertions in the spec)
- Jest, `lanes-add-more-strip.component.spec.ts`: 13 of 13 passed
