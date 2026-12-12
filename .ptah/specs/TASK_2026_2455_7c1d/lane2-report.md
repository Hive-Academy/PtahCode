# Lane 2 — Electron voice indicator

## Implementation

The standalone OnPush indicator follows the settled surface and session presence. It shows a polite state label, microphone status, output mute and Stop. The label opens Command Center. The mic dot pulses using opacity only when motion is allowed. No import from the lazy Command Center feature was added.

## Files written

- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/chat/src/lib/components/templates/electron-shell.command-center-tab.spec.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/chat/src/lib/components/templates/command-center-voice-indicator.component.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/chat/src/lib/components/templates/command-center-voice-indicator.component.spec.ts`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/.ptah/specs/TASK_2026_2455_7c1d/lane2-report.md`

## Decisions

- Used the chat-state port and settled surface per D5 and D6. Reading the selected tab instead could hide the controls during navigation. The shell test varies the surface independently of the selected tab.
- Used compact btn btn-ghost btn-xs buttons because the Electron tab styling targets children of .electron-tabs.tabs-lifted. The native buttons retain their labels and mute pressed state.
- Used the actual session service with registered test handlers instead of a mocked presence port so the tests cover delegation. This is confined to the specs.

## Privacy fix

- Moved the indicator directly after the left spacer in the navbar, before the scrolling tablist and outside all workspace conditions.
- Replaced sticky positioning with a nonshrinking flex host and retained the Electron no-drag region.
- Added a regression test that starts voice on Chat, clears both workspace flags, and checks that the same indicator still shows Listening after the tablist disappears. The shell tests also check direct navbar placement and tablist sibling order.

## Verification

Screenshots were not taken. Electron was not launched. The coordinator owns ngc and visual verification, including narrow-window scrolling.

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/templates/command-center-voice-indicator.component.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.command-center-tab.spec.ts` — Passed 2 suites, 15 tests, 0 failures. Log at `.ptah/tmp/lane2-0.log`.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — Passed with 0 errors. Log at `.ptah/tmp/lane2-1.log`.
- Earlier check, not rerun for this fix. `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` — Failed with 395 errors. No changed file appeared in the compiler errors. Examples include TS2352 in core/testing/mock-rpc-service.ts and TS2737 in shared attention-identity.ts. Log at `.ptah/tmp/lane2-2.log`.
- `npx eslint libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts libs/frontend/chat/src/lib/components/templates/electron-shell.command-center-tab.spec.ts libs/frontend/chat/src/lib/components/templates/command-center-voice-indicator.component.ts libs/frontend/chat/src/lib/components/templates/command-center-voice-indicator.component.spec.ts` — Passed with 0 errors and 1 max-lines warning on the already oversized shell. The Nx boundary rule skipped because no cached project graph was available. Log at `.ptah/tmp/lane2-3.log`.
- `ptah_get_diagnostics` reported 0 diagnostics in the four requested files, 392 sibling errors and 0 warnings.
