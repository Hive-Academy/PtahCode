# Batch 3 (+ Batch 4) report — TASK_2026_2405_c2fb

All code paths are under `libs/backend/vscode-lm-tools/src/lib/code-execution/` unless absolute.

## Files

Batch 3:

- CREATED `mcp-core/tools/lane-usage.tool.ts`: `LANE_USAGE_TOOL_NAME`, `LaneUsageArgsSchema` (zod `.strict()`, U1), `buildLaneUsageTool()` (deferred, `readOnlyHint: true`, `openWorldHint: true`, description < 400 chars).
- CREATED `mcp-core/tools/lane-usage.handler.ts`: `runLaneUsage(args, agent, clock)` (report object, shared by MCP and `ptah.agent.usage`) and `handleLaneUsageToolCall` (`{isError, text}`; tool error only for invalid args, missing agent namespace or missing `agent.limits`).
- CREATED `mcp-core/tools/lane-usage.report.ts`: pure renderer `buildLaneUsageReport` / `renderLaneUsageReport`. It covers U2, U3, `suggestedAction`, `read.cache` (U8) and the U10 budget fit (`fitsLaneUsageBudget`, using `countTokensPiecewise`).
- CREATED `mcp-core/tools/lane-usage.tool.spec.ts`: 19 tests.
- CREATED `mcp-core/agent-limit.state.ts` (341 lines): the formatter split. It holds the lane key, `laneBlock`, `effectiveLaneState`, `unknownCause`, `blockedColumn`, `rowName` and the shared private helpers.
- MODIFIED `mcp-core/agent-limit.formatter.ts`: 840 → 549 lines (max-lines counted 715 → well under 700). It re-exports every public name it had before (`AgentLimit`, `AgentLimitTarget`, `LaneBlock`, `targetRowKey`, `findAgentLimit`, `spawnRequestTarget`, `laneBlock`, `effectiveLaneState`, `unknownCause`, `blockedColumn`, `rowName`), so no caller changed. The text is unchanged: the existing formatter specs pass as they are.
- MODIFIED `mcp-core/protocol-dispatcher.ts`:
  - `case LANE_USAGE_TOOL_NAME` → `laneUsageResponse` delegate. It logs `[MCP] ptah_lane_usage called {lanes, refresh}` through a `safeParse`, with no arg casts.
  - `lookupAgentLimits` takes an options object `{allowCliFallback, includeLocalEvidence}`.
  - `ptah_agent_list` passes both as true.
  - Spawn paths pass nothing (unchanged).
- MODIFIED `mcp-stdio/agent-tool.dispatcher.ts`: `agent_list` passes `{ includeLocalEvidence: true }` only (T6). Spawn paths are unchanged.
- MODIFIED `mcp-core/effective-tool-list.ts`: `buildLaneUsageTool()` right after `buildAgentListTool()` in the `agent` group.
- MODIFIED `mcp-core/mcp-caller-policy.ts`: `ptah_lane_usage` added to `AGENT_CONTROL_TOOLS` (privileged, T4).
- MODIFIED `mcp-core/tool-result-budget.ts`: `LANE_USAGE_RESULT_BUDGET` = 24 000 chars / 9 600 tokens, plus the override and the `preformatted` hint.
- MODIFIED `types.ts`: `AgentNamespace.usage?: (args?) => Promise<LaneUsageReport>`.
- MODIFIED `namespace-builders/agent-namespace.builder.ts`:
  - The returned object is now a `const namespace`.
  - `usage: (args) => runLaneUsage(args, namespace)`.
- MODIFIED `namespace-builders/system-namespace.builders.ts`: `usage(...)` help line under DISCOVERY.
- MODIFIED `namespace-builders/agent-limit-evidence.ts`: `engineOf` exported (the report reuses the engine basis); unused `Engine` alias removed.
- Pinned specs and snapshots:
  - `mcp-core/__snapshots__/effective-tool-list.spec.ts.snap`: +1 line × 3 snapshots, `ptah_lane_usage 05e6bffcbf80d27d`.
  - `mcp-core/mcp-contract.sweep.spec.ts`:
    - control exception with a reason;
    - budget `{24 000, 9 600}`;
    - preformatted set;
    - description budget 400;
    - tool counts 80→81, 77→78, apps 83/80→84/81.
  - `mcp-core/protocol-dispatcher.spec.ts`:
    - coding counts 80/77 → 81/78;
    - `ptah_lane_usage` sits right after `ptah_agent_list`;
    - the session tools follow it;
    - the `agent` toggle drops it.
  - `mcp-core/tool-result-budget.spec.ts`: override list, budget value, hint.
  - `mcp-core/agent-spawn-limits.transport.spec.ts`:
    - HTTP list passes `{allowCliFallback:true, includeLocalEvidence:true}`;
    - new stdio test passes `{includeLocalEvidence:true}` only.

Batch 4:

- MODIFIED `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md`: one paragraph in "CLI agents". It covers:
  - what the tool returns;
  - when to use it;
  - the error-derived verdict;
  - the arguments and their defaults;
  - the refresh/probe caveat;
  - that it is privileged;
  - the `ptah.agent.usage` twin.
- `git diff --stat main -- libs/backend/agent-sdk` is empty.

No D5 file was touched. The `libs/shared` diff vs main is batch 1's `lane-limit-evidence.ts` (+spec, index) only. `apps/ptah-electron/src/di/expected-resolvable.ts` is untouched.

## Acceptance → spec names (`mcp-core/tools/lane-usage.tool.spec.ts`, `describe('ptah_lane_usage (TASK_2026_2405)')`)

- U1:
  - `U1 arguments › rejects {"recentWindowHours":0} / {"extra":true} / {"lanes":[]} naming the issue`;
  - `matches cli id, ptahCliId and agent name case-insensitively; lists unmatched`;
  - `reports every lane when lanes is omitted and defaults the options`;
  - `is a tool error only when the agent namespace or lookup is missing`.
- U2: `U2: emits no undefined or null keys outside window fields` (key set plus no empty keys). `codex near limit ...` pins the `windows[]` and `source` shapes, and checks that the owner key never appears.
- U3, U6, U7 (tool level): `uses the exact list wording: statusLines, blocked why, alternatives (U3, U6, U7)`. It checks that:
  - `statusLines` equals `formatLimitStatusLines`;
  - `why` starts with `blockedColumn(laneBlock(...))`;
  - the list cell text is the same;
  - the alternatives equal the `formatAlternatives` grouping.
- U5:
  - `is at-limit on recent-failure and uses the confirmed-room alternative` (`use-alternative:codex`, the spend from outcomes);
  - `waits for the estimated retry when no lane has room` (`wait-until:<now+5min>`, `(estimated)` in `why`);
  - `a success since clears it: unknown, why says so`.
- U7 on both surfaces: `agent-spawn-limits.transport.spec.ts` has two tests:
  - `opts in only the list path to the CLI fallback and local evidence (TASK_2026_2405, U7)` (HTTP);
  - `stdio agent_list asks for local evidence but not the CLI fallback (T6, U7)`.
  
  Batch 2's formatter specs pin the list text.
- U8 (cache field):
  - `codex near limit: spawn-with-care, source age and cached read (U8)`;
  - `refresh: a reading at or after the request start is refreshed (U8)` (also asserts `refresh:true` is passed to `agent.limits`).
- U10: `U10: 60 lanes stay under the budget with truncated:true`.
- U11:
  - `lookup timeout and failure: unknown, retry-lookup, read.lookup set (U11)`;
  - `a missing outcome reader marks evidence unavailable and keeps the engine verdict (U11)`.
- U12:
  - `U12: tool definition is read-only, open-world and strict`;
  - the agent-group position and the toggle in `protocol-dispatcher.spec.ts` › session tools;
  - privileged: `AGENT_CONTROL_TOOLS`. `mcp-caller-policy.spec.ts` passes; it has no explicit per-tool list;
  - the snapshot plus the contract sweep.
- Other fixtures: `cursor with no owner but a usage-limit outcome is at-limit` and `cursor with no owner and no evidence is unknown and risky`.

## Verification

1. `npm run verify -- -t lint,typecheck -p vscode-lm-tools,ptah-electron` → exit 1, `4 tasks: 3 succeeded, 1 failed`.
   - The failure is `ptah-electron:typecheck`: `FATAL ERROR: ... JavaScript heap out of memory` at the 2 GB heap. It is an environment failure, not a type error.
   - Re-run under the lock with `NODE_OPTIONS=--max-old-space-size=4096`: `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` → exit 0.
   - vscode-lm-tools lint and typecheck succeeded.
   - After the run I removed the unused `Engine` alias and one spec `!`. A follow-up `npx eslint` on those files plus the formatter → exit 0.
2. `npm run verify -- -t lint -p ptah-docs` → exit 0.
3. `npm run verify -- --related -p vscode-lm-tools,ptah-electron` → exit 1, `12 tasks: 11 succeeded, 1 failed` (vscode-lm-tools:test): `Test Suites: 2 failed, 65 passed, 67 total`, `Tests: 1 failed, 28 skipped, 2890 passed, 2919 total`. Both failures are the known environment ones:
   - `code-namespace.nav.spec.ts`: symlink EPERM;
   - `mcp-response-formatter.spec.ts`: Jest worker out of memory.
   
   Re-run with a 4 GB heap (`--runInBand --runTestsByPath mcp-response-formatter.spec.ts lane-usage.tool.spec.ts`): `Test Suites: 2 passed`, `Tests: 194 passed, 194 total`.
4. Pinned-spec runs (direct jest, `--runInBand`, under the verify lock):
   - 19 suites: effective-tool-list, sweep, the budget specs, tool-result-budget, caller-policy, protocol-dispatcher(+surface), mandate-manifest, index.barrel, vendor-roster-drift, formatter, transport, the limits and builder specs, limit-gate, system-namespace, plan-lane-allowlist-drift and bounded-limit-lookup. First run: 4 suites failed on the expected pins.
   - After the pin updates, the 4 suites (tool-result-budget, sweep, protocol-dispatcher, effective-tool-list): `Tests: 1 skipped, 591 passed, 592 total`.
   - `lane-usage.tool.spec.ts` alone: `19 passed`.

## Deviations

- **Formatter split by responsibility**: the state and blocking logic is in `agent-limit.state.ts`, the text rendering stays in `agent-limit.formatter.ts`, and the formatter re-exports the state names. Reversible.
- **`why` for an unknown lane with expired evidence** appends `; usage-limit failure cleared by a success since` or `; usage-limit failure cleared, its reset passed`. U4 asks for this. Otherwise `why === unknownCause(limit)` exactly (U6).
- **U10 needs a fourth degradation step.** The plan's three steps (spend, owner evidence, windows of calm lanes) still left the 60-lane fixture at 30 750 chars. Lanes that are neither at nor near their limit are then reduced to `{lane, name, verdict, basis, why, statusLines: [], read, localEvidence?, suggestedAction}`. At-limit and near-limit lanes keep their full detail. `truncated: true` is set. Reversible.
- **`wait-until:unknown`** when a lane is at its limit with no reset known and no alternative. The plan does not define this case.
- **`use-alternative`** skips the lane itself and its own pools only by name. It may point to another pool of the same pooled lane (e.g. `antigravity · Gemini`); U5 allows "lane or pool".
- **`refreshed`** in the top-level JSON echoes `refresh`. The per-lane `read.cache` carries the measured freshness.
- **Zod issue text is inlined** in the handler, not imported from `route-tool-handlers.ts`. Importing it loads `@ptah-extension/lane-routing` (tsyringe container) into the agent namespace, and the spec failed with "tsyringe requires a reflect polyfill". The wording is identical.
- **Spend from outcomes** sums `localEvidence.recentOutcomes`, which Batch 2 caps at 20 rows. Busy lanes under-count; `source: 'lane-outcomes'` marks it.
- **No pooled (antigravity) fixture in the tool spec.** Batch 2's limits spec covers the pool verdicts and the F3 roll-up. The renderer maps `pools[]` from `poolAlternatives` and `localEvidence.pools`; it has no dedicated tool-level test.

## Out-of-scope observations

- `ptah-electron:typecheck` runs out of memory at the default 2 GB heap on this machine, like `mcp-response-formatter.spec.ts`. CI may need the larger heap too, or already has it.
- `namespace-builders/agent-limit-evidence.ts` imports `laneBlock` from the formatter path. It could import it from `agent-limit.state.ts` instead and skip the text renderer. Left as is.

## Batch 4 docs summary

`ptah-tools.md` › "CLI agents" gains a paragraph on `ptah_lane_usage`. It says:

- when to call it (unknown, or no usage source, in `ptah_agent_list`);
- what each lane returns: the verdict and its basis, windows with source and age, owner evidence, recent usage-limit failures, the last stop and spend, and the suggested-action values;
- the error-derived at-limit rule;
- the arguments and their defaults;
- that `refresh: true` may run a provider CLI probe behind the readers' pacing and billing guards;
- that it is privileged only;
- the `ptah.agent.usage(args)` twin.

`libs/backend/agent-sdk` is unchanged (T10).
