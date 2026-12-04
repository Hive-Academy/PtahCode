# Re-review: implementation plan (round 1)
Verdict: REVISE

## Finding status
| Finding | Status | Note |
| --- | --- | --- |
| Blocking 1 — reminder producer | **Partly** | `plan-part-ab.md:52-61,181-196,244-253` now defines and tests the six-phase producer. C2 still has no `clearRouteRecords` call or test for session end/reset (`plan-part-c.md:94-120,164-177`). Add both to the coordinator batch. |
| Blocking 2 — at-limit `force` | Fixed | `pin-held` reaches the real limit gate (`plan-part-ab.md:42-47,79-81,260-268`). |
| Blocking 3 — missing spawn metrics | Fixed | AB5 creates both scoring files and covers rows 1, 2, 5, 9 and 12 (`implementation-plan.md:84-86`). |
| Blocking 4 — B0 registry compile | Fixed | Optional `calibration?: RouteCalibration | null` keeps the current registry valid (`plan-part-ab.md:153-156`; `implementation-plan.md:62`). B0 declarations are standalone compile-safe; consumer defects are below. |
| Serious 1 — guard migration order | Fixed | The guard stays optional through E7a and becomes required in E7b (`plan-part-ce.md:79-92,272-294`). |
| Serious 2 — concurrent cold admits | Fixed | E1 step 8 re-reads state and reserves synchronously after the last await (`plan-part-ce.md:59-68`). |
| Serious 3 — post-ranking lane filter | Fixed | `laneOnly` filters before planning, assembly and storage (`plan-part-ab.md:29-34`). |
| Serious 4 — resume/calibration path | **Partly** | Session id, resume calibration and the port are present (`plan-part-ab.md:68-102`). Resolver calls still omit required `task`, and mismatched routes lose calibration; see new defect 3. |
| Serious 5 — loopback locality | Fixed | The memory guard uses `isLoopbackBase(target.baseUrl)` (`plan-part-ce.md:53-58`). |
| Serious 6 — batch sizes/D2 spec | **Partly** | E batches are split within the limits. D2 now has seven writes after adding `seed-matrix.spec.ts` deletion (`plan-part-df.md:138`). |
| Serious 7 — status POST exception | Fixed | The user amended R19 and approved D24 (`task-description.md:57`; `decisions.md:24`). |
| Minor — R4 formatter tests | Fixed | AB3 adds exact compact-output and no-trace tests (`plan-part-ab.md:255-268`). |
| Minor — `unreachable` claim | Fixed | CE now states that `SKIP_CAUSES` deliberately excludes it (`plan-part-ce.md:110-113`). |
| Minor — `labelMatches` citation | Fixed | CE cites `system-one.residency.ts:91-96` and its current private visibility (`plan-part-ce.md:21-22`). |
| Minor — D4 order | Fixed | D4 explicitly follows D1 and precedes D2 (`plan-part-df.md:140`). |

## New defects
1. **Serious — AB2a cannot implement its recording contract alone.** `plan-part-ab.md:40,235-247` passes a fourth `store` argument and tests stored calibration, but registry support waits for AB2b. The current signature accepts only three arguments (`route-record.registry.ts:14`). Move the registry and its spec into AB2a, leaving the reminder additions in AB2b. Make AB3 depend explicitly on AB2b.
2. **Serious — the new calibration types do not match `GateArgs`.** `RouteCalibration.taskType` and `RankReminderInput.taskType` use `string` (`plan-part-ab.md:146-148,183-186`). `GateArgs.taskType` requires the `TASK_TYPES` union (`route-decide-args.schema.ts:79`; `task-spec.types.ts:25-35`). Use `TaskType` for both fields; keep free-form proposal text separate.
3. **Serious — AB3 examples violate `RankForSpawnInput` and drop route calibration.** The contract requires `task` (`plan-part-ab.md:164-171`), but calls at `:68-83` omit it. The mismatched-route branch at `:74-80` also fails to forward `facts.calibration`. Pass the spawn task in every call and the prior calibration on mismatch/resume.
4. **Serious — D2 exceeds six writes.** `plan-part-df.md:138` lists four modifications and three deletions; its size note at `:142-143` still counts only two deletions. Use D2a for the four caller modifications. Use D2b for three deletions plus moves into the D1/D4 specs, giving at most five writes.

## Parallel-safety check
Within each lane, batches run sequentially. Every cross-lane pair in the same wave is covered by these grouped pair checks.
| Wave | Cross-lane batch sets | Disjoint write sets |
| --- | --- | --- |
| 1 | `{AB1, AB2a, AB2b}` × `{E1, E1b, E2, E3, C1}` | Yes |
| 1 | `{AB1, AB2a, AB2b}` × `{D1, D4}` | Yes |
| 1 | `{E1, E1b, E2, E3, C1}` × `{D1, D4}` | Yes |
| 2 | `{AB3, AB4}` × `{E4, C2, E5, E7a}` | Yes |
| 2 | `{AB3, AB4}` × `{D2, D3}` | Yes |
| 2 | `{E4, C2, E5, E7a}` × `{D2, D3}` | Yes |
| 3 | `{AB5}` × `{E6, E6b, E7b, M1}` | Yes |

E3 alone writes `expected-resolvable.ts`. E4 and C2 correctly wait for AB2b. M1 correctly waits for D3, C2 and E7b (`implementation-plan.md:95-109`). All batches except D2 satisfy at most six writes and two Nx projects.

## Open items for the user
None. D24 resolves the previous user-reserved probe decision.

## Round 2 check
| Item | Fixed yes/no | Note |
| --- | --- | --- |
| 1. Partial Blocking 1 — C2 cleanup | Yes | C2 calls `clearRouteRecords(sessionId)` on session end and `clearRouteRecords()` on Disable, epoch change and decision-model setting change. It requires one spec for each cleanup call (`implementation-plan.md:108`). |
| 2. New defect 1 — AB2a registry ownership | Yes | AB2a has five writes in one Nx project, including the registry and its spec. AB2b retains the session map and cleanup, and AB3 depends on AB2b (`plan-part-ab.md:237-259`). No concurrent wave-1 batch writes the registry; AB2b follows AB2a sequentially in lane 1 (`implementation-plan.md:73-78`). |
| 3. New defect 2 — calibration task types | Yes | `RouteCalibration.taskType` and `RankReminderInput.taskType` now use `TaskType` (`plan-part-ab.md:148-150,185-188`). The shared type matches `GateArgs` (`libs/shared/src/lib/types/task-spec.types.ts:25-35`; `libs/backend/lane-routing/src/lib/contracts/route-decide-args.schema.ts:2`). |
| 4. New defect 3 — resolver arguments | Yes | All three resolver `rankForSpawn` calls pass `task`. The expired-resume path forwards the record calibration, and the mismatched-route path forwards `facts.calibration` (`plan-part-ab.md:68-85`). The resolver spec covers expired resume calibration (`plan-part-ab.md:265-268`). |
| 5. New defect 4 — D2 split | Yes | D2a has four modifications. D2b has three deletions plus moves into two existing specs, at most five writes (`plan-part-df.md:138-140`). The binding wave table orders D2a, D2b, then D3 (`implementation-plan.md:77,115-117`). |
| 6. New contradictions | Yes | No new blocking or serious contradiction. Minor stale text remains: the AB2a estimate still says "minus the registry" (`plan-part-ab.md:222`), one comment credits only AB2b with calibration writes (`plan-part-ab.md:157-158`), and the old D2 size note describes a different split (`plan-part-df.md:144-145`). The binding batch rows are unambiguous. |

Final verdict: APPROVED
