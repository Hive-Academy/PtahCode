# Context: TASK_2026_2549_3549

## User intent (2026-12-19)

- Pi is a first-class citizen in Ptah, used directly, not only as an external CLI lane.
- Pi's own tools (bash, edit, write, read) stay. Ptah's tools are added as native model tools, NOT through an MCP server.
- The model source is Unsloth or any API.
- The model acts as an orchestrator and starts the other CLI lanes through the ACP connections that exist.

## Run settings

- Type FEATURE, depth Full. Lanes: enabled (stored preference). Approval mode: lane-review.
- Implementation on CLI lanes, always `permission: 'yolo'`. Reviews from a different model family.
- The user excluded the Unsloth intern model from agent lanes. Here it is the main model of a Pi chat, not a lane.

## Evidence

Proof of concept: `poc/pi-native-tools.poc.mjs`, Pi SDK 1.10.0 (MIT, ESM, Node >= 22.19).
The model server is scripted and the Ptah dispatcher is a stub. No real model was tested.

| Check | Result |
| --- | --- |
| SDK loads in Electron 44.4.3 (Node 24.21.0), run as Node | pass |
| Tools with plain JSON Schema (MCP `inputSchema` shape) as `customTools` | pass |
| Invalid arguments rejected before the dispatcher | pass |
| `tool_call` hook sees every call, built-in and Ptah, and can block | pass, `write` denied, no file made |
| Pi `edit` changes a file | pass |
| `session.abort()` reaches the tool's AbortSignal | pass |
| Provider registered in memory with key and base URL | pass |
| Pi `bash` environment | RISK: inherits the host environment |

Not tested: utilityProcess, packaging (164 MB installed tree), resume, compaction, steering, real Unsloth.

## Code facts

- `handleMCPRequest(request, deps)` (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:474`) is transport-neutral. `http-mcp-server.service.ts:334` is the only production caller found. It applies caller policy, result budgets and request context from `_callerBinding`, `_callerCapability`, `_callerToolProfile`, `_callerSessionId`, `_callerWorkspaceRoot` and `_abortSignal`. An absent `_callerCapability` means `privileged`.
- `ProviderSessionRuntime` (`libs/backend/provider-session-contracts/src/lib/provider-session.types.ts:216`) is the main-chat runtime contract. ACP is the only runtime in the current Electron composition.
- `ProviderSessionOpenRequest` requires `binaryPath`, and `mcp` is the only tool channel. Both assume an external process.
- Profiles: `PROVIDER_SESSION_PROFILE_IDS` (`libs/shared/src/lib/types/provider-session-profile.types.ts`). Electron composition: `apps/ptah-electron/src/di/provider-session-composition.ts:599-673`.
- `ptah_agent_spawn` is class `agent-control` in `mcp-caller-policy.ts`, so the caller needs `privileged` capability.
- The Pi CLI lane (`pi-cli.adapter.ts`) stays. The adapter attaches no MCP. Upstream Pi docs now describe MCP support; this was read in the docs, not tested.

## Utility process check (2026-12-19, Linux, `poc/utility-process/`)

- Pi SDK 1.10.0 loads and creates a session in a real Electron 44.4.3 utilityProcess: about 0.5 s to load, about 175 MB resident memory for each process.
- `execArgv: ['--permission', ...]` had no effect there: reads outside the allowed folder and child processes still worked. Do not count Node's permission model as a defense.
- Electron adds `DBUS_SESSION_BUS_ADDRESS` to the child environment, although `env` did not contain it. The worker must delete it before Pi loads, and bash children get their environment from the host allowlist.
- Not tested: Windows, macOS, a packaged application.

## Local model evidence from other tasks

- TASK_2026_2541_4be7 `audit.md:94-114`: the first request had 26,656 tokens, 30 direct tools and 129 deferred names, on the Claude Agent SDK harness.
- TASK_2026_2544_9f40 `design-verdict.md:25,34`: the training window was 2,048 tokens. Its proposal for this model is a prompt of 1,500 to 2,500 tokens with 6 to 10 tools. That is a proposal from another task, not a decision here.

## Phase table

| Phase | Task ID | Pull request | State |
| --- | --- | --- | --- |
| 1-4 | TASK_2026_2549_3549 | - | architecture approved, phase 1 next |
