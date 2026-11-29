# Review: implementation plan
Verdict: REVISE
Reviewer: Kimi Code (CLI lane). Authors: software-architect subagents and the coordinator (in-process).

## Blocking defects
1. **The reminder route producer is undefined.** `plan-part-c.md:102-105,130-139,195-198` awaits a six-phase `RouteRef`, but `plan-part-ab.md:149-164` defines only one-phase `rankForSpawn`. `implementation-plan.md:49-51` reconciles storage, not creation. Add a Batch 0 contract and an AB2 implementation that ranks six phases with an unset caller, stores session calibration, excludes at-limit executors, and clears records on session end/reset. Test all phases and cleanup.
2. **An at-limit pin can fail before `force` is evaluated.** `plan-part-ab.md:44-45,63-68` returns `unavailable` when ranking excludes the pin. `hard-constraints.ts:302-310` excludes an at-limit pin, while `protocol-dispatcher.ts:1459-1479` evaluates `force` later. Define an at-limit pin result that reaches `evaluateSpawnLimitGate`; test refusal without `force` and spawn with `force`.
3. **Five scoring rows have no implementing batch.** `plan-part-df.md:112-128` assigns rows 1, 2, 5, 9 and 12 to `vscode-lm-tools/scoring/spawn.metrics.spec.ts`. No batch in `implementation-plan.md:73-101` creates that spec or its test support. Add a post-AB4 metrics batch covering those rows and the JSONL output.
4. **Batch 0 cannot type-check with required calibration.** `plan-part-ab.md:138-141` adds required `RouteSpawnFacts.calibration`, but Batch 0 excludes `route-record.registry.ts`. Its object literal at `route-record.registry.ts:19-28` lacks that field. Add the registry to Batch 0 and write default `calibration: null`, or move the required field to AB2.

## Serious defects
1. **The guard wiring batches are not compile-safe.** CE-W2 makes `guard` required (`plan-part-ce.md:69-79`), but CE-W2b omits `di/register.ts` and the task-kind spec. Current constructors at `child-setting-router.service.ts:39-43` and `register.ts:331-337` have no guard. Make the dependency optional during migration, then require it after every constructor, registration and spec is updated.
2. **Concurrent cold admits can both start a load.** `plan-part-ce.md:38-58` checks `loadInFlight` only before awaited probes. Both callers can pass that check before either sets it. Re-check and reserve the load atomically after the final await, or coalesce the complete admission operation. Keep the concurrent fixture at `plan-part-ce.md:242`.
3. **Post-ranking lane filtering can disagree with stored facts.** `plan-part-ab.md:29-40,248-253` permits a subagent winner followed by a lane alternative. `route-record.registry.ts:17-29` stores only chosen roster rows. Filter to lane candidates before phase planning and assembly, then store the same lane returned to the spawn resolver.
4. **Resume and calibration propagation are incomplete.** `plan-part-ab.md:53-57,149-170` omits the original calibration on resume and does not pass the dispatcher session id into `rankForSpawn`. AB3/AB4 also name no implementation batch for `AgentNamespace.resumeRecord`. Pass `callerSessionId` and prior calibration explicitly, implement the resume port, and test expired-route resume with explicit null proposal fields.
5. **The planned memory guard uses the wrong locality rule.** `plan-part-ce.md:53-57` trusts `target.locality`. `decision-model.target.ts:314-317` marks a loopback cloud-tagged model remote, contrary to R28's loopback-only definition. Use `isLoopbackBase(target.baseUrl)` for the memory decision and add a loopback cloud-tag fixture.
6. **Two batches exceed the stated limits, and D2 leaves a broken spec.** CE-W2b has seven writes; CE-W6 has ten writes across three projects (`implementation-plan.md:89-92`). Split both regardless of token estimates. D2 must also delete or rewrite `seed-matrix.spec.ts`, which imports deleted modules at `seed-matrix.spec.ts:14-22`.
7. **D16 weakens R19 without user approval.** `plan-part-ce.md:115-123,263` retains status `POST {}` probes, while approved R19 says status probes never POST. Make every status probe GET-only, or obtain explicit user approval for the changed contract.

## Minor notes
- R4 has no formatter spec in AB3 (`plan-part-ab.md:209-215`). Add compact-output and no-trace assertions for `formatAgentSpawn`.
- `plan-part-ce.md:97-99` says `unreachable` is in `SKIP_CAUSES`; `phase-resolve.ts:21-27` shows otherwise. Correct the claim or add the cause deliberately.
- `plan-part-df.md:140` says D4 is parallel with D2/D3, but `implementation-plan.md:76-78` sequences D4 first. Align the part with the binding index.
- The `labelMatches` citation is imprecise: its declaration is `system-one.residency.ts:91-96`, not `:72-91`.
- Five logic checks: traceability **fail**; code correctness **fail**; behavioral safety **fail**; parallel write safety **pass**; scope compliance **fail**.

## Traceability table
| Requirement | Part section | Batch | Deciding test | Result |
| --- | --- | --- | --- | --- |
| R1 | AB R1 | AB2/AB3 | rank-for-spawn + resolver specs | Covered |
| R2 | AB R2 | AB2/AB3 | pin resolver fixtures | Covered |
| R3 | AB R3/R5 | AB3/AB4 | namespace/process spawn specs | Covered |
| R4 | AB R4 | AB3 | No formatter spec listed | Gap |
| R5 | AB R3/R5 | AB4 | effective Opus model fixture | Covered |
| R6 | AB B | AB1 | route candidate limit spec | Covered |
| R7 | AB B; C reminder | AB1/AB2/CE-W5 | winner/alternative/reminder fixtures | Blocked by 1 |
| R8 | AB B | AB3 | limit-gate and force fixtures | Blocked by 2 |
| R9 | C coordinator | CE-W5 | four coordinator fixtures | Covered |
| R10 | C reminder | AB2/CE-W5 | six-phase formatter fixtures | Blocked by 1 |
| R11 | C reminder | AB2/CE-W5 | lane list/no-gate assertions | Blocked by 1 |
| R12 | C reminder | CE-W5 | length and next-turn fixtures | Covered |
| R13 | DF layers | D2 | precedence/reload store specs | Covered |
| R14 | DF validation | D1 | document/source rejection specs | Covered |
| R15 | DF research | D4 | exact-alias asset spec | Covered |
| R16 | DF validation/research | D1/D4 | provenance/copied-kind specs | Covered |
| R17 | DF catalog/research | D3/D4 | catalog-match and asset specs | Covered |
| R18 | CE E3 | CE-W6 | config/view/component specs | Covered |
| R19 | CE E1/E3 | CE-W1/CE-W6 | guard/config fetch-spy specs | Serious 7 |
| R20 | CE E1 | CE-W1 | local memory fixtures | Serious 5 |
| R21 | DF harness | All + CE-W4 | deterministic feature/metric specs | Blocked by 3 |
| R22 | DF harness | D3/CE-W4 | JSONL renderer and metric specs | Blocked by 3 |
| R23 | Index verification | All/CE-W6 | focused host checks + template check | Covered |
| R24 | Index verification | All | scoped typecheck/lint and CI | Covered |
| R25 | AB compatibility | AB3/AB4 | spawn-control compatibility specs | Blocked by 2 |
| R26 | CE E1 | CE-W1/CE-W2 | cold/null-residency guard specs | Covered |
| R27 | CE E1/E2 | CE-W1/CE-W2 | fake-clock/shared-backoff specs | Serious 2 |
| R28 | CE E1/E3 | CE-W1/CE-W6 | remote/custom/badge specs | Serious 5 |
| R29 | CE E3 | CE-W6 | key-transport config spec | Covered |
| R30 | C classifier | CE-W3 | classifier fixtures 1-16 | Covered |
| R31 | AB R1/R31 | AB2/AB4 | boost and host-source specs | Covered |
| R32 | AB R2/R32 | AB2/AB3/AB4 | route/resume/registry specs | Blocking 1; Serious 4 |
| R33 | AB Batch 0 | AB2/AB4 | calibration route-spawn specs | Blocking 4; Serious 4 |
| R34 | CE E1/E2 | CE-W1/W2/W2b | shared-instance/backoff specs | Serious 1 |
| Scoring 1 | DF harness | Missing | spawn.metrics spec absent | **Gap** |
| Scoring 2 | DF harness | Missing | spawn.metrics spec absent | **Gap** |
| Scoring 3 | DF harness/C | CE-W4 | host-routing metric fixtures | Covered |
| Scoring 4 | DF harness/C | CE-W4 | host-routing metric fixtures | Covered |
| Scoring 5 | DF harness/AB | Missing | spawn.metrics spec absent | **Gap** |
| Scoring 6 | DF harness | D3 | seed catalog metric | Covered |
| Scoring 7 | DF harness | D3 | provenance metric | Covered |
| Scoring 8 | DF harness/C | CE-W4 | reminder length metric | Covered |
| Scoring 9 | DF harness/AB | Missing | spawn.metrics spec absent | **Gap** |
| Scoring 10 | DF harness/CE | CE-W1/CE-W4 | POST spy metric | Covered |
| Scoring 11 | DF harness/C | CE-W4 | no-full-trace metric | Covered |
| Scoring 12 | DF harness/AB | Missing | spawn.metrics spec absent | **Gap** |

## Parallel-safety check
Same-lane batches are sequential. Every cross-lane pair in each wave is covered below; no write-set intersection was found.
| Wave | Batch pairs | Disjoint |
| --- | --- | --- |
| 1 | AB1/AB2 with CE-W1/CE-W3: AB1-W1, AB1-W3, AB2-W1, AB2-W3 | Yes |
| 1 | AB1/AB2 with D1/D4: AB1-D1, AB1-D4, AB2-D1, AB2-D4 | Yes |
| 1 | CE-W1/CE-W3 with D1/D4: W1-D1, W1-D4, W3-D1, W3-D4 | Yes |
| 2 | AB3/AB4 with CE-W2/CE-W5: AB3-W2, AB3-W5, AB4-W2, AB4-W5 | Yes |
| 2 | AB3/AB4 with D2/D3: AB3-D2, AB3-D3, AB4-D2, AB4-D3 | Yes |
| 2 | CE-W2/CE-W5 with D2/D3: W2-D2, W2-D3, W5-D2, W5-D3 | Yes |
| 0, 3 | No concurrent batch pair | N/A |

## Citation spot-check
| Claim | Evidence | Result |
| --- | --- | --- |
| Unset caller selects ranking | `pipeline/phase-plan.ts:365-369` | Confirmed |
| Ranking mode sends no model request | `route-decide.service.ts:568-596` | Confirmed |
| Resolver must precede target/gate | `protocol-dispatcher.ts:1381-1402,1459-1479` | Confirmed |
| Existing facts and host-only request field | `agent-process.types.ts:503-518` | Confirmed |
| Registry stores chosen rows and evicts FIFO | `route-record.registry.ts:11-40` | Confirmed |
| Candidate source omits fallback/effective state | `route-namespace.builder.ts:90-109` | Confirmed |
| Shared effective limit classifier | `agent-limit.formatter.ts:215-249` | Confirmed |
| At-limit candidate exclusion | `hard-constraints.ts:146-160,302-310` | Confirmed |
| Coordinator drops unavailable/null scope | `host-routing.coordinator.ts:297-308` | Confirmed |
| Coordinator drops fallback-only reminder | `host-routing.coordinator.ts:467-487` | Confirmed |
| Cold budget selection | `system-one.residency.ts:47-64` | Confirmed |
| Candidate pool adds child/subagent | `pipeline/candidate-tools.ts:107-127` | Confirmed |
| Store seed layering call sites | `capability-matrix.store.ts:208-240` | Confirmed |
| Decision caller has no guard today | `decision-caller.ts:22-37` | Confirmed |
| Five construction paths need wiring | `di/register.ts:70-115,184-200,247-264,325-338` | Confirmed |
| Key transport remains enforced | `decision-endpoint.url.ts:132-138`; `decision-model.target.ts:263-270` | Confirmed |
| Pre-flight cache returns latest proposal | `preflight-reuse-cache.ts:45-77` | Conditional on revision/fingerprint; plan must pass session context |
| `labelMatches` at `:72-91` | `system-one.residency.ts:91-96` | Wrong range; function is private today |

## Open items for the user
- R19 currently forbids every status POST. Approve D16's `POST {}` exception explicitly, or keep R19 and require GET-only status probes.
