# CodeRabbit findings on PR #1926 at `5fc2e3488c`

| # | File | Verdict | Change or verification |
| --- | --- | --- | --- |
| 1 | `route-decide.service.ts` | disputed | Already addressed. Tool gate commits carry a session-owned, route-specific snapshot. Only host publication supplies a publish revision and replaces the live phase context. The reminder-roster tests cover the separate snapshots. |
| 2 | `host-routing.coordinator.ts` | disputed | Already addressed. Scope replacement clears live phase context for the tab and its aliases, including when the new task has no phases. The existing coordinator test also checks that continuation retains the context. |
| 3 | `spawn-route-resolver.ts` | disputed | Already addressed. Recovery requires a session-owned snapshot with an exact route ID match. The live route remains recoverable after its history entry is evicted. Existing resolver and registry tests cover both cases. |
| 4 | `spawn-route-resolver.ts` | disputed | Already addressed for a held result whose reason is `ineligible`. The constrained expired-route guard refuses it even with a pin reason and preserves the named-lane exemption for unavailable ranking. Finding 15 extends this guard to simultaneous quota and eligibility failures. |
| 5 | `agent-namespace.builder.ts` | disputed | Already addressed in `system-namespace.builders.ts`. Agent help documents `pinReason`, `route` and `routingContext`, and the example omits lane selectors. |
| 6 | `agent-namespace.builder.ts` | disputed | Already addressed in `code-execution.engine.ts`. The bridge serializes the spawn refusal code as a string and the sandbox restores it on its own Error. The existing bridge test covers it. |
| 7 | `.claude/skills/orchestration/SKILL.md` | fixed | Label-only reminders now direct the orchestrator to select the task pack and establish real phases before Gate 0.1. The requested copy under `plugins/ptah-core` is outside the authorized write set. |
| 8 | `ranking/score.ts` | disputed | The scorer already rejects below-floor concrete choices under the exact-pair evidence rule. The remaining execution gap is real. When the score falls back to `lane-default`, `AgentSpawnEnvironment.resolveModel` and `resolveLaneModel` can still select the configured model in `libs/backend/cli-agent-runtime`, outside the write set. Correcting that precedence requires an execution contract that distinguishes a deliberate bypass of the configured model from ordinary lane-default routing. |
| 9 | `route-decide.service.ts` | fixed | Stored review context now requires authors only for eligible earlier targets. Added coverage for later phases, explicit references to later phases and unresolved eligible predecessors. |
| 10 | `route/route-record.registry.ts` | fixed | Applied the existing active-route cap per session, preserving the live host route and the separate bounded recovery history. The registry regression checks eviction, recent lookups and foreign session isolation. |
| 11 | `host-routing.coordinator.ts` | fixed | Scoped plan hash reservations to the captured revision and retained published-plan deduplication in the effective revision, including revision adoption. The coordinator test retries identical plan text after the old result is discarded. |
| 12 | `host-routing.coordinator.ts` | fixed | Scope replacement drops the queued gate ticket and revokes its active facts and recovery snapshot. A continuation preserves the gate. Coordinator and registry regressions cover both behaviors. |
| 13 | `mcp-core/code-execution.engine.ts` | fixed | The gate builder throws a typed pin-policy refusal and the bridge carries its code as primitive data. An end-to-end sandbox test also checks that schema errors remain message-only. |
| 14 | `mcp-core/spawn-route-resolver.ts` | fixed | Host gate publication and reminder ranking use the stable tab ID for ownership, matching MCP and tool-gate callers. Prompt delivery still uses the current SDK session ID. The coordinator test checks both keys during SDK rekeying. |
| 15 | `mcp-core/spawn-route-resolver.ts` | fixed | At-limit results carry independent hard-constraint eligibility. Constrained expired pins require a positive result and eligible pins keep the quota warning. Ranking and resolver tests cover eligible and ineligible results. |
| 16 | `namespace-builders/system-namespace.builders.ts` | fixed | Agent help lists the accepted `taskKind` values and supplies `'review'` in the release-notes example. Updated the help regression. |

## Modified files

- `.claude/skills/orchestration/SKILL.md`
- `.ptah/specs/TASK_2026_2522_1e32/coderabbit-fix-report-2.md`
- `content-manifest.json`
- `libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.service.ts`
- `libs/backend/lane-routing/src/lib/route-spawn.types.ts`
- `libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts`
- `libs/backend/lane-routing/src/lib/route/route-record.registry.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-execution.engine.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-execution.engine.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/gate-pin-policy-refusal.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.ts`

## Focused verification

The source branch was at `5fc2e3488c`. The batched preflight and `needPreflight` flow, normalized confidence and Gemini noul behavior were preserved.

### Lane-routing Jest

```bash
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.reminder-roster.spec.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts
```

Pass. 257 tests in 5 suites.

### RPC handlers Jest

```bash
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.metrics.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts
```

First run failed 7 assertions that expected the old SDK ownership key. The rerun passed 83 tests in 3 suites after the fixtures checked tab ownership and SDK delivery.

### VS Code LM tools Jest

```bash
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-execution.engine.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.spec.ts
```

First run failed the stored-pin attestation test on an unconstrained phase. Restricting the independent quota eligibility requirement to constrained expired phases preserved that behavior. The rerun passed 467 tests in 7 suites.

### Content manifest

```bash
node scripts/generate-content-manifest.js
node scripts/generate-content-manifest.js --check
```

Both commands exited 0. The check verified 222 files and the existing content hash. Both commands warned that the agent templates directory is absent. The generator hashes the plugin and template trees and refreshed the generation timestamp.

The RPC handlers and VS Code LM tools Jest commands emitted a Node warning about loading their Jest configuration as an ES module.

### TypeScript

Ptah `ptah_get_diagnostics` on the 15 changed TypeScript files exceeded its 1,024 MB checker limit. The three direct project checks below exited 0.

```bash
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
```

### ESLint

```bash
npx eslint libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route-spawn.types.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-execution.engine.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-execution.engine.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/gate-pin-policy-refusal.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.ts
```

The first run flagged the test's literal session ID in a method named `publish` under the event-type rule. The rerun exited 0 after the test used a session ID variable. It reported four warnings: two `max-lines` warnings in the routing service and coordinator, and two `preserve-caught-error` warnings in the system namespace error handler.

### Degradation audit

```bash
npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
```

Pass. The audit scanned 5,273 files and found zero unsuppressed sites.
