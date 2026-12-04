# TASK_2026_2379_60cb · B4a part 1

## Files changed

| Project | Files |
| --- | --- |
| Lane routing | `src/index.ts`, `src/lib/scope/spawn-routing-policy-setting.ts`, `src/lib/scope/spawn-routing-policy-setting.spec.ts` |
| Lane routing | `src/lib/route-spawn.types.ts`, `src/lib/route-decide.service.ts`, `src/lib/route-decide.rank-for-spawn.spec.ts` |
| Lane routing | `src/lib/route/route-record.registry.ts`, `src/lib/route/route-record.registry.spec.ts` |
| Shared | `src/lib/types/agent-process.types.ts`, `src/lib/types/lane-outcome.types.ts`, `src/lib/types/lane-outcome.types.spec.ts` |

## Acceptance evidence

- `spawn-routing-policy-setting.spec.ts` exercises exact policy strings, missing and invalid values, a throwing configuration read, and one lookup per snapshot. “keeps the current snapshot and reads the latest policy on the next call” covers live changes. The public entry exports `SpawnRoutingPolicySetting.read()` and `DEFAULT_SPAWN_ROUTING_POLICY`.
- `route-decide.rank-for-spawn.spec.ts` covers “reports no-ranking for failed discovery and unknown-lane for an authoritative empty list”, “reports no-ranking when discovery times out”, and “reports no-ranking for an installed pin missing phase inventory”. The existing all-at-limit case still returns facts for a known pin. A resolver may proceed to normal admission for an installed pin when ranking is unavailable under a permissive policy.
- “stores and reuses Gate 0.1 document-review context for a different pin” verifies the actual phase kind, selector, calibration and earlier author families, then reranks with those inputs. The held pin gets its own facts. The alternative exposes the exact scored model and `lane-default` when scoring resolves no effort. “carries the supported pair effort in gate and spawn facts with performance routing %s” additionally exercises the exact alternative model and supported effort with performance routing on and off. “clears the alternative when the pin is the ranked choice” verifies the no-alternative result for a winning pin.
- “rejects malformed earlier authors before lane discovery” verifies runtime validation. The override rank input accepts the original phase ID along with its kind, calibration and author history.
- `route-record.registry.spec.ts` verifies typed system, provider and non-lane selectors across the registry and rank tests. “stores typed phase context and expires it with the session route” and “evicts the oldest inserted route as a unit, even after a lookup” cover the shared facts/context lifetime. The existing facts-shape assertions and performance-routing-off golden suite still exercise the existing output.
- `lane-outcome.types.spec.ts`, “appends route without shifting existing model and effort indices”, pins the full array order. `SpawnAgentResult` has optional `routingBypass`. The alternative DTO preserves `laneId` and `total` and adds optional `model` and `effort`.

## Implementation notes and follow-on work

- Gather already reports failed and timed-out discovery via `missing: ['agent-list', …]`. The ranker reuses that marker and bases absence on the authoritative gathered lane rows whenever the phase inventory is available. No gather change was needed.
- `RouteDecideService.spawnContext(routeId, phaseId)` reads alongside `spawnFacts`. The reader interface exposes an optional accessor so existing facts-only callers and fixtures still compile. B4b can pass context fields into `rankForSpawn` and retain the caller’s original route ID when it assembles override routing. Its `off` branch, transport snapshots and admission fallback remain B4b work. The existing out-of-scope mocks in `spawn-route-resolver.spec.ts` and `route-namespace.builder.spec.ts` that fabricate unavailable results should add `cause: 'no-ranking'` when B4b updates those fixtures.
- R2-3 applies to the follow-on migration. The 0083/0084 migration modules and index entries are outside this edit, and opening a migrated DB with audit disabled is a part 2 check.
- Skill discovery found the agent-lanes skill. Its spawn/resume workflow did not apply to this implementation, which ran in the supplied worktree without launching another lane.

## Enum consumer inventory for part 2

| Surface | Consumers and behavior |
| --- | --- |
| Shared | `libs/shared/src/lib/types/lane-outcome.types.ts` supplies both arrays, their derived types and the outcome record fields. `agent-process.types.ts` carries `OutcomeModelSource` and `OutcomeEffortSource` in spawn metadata. |
| CLI index lookup | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`, `doSpawnSdk`, uses `OUTCOME_EFFORT_SOURCES[laneEffort.step - 1]`. The old indices are preserved. The same method forwards model provenance to adapter options and outcome/logging paths. |
| CLI model resolution and propagation | Under `libs/backend/cli-agent-runtime/src/lib/cli-agents`, `cli-adapters/cli-adapter.interface.ts` defines `LaneModelSource` and its options field, `lane-spawn-policy.ts` constructs it in `resolveLaneModel`, `agent-spawn-environment.service.ts` calls the resolution helper, `lane-model-log.ts` passes it through, and `lane-completion-outcome.ts` copies model and effort source into the outcome. `cli-adapters/codex/codex-app-server-lane.adapter.ts` and `codex-app-server-lane-rejection.ts` pass the source to the rejection formatter. |
| CLI label | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-model-rejection.ts`, `modelAdvice`, has the source switch. Add routed-model advice and exercise it in `codex-model-rejection.spec.ts`. |
| ACP mirror and label | `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts` defines the mirrored `AcpModelSource`, publicly exported by `src/index.ts`. `src/lib/profiles/grok-acp-profile.ts`, `describeModelSource`, has the source label switch. Its table-driven label assertions are in `grok-acp-profile.spec.ts`. |
| Outcome validation and persistence | `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts` consumes both arrays through `z.enum` and picks up the appended value. `src/lib/store/sqlite-lane-outcome.store.ts` maps both fields to text columns. Related stored-source fixtures are in `sqlite-lane-outcome.store.spec.ts`, `key-value-lane-outcome.store.spec.ts`, and `write/outcome-write-pipeline.spec.ts`. Migration `libs/backend/persistence-sqlite/src/lib/migrations/0078_lane_outcome_choice_keys.ts` adds the existing source columns as text. |
| Renderer | Searches for the enum/type names, enum literals, and source field names in `apps/ptah-extension-webview` and `libs/frontend` found no direct model/effort outcome-source switch or label. The nearby `ChildSettingSource` tooltip in `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.ts`, its parser in `libs/frontend/chat/src/lib/services/agent-session-adoption.service.ts`, and its restore guard in `libs/frontend/chat-state/src/lib/tab-persistence.ts` use the child-session source contract. `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.ts` and its template label model-list effort support provenance. Those labels use their own enums. |

## Checks

Focused checks ran from the supplied worktree. The final lane-routing run passed 343 tests in 11 suites. The shared run passed 18 tests in two suites and emitted a Node warning about loading the TypeScript Jest config. ESLint exited 0 with the service’s existing `max-lines` warning and skipped `@nx/enforce-module-boundaries` because no cached project graph was available.

The first lane-routing run failed one new assertion that expected a policy effort where the scored row resolved none. The test now asserts `lane-default` there and separately verifies a resolved `high` effort. The first ESLint run also reported two warnings in new code that were fixed before the final lint run.

| Check | Exit code |
| --- | --- |
| Lane routing Jest | 0 |
| Shared Jest | 0 |
| Changed-file ESLint | 0 |
| lane-routing | 0 |
| platform-cli | 0 |
| cli-engine | 0 |
| vscode-lm-tools | 0 |
| cli-agent-runtime | 0 |
| agent-sdk | 0 |
| shared | 0 |

```powershell
npx.cmd --no-install jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts libs/backend/lane-routing/src/lib/pipeline/assemble-gate.spec.ts libs/backend/lane-routing/src/lib/reasons/compile-reasons.spec.ts libs/backend/lane-routing/src/lib/ranking/score.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/scope/spawn-routing-policy-setting.spec.ts libs/backend/lane-routing/src/lib/route-decide.reminder-roster.spec.ts
npx.cmd --no-install jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/agent-process.types.spec.ts libs/shared/src/lib/types/lane-outcome.types.spec.ts
npx.cmd --no-install eslint libs/backend/lane-routing/src/index.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route-spawn.types.ts libs/backend/lane-routing/src/lib/route/route-record.registry.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/scope/spawn-routing-policy-setting.ts libs/backend/lane-routing/src/lib/scope/spawn-routing-policy-setting.spec.ts libs/shared/src/lib/types/agent-process.types.ts libs/shared/src/lib/types/lane-outcome.types.ts libs/shared/src/lib/types/lane-outcome.types.spec.ts
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.lib.json
```
