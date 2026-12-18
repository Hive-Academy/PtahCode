# TASK_2026_2534_06e7 — Resume and effort-floor review

The runtime now resolves the actual candidate before comparing it with the route exclusion. This supersedes the first report's statement that a changed setting requires a new route. With routing active, only an exact match triggers `MODEL_BELOW_EFFORT_FLOOR`.

## Findings

### 1. MCP resume — fixed

The manager already stored the launched model and route facts together at `agent-process-manager.service.ts:1515-1528`. Its resume lookup omitted the model. It now returns it at `agent-process-manager.service.ts:1251-1260`, reflected in `code-execution/types.ts:330-335`. For a verified route with an active exclusion, `spawn-route-resolver.ts:316-328` replays that model when the caller supplies no model. A new explicit model retains precedence. The exclusion remains attached, so an excluded ID still needs a reasoned pin.

No dispatcher changes were necessary. HTTP uses the resolved arguments at `protocol-dispatcher.ts:1499-1524,1544-1548`, and stdio does so at `agent-tool.dispatcher.ts:511-526`. The limit gate passes the model and trusted facts together at `agent-namespace.builder.ts:1095-1099`. Tests cover the recorded model at `agent-process-manager.guard.spec.ts:275-290`, both transports and a fresh override at `spawn-route-resolver.spec.ts:225-243`, and runtime acceptance at `agent-spawn-environment.service.spec.ts:361-367`.

### 2. Internal message resume — fixed

`system-cli-lane-resumer.ts:37-45` previously passed only the saved model and effort. It now forwards route facts when they contain an exclusion, including when the model is missing. Other routes retain the previous resume behavior. `agent-process-manager.service.ts:1491-1496` supplies those facts to `agent-spawn-environment.service.ts:242-263`, which checks the effective request, route or current setting. A different setting or cleared setting can proceed. Tests cover the model-less handoff at `system-cli-lane-resumer.spec.ts:21-33` and the matching, changed and cleared settings at `agent-spawn-environment.service.spec.ts:340-374`.

### 3. Refusal text — fixed

`assemble-gate.ts:134` records execution effort. The threshold in `ranking/score.ts:291-294` depends on the floor and model. The message at `agent-spawn-environment.service.ts:259-260` names the excluded model and phase without reporting a numeric or named threshold. This avoids adding another field. The test at `agent-spawn-environment.service.spec.ts:350-359` uses execution effort `xhigh`.

### 4. Lane-only pin — precedence retained and tested

`route-decide.service.ts:579-587,598-603` uses fixed effort on a pinned lane. That disables the floor check at `ranking/score.ts:291-294`. The new assertion at `route-decide.rank-for-spawn.spec.ts:185-188` confirms a lane-only pin selects the configured low model without carrying an exclusion. The explicit model pin assertion remains.

### 5. Missing coverage — added

- `agent-spawn-environment.service.spec.ts:340-374` covers policy off, advise, enforce, an unrelated explicit model and effective settings.
- `ranking/score-choice.spec.ts:108-142` checks exclusion presence and absence across prior-only, configured, evidence-supported and concrete alternative cases.
- `route-record.registry.spec.ts:23-28` checks the store and spawnFacts round trip.
- Findings 1 and 2 above list the resume coverage. These are focused unit tests with mocked lane or transport dependencies. No live CLI was started.

## Checks

All checks ran sequentially from the specified worktree. The final seven suites passed 273 tests in total. Repeated commands are listed once.

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts
```

Passed 129 tests across three suites.

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts
```

Passed 54 tests before adding the resume cases. The same command then passed 56 tests with both new transport cases. Node warned while loading the Jest config as an ES module on both runs.

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.guard.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.spec.ts
```

Passed 88 tests across three suites. Node warned while loading the Jest config as an ES module.

```sh
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
```

Passed, exit 0.

```sh
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
```

Passed, exit 0.

```sh
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
```

Passed, exit 0.

```sh
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.guard.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.ts libs/backend/lane-routing/src/lib/contracts/route-decide-result.schema.ts libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/types.ts libs/shared/src/lib/types/agent-process.types.ts
```

Ran three times. The first result was lost to a tool output capture error. Both repeats returned exit 0 with zero errors and six warnings. Existing warnings concern file length in agent-process-manager.service.ts, assemble-gate.ts and types.ts, an explicit `any` at agent-process-manager.service.ts:867, an empty function at :4015, and preserve-caught-error at agent-spawn-environment.service.ts:582. This round added no `any` types.
