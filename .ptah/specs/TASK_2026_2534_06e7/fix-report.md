# TASK_2026_2534_06e7 — Enforce effort-floor exclusions at spawn

## Root cause

- `libs/backend/lane-routing/src/lib/ranking/score.ts:290-299` replaces an ineligible configured pair with `lane-default`. The previous result lost the identity of the rejected model.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts:227-249` binds stored facts to the request. A generic default carried no exclusion.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts:288-300` ignores non-concrete routed models. In `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts:235-262`, the second resolution then reloaded the same workspace setting. Both SDK preparation and launch use this method at `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:1392,1490`.

## Execution contract

The scorer sets optional `belowFloorModel` only when it discarded the configured pair and the final selection is still the lane default. The chosen entry and registry preserve this ID in trusted spawn facts. A concrete winner continues through the existing model and effort path.

With routing active, the runtime throws `LaneSpawnPolicyError` with code `MODEL_BELOW_EFFORT_FLOOR` before reading settings if there is no concrete offer or the request repeats the excluded ID. A fresh route is required to reconsider changed settings. The resolver clears the exclusion on the spawn copy for an explicit matching model with a validated `pinReason`. Ordinary defaults, disabled routing, unrelated explicit models and unbound spawns retain their existing precedence.

## Changed files

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts`
- `libs/backend/lane-routing/src/lib/contracts/route-decide-result.schema.ts`
- `libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts`
- `libs/backend/lane-routing/src/lib/ranking/score.ts`
- `libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts`
- `libs/backend/lane-routing/src/lib/route/route-record.registry.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts`
- `libs/shared/src/lib/types/agent-process.types.ts`

## Verification

The routing test covers an Antigravity low suffix under a high review floor and a pinned choice. Resolver coverage checks the reason requirement. Runtime tests cover refusal, a repeated request, ordinary and unbound defaults, and a concrete replacement.

Ptah diagnostics on the ten changed files exceeded the 1024 MB tool limit. The following focused checks ran sequentially from the worktree root.

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts
```

Passed 50 tests.

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts
```

Passed 68 tests. Node warned about loading the Jest config as an ES module.

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts
```

Passed 54 tests with the same Node warning.

```sh
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/lane-routing/src/lib/contracts/route-decide-result.schema.ts libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/shared/src/lib/types/agent-process.types.ts
```

Exit 0 with two warnings, preserve-caught-error in agent-spawn-environment.service.ts and max-lines in assemble-gate.ts. The module-boundary rule skipped because no cached project graph was available.

```sh
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
```

Passed with exit 0.

```sh
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
```

Passed with exit 0.

```sh
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
```

Passed with exit 0.

