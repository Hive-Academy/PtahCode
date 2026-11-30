# Copilot second review fixes

## Findings

1. Electron reads Copilot installation status through the shared CLI detection service. Explicit refreshes share one operation from detection through ACP initialize, session open and close. The ten-second response timer starts before detection. Copilot sends no prompt. The Electron specs cover parallel Check again calls with a counting version-process spawner, a deadline during detection, and signed-out to signed-in to signed-out transitions. See `provider-session-composition.ts:548`, `cli-detection.service.ts:348`, `cli-detection.service.ts:416` and `provider-session-composition.spec.ts:171`.
2. The binding holds the refresh slot until detection or the ACP transport teardown settles. Disposal aborts and joins the outstanding refresh. The runtime joins process exit and the tree-kill request when the probe opts in. The Electron specs hold initialize, retry at the response deadline while the child is still alive, release the simulated child, and exercise disposal before the deadline. See `provider-session-composition.ts:585`, `provider-session-composition.ts:640`, `acp-provider-session-runtime.ts:188`, `acp-provider-session-runtime.ts:298`, `acp-process-transport.ts:355` and `acp-process-transport.ts:590`.
3. The lane handle merges observed fields for the current session and process generation, replays the snapshot to late subscribers, and exposes it through the agent process manager. The adapter, lane handle and process manager tests exercise idle and next-prompt delivery. The ledger assertions attribute each prompt's counters to its own turn and exclude cumulative session cost. See `provider-session-lane-handle.ts:279`, `provider-session-lane-handle.ts:725`, `agent-process-manager.service.ts:2143`, `agent-process.types.ts:353`, `provider-session-lane-handle.spec.ts:295` and `agent-process-manager.service.spec.ts:3217`.
4. The reviewed live comments and fixtures now use the active Kimi Code proxy where relevant. See `provider-rpc.handlers.ts:647`, `workspace-provider-profile-resolver.ts:1044`, `oauth-proxy.strategy.spec.ts:365` and `build-safe-env.spec.ts:36`. The audit also updated SDK credential and quota comments, renamed the subscription and translation fixtures, and removed an unused Copilot restore mock. The benchmark README identifies the historical adapter reference in question `7910f34cf`. Benchmark question snapshots at `tools/mcp-bench/questions/**` and other task histories in `.ptah/specs/**` are frozen, including `.ptah/specs/TASK_2026_1180_d4cd/usage-sources.md`.

## Files covering this review

- `apps/ptah-electron/jest.config.ts`
- `apps/ptah-electron/src/di/provider-session-composition.ts`
- `apps/ptah-electron/src/di/provider-session-composition.spec.ts`
- `libs/backend/acp-runtime/src/lib/acp-process-transport.ts`
- `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts`
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`
- `libs/backend/agent-sdk/src/lib/helpers/build-safe-env.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts`
- `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts`
- `libs/shared/src/lib/types/agent-process.types.ts`
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts`
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts`
- `libs/backend/auth-providers/src/lib/auth/model-resolver.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/strategies/local-native.strategy.spec.ts`
- `libs/backend/auth-providers/src/lib/translation/openai-translation.types.ts`
- `libs/backend/auth-providers/src/lib/translation/request-translator.ts`
- `libs/backend/auth-providers/src/lib/translation/request-translator.spec.ts`
- `libs/backend/auth-providers/src/lib/translation/response-translator.ts`
- `libs/backend/auth-providers/src/lib/translation/response-translator.spec.ts`
- `libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.ts`
- `tools/mcp-bench/README.md`
- `.ptah/specs/TASK_2026_2354_c0a1/fix-final-2-report.md`

## Verification

The initial Electron run failed three protocol tests because CommonJS Jest rejected the ESM-only ACP SDK. Electron's Jest config now uses the same SDK transform allowance as the ACP and CLI runtime configs. The final focused runs passed 841 tests and seven TypeScript project checks. The Electron rerun used the isolated Jest transform from the earlier verification pass after the default run hit the Node heap limit. The protocol tests used scripted ACP agents and process fixtures.

Ptah supplied indexed reads and searches. Git, PowerShell and rg supplied worktree metadata, repository skill instructions and fallback reference searches. The harness could discover the orchestration skill. The CLI exposed no separate skill loader, so I read its workspace SKILL.md.

### First pass

| Command | Result |
| --- | --- |
| `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts` | Before SDK transform, 14 passed and 3 failed. With the transform and the default heap, Node exited 134 at the heap limit. |
| `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` | 478 passed. One new assertion omitted the production fallback model label. Corrected the expected lane usage payload. |
| `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` | Exit 0. 91 tests passed. |
| `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts` | Exit 0. 73 tests passed. |
| `npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json` | Exit 0. |
| `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Exit 0. |
| `npx.cmd tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | Exit 0. |
| `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | Exit 0. |
| `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` | Exit 0. |
| `npx.cmd tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` | Exit 0. |

### Follow-up checks

| Command | Result |
| --- | --- |
| `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts --transform '{\"^.+\\.[tj]s$\":[\"ts-jest\",{\"tsconfig\":\"<rootDir>/tsconfig.spec.json\",\"isolatedModules\":true}]}'` | Exit 0. Test Suites: 1 passed, 1 total Tests:       18 passed, 18 total |
| `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts --transform '{\"^.+\\.[tj]s$\":[\"ts-jest\",{\"tsconfig\":\"<rootDir>/tsconfig.spec.json\",\"isolatedModules\":true}]}'` | Exit 0. Test Suites: 4 passed, 4 total Tests:       479 passed, 479 total |
| `npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/model-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/local-native.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/translation/request-translator.spec.ts libs/backend/auth-providers/src/lib/translation/response-translator.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts --transform '{\"^.+\\.[tj]s$\":[\"ts-jest\",{\"tsconfig\":\"<rootDir>/tsconfig.spec.json\",\"isolatedModules\":true}]}'` | Exit 0. Test Suites: 7 passed, 7 total Tests:       166 passed, 166 total |
| `npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/build-safe-env.spec.ts --transform '{\"^.+\\.[tj]s$\":[\"ts-jest\",{\"tsconfig\":\"<rootDir>/tsconfig.spec.json\",\"isolatedModules\":true}]}'` | Exit 0. Test Suites: 1 passed, 1 total Tests:       14 passed, 14 total |
| `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` | Exit 0. |
| `npx.cmd eslint apps/ptah-electron/jest.config.ts apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts libs/backend/acp-runtime/src/lib/acp-process-transport.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.ts libs/backend/agent-sdk/src/lib/helpers/build-safe-env.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts libs/backend/provider-session-contracts/src/lib/provider-session.types.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts libs/shared/src/lib/types/agent-process.types.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts libs/backend/auth-providers/src/lib/auth/model-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/local-native.strategy.spec.ts libs/backend/auth-providers/src/lib/translation/openai-translation.types.ts libs/backend/auth-providers/src/lib/translation/request-translator.ts libs/backend/auth-providers/src/lib/translation/request-translator.spec.ts libs/backend/auth-providers/src/lib/translation/response-translator.ts libs/backend/auth-providers/src/lib/translation/response-translator.spec.ts libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.ts` | Exit 0. ? 8 problems (0 errors, 8 warnings) |

Direct ESLint reported zero errors and eight warnings for file size, an unused import, an explicit any and an empty function. The cached Nx project graph was unavailable, so ESLint skipped its module-boundary rule. The changed imports use public package entry points, including the existing ACP testing entry point.

git diff --check passed. No changes were committed or pushed.
