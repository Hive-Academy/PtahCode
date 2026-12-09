# Batch B2 report - Ranking core (items 2, 3, 4)

All paths under `libs/backend/lane-routing/src/lib` (LR). Nothing outside lane-routing was touched.

## Files changed
- `route-candidate-source.port.ts`: `RouteLimitWindow` += `kind?`, `durationMins?`; `RouteLimitEvidence` += `billing?`, `recentSpendUsd?`. `outcomes.durationMs` was already optional via B1's widening of `LaneLimitEvidenceInput`.
- `ranking/candidate.types.ts`: `LaneCandidate.facts: LaneFacts` (required). `toLaneCandidate(row, limits, evidence, nowMs = Date.now())` builds facts via `buildLaneFacts` with `outcomes: []`, so health is always the healthy default. New helper `defaultLaneFacts(limitState)` for fixtures.
- `ranking/score.ts`, `routing-constants.ts`: `BURN_ADJUST = {none:0, elevated:-5, high:-12}`; `burnAdjustment(candidate)` is added inside `limitAdjustment` (folded into `ScoreParts.limit`, no new key). Non-zero only for `billing === 'subscription'` with a derivable `facts.burn`.
- `pipeline/recent-limit.ts`: new `applyLaneHealth(lanes, inputs, now, enabled)`, the ONLY writer of `facts.health`. `applyRecentLimits` now also syncs `facts.limitState` to `near-limit`.
- `pipeline/gather.ts`: `gatherRouteCall` input gains `burnRatePenalty?` and `laneHealthBreaker?` (both default true). Order: build lanes, strip `facts.burn` if the penalty is off, `applyRecentLimits`, `applyLaneHealth`.
- `route-decide.service.ts`: optional deps `burnRatePenaltySetting?` and `laneHealthBreakerSetting?` (`{isEnabled()}`, like `rotationSetting`), passed to gather. Absent reads as on.
- `contracts/route-decide-result.schema.ts`: `EXCLUSION_RULES` += `'unhealthy'` (after `at-limit`).
- `ranking/hard-constraints.ts`: `HARD_CONSTRAINT_RULES` += `unhealthy`; `exclusionRule()` returns it right after `at-limit` when `facts.health.state === 'unhealthy'`. `REVIEW_PHASE_KINDS` += `'visual-review'`. `reviewFamilyOf` and `review-family.spec.ts` are unchanged.
- `contracts/decision-brief.schema.ts`: `UNAVAILABLE_STATES` += `unhealthy`; `WARNING_CODES` += `burn-rate`.
- `brief/warnings.ts`: `burn-rate` warning on a lane card (subscription billing, pressure not `none`), detail = `formatLaneFactsCompact(facts, nowMs)`.
- Specs: `score.spec.ts` (burn: high -12, elevated -5, api-key/unknown/no-reset 0, never positive, stacks with near-limit -10), `ranking/hard-constraints.spec.ts` (unhealthy excluded, pin refused with `pinRule: unhealthy`, at-limit wins, visual-review family/defer/disclosed fallback, `toLaneCandidate` facts), `pipeline/recent-limit.spec.ts` (`applyLaneHealth`), `pipeline/phase-plan.spec.ts` (visual-review subagent override dropped when the author is Claude), `brief/warnings.spec.ts` (burn-rate), `route-decide.rank-for-spawn.spec.ts` (A2/O1 regression). About 20 other specs/fixtures received `facts: defaultLaneFacts()` because the field is required.

## Design notes and decisions
- The burn setting is applied at gather by dropping `facts.burn` rather than threading a flag through every `limitAdjustment` call site (score, phase-pool, spread, phase-score). One place, so scoring, brief, payload and display cannot disagree. `burnRatePenalty=false` therefore also hides burn text; it restores exact main ranking.
- The breaker flag works the same way: with it off, `facts.health` is never written, so the hard constraint never fires. The hard constraint itself has no flag read.
- The existing 6 h `RECENT_USAGE_LIMIT_WINDOW_MS` outcome read already covers the 1 h health lookback, so no extra gather window argument was needed (`deriveLaneHealth` applies its own lookback).
- The `unhealthy` exclusion reason text is the generic "excluded by unhealthy" line (the compile-reasons spec iterates `EXCLUSION_RULES`, so it is covered). The detailed "3 consecutive ... retry after HH:MM" wording is available from `facts.health` for B3/B4 display; I did not add a second reason path.
- `visual-review` now counts as a review phase everywhere `isReviewPhase`/`REVIEW_PHASE_KINDS` is used (second pass after authors are known, brief evidence-health skip, fallbacks, `reviewer-family` card rule). `phase-plan.ts` and `review-coverage.ts` needed no change.

## A2 (O1)
`rankForSpawn` alternatives already pass the hard constraints (`plan.ranked` holds eligible lanes) plus an explicit `limitState !== 'at-limit'` filter. The new spec feeds at-limit lanes and an unhealthy lane (3 fast failures via `recentLimitInputs`) and asserts none is offered; it passed with no change to `route-decide.service.ts` spawn code. So O1 was not reproducible through lane-level at-limit; the likely origin is a lane whose limit is only visible as a per-model pool or a state the host did not report (unknown). No fix needed in B2; B4 should confirm host evidence for that case.

## Golden changes
None. No golden, `route-off-golden.spec.ts` or brief fixture expectation changed (D8: burn is 0 when window length or reset is missing; fixtures have no derivable window). The only spec edits to existing files add `facts: defaultLaneFacts()`.

## Deferred / out of scope
- Reminder-roster 60 s TTL: the cache is not in lane-routing (`rankReminderRoster` is called by `libs/backend/rpc-handlers/.../host-routing.coordinator.ts`), outside the write set. Left for a batch that owns rpc-handlers.
- `brief/lanes-ledger.ts`: no change. The ledger entry schema is `.strict()` with `projectedBurn: z.null()`; compact facts text goes to the burn-rate warning instead. `unavailable[]` picks up `unhealthy` through `UNAVAILABLE_STATES`.
- DI: `di/register.ts` does not yet pass `burnRatePenaltySetting`/`laneHealthBreakerSetting` (B3 owns it); until then both read as ON.
- `docs`: `.claude/skills/orchestration/references/lane-assignment.md` lists warning codes; add `burn-rate`.

## Verify
- `npm run verify -- --related -p lane-routing` -> exit 0 (an earlier run failed on my own new specs, fixed).
- `npm run verify -- -t lint,typecheck -p lane-routing` -> 2/2 tasks succeeded.
