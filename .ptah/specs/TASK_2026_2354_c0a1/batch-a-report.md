# Batch A — Copilot ACP, shared contracts and Electron admission

## Changes

- `libs/backend/acp-runtime/src/index.ts` exports `copilotAcpProfile`. New `src/lib/profiles/copilot-acp-profile.ts` launches `copilot --acp`, supplies terminal sign-in guidance, translates standard MCP attachments, and marks explicit model and effort selections as binding. The runtime supplies process and ACP session working directories.
- `libs/backend/acp-runtime/src/lib/__fixtures__/copilot-acp.synthetic.ts` contains synthetic `PromptResponse.usage` and `usage_update` examples. `profiles/copilot-acp-profile.spec.ts`, `acp-session-runtime.spec.ts`, and `acp-provider-session-runtime.spec.ts` exercise the profile and standard protocol paths.
- `libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts`, `providers/provider-registry.ts`, and `providers/index.ts` register and export `COPILOT_CLI_PROVIDER_ENTRY`. Deleted `providers/entries/copilot-provider-entry.ts` and removed the two old shared exports. Updated `providers/entries/provider-session-provider-entries.spec.ts`, `providers/provider-registry.spec.ts`, and `types/auth-strategy.types.spec.ts`.
- `libs/shared/src/lib/types/provider-session-profile.types.ts` extends `PROVIDER_SESSION_PROFILE_IDS`. `types/rpc.types.ts`, `types/rpc/rpc-auth.types.ts`, `types/rpc/rpc-agents.types.ts`, `types/rpc/rpc-providers.types.ts`, and `types/rpc/host-source-registry.baseline.ts` carry the wire retirement.
- `apps/ptah-electron/src/di/provider-session-composition.ts` admits Copilot in `ELECTRON_PROVIDER_SESSION_PROFILES` and `PROFILE_TABLE`, uses existing binary detection, and supplies install guidance on an absent binary. The Copilot admission probe does not call a credential reader. Updated `provider-session-composition.spec.ts`.
- `apps/ptah-electron/src/replay/scenario-sanitizer.ts` removes `auth:copilotStatus`; `apps/ptah-electron/electron-builder.yml` removes obsolete Copilot SDK and vscode-jsonrpc unpack rules and retains CLI binary unpacking.
- `apps/ptah-electron/src/di/provider-session-orphan-sweep.ts:65` adds Copilot's expected executable image. `apps/ptah-electron/src/di/provider-session-orphan-sweep.spec.ts:144` pins Windows and Linux names. The coordinator authorized both files.
- `tools/mcp-bench/src/memory-skills/labelling/model-panel.ts:15` and `:252` remove the old default-tier import and alias. Copilot can use its CLI default; the benchmark must have a concrete model ID to identify its family and retains its existing unresolved behavior for absent model evidence. The coordinator authorized this file.
- `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts` adds a saved-ID regression with a seeded stale key and zero key/proxy calls expected. This was the only auth-providers file edited.

- `tools/mcp-bench/src/memory-skills/labelling/model-panel.spec.ts:192` now checks the existing unresolved-family guard for the retired tier alias. The supported OpenCode tier assertion remains intact.

## Authorized ACP runtime hunks

- `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts:96` clarifies binding behavior. Lines 227 and 235 declare the optional strict flag and initialization capabilities argument.
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1143` documents strict bindings. Lines 1153–1212 resolve advertised IDs and categories and refuse unsupported values before writing. Line 1432 passes initialization capabilities to strict profiles. Lines 1965, 1999 and 2037 validate live controls and read the advertised effort state.
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:176,208,368,994` declares and dispatches the bounded prompt-error observer. `libs/backend/acp-runtime/src/index.ts` exports its types.
- `libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.ts:10` opts in. The MCP transport gate follows ACP v1. [ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup)

## Specs

- `copilotAcpProfile` — uses ACP stdio without preselecting a model, effort or approval mode; preserves standard authenticated HTTP MCP attachments; makes explicit model and effort selections binding. Runtime specs verify advertised IDs, value rejection, CLI defaults, MCP transport gating and unchanged Antigravity/Grok requests.
- `createAcpSession` — reads Copilot ACP `PromptResponse.usage`, `usage_update`, and the advertised model.
- `Copilot ACP provider sessions` — directs signed-out users to terminal login; loads only when the agent advertises the capability; sends cancellation and retires the process; routes permission requests through the approval sink.
- `COPILOT_CLI_PROVIDER_ENTRY` — registers Copilot as native chat and retires the proxy provider. The Antigravity entry specs remain active. Registry and auth-strategy specs verify subscription status and native bypass.
- Electron composition — admits both ACP profiles and directs users to install a missing Copilot CLI. The existing Antigravity probe and composition assertions remain active.
- Electron orphan sweep — maps profile IDs to executable images, including the Copilot image on Windows and Linux.
- Auth resolver — rejects the saved retired `github-copilot` provider before reading a key. Also checks that `copilot-cli` is refused on the Claude SDK auth path. Batch C owns the production gap exposed by the retired-ID regression.

## Contracts for B, C and D

- `@ptah-extension/acp-runtime` exports `copilotAcpProfile: AcpVendorProfile`. `vendor` is `'copilot'`. Methods are `buildSpawn(options: AcpSessionOptions): AcpSpawnSpec`, `buildMcpServers(options: AcpSessionOptions): readonly McpServer[]`, and optional `sessionConfig(options: AcpSessionConfigInput): readonly AcpSessionConfigEntry[]`. Strict binding resolves advertised IDs or standard ACP categories `model` and `thought_level`. `buildMcpServers` also accepts optional `InitializeResponse['agentCapabilities']` and gates remote transports.
- `@ptah-extension/shared` exports `COPILOT_CLI_PROVIDER_ENTRY: AnthropicProvider` with `id: 'copilot-cli'`, `providerSession: 'copilot'`, `authType: 'oauth'`, `requiresProxy: false`, and an empty base URL. `PROVIDER_SESSION_PROFILE_IDS`, `ProviderSessionProfileId`, `PROVIDER_SESSION_PROVIDER_IDS`, `ProviderSessionProviderId` and `AnthropicProviderId` include the corresponding new IDs. `getProviderSessionProfile(providerId: string): ProviderSessionProfileId | undefined` returns `'copilot'` for `'copilot-cli'`. `providerRuntimeFor(providerId: string): SessionRuntimeKind` returns `'provider-session'` for the new entry.
- `AuthGetAuthStatusResponse.providerSessionStatus?: Partial<Record<ProviderSessionProfileId, ProviderSessionAuthStatus>>` uses `providerSessionStatus.copilot`, with `installed: boolean`, `authenticated: boolean`, `version?: string`, and `signInHint: string`. An installed CLI without a credential probe uses existing optimistic readiness until the ACP server reports an auth error.
- `COPILOT_PROVIDER_ENTRY`, `COPILOT_DEFAULT_TIERS`, `AuthCopilot{Login,Logout,Status}{Params,Response}`, `auth:copilot{Login,Logout,Status}`, `AuthGetAuthStatusResponse.copilotAuthenticated`, `.copilotUsername`, and `AgentOrchestrationConfig.copilotAutoApprove` / `AgentSetConfigParams.copilotAutoApprove` are retired from shared. Per-lane model and effort settings remain. No deprecated re-export was added.

## Contract for batch B: prompt-error observer

`@ptah-extension/acp-runtime` exports:

```ts
interface AcpPromptError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}
type AcpPromptErrorObserver = (error: AcpPromptError) => void;
// Existing properties on AcpSessionConfig are unchanged.
interface AcpSessionConfig {
  readonly onPromptError?: AcpPromptErrorObserver;
}
```

The synchronous observer receives failed `session/prompt` JSON-RPC responses. Data stays in the original wire shape if it fits an 8 KiB UTF-8 serialized bound. The message is preserved up to 1,024 UTF-16 code units. Success, setup failures, and client-aborted/cancelled turns do not notify. The existing event projection and error formatting remain in place. The synthetic observer specs exercise the code and data, success silence, oversized data, and the existing error event.

## Decisions

- Use the protocol's default stdio mode and retain the existing cancellation shutdown behavior. The alternative is to keep the process after cancellation. That would require live evidence of safe continuation, and the choice is reversible at the profile level. Readiness uses no model turn. [GitHub Copilot CLI ACP server](https://docs.github.com/en/enterprise-cloud@latest/copilot/reference/copilot-cli-reference/acp-server)
- The coordinator authorized small, opt-in edits in `acp-vendor-profile.ts` and `acp-session-runtime.ts` to gate binding controls and MCP attachments by negotiated capabilities. Copilot alone opts in. ACP v1 stdio MCP remains available as the baseline transport. Antigravity and Grok preserve their previous behavior. The live CLI remains unavailable.
## Open integration work

- Batch C owns the guard ahead of the early returns in `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:169`. Today `resolve('')` inherits the active retired ID and returns `null`. The regression exercises this gap. The auth Jest invocation stopped during compilation before any spec ran. The old positive OAuth/proxy specs also require Batch C's retirement updates.
- Removed-export breaks for Batch C from the shared retirement are `libs/backend/auth-providers/src/lib/providers/copilot/index.ts:17` (`COPILOT_PROVIDER_ENTRY`), `:18` (`COPILOT_DEFAULT_TIERS`), and `libs/backend/auth-providers/src/lib/providers/copilot/copilot-translation-proxy.ts:15` and `:41` (`COPILOT_PROVIDER_ENTRY`). Its auth-providers public barrel has corresponding re-exports at `libs/backend/auth-providers/src/index.ts:98` and `:99`. Static search found no direct renderer import of those two symbols.

### Compiler breaks left for integration

- B — `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:486`, `providerSessionOwner`. The new profile leaves its switch non-exhaustive. Use the final lane owner contract and preserve the unknown-owner policy.
- C — `libs/backend/auth-providers/src/lib/providers/copilot/copilot-translation-proxy.ts:15`, `COPILOT_PROVIDER_ENTRY`. `libs/backend/auth-providers/src/lib/providers/copilot/index.ts:17–18`, `COPILOT_PROVIDER_ENTRY` and `COPILOT_DEFAULT_TIERS`.
- C — `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:484,1061,1062,1068`, `copilotAutoApprove`; `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts:88–90`, `auth:copilotLogin`, `auth:copilotLogout`, `auth:copilotStatus`; `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts:265–266`, `copilotAuthenticated`, `copilotUsername`; `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts:208`, `AuthRpcHandlers.METHODS`.
- D — renderer consumer checks belong to the coordinator. The source scan shows stale typed RPC and response references in `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts:356,364,940,943`, `auth-state.service.ts:1176,1238,1417–1423`, and `providers-settings-state.service.ts:596,631–632`. `providers-settings.types.ts:88` and `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts:199,400` still name `copilotAutoApprove`. No renderer import of the removed registry symbols was found.

## Verification

PowerShell rejected the initial bare `npx` calls because it resolved `npx.ps1` and script execution was disabled. Retried using `npx.cmd` in the same foreground sequence. Electron Jest and a live CLI check were not run.

Initial and final ACP Jest runs passed 77 and 89 tests respectively. Both final ACP TypeScript checks passed. Shared Jest passed 136 tests, and shared library and spec TypeScript checks passed. ESLint exited 0 with six final warnings and skipped Nx boundary enforcement because the cached project graph was unavailable. The standard mcp-bench commands hit the default heap limit, but a narrowed typecheck and isolated-transpile Jest retry passed. The retry used a temporary config under `.ptah/tmp/`, removed after the run.

### Initial commands

- `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` — passed.
- `npx.cmd jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/entries/provider-session-provider-entries.spec.ts libs/shared/src/lib/providers/provider-registry.spec.ts libs/shared/src/lib/types/auth-strategy.types.spec.ts` — passed.
- `npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts` — failed (exit 1).
- `npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json` — passed.
- `npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json` — passed.
- `npx.cmd tsc --noEmit --project libs/shared/tsconfig.lib.json` — passed.
- `npx.cmd tsc --noEmit --project libs/shared/tsconfig.spec.json` — passed.
- `npx.cmd tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — failed (exit 2).
- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — failed (exit 2).
- `npx.cmd eslint libs/backend/acp-runtime/src/index.ts libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.ts libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.spec.ts libs/backend/acp-runtime/src/lib/__fixtures__/copilot-acp.synthetic.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts libs/shared/src/lib/providers/index.ts libs/shared/src/lib/providers/provider-registry.ts libs/shared/src/lib/providers/provider-registry.spec.ts libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts libs/shared/src/lib/providers/entries/provider-session-provider-entries.spec.ts libs/shared/src/lib/types/provider-session-profile.types.ts libs/shared/src/lib/types/rpc.types.ts libs/shared/src/lib/types/rpc/rpc-auth.types.ts libs/shared/src/lib/types/rpc/rpc-agents.types.ts libs/shared/src/lib/types/rpc/rpc-providers.types.ts libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts libs/shared/src/lib/types/auth-strategy.types.spec.ts apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts apps/ptah-electron/src/replay/scenario-sanitizer.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts` — passed.

### Final commands after the authorized additions

- `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` — passed.
- `npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json` — passed.
- `npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json` — passed.
- `npx.cmd tsc --noEmit --project tools/mcp-bench/tsconfig.json` — failed (exit 134).
- `npx.cmd jest --config tools/mcp-bench/jest.config.ts --runInBand --coverage=false --runTestsByPath tools/mcp-bench/src/memory-skills/labelling/model-panel.spec.ts` — failed (exit 134).
- `npx.cmd eslint libs/backend/acp-runtime/src/index.ts libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.ts libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.spec.ts libs/backend/acp-runtime/src/lib/__fixtures__/copilot-acp.synthetic.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts libs/shared/src/lib/providers/index.ts libs/shared/src/lib/providers/provider-registry.ts libs/shared/src/lib/providers/provider-registry.spec.ts libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts libs/shared/src/lib/providers/entries/provider-session-provider-entries.spec.ts libs/shared/src/lib/types/provider-session-profile.types.ts libs/shared/src/lib/types/rpc.types.ts libs/shared/src/lib/types/rpc/rpc-auth.types.ts libs/shared/src/lib/types/rpc/rpc-agents.types.ts libs/shared/src/lib/types/rpc/rpc-providers.types.ts libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts libs/shared/src/lib/types/auth-strategy.types.spec.ts apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts apps/ptah-electron/src/replay/scenario-sanitizer.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.ts apps/ptah-electron/src/di/provider-session-orphan-sweep.ts apps/ptah-electron/src/di/provider-session-orphan-sweep.spec.ts tools/mcp-bench/src/memory-skills/labelling/model-panel.ts tools/mcp-bench/src/memory-skills/labelling/model-panel.spec.ts` — passed.

### Benchmark memory-limited retry

- `npx.cmd tsc --noEmit --project .ptah/tmp/batch-a-mcp-bench-tsconfig.json` — passed (exit 0), scoped to the benchmark model panel and its spec.
- `node - with stdin require("jest").run(["--config","tools/mcp-bench/jest.config.ts","--runInBand","--coverage=false","--runTestsByPath","tools/mcp-bench/src/memory-skills/labelling/model-panel.spec.ts","--transform","{\"^.+\\\\.[tj]s$\":[\"ts-jest\",{\"tsconfig\":\"<rootDir>/../../.ptah/tmp/batch-a-mcp-bench-tsconfig.json\",\"diagnostics\":false}]}"])` — passed (exit 0), 24 tests. The original Jest configuration and test path were retained with a temporary isolated TypeScript transform.


### Scoped Ptah diagnostics

- `ptah_get_diagnostics` with severity `error` for `acp-session-runtime.ts`, `acp-vendor-profile.ts`, and `copilot-acp-profile.ts` reported clean TypeScript compiler coverage and zero issues.
- The session exposed no callable CLI skill loader. Repository verification and coding guidance were applied.

