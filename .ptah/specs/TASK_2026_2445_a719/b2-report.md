# B2 Claude unattended permissions

Implemented D6 and D7 on fix/claude-lane-yolo-inherit. The real SDK handler denied an unlisted Bash command with the policy message and sent no webview prompt.

## Changed files

- libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts
- libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts
- libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts
- libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.spec.ts
- libs/backend/cli-agent-runtime/src/lib/di/register.ts

## Routing and lifecycle

Both original callback sites passed the hint as argument five. The shared options builder already supplies the gated callback for ask and auto-edit, so I removed the redundant adapter fallback. The builder prefers a nonblank resume id, then parent id, then lane id. A valid session keeps its tab and hint. When parsing fails for ask or auto-edit, the adapter registers under its unique claude:<uuid> and returns that same hint to the callback, avoiding collisions on malformed ids. The handler looks up routingHint ?? tabId. The level resolver and tool gate remain in force. Plan and yolo skip registration.

The adapter sets the lane cwd, zero deny window, Claude CLI lane spawner label and role name (Claude fallback), omitting parentRoutingId. Startup cleanup runs in finally. After successful handoff the runner's disposeCallbacks releases the policy on stream completion or failure. Abort also releases it immediately. Cleanup is idempotent. The handle's done promise can settle at the first turn, before the lane ends.

The builder logs policy handling at info only when installed. The separate spawn-options service warning remains untouched because it describes missing parent context.

## Dependencies

The production adapter factory lazily resolves SDK_UNATTENDED_SESSION_POLICY_REGISTRY, the same singleton registered before SdkPermissionHandler. It reads readSessionChildSettings(workspace).bashAllowlist per unattended launch and uses DEFAULT_SESSION_CHILD_BASH_ALLOWLIST if the workspace provider is absent. Registry and policy imports in runtime code are type-only. The settings reader has only a type import from platform-core. No new runtime cycle or agent-sdk edit. Manually constructed adapters without the optional dependency retain legacy handling.

## Focused checks

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.spec.ts
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/di/register.agent-process-manager.smoke.spec.ts libs/backend/cli-agent-runtime/src/lib/di/register.ptah-cli-registry.smoke.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.spec.ts libs/backend/cli-agent-runtime/src/lib/di/register.ts
```

- Adapter and options suites passed 119 tests, including policy fields, cleanup, routing, excluded modes and real handler denial. Both DI smoke suites passed 21 tests. Node warned about loading the TypeScript Jest config as ESM, then Jest ran successfully.
- Both TypeScript projects passed after removing a duplicate property from the runner input and supplying the SDK test requestId.
- ESLint exited 0 with seven existing non-null assertion warnings in the adapter spec. The module-boundary rule skipped because no cached project graph was available.

## Residual risks

Verification used the real permission handler and registry with a mocked stream. Live Electron, provider processes and benchmark hosts were outside the permitted checks. The SDK still controls which tool calls reach the callback. No commit or push.

