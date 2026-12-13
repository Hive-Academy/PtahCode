# C6d · Codex API credentials · GitHub #1732

## Outcome

The Codex API key editor mounts only on `codex-api`. The subscription drawer keeps ChatGPT sign-in and the single agent behavior editor. The drawers link to each other without changing assignments. Opening Credentials only reads status.

The block uses the C6c confirmation model for A/C/D/E/F/H/I and checks the live revision and warning before dispatch. It sends only the confirmed RPC fields and uses the physical Codex slot for key mutations. ChatGPT permits a secondary store-only action. An unknown account allows storage without activation. Missing snapshots fail closed. Consent E and Stop never import a key or claim the external key is saved.

Confirmation cancellation retains the draft. Abandoning the edit clears it. Storage failures preserve and refocus the draft. When storage succeeds but activation fails, the draft clears and retry reads the home again before confirmation. Replacement and removal remain available.

The Coordinator extended the write set to AuthStateService and its spec. Each complete command reply, including refusals, is recorded before status refresh. The timestamped outcome copies only CodexCommandResult fields, including an explicit allowlist for the nested home. A newer home revision clears successful outcomes. Transport failures have no command reply to record. Tests use sentinels only.

## Changed files

- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts`
- `libs/frontend/core/src/lib/services/auth-state.service.ts`
- `libs/frontend/core/src/lib/services/auth-state.service.spec.ts`

## Focused checks

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts` passed 2 suites, 57 tests, 0 snapshots.
- `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/auth-state.service.spec.ts` passed 1 suite, 121 tests, 0 snapshots. Node emitted an ES module loading warning for the Jest TypeScript config.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` passed with exit 0 after correcting an initial TypeScript error in the save payload. The caller now selects the RPC fields explicitly.
- `npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts libs/frontend/core/src/lib/services/auth-state.service.ts libs/frontend/core/src/lib/services/auth-state.service.spec.ts` exited 0 with 0 errors and 1 max-lines warning in auth-state.service.ts at line 1241 (814 counted lines, limit 700).

## Coordinator handoff

The Coordinator accepted the two-step card flow. The card opens Credentials and the user presses Activate key or Retry to see the home-specific confirmation. No intent forwarding was added. The Coordinator owns Codex nativeState in connection-detail-drawer.component.ts after C-W10, plus Angular template compilation and Electron visual review. Those checks were not run here. The lane used only the requested library tsconfig for tsc. No C6f files were edited, no build or workspace verification was run, and no commits or pushes were made.

