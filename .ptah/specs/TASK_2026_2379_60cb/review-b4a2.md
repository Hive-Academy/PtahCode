# Review B4a part 2 (TASK_2026_2379_60cb)

Verdict: APPROVE (0 blocking, 0 serious, 3 moderate/minor).

Checks run: `tsc --noEmit` on apps/ptah-electron/tsconfig.app.json and libs/backend/rpc-handlers/tsconfig.lib.json both exit 0. Focused jest: lane-spawn-policy, lane-completion-outcome, agent-process-manager.spawn-effort (61 pass) and sqlite-lane-outcome.store.spec (30 pass).

## Judged areas

1. Model/effort precedence: OK. `resolveLaneModel` is request, then concrete route model (`concreteRoutedModel` drops `LANE_DEFAULT_MODEL` and `auto`), then setting, then cli-default (lane-spawn-policy.ts:~290). The `route` source is emitted only when the route model is used. In `resolveModel` (agent-spawn-environment.service.ts:~240) the route is passed as null under `off`, and the setting is read only after the request and route miss. Effort: `offer(1, routedEffort)` follows the spawn effort and is gated by native/mapper capability. `fromRoute` selects the `'route'` source explicitly (agent-process-manager.service.ts:1487), so there is no index shift. `'route'` sits at index 6, which `step-1` never reaches. The Copilot branch requires a native-list match. The `off` policy suppresses both values in `resolveModel` and at the `routedEffort` call site. Preview and execution share `resolveModel`.
2. Outcome identity: OK. `routeId`/`phaseId` are written only when `source==='pin' && pinOverride && policy!=='off'` (lane-completion-outcome.ts:64). `routingSource: 'pin'` is preserved, and `applyOutcomeEffect` pins it when `routeId` is set so a later report cannot overwrite it. The schema fields are `nullable().default(null)`, so absence parses.
3. Migration 0083: OK. Two nullable TEXT `ALTER ADD COLUMN` statements, the same pattern as 0079. It is registered at version 83, last in the list. The runner's above-max refusal is at migration-runner.ts:93. The R2-3 test (sqlite-lane-outcome.store.spec.ts:188) closes a real file DB, reopens it after setting `off`, then reads, updates and reports on an override row. R2-3 is satisfied and tested.
4. Settings: OK. The key is in the file-settings keys, the defaults (`advise`), the manager set and the export list. Equality with `DEFAULT_SPAWN_ROUTING_POLICY` is asserted in the agent-sdk spec.
5. Enum consumers: OK. Codex rejection advice, the ACP source union and the grok label (both the switch and the label table) handle `route`. Grep found no other exhaustive switch on `LaneModelSource`, `OutcomeModelSource` or `OutcomeEffortSource`. lane-model-log.ts does not branch on source.
6. tsc: clean, no broken consumers.

## Findings

| # | Severity | File:line | Finding / fix |
|---|---|---|---|
| 1 | Moderate | agent-spawn-environment.service.ts:~245; agent-process-manager.service.ts:~1472 | The runtime applies `routeFacts.model` and `routedEffort` without checking that `routeFacts.laneId` matches the CLI or `ptahCliId` being spawned. If B4b passes facts from a route lane that differs from the pinned lane without re-ranking, another CLI's model is sent to this one. Today the resolver re-ranks in that case (spawn-route-resolver.ts:78). Add a guard (`facts.laneId === (ptahCliId ?? cli)`) or a B4b test that locks this. |
| 2 | Moderate | lane-completion-outcome.ts:64; lane-spawn-policy.ts (`TrustedSpawnRouteFacts`) | `pinOverride` and `spawnRoutingPolicy` are plain optional fields on `routeFacts`, so trust is type-level only. B4b must ensure `SpawnAgentRequest.routeFacts` is never caller-settable from MCP input (the resolver is the only setter), and must test that. |
| 3 | Minor | lane-completion-outcome.ts:~97 | `routedModel`/`routedEffort` are recorded even when the policy is `off`, while spawn ignored them. This is defensible as the routing recommendation, but if "off ignores routed values entirely" is meant to cover the audit data, null them under `off`. |

No silent-failure paths found in this scope. An unreadable or invalid policy value falls back to `advise` (lane-routing `SpawnRoutingPolicySetting`), and `PtahFileSettingsManager.set` does not enum-validate the value. That is harmless because the read side validates.

## Orchestrator resolution

APPROVE accepted. Moderate 1 (laneId guard on routeFacts) and moderate 2 (callers can never set
trusted routeFacts/pinOverride) are carried as required items into the B4b brief with tests.
Minor 3 (routed values recorded under `off`): recorded, revisit in B4b with the off-mode path.
