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
