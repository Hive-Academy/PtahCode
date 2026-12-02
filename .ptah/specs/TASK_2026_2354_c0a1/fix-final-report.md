# Copilot ACP final fixes

## Major 1. Late context attribution

- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:523` and `:684` emit `sessionUsage` without a turn ID. This includes updates received while idle or during a later prompt. The official notification identifies the session and has no prompt correlation key.
- `libs/backend/acp-runtime/src/lib/acp-event-hub.ts:36` merges validated session fields into the latest snapshot and `:58` makes it available to later chat subscribers. The runtime no longer waits for usage notifications before settling a prompt.
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts:298` exercises updates after the former two-second drain and during a later prompt. `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts:393` covers idle evidence delivered to a subsequent chat subscription.

## Major 2. Usage on unsuccessful turns

- `libs/backend/acp-runtime/src/lib/acp-session-helpers.ts:11` validates optional usage fields separately from the requirement for paired turn token counters. `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1632` merges extension fields with standard counters on the same reply, preserving cost, cache and model when standard usage omits them. The prompt error wrapper carries validated usage from the correlated error reply at `:993`. The terminal forwards usage on refusal, cancellation and failure at `:1799`.
- Plain `usage_update` notifications emit session context even without input and output counters. The session snapshot merges optional fields across updates and keeps the native cumulative cost with its reported currency. Since ACP does not correlate these notifications to a prompt, their fields are available as session evidence and omitted from per-turn billing.
- `libs/backend/provider-session-contracts/src/lib/flat-stream-projector.ts:250` preserves the terminal stop status and projects available token counts. The existing main-chat sink records terminal usage. `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts:128` forwards reported usage to the existing lane normalizer and outcome ledger even on failed or interrupted terminals.
- Runtime tests cover refusal, cancellation, rejected prompt replies, and plain context updates in `acp-session-runtime.spec.ts:298`. Lane projection and persistence are covered in `provider-session-lane-handle.spec.ts:267` and `agent-process-manager.service.spec.ts:3197`. Main-chat persistence is covered in `provider-session-chat-adapter.spec.ts:1676`. The Electron composition suite also exercises the existing Copilot quota evidence callback.

## Major 3. Check again

- `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts:275` sends the existing typed `auth:checkConnection` RPC before re-reading Copilot status on the drawer and setup wizard's Check again action. `libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts:225` requests a refresh for the checked profile. `libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts:76` invalidates the separate fifteen-second auth-status cache so ensuing status and route reads see the refreshed verdict.
- `apps/ptah-electron/src/di/provider-session-composition.ts:539` bounds the probe to ten seconds and uses official ACP initialize/open followed by close. It supplies no MCP attachments, cancels approval requests, and makes zero prompt calls. Explicit auth errors update the cached verdict to signed out, a successful open updates it to signed in, and ambiguous outcomes are deferred. Regular status reads use the cached verdict.
- `apps/ptah-electron/src/di/provider-session-composition.spec.ts:163` covers both terminal auth transitions, zero prompts, and timeout. `connection-check.spec.ts:454` checks RPC propagation and deferred mapping, and `auth-rpc.handlers.check-connection.spec.ts:249` exercises both transitions through a primed RPC cache. `providers-connection-setup.service.spec.ts:577` verifies refresh before status reads after simulated login and logout. This change affects the service action and has no template or styling edits.
- A successful open indicates ACP readiness. GitHub also documents that a configured bring-your-own-key provider can open sessions without a GitHub account sign-in. [GitHub Copilot CLI ACP server](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) [ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup)

## Minor. Retired references

- Updated active comments in `translation-proxy-base.ts:23`, `oauth-proxy.strategy.ts:4`, and `auth-strategy.types.ts:6`. The live OAuth strategy still serves Kimi Code.
- Updated synthetic token fixtures in `stream-transformer.spec.ts:597` and `sdk-query-options-builder.betas.spec.ts:206`.
- Frozen history includes `tools/mcp-bench/questions/**` and other tasks’ `.ptah/specs/**`. The official ACP route supersedes the retired integration described in these files:

  - `tools/mcp-bench/questions/7910f34cf/{definitions,dependents,file-tools,references,relevance}.json`
  - `.ptah/specs/TASK_2026_1180_d4cd/{cli-probe,usage-sources}.md`
  - `.ptah/specs/TASK_2026_2287_d4a9/logging-error-handling-standard.md`
  - `.ptah/specs/TASK_2026_2288_acp1/research-report.md`

## Changed files

- `apps/ptah-electron/src/di/provider-session-composition.ts`
- `apps/ptah-electron/src/di/provider-session-composition.spec.ts`
- `libs/backend/acp-runtime/src/lib/acp-event-hub.ts`
- `libs/backend/acp-runtime/src/lib/acp-session-helpers.ts`
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts`
- `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/stream-transformer.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.betas.spec.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts`
- `libs/backend/auth-providers/src/lib/translation/translation-proxy-base.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts`
- `libs/backend/provider-session-contracts/src/lib/provider-session-events.ts`
- `libs/backend/provider-session-contracts/src/lib/flat-stream-projector.ts`
- `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-auth-status.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts`
- `libs/shared/src/lib/types/auth-strategy.types.ts`
- `libs/backend/acp-runtime/src/index.ts`
- `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts`
- `libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts`
- `.ptah/specs/TASK_2026_2354_c0a1/fix-final-report.md`

## Verification

All checks were scoped and run serially. The Electron Jest run used the same isolated ts-jest transform as Batch C. The auth transitions were exercised with scripted provider and RPC fixtures.

The initial ACP run found that the JSON-RPC error wrapper dropped usage. The first idle-snapshot rerun exercised a malformed frame missing the SDK-required `size`; the fixture was corrected to match the wire schema. The interim lane rerun failed compilation while the native cost shape changed. The final ACP and lane reruns passed. The initial SDK run passed the chat persistence and beta suites and failed the proxy context-window fixture. Its dedicated rerun passed with the active Kimi Code routing marker. The initial Electron compiler run caught an accidental out-of-scope usage emission, removed before the successful compiler run.

Direct ESLint reported zero errors. It warned about file length in `acp-session-runtime.ts`, `translation-proxy-base.ts` and `providers-connection-setup.service.ts`, plus an existing non-null assertion in `translation-proxy-base.ts`. The Nx rule reported that the cached project graph was unavailable. Imports were checked against public library entry points, including the renderer's existing typed RPC. For source ranges truncated by Ptah, I used PowerShell and `rg` for the follow-up reads.

| Command | Result |
| --- | --- |
| `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime-hardening.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` | Exit 1. Tests 1 failed, 134 passed, 135 total → Exit 1. Tests 1 failed, 135 passed, 136 total → Exit 0. Tests 136 passed, 136 total |
| `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` | Exit 0. Tests 450 passed, 450 total → Exit 1. Tests 101 passed, 101 total → Exit 0. Tests 450 passed, 450 total |
| `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts` | Exit 0. Tests 49 passed, 49 total |
| `npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.betas.spec.ts` | Exit 1. Tests 1 failed, 203 passed, 204 total |
| `npx.cmd jest --config libs/backend/provider-session-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/provider-session-contracts/src/lib/cli-segment-projector.spec.ts libs/backend/provider-session-contracts/src/lib/flat-stream-projector.spec.ts` | Exit 0. Tests 27 passed, 27 total |
| `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts --transform '{\"^.+\\.[tj]s$\":[\"ts-jest\",{\"tsconfig\":\"<rootDir>/tsconfig.spec.json\",\"isolatedModules\":true}]}'` | Exit 0. Tests 14 passed, 14 total |
| `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json` | Exit 0 → Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | Exit 0 → Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` | Exit 0 |
| `npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/stream-transformer.spec.ts` | Exit 0. Tests 130 passed, 130 total |
| `npx.cmd jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts` | Exit 0. Tests 104 passed, 104 total |
| `npx.cmd eslint apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts libs/backend/acp-runtime/src/lib/acp-event-hub.ts libs/backend/acp-runtime/src/lib/acp-session-helpers.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.betas.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts libs/backend/auth-providers/src/lib/translation/translation-proxy-base.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts libs/backend/provider-session-contracts/src/lib/provider-session-events.ts libs/backend/provider-session-contracts/src/lib/flat-stream-projector.ts libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-auth-status.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts libs/shared/src/lib/types/auth-strategy.types.ts libs/backend/acp-runtime/src/index.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts` | Exit 0. 0 errors, 4 warnings |
| `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts` | Exit 0. Tests 73 passed, 73 total |
| `npx.cmd eslint libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts` | Exit 0 |
