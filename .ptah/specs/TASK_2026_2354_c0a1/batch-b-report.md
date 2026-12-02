# Batch B — Copilot CLI runtime and lane ledger

## Changes

All source and test paths below are under `libs/backend/cli-agent-runtime/src/lib/cli-agents/`.

- Added `cli-adapters/copilot-cli.adapter.ts` with `CopilotCliAdapter`, its scoped lane profile, and the `copilotPromptLimit` classifier. Detection and the spawn override use the existing CLI executable resolution. Lanes run the shared ACP handle with `--acp`. Catalog discovery opens and closes an ACP session during setup and sends no model prompt.
- Updated `cli-adapters/index.ts` to export `CopilotCliAdapter`. The existing CLI-agent and project barrels forward that export transitively.
- Updated `cli-detection.service.ts` to register the real Copilot adapter in the existing roster. Updated its mocks and the Copilot constructor fixtures in `codex-native-selection.spec.ts`, `agent-process-manager.account-binding.spec.ts` and `cli-adapters/limit-reader-manifest.spec.ts`.
- Deleted `cli-adapters/copilot-sdk.adapter.ts`, `copilot-sdk.adapter.spec.ts`, `copilot-sdk.d.ts`, `copilot-permission-bridge.ts`, `copilot-permission-bridge.spec.ts`, `copilot-effort-flag.ts` and `copilot-effort-flag.spec.ts`. This retires the per-turn NDJSON adapter, ambient SDK declaration, standalone permission bridge and effort-flag probe.
- Updated `agent-spawn-environment.service.ts` to remove `resolveAutoApprove` and removed the obsolete toggle cases in `agent-spawn-environment.service.spec.ts` and `agent-spawn-environment.settings-routing.spec.ts`.
- Removed the bridge import, adapter shape, invocation, options field and `wireCopilotPermissionForwarding` function from `../wiring/agent-events.ts`. Removed its bridge-only suite and imports from `../wiring/agent-events.spec.ts`.
- Removed the retired `copilotPermission: true` flag at `apps/ptah-electron/src/rpc-host-profile.ts:86` with coordinator approval. This was the only Electron hunk.
- Updated `lane-spawn-policy.ts` in the translation union, translation switch and removed `copilotArgv`. Updated `resolveLaneEffort` and its mapper to pass the Copilot spawn argument, configured value or an explicitly inherited value through unchanged. The CLI chooses its default when omitted. The existing model resolver already passes through selected IDs.
- Added optional `SdkHandle.getPromptError` in `cli-adapters/cli-adapter.interface.ts`. `cli-adapters/provider-session/provider-session-lane-handle.ts` captures Batch A's bounded ACP prompt failure for Copilot, clears it for each new turn and defers live effort validation to the ACP runtime for strict profiles.
- Updated `limits/lane-owner.resolver.ts` and `limits/plan-limit-owner-discovery.service.ts` to use the same Copilot owner key. The worktree exposes no verified Copilot credential-store scope. Both resolve an unknown owner without probing credentials. Discovery returns a `no-usage-source` snapshot. An unknown owner can report its own turn failure and does not create a shared ledger block.

## Agent process manager hunks

1. At lines 170 and 222–228, import the classifier, register Copilot success as unknown billing so an attributed success can clear a cooldown, and add the existing `recordCooldown` method to the ledger dependency type.
2. In `doSpawnSdk` near line 1598, drop the retired Copilot auto-approve setting from the adapter options.
3. In `handleExit` near line 4233, read Copilot's `getPromptError`, pass the classification to both limit seams, and apply the stop reason, failure kind and reset to the lane status.
4. In `matchLaneRateLimit` near line 4484, use Copilot's structured transient result. The existing text matching remains for other CLIs.
5. In `recordLaneLimits` near line 4539, write a provider-supplied transient cooldown or explicit owner-level quota evidence for an attributable owner.

## Specs

- New `cli-adapters/copilot-cli.adapter.spec.ts` exercises binary resolution and an override, exact stdio args, advertised models and effort, unsupported effort, permission answers and cancellation, warm continuation, native-session rebinding, per-turn usage and structured error forwarding.
- `cli-detection.service.spec.ts` exercises real roster registration.
- `lane-spawn-policy.spec.ts` covers untouched explicit and inherited effort plus retired argv translation. The spawn environment specs retain saved Copilot model and effort configuration coverage.
- `agent-process-manager.service.spec.ts` covers transient cooldown with and without a reset, explicit quota exhaustion, and a failed turn containing conversational 429 text.
- `limits/lane-owner.resolver.spec.ts` and `limits/plan-limit-owner-discovery.service.spec.ts` cover credential-free discovery and agreement between lane and discovery keys.

## Decisions

- The old Copilot-only auto-approve toggle is gone. Copilot CLI permissions now follow the lane policy. Main-chat approvals still use Batch A's interactive ACP approval sink.
- Reuse the shared ACP lane handle. A Copilot-specific process loop would duplicate transport, continuation and cleanup. The adapter uses scoped read and edit permissions from ACP tool kinds and grants broader permissions only when the configured lane policy is `yolo`. This is reversible within the lane profile.
- Treat a structured 429 as transient unless an explicit quota code accompanies it. Use a cooldown only when the response supplied a usable reset. Store explicit quota evidence for a known owner even if the reset is absent. Text from a conversation is insufficient evidence. The exact vendor error envelope still needs a live capture, so the fixtures are synthetic.

The fixtures use these synthetic ACP payloads for the PR handoff.

```jsonl
{"stopReason":"end_turn","usage":{"inputTokens":7,"outputTokens":2,"cachedReadTokens":5,"totalTokens":14}}
{"sessionUpdate":"usage_update","used":900,"size":1000}
{"code":-32000,"message":"Synthetic provider failure","data":{"status":429,"resetsAt":"2026-11-29T14:00:00.000Z"}}
{"code":-32000,"message":"Synthetic provider failure","data":{"status":429,"code":"quota_exhausted"}}
```

## Verification

The Copilot CLI is unavailable in this environment, so a live provider turn is unverified. This lane had no callable skill loader or exposed skill catalogue.

- `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/limit-reader-manifest.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.account-binding.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.settings-routing.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-native-selection.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` — failed. The lane policy suite passed (25 tests). The first run found the retired bridge import in `agent-events.ts` and a missing empty MCP list in the catalog setup, both since fixed. The plan's `agent-spawn-environment.spec.ts` path is absent. Its existing `.service.spec.ts` and `.settings-routing.spec.ts` counterparts are the files to run. Other compilation failures came from Batch C's retired auth exports.
- `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.spec.ts` — failed. Thirty-two tests passed and the rebinding test hit Jest's timeout because its three synthetic turns each waited for the shared usage-drain interval. The fake now supplies standard usage in its prompt response, leaving the production timeout untouched.
- `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/limit-reader-manifest.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.account-binding.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.settings-routing.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-native-selection.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.spec.ts` — failed overall on Batch C's removed auth exports. The Copilot adapter, lane spawn policy and agent event wiring suites passed. In total 91 tests passed across those three suites, and 9 suites stopped during compilation.
- `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — failed only on the three Batch C legacy export errors listed below.
- `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — failed only on the same three Batch C legacy export errors.
- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — failed on the Batch C auth, permission and host wiring retirements listed below.
- `npx.cmd eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/index.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/limit-reader-manifest.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-native-selection.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.account-binding.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.settings-routing.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.spec.ts apps/ptah-electron/src/rpc-host-profile.ts` — passed with 13 warnings and no errors. The direct ESLint run skipped `@nx/enforce-module-boundaries` because there was no cached Nx project graph.
- Initial `ptah_get_diagnostics` scoped to the new adapter timed out before the compiler returned. The TypeScript commands above provide the dependency diagnostics.

The isolated Jest retry passed all 9 selected Copilot tests across 4 suites. This run checks runtime behavior with per-file TypeScript transpilation after the standard run encountered Batch C's compiler errors.

```powershell
@'
const transform = {"^.+\\.[tj]s$":["ts-jest",{"tsconfig":"<rootDir>/tsconfig.spec.json","isolatedModules":true,"diagnostics":false}]};
require('jest').run([...["--config","libs/backend/cli-agent-runtime/jest.config.ts","--runInBand","--coverage=false","--runTestsByPath","libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts","libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts","libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts","libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.spec.ts","--testNamePattern","Copilot","--transform"], JSON.stringify(transform)]);
'@ | node -
```

## Batch C handoff

- The Batch A observer contract is in use. The Copilot lane captures `onPromptError` and exposes it through optional `SdkHandle.getPromptError`. The manager uses the structured result for quota evidence or a cooldown with a provider-supplied reset. The standard adapter tests and isolated ledger tests verified this path.

- Handoff verification confirmed that `plan-limit-owner-discovery.service.ts:490` already handles the Copilot profile through `copilotLaneOwner()`, and line 776 returns its credential-free `no-usage-source` snapshot. The regression at `plan-limit-owner-discovery.service.spec.ts:786` compares the lane and discovery keys. It passed in the isolated Jest run. The Electron typecheck above included this case and reported no exhaustiveness error there.

- The focused Jest run stopped affected suites at `libs/backend/auth-providers/src/lib/providers/copilot/index.ts:17–18`. The old `COPILOT_PROVIDER_ENTRY` and `COPILOT_DEFAULT_TIERS` shared exports are gone. The existing auth translation proxy also imports the former entry. Batch C owns the retirement.
- The library typecheck reports TS2724 at `libs/backend/auth-providers/src/lib/providers/copilot/copilot-translation-proxy.ts:15` and `libs/backend/auth-providers/src/lib/providers/copilot/index.ts:17–18`.
- Batch C owns stale bridge imports and the configuration and permission branches in `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts`. Its `host-profile/host-profile.ts` interface still requires the retired host flag and `host-profile/register-rpc-surface.ts` still forwards it. The coordinator has the handoff for those callers and their fixtures.
- Electron reports TS2741 at `apps/ptah-electron/src/rpc-host-profile.ts:63` because Batch C's `HostWiring` still requires `copilotPermission`. It reports TS2353 at `libs/backend/rpc-handlers/src/lib/host-profile/register-rpc-surface.ts:260` because the same flag is still forwarded.
- Electron reports TS2305 at `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:37–38` for the retired bridge symbols, and TS2353/TS2339 at lines 484, 1061, 1062 and 1068 for the retired `copilotAutoApprove` fields.
- Electron reports TS2322 at `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts:88–90` and `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts:208` for the retired Copilot login, logout and status routes. It reports TS2561 for `copilotAuthenticated` at `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts:265`.
