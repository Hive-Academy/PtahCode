# Batch B4 report - Host adapters and display (items 2, 3, 10 display; D9 b/c)

All paths under `libs/backend/`. VLT = `vscode-lm-tools/src/lib/code-execution`.

## Files changed
- VLT/agent-limit-evidence.types.ts: `LaneLocalOutcome` Pick += `durationMs`.
- VLT/namespace-builders/agent-limit-evidence.ts: `compactOutcome` copies `durationMs`.
- VLT/namespace-builders/route-namespace.builder.ts: window `kind`/`durationMins`, lane `billing` (`laneBillingMode`; omitted when `unknown`), `recentSpendUsd` (7d API-key spend), health lookback `max(windowMs, DEFAULT_LANE_HEALTH_POLICY.lookbackMs)`, and `limitEvidence` now asks for local evidence (O1, below).
- VLT/mcp-core/agent-limit.state.ts (NOT in the named write set; `LaneBlock` and `blockedColumn` live here, the formatter only re-exports): `LaneBlock.kind` += `'health'`, new `laneHealthBlock`, `blockedColumn` renders `UNHEALTHY (3 crashes, retry 12:14 UTC)`.
- VLT/mcp-core/agent-limit.formatter.ts: re-exports `laneHealthBlock`; `formatLimitStatusLines` appends ` · UNHEALTHY (...)` to every line; `formatSpawnLimitBlock` adds a WARNING for a forced unhealthy spawn.
- VLT/mcp-core/agent-spawn-limit-gate.ts: `spawnGateVerdict` = `laneBlock ?? laneHealthBlock`; refusal text "is unhealthy (3 fast failures). Retry ...", same `force` override as limit blocks.
- VLT/mcp-core/tools/lane-usage.report.ts: `why` carries the UNHEALTHY text.
- rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts: 60 s roster TTL (`ROSTER_TTL_MS`, `routedAt`).
- Specs: `route-namespace.builder.spec.ts`, `agent-namespace.limits.spec.ts`, `agent-limit.formatter.spec.ts`, `agent-spawn-limit-gate.spec.ts`, `host-routing.multi-turn.spec.ts`.

## Design
- Health is derived with `deriveLaneHealth` from `localEvidence.recentOutcomes` (the shared function; no second implementation). It is a separate block (`laneHealthBlock`), NOT part of `laneBlock`, so `effectiveLaneState` and the router limit state stay unchanged (an unhealthy lane is not "at limit").
- Gate: unhealthy named lane -> `blocked` with `block.kind === 'health'`; `force: true` is the existing override and still works.
- TTL: a settled turn on the same revision re-ranks the reminder roster when the delivered roster is >= 60 s old (resets `routedRevision`/`attemptedRevision`). Not settled turns never re-rank. `rankReminderRoster` itself caches nothing; the staleness was "rank once per scope revision".
- Roster hard constraint: already applied in lane-routing (`rankReminderRoster` lists lanes only from `plan.ranked`, with an explicit at-limit filter; B2 adds the `unhealthy` rule). No coordinator change was needed beyond the TTL.

## O1 root cause (spawn advise offered an at-limit codex)
Not reproducible from lane-level states: `rankForSpawn` excludes `limitState === 'at-limit'` (B2 spec). The real difference between `ptah_agent_list` and the router is the evidence: the list reads limits with `includeLocalEvidence: true`, so a lane blocked by a recent usage-limit failure (error-derived, "AT LIMIT ... [error-derived]", e.g. weekly with a parsed reset) is AT LIMIT there. The route adapter `limitEvidence` called `agent.limits` WITHOUT local evidence, so the engine state (unknown / near-limit) fed the router, and `applyRecentLimits` then only demotes such a lane to `near-limit` (penalty, not exclusion). Fix: `limitEvidence` now passes `includeLocalEvidence: true`, so `effectiveLaneState` yields `at-limit` exactly as the list does. Regression specs in `route-namespace.builder.spec.ts` ("reads the same at-limit state as the list for an error-derived block (O1)" plus updated call-option asserts). This is a behaviour change: error-derived blocks now EXCLUDE the lane in decide/rank (previously penalty). Reversible by removing the one option. The cost is one outcome read per lane inside the gather deadline (the 2 s per-lane reader timeout still applies). I could not prove this was the exact cause of the observed codex case without runtime data; the other candidate is a limit read that hit the gather deadline (state `unknown`), which is in lane-routing and untouched.

## Open items / questions
1. Gate is inert in production until the two spawn dispatchers pass local evidence: `mcp-core/protocol-dispatcher.ts` (~1519, `lookupAgentLimits(..., { target, model })`) and `mcp-stdio/agent-tool.dispatcher.ts` (~547, `lookupAgentLimits(undefined, { target, model })`) need `includeLocalEvidence: true` (options exist in both). Out of my write set; the gate logic, text and force override are done and tested. Their comment "the gate never sees local evidence" would then need updating.
2. The gate ignores the `laneHealthBreaker` setting (no setting access in vscode-lm-tools; list display too). Router honours it. Wire an optional flag if needed.
3. List display of health needs local evidence on the list lookup; `ptah_agent_list` already uses it (protocol-dispatcher ~2051, stdio ~1091), `lane-usage` when `includeLocalEvidence` is set.
4. Health reads at most 20 newest outcomes (`recentOutcomes` cap), enough for a 3-failure streak.

## Checks
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath host-routing.multi-turn.spec.ts host-routing.coordinator.spec.ts`: exit 0, 72 passed.
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts ... agent-limit.formatter.spec.ts agent-spawn-limit-gate.spec.ts agent-namespace.limits.spec.ts route-namespace.builder.spec.ts`: 160 tests (one run) then gate spec re-run 30/30 passed; exit 0 after fix.
- `.../tools/lane-usage.tool.spec.ts`: exit 0, 45 passed.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json`: exit 0. Other tsc/eslint results: see addendum below.

## Coordinator addendum
- Open item 1 closed by the coordinator: both spawn gate lookups (`mcp-core/protocol-dispatcher.ts`,
  `mcp-stdio/agent-tool.dispatcher.ts`) now pass `includeLocalEvidence: true`, so the gate sees
  error-derived blocks and lane health like `ptah_agent_list` (fixes O3: grok spawn accepted while
  AT LIMIT). `force` still overrides. `agent-spawn-limits.transport.spec.ts` assertions updated.
- Open item 2 (gate ignores `laneHealthBreaker`): accepted as is; recorded as follow-up in the PR.
- Remaining lint/tsc for vscode-lm-tools and rpc-handlers: run by the coordinator in the union check.
