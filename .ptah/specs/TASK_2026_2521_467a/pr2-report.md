# PR2 scoring and exploration

Child TASK_2026_2521_467a of TASK_2026_2517_aee2 on `feat/router-pr2-scoring`.

## Implementation

- B1 and B2 combine smoothed delivery and approval at 1 to 3 with one rounding. Choice scoring applies a signed adjustment from the local smoothing anchor, bounded by ±8 for delivery, ±15 with reviews and ±4 for fallback evidence. User cells have zero learning and exploration.
- B5 and B6 protect concrete model seeds from family evidence and admit own-model seeded alternates through the existing improvement threshold.
- B4 removes the unknown penalty for explicit no-usage-source in performance routing. The unknown state stays visible. The performance-off golden remains unchanged.
- B3 separates deduplicated workspace completion shares and lane quality counts from the host decision clock. Infrastructure failures remain outside quality rates. The counter saturates at nine. Eligible gates reserve at most one primary, preserve score totals, bypass refinement for that pick and recheck the reservation before publication. The separate versioned clock serializes writes and exposes pending counts. Unavailable storage disables forced picks during recovery.

## Changed files

Paths below are relative to `libs/backend/lane-routing/src/lib/`. This report is the only additional deliverable.

- `matrix/blend.ts`
- `matrix/choice-evidence.spec.ts`
- `matrix/choice-evidence.ts`
- `matrix/local-derivation.spec.ts`
- `matrix/local-derivation.ts`
- `pipeline/assemble-gate.ts`
- `pipeline/gather.ts`
- `pipeline/phase-plan.ts`
- `pipeline/phase-resolve.ts`
- `pipeline/route-choice.spec.ts`
- `ranking/rotation.store.spec.ts`
- `ranking/rotation.store.ts`
- `ranking/score-choice.spec.ts`
- `ranking/score.ts`
- `route-decide.gate.spec.ts`
- `route-decide.rank-for-spawn.spec.ts`
- `route-decide.service.ts`
- `routing-constants.ts`
- `ranking/challenger.spec.ts`
- `ranking/challenger.ts`
- `scoring/routing-diversity.spec.ts`

## Tests and checks

- Focused Jest with the lane-routing config, in band, coverage disabled and all 14 PR2 paths passed 433 tests. The read-only performance-off golden passed.
- New challenger unit tests cover saturation, quota recovery, eligibility, warm share and review thresholds, and deterministic ordering. Extended existing specs cover smoothing, caps, seed priority, missing usage, history counting, risk, clock restart and failures, stale competing previews, repeat publication, in-band model suppression, multi-phase projection and spawn accounting.
- New diversity simulations replay 50 decisions with fixed scores. Both the 80-point Antigravity and 50-point Neon variants challenge at turns 10, 20, 30, 40 and 50. Full tests, docs and research get five forced picks each. High-risk controls get zero. A separate tied-pool test observes natural rotation.
- Live scoring recomputed after each delivery gives 36 Codex wins and two picks per challenger in 40 turns, both with and without the incumbent-preferring stub. A due slot survives 12 Full implementations and an empty pool. These are synthetic results.
- Both library and spec TypeScript projects passed `npx tsc --noEmit --project`.
- ESLint on all 21 changed TypeScript files exited successfully with three max-lines warnings in assemble-gate, gather and route-decide.service. The module-boundary rule skipped because no cached Nx project graph was available. No Nx or project-wide commands ran.

## Scope and assumptions

- No changes outside the PR2 write sets and this report. Existing named suites were reused where they already covered a requirement. Gate integration tests exercise trace and publication together.
- The current contract represents read-only research with docs shape. Missing shapes remain ineligible. The current spawn input supplies no shape, so successful unpinned automatic spawn decisions advance the counter without forcing a pick.
- Automatic share uses all competitors returned by the existing 90-day matrix reader. It cannot include removed lanes absent from the reader's query inventory. The clock protects concurrent commits within one host. Independent hosts can race.
