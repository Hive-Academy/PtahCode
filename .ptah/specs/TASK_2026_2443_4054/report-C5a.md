# C5a · TASK_2026_2443_4054 · GitHub #1732

The stream records the payer after startTurn returns a receipt. Both native admission and the shared adapter guard revalidate the immutable session payer and home. Pricing uses that mode through terminal callbacks and drains. Checkpoints retain the mode across restore. The owner key remains outside the checkpoint. Unknown dispatches do not inherit ledger attribution from history.

The host resolves the API display owner with ownerForCodexApiHome and the ledger address with codexApiSpendOwnerKey. Missing API methods or resolver failures leave usage unattributed. Only subscription sign-in uses ownerForCodexHome. The frozen profile retains admitChatDispatch. The metadata store rejects conflicting evidence and uses the validated connection on contributions while preserving the original binding and D-73 restore rules.

## Files changed

- `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.ts` — Capture admitted mode for pricing and checkpointing.
- `libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts` — Serialize and restore mode independently of prices.
- `libs/backend/agent-sdk/src/lib/session-metadata-store.ts` — Check attribution against checkpoint evidence and capture under the resolved connection.
- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts` — Separate owner and spend resolution.
- `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.spec.ts` — New stream tests for both modes, pricing and sentinel isolation.
- `libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.spec.ts` — Cover mode round trips, missing rates, legacy API projection, replay, correction and payer conflict.
- `apps/ptah-electron/src/di/codex-runtime-composition.ts` — Forward both API methods at the existing Electron resolver boundary.
- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts` — Rewrite the owner contract for D-75 and check failure isolation.

The coordinator approved the final two files in message 5b5e68ef-f384-4c29-8f0d-7da94601b563. The Electron spec ran unchanged.

## Focused verification

All 387 tests passed across six suites. The final results for each command follow.

- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-runtime-composition.spec.ts` — exit 0. 1 suite, 28 passed.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — exit 0. No diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — exit 0. No diagnostics.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.spec.ts` — exit 0. 2 suites, 124 passed.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0. No diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0. No diagnostics.
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.spec.ts libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts` — exit 0. 3 suites, 235 passed.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — exit 0. No diagnostics.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` — exit 0. No diagnostics.
- `npx eslint libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts libs/backend/agent-sdk/src/lib/session-metadata-store.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.spec.ts apps/ptah-electron/src/di/codex-runtime-composition.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts` — exit 0. 0 errors and 5 warnings.

The SDK suite initially passed 234 tests and passed 235 after adding the legacy contribution test. Node warned about loading the TypeScript Jest config. ESLint reported max-lines in codex-runtime-composition.ts (757), codex-chat-turn-stream.ts (794) and session-metadata-store.ts (972), preserve-caught-error in codex-runtime-composition.ts (435) and no-useless-assignment in codex-chat-turn-stream.ts (606). Ptah diagnostics exceeded its 1024 MB memory limit and left eight files unchecked. All six direct TypeScript checks passed.

## Coordinator handoff

No open decisions. No CLI skill was required by the logic brief. No live account or UI testing. Tests used synthetic data only. No commit, push, nx or workspace verification.
