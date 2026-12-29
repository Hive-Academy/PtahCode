# CodeRabbit findings at d96abac84c

| Finding | Assessment | Change or evidence | Focused test |
| --- | --- | --- | --- |
| 4979832085 | Valid | The workspace agent-lanes skill now tells agents to add a reason when a copied fallback card changes the route's lane. The review also named shipped and orchestration copies outside the authorized write set. | `vendor-roster-drift.spec.ts`, `spawn-route-resolver.spec.ts` |
| 4979832113 | Valid | The choice scorer checks the configured model and effort against the same floor and exact-pair sample rule used for alternatives before installing the baseline. | `score-choice.spec.ts` |
| 4979832145 | Valid | A session-bound tool gate records its own recovery snapshot. The live host revision, phases and earlier authors remain available to subsequent spawns. | `route-decide.reminder-roster.spec.ts` |
| 4979832156 | Valid | Reminder ranking reapplies compatible attested pins from the same session and scope revision. Unpinned phases still rank normally. An earlier route keeps its own pin and proof after a refresh. | `route-decide.reminder-roster.spec.ts` |
| 4979832162 | Valid | A null preflight cache result takes the context-free path. A usable hit still enables context-aware ranking. | `route-decide.rank-for-spawn.spec.ts` |
| 4979832167 | Valid | Gate preparation captures the scope revision before reading plan or carrier files. A positive revision superseded during preparation cannot publish. Revision 0 still supports adoption. | `host-routing.coordinator.spec.ts` |
| 4979832176 | Valid | A new or materially changed scope invalidates the live phase context for the tab and its session aliases even if the new scope has no phases. A continuation preserves it. | `host-routing.coordinator.spec.ts` |
| 4979832189 | Valid | Reminder ranking stages the route and phase context for publication after the coordinator accepts the revision, generation, plan, configuration and session. Discarded and displaced results require no registry cleanup. | `host-routing.coordinator.spec.ts`, `route-decide.reminder-roster.spec.ts` |
| 4979832200 | Valid | Expired-route recovery requires the requested route's session-owned snapshot. A typo with a matching phase is refused. The live host route remains identifiable after eviction from the bounded history. | `spawn-route-resolver.spec.ts`, `route-record.registry.spec.ts` |
| 4979832210 | Valid | Omitting the model preserves the stored pin model for the same lane selector, including when the caller names that lane. A different lane receives no stored model. | `spawn-route-resolver.spec.ts` |
| 4979832224 | Valid, Major | Explicitly ineligible pins are refused on expired constrained phases, even with a pin reason. The named-lane exemption still applies when ranking yields no result. | `spawn-route-resolver.spec.ts` |
| 4979832245 | Valid | An eligible pin can reuse the expired route's own attestation for the same selector. An unattested pin or a different selector needs a fresh reason under enforcement. | `spawn-route-resolver.spec.ts` |
| 4979832255 | Valid | Agent help documents `pinReason`, `route` and `routingContext`. The spawn example uses auto-routing. | `system-namespace.builders.spec.ts` |
| 4979832268 | Valid | The Code Mode bridge carries the spawn refusal code in its JSON envelope and sets it on the sandbox error alongside the message. | `code-execution.engine.spec.ts` |

## Focused verification

All final focused Jest runs passed, with 864 tests across 16 suites. Node emitted an ES module loading warning for the RPC handlers and VS Code LM tools Jest configurations.

### Lane-routing Jest

```bash
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route-decide.reminder-roster.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts
```

First run failed with TS2345 in route history eviction. The second run passed 240 tests in 5 suites. The final run after the selector-attestation check also passed 240 tests in 5 suites.

### RPC handlers Jest

```bash
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.metrics.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts
```

First run failed 3 coordinator tests. Two fixtures expected the wrong adoption revision and the race fixture had no settled starting revision. The rerun passed 81 tests in 3 suites.

### VS Code LM tools Jest

```bash
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-execution.engine.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.spec.ts
```

First run failed to parse an apostrophe in a new test title. The rerun passed 543 tests in 8 suites.

### Lane-routing TypeScript

```bash
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
```

Pass. Exit 0.

### RPC handlers TypeScript

```bash
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
```

Pass. Exit 0.

### VS Code LM tools TypeScript

```bash
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
```

Pass. Exit 0.

### ESLint

```bash
npx eslint libs/backend/lane-routing/src/index.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route-decide.reminder-roster.spec.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route-spawn.types.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.metrics.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-execution.engine.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-execution.engine.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.ts libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts
```

Pass with 4 warnings and 0 errors. Two warnings are for file length and two are for missing error causes in the system namespace builder.

### Degradation audit

```bash
npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
```

Pass. Zero unsuppressed sites.

### Skill content manifest

```bash
node scripts/generate-content-manifest.js && node scripts/generate-content-manifest.js --check
```

Both commands passed. The generator reported 222 tracked files and a missing `libs/backend/agent-generation/templates/agents` directory.
