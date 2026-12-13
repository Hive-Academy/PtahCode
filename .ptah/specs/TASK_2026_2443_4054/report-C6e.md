# C6e · TASK_2026_2443_4054 · GitHub #1732

## Changes

AuthStateService stores the latest optional home snapshot and the native slot status from the same successful status read. A response without those fields clears them. CodexSignInService uses the snapshot revision for browser and device requests, including restarts. Missing, invalid, stale or unavailable home data blocks login. There is no synthetic revision.

The shared wizard panel and compact block render the C6c login prompt. The block uses connectionUsage for consumer labels and flags incomplete assignments. The C6c model supplies names from CONNECTION_DISPLAY_NAMES and masked copy. Continue revalidates with confirmedCodexCommand against the latest home and slot. Only a current, single-use API or unknown switch can supply B. Cancel dismisses the prompt locally. ChatGPT and signed-out starts use the core direct path with no B. The service refreshes status for busy and confirmation-required without retrying login or replacing an active attempt. Check again only reads status.

## Files edited

- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts`
- `libs/frontend/core/src/lib/services/codex-sign-in.service.ts`
- `libs/frontend/core/src/lib/services/codex-sign-in.service.spec.ts`
- `libs/frontend/core/src/lib/services/auth-state.service.ts`

The existing codex-agent-behavior.component.ts already contains only the shared settings and sandbox controls. It needed no change. Drawer placement, card hints and navigation are outside this write set.

## Final focused checks

Each command ran separately. Jest used synthetic fixtures, including a sentinel for rejected response text and unmasked display hints.

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts` passed, 1 suite, 15 tests, 0 snapshots.
- `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/codex-sign-in.service.spec.ts` passed, 1 suite, 14 tests, 0 snapshots. Node issued the Jest config ES module warning.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` exited 0, no diagnostics. Resolved TS4029 with a named local selection type referencing the service signal's return type.
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` exited 0, no diagnostics.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` exited 2, no diagnostics in C6e files.
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json` exited 2, no diagnostics in C6e files.
- `npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts libs/frontend/core/src/lib/services/codex-sign-in.service.ts libs/frontend/core/src/lib/services/codex-sign-in.service.spec.ts libs/frontend/core/src/lib/services/auth-state.service.ts` exited 0, 0 errors and 1 warning. AuthStateService exceeds the existing max-lines limit at line 1244.

## Coordinator handoff

All three CLI skills were available under .claude/skills. The lane rules supersede the Angular developer skill's build step. The coordinator owns template compilation and Electron visual review. Please check focus recovery in the compact drawer with its external trigger and in the wizard. No live sign-in, real credential, build, commit or push. Snapshot projection and host handling of active transitions are owned by C3d per D-77. No outstanding C6e contract decisions.
