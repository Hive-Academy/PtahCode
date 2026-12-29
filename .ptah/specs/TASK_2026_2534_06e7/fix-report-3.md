# PR #1935 review fixes, round 3

All three findings were valid on `fix/router-lane-default-floor`. The final focused runs passed 273 tests across seven suites.

## 1. Current policy on message resume — valid, fixed

`system-cli-lane-resumer.ts:43` forwards the original route facts. The exclusion previously used their policy snapshot. At `agent-spawn-environment.service.ts:252-276`, an exact model match now triggers a live read of `agentOrchestration.spawnRoutingPolicy`. Only `off` disables the exclusion. An unreadable setting defaults to enforcement. Routed model and effort selection retain their existing behavior.

`agent-spawn-environment.service.spec.ts:350` checks both directions of policy drift on the same environment.

**Thread reply**

Message resume now checks the current workspace policy before refusing the excluded model. The regression test covers an old enforce snapshot with routing off and an old off snapshot with routing set to advise.

## 2. Cold message after restart — valid, fixed

The persisted reference lacked the exclusion. `agent-process.types.ts:968-971` and `agent-events.ts:679-697` now store an optional exclusion with the route ID, phase, source and effort needed to reconstruct the lane-default facts. `restoreAgents` already uses `restoreLaneIdentity` at `agent-process-manager.service.ts:2617`. That helper now validates the fields, derives the lane from the reference and restores the exclusion at `lane-restore.ts:82-115`. The recorded launch model stays separate. Policy comes from current settings. Older references without this field cannot recover a historical exclusion.

`agent-events.spec.ts:515` checks the persisted fields. `agent-process-manager.restore.spec.ts:192` restores a lane without a saved model and sends a message through the system resumer with the manager's model preflight. It expects a policy refusal when settings select the excluded model.

**Thread reply**

Newly saved lane references retain the floor exclusion across restart. The restore test verifies that a cold message with no recorded model is refused when the workspace selects the excluded ID.

## 3. Evicted MCP resume route — valid, fixed

The registry lookup previously gated model replay, so a miss could re-rank a lane pin and lose both the recorded model and exclusion. `spawn-route-resolver.ts:198-209,335-341` now accepts the matching trusted resume record with an exclusion after eviction. A known foreign route or missing phase on an active route still follows the previous fallback. Explicit model precedence and pin handling are unchanged.

`spawn-route-resolver.spec.ts:245-278` exercises HTTP and stdio with a saved model, an explicit override and no saved model. It also checks foreign ownership and a missing active phase.

**Thread reply**

MCP resume now keeps the recorded model and exclusion after registry eviction, including when settings must supply the model. HTTP and stdio tests cover eviction, and separate tests ensure foreign routes and invalid active phases cannot use this fallback.

## Changed files

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts`
- `libs/shared/src/lib/types/agent-process.types.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-restore.ts`
- `libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts`
- `libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.restore.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts`

The existing change to `task.md` was left untouched.

## Focused verification

Passed twice, 213 tests in six suites on each run.

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.restore.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-restore.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.guard.spec.ts
```

Passed twice, initially 58 tests and finally 60 with the ownership cases.

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts
```

Passed.

```sh
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
```

Passed both before and after the ownership checks.

```sh
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
```

Passed.

```sh
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
```

Passed twice with zero errors. The first run had four warnings. Replacing the new non-null assertion with an explicit guard left three existing warnings.

```sh
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/shared/src/lib/types/agent-process.types.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-restore.ts libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.restore.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts
```

Both Jest configurations emitted a Node module-loading warning before the suites ran. All checks exited with code 0. The three remaining ESLint warnings are `preserve-caught-error` at `agent-spawn-environment.service.ts:594`, `no-unused-vars` at `agent-events.spec.ts:827` and `max-lines` at `agent-events.ts:903`.
