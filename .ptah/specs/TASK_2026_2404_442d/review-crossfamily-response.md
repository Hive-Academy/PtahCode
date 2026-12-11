# Response to the cross-family review (kimi, APPROVE, 7 Minor)

| # | Finding | Disposition |
| --- | --- | --- |
| 1 | Duplicated sentence in the orchestration skill (both copies) | Fixed; both copies identical (`cmp`) |
| 2 | R5.5 test exercises the primary, not a near-limit fallback lane | Follow-up (test-only) |
| 3 | Unavailable review cards carry no `reviews` block | Follow-up; the schema narrows `reviews` to chosen review cards (plan C1), and R7.5's wording should be aligned in P2 |
| 4 | `evidence.cold[].lane` uses the bare subagent type | Follow-up |
| 5 | `modelsAtLimit.models` carries pool keys | Follow-up; document the pool-key vocabulary or emit patterns in P2 |
| 6 | No `pinned-at-limit` warning on the route + pin-override path | Fixed in `spawn-route-resolver.ts`; spec "warns on a card lane fallback too" |
| 7 | A confirmed-room lane with a fresh usage-limit failure is not marked | Kept as designed: plan component 8 documents that a known engine state stands, and the shared `deriveLaneLimitVerdict` (TASK_2026_2405) must not be forked. Raised in the PR for a user decision |

The shared rule also changed while PR #1680 was in review: a usage-limit failure with no known reset now blocks for at most 60 minutes (`RECENT_FAILURE_BLOCK_MS`), not the 6 hours R21.1 describes. B8 consumes the shared rule as is; see batch-B8-report.md.

## PR #1684 CodeRabbit review

Review 6208165750 at head `10bb4b3410`: 15 inline findings and 2 outside-diff findings. Each one was checked against the current code.

| Finding | Severity | Disposition | Change and covering spec |
| --- | --- | --- | --- |
| 4814950324 agent-lanes `pinned-at-limit` fallback | Major | Fixed | Both SKILL.md copies: when the spawn is `running`/`starting`, start no fallback until the user confirms or the spawn is stopped (`ptah_agent_stop`). Prompt-only change, so no spec |
| 4814950332 `ptah_session_start` task argument | Minor | Fixed | Both lane-assignment.md copies: the phase prompt goes in `task`, plus `branch` |
| 4814950334 truncated `fallbacks`/`warnings` | Major | Fixed | Both lane-assignment.md copies: `card.truncated` (schema `TRUNCATABLE` = `fallbacks`, `warnings`) marks an array as incomplete; ask again for fewer phases |
| 4814950338 docs: trace compaction | Minor | Fixed | agent-orchestration.md describes per-row and top-level `traceOmitted` (`route-result-compaction.ts`) |
| 4814950343 docs: exploration-turn adjustment | Minor | Fixed | agent-orchestration.md `exploration` row (`score.ts`, parts on an exploration turn) |
| 4814950351 effortSent without a model listing | Minor | Fixed | `brief-input.ts` uses `fallbackEffortDisposition` (now exported from `assemble-gate.ts`) when `effortCheckOf` is undefined. Spec `brief/brief-input.spec.ts` |
| 4814950356 `ranked` order after an alternate model | Minor | Fixed | `rankedWithChosen` re-sorts by total, descending. Spec `brief/brief-input.spec.ts` |
| 4814950360 child-session card `model` for a named-account parent | Major | Deferred | Confirmed: `chat-session.service.ts:1426-1436` (`resolveAgentChildModel`) refuses any explicit model for a named-account parent. The fix needs the parent's account state to flow from `SessionSpawnerService.canStart` (cli-agent-runtime) through `childSessionEligible` (vscode-lm-tools) into `GatheredCall`/`SpawnDoContext` (lane-routing). That is a cross-lib port change. Dropping `model` for every child-session card would lose tier routing for parents that are not named accounts. Sent to the coordinator for a decision |
| 4814950369 pool bypass hides disabled/not-installed executors | Minor | Fixed | `unavailableExecutors` skips through open pools only when the state is `at-limit`. Spec `brief/lanes-ledger.spec.ts` |
| 4814950390 recent-failure reset in `expiresAt` | Minor | Fixed | `expiresAtOf` also caps at a chosen near-limit lane's `recentLimit.resetsAt` and adds no usage window. Spec `brief/lanes-ledger.spec.ts` |
| 4814950397 known empty effort list under a floor | Minor | Fixed | `warnings.ts` evaluates `supported: []` and reports `highest supported none`. Spec `brief/warnings.spec.ts` |
| 4814950399 model-pool scoring drops recent near-limit | Minor | Fixed | `laneForModel` keeps a lane's recent failure as `near-limit` on open pools. Sibling-pool eligibility reads the pool's own state, so a recent failure never excludes a lane (R21.1). Spec `pipeline/recent-limit.spec.ts` |
| 4814950403 effort floor before the exploration pair | Minor | Fixed | `explorationPair` skips floor- and quota-ineligible pairs. Specs `ranking/score-choice.spec.ts`: a new test, plus an existing test that had asserted the defect ("does not explore an adjacent effort below the floor") and now asserts that the eligible higher effort is explored |
| 4814950412 question stakes and earlier review targets | Minor | Fixed | New `reviewTargetsOf` counts unresolved earlier targets. The pass-two stakes in `route-decide.service.ts` use it, and executor exclusions still use `reviewCoverageOf`. Spec `pipeline/review-coverage.spec.ts` |
| 4814950419 earlier usage-limit stops with an active reset | Minor | Fixed | `LaneLocalEvidence.usageLimitStops` (agent-limit-evidence) holds every usage-limit stop the verdict reads. The route builder forwards those stops in place of `lastStop`. Specs `route-namespace.builder.spec.ts`, `agent-namespace.limits.spec.ts` |
| outside-diff: HTTP replay drops `routingWarnings` | Minor | Fixed | `protocol-dispatcher.ts` attaches the saved warnings to the replay response. Spec `agent-spawn-limits.transport.spec.ts` "spawn replay over http" |
| outside-diff: stdio replay drops `routingWarnings` | Minor | Fixed | `agent-tool.dispatcher.ts` adds the warnings to the replay's structured content. Spec `agent-spawn-limits.transport.spec.ts` "spawn replay over stdio" |

The `ptah_route_decide` tool description did not change. The content manifest was regenerated (`npm run manifest:generate`).
