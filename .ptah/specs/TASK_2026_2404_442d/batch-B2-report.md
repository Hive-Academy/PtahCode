# Batch B2 report - Ranking fixes (Component 2)

Paths are relative to `libs/backend/lane-routing/src/lib/` (`LR/`).

## Files changed

- CREATED `ranking/review-family.ts`: `reviewFamilyOf(family)` maps `claude` (`SUBAGENT_FAMILY`),
  `anthropic-api` and `claude-cli` to `SUBAGENT_FAMILY`. Every other family maps to itself (R7.7, AD3).
- CREATED `ranking/review-family.spec.ts`.
- MODIFIED `ranking/hard-constraints.ts`: `forbiddenReviewerFamilies` maps author families through
  `reviewFamilyOf`. The `reviewer-family` rule compares `reviewFamilyOf(candidate.family)`. Header doc
  updated. Signatures unchanged.
- MODIFIED `ranking/choice.types.ts`: `ChoiceInput.effortFloor?: ModelEffort` (R14).
- MODIFIED `ranking/score.ts`:
  - R14: `scoreChoice` skips a pair below `effortFloor` unless that pair has at least
    `EFFORT_FLOOR_SAMPLES` runs. The test runs before `concrete` and exploit selection, so it also
    covers the `concrete` promotion. The same test applies to the exploration pair: when it fails,
    `selected` stays the exploit pair. The baseline at `policyEffort` and the legacy prior-only path
    are not filtered, because the caller sets the floor equal to the policy effort.
  - R15.3: in capped mode, `scoreResolvedCell` `learned` is now the clamped delta only. Total =
    `prior + learned + exploration + preference + limit + override` in both modes. Totals are
    numerically unchanged.
  - R15.3: when exploration replaces the exploit pair, `scoreChoice` sets
    `parts.exploration = own exploration + (exploit.total - selected.total)`. The parts then add up to
    the returned total (`exploit.resolved.total`), and the ranking order is unchanged.
  - R15.1 support: `scoreChoice` parts carry `cellScore = selected.resolved.score`.
  - R15.4: `priorSource` is `user`, then `local` (blended mode with a local layer), then `seed`, then
    `neutral` (new helper `priorSourceOf`).
  - R16: removed the `no-usage-source` -> 0 branch of `limitAdjustment` (AD4). The limit part is now
    room 0 > every unknown cause -5 > near -10. Subagents and child sessions get -5.
- MODIFIED `pipeline/tier-effort-policy.ts`: exports `EFFORT_FLOOR_PHASE_KINDS` (R14.1).
- MODIFIED specs: `ranking/score.spec.ts`, `ranking/score-choice.spec.ts`,
  `ranking/hard-constraints.spec.ts`, `ranking/spread.spec.ts`, `pipeline/tier-effort-policy.spec.ts`,
  `pipeline/route-off-golden.spec.ts`, `route-decide.rank-for-spawn.spec.ts`,
  `route-decide.gate.spec.ts`, `pipeline/phase-plan.spec.ts`.
- MODIFIED fixture `pipeline/__fixtures__/route-off-golden.json`: R15/R16 expectation data for
  `route-off-golden.spec.ts` (see the expectation edits below and Deviation 2).

## Acceptance -> specs

| Req | Spec / test |
|---|---|
| R7.7 | `hard-constraints.spec.ts` "forbids a Claude subagent reviewer when the covered author is an anthropic-api Ptah CLI agent (R7.7)" and "forbids an anthropic-api Ptah CLI reviewer when the covered author is a Claude subagent (R7.7)"; `review-family.spec.ts` |
| R14.1 | `tier-effort-policy.spec.ts` "EFFORT_FLOOR_PHASE_KINDS lists exactly the kinds of rules R1 and R2 (R14.1)"; `score-choice.spec.ts` "policy effort floor (R14)": "keeps the policy effort when the lower-effort pair has fewer than 10 runs" (n=2 `low` beats `xhigh` without a floor and loses with one) and "lets a lower-effort pair with at least 10 runs go below the floor" (n=12) |
| R14.2 | "never blocks learned evidence above the floor" (n=2 `max` over floor `high`) |
| R14.5 | Unchanged path: `effortFixed` restricts the pairs to `policyEffort` before the floor test. Covered by the existing `effortFixed` exploration case |
| R14.6 | "does not explore an adjacent effort below the floor" |
| R14.3 / R14.4 / R14.7 | Not in B2. The card warnings and the `effortFloor` wiring in `phase-plan.ts`/`rankForSpawn` belong to B4/B5 (`effortFloor` is optional, so no caller sets it yet) |
| R15.2-15.3 | `score-choice.spec.ts` "score and parts agree (R15)": parts sum == total for the explored and exploit pairs, explored total == exploit total, `learned` 0, `cellScore == score`; `score.spec.ts` "applies exploration to %i local runs" now asserts `learned: 15` and the parts sum; `phase-plan.spec.ts` AM3 override case sums `exploration` |
| R15.4 | `score-choice.spec.ts` "uses the seed prior until local evidence moves it..." (`priorSource: 'local'`) |
| R16 | `score.spec.ts` "gives every unknown cause the same limit part, between room and near-limit (R16)" (no-usage-source == timeout == stale == plain unknown == -5, room 0, near -10); `spread.spec.ts` "scores no-usage-source like any unknown lane, below room, and excludes at-limit (R16)" |

## Verification

- Focused jest under the lock (11 specs):
  `node scripts/verify.mjs --exec --task b2-jest -- npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath <score, score-choice, hard-constraints, review-family, spread, tier-effort-policy, route-off-golden, route-choice, route-decide.rank-for-spawn, route-decide.gate, phase-plan specs>`
  -> "Test Suites: 1 failed, 10 passed, 11 total; Tests: 1 failed, 381 passed, 382 total"
  (log `.ptah/tmp/b2-jest-4.log`). The one failure is
  `route-decide.gate.spec.ts` "gate phase policy roster > produces the documented R2 review ranking
  and deciding factor". Its expectation is outside the B2 write set; see Deviation 1.
- `npx eslint` on all 15 changed source and spec files -> exit 0, no findings.
- Type check: ts-jest compiled every changed source and spec file without diagnostics. As instructed,
  I did not run a project `tsc`, `--related` or lint target, because B3 is editing the same project.
- Baseline run before the expectation edits (log `.ptah/tmp/b2-jest-1.log`): 16 failures, each
  analysed below.

## Expectation edits (AD13), each against its Selection-fixes row

| File:test | Edit | Row |
|---|---|---|
| `ranking/score.spec.ts` "gives every unknown cause the same limit part..." (formerly "ties room and no-usage-source...") | no-usage-source now equals plain unknown (-5) instead of room (0); added a `stale` case | R16 |
| `ranking/score.spec.ts` "applies exploration to %i local runs" | `learned: 15 + exploration` -> `learned: 15`; total unchanged | R15 (capped `learned` drops by exploration) |
| `ranking/score.spec.ts` "uses lane-default and the neutral score..." | `learned: 5` -> `learned: 0, exploration: 5`; total unchanged | R15 |
| `ranking/score-choice.spec.ts` "uses the seed prior until local evidence moves it..." | `priorSource` `seed` -> `local` (glm-5 blend) and `neutral` -> `local` (unseeded, 40 local runs) | R15.4 |
| `ranking/spread.spec.ts` (renamed test) | `['no-source', 50]` -> `['no-source', 45]` | R16 |
| `pipeline/phase-plan.spec.ts` AM3 design/visual-review override | `learned: 5` -> `learned: 0, exploration: 5`; parts-sum expression now adds `exploration`; total 100 unchanged | R15 (`phase-plan.spec.ts:1080-1095`) |
| `route-decide.rank-for-spawn.spec.ts` "...scores a clean no-meter lane with the unknown limit adjustment (R16)" | copilot `limit: 0` -> `limit: -5`; pick (copilot) unchanged | R16 (`:232-251`) |
| `route-decide.gate.spec.ts` nine-phase FEATURE golden | grok `total: 55, limit: 0` -> `total: 50, limit: -5`. Re-checked the order against opencode 50: grok stays ranked, opencode keeps `cause: 'option-cap'`, and the option-cap invariant (`<=` the lowest kept total) still holds | R16 (`:456,494`) |
| `pipeline/route-off-golden.spec.ts` guards for `ranking-implement` and `ranking-learned` | codex `learned: 5` -> 0; subagent:implement `learned: 13` -> 8; totals unchanged. Header comment now describes R16/R15.3 in place of "H1 zero quota adjustment" | R15 |
| `pipeline/__fixtures__/route-off-golden.json` (all 6 cases) | Only these keys changed (38 lines): `learned` 5 -> 0 (17 times), `limit` 0 -> -5 and `total` 55 -> 50 (8 times each, no-usage-source lanes), 13 -> 8 once, and the numbers inside 4 `explanation` strings. The diff has no executor, model, status or order changes | R15 + R16 (`:257,565`) |

`route-choice.spec.ts` passed unchanged. `spread.spec.ts` changed only in the one R16 case above.

## Behaviour changes (which picks move and why)

- R16: a lane with no usage source is now scored -5 (like any unknown lane), no longer 0 (like
  confirmed-room). In every spec in this set the picks stayed the same: in the golden cases all
  lanes are no-usage-source and shift together, and in the nine-phase golden grok now ties opencode
  at 50 but keeps its rank. In production, a confirmed-room lane now beats an equal no-usage-source
  lane by 5 points, and a subagent or child session no longer loses 5 points to a no-usage-source
  lane.
- R14: no pick changes until B4 sets `effortFloor`. Once it is set, a plan, architecture, batch or
  review-kind phase no longer picks a lower effort, or explores one, on fewer than 10 runs of that
  exact pair.
- R15: no total and no order changes. Only the split of the parts changes (`learned` vs
  `exploration`, `priorSource: 'local'`, new `cellScore`).

## Deviations

1. **Not fixed: `route-decide.gate.spec.ts` "produces the documented R2 review ranking and deciding
   factor" still fails.** Its expected value is the JSON example in
   `apps/ptah-docs/src/content/docs/agents/agent-orchestration.md` ("### Explanations and candidate
   traces"), which is outside B2's write set. The change it needs is `"learned": 5` -> `0` in the
   codex parts, and the explanation text `learned +5 (exploration +5, n=0)` -> `learned +0
   (exploration +5, n=0)`. That text comes from `compile-reasons.ts:406-407`, which B3 owns. Because
   R15 removed exploration from `learned`, that format (exploration shown in brackets under
   `learned`) now misleads. The docs edit should wait until B3/B4 settle the explanation wording. Who
   should own it: B7 (docs), or whichever batch the orchestrator names.
2. **Golden JSON fixture edited.** The plan names `route-off-golden.spec.ts`, but that spec's
   expectations are in `pipeline/__fixtures__/route-off-golden.json` ("reads the golden fixture
   without rewriting it"). I generated the new values from the actual output through a temporary
   dump hook in the spec, which I removed afterwards. I checked that the fixture diff contains only
   the R15/R16 keys listed above. The `explanation` strings in it use the current
   `compile-reasons.ts` format. If B3 changes that format, those 4 strings need regenerating.
3. **R14 sample count reads the exact pair's evidence bucket**
   (`evidence.cell(keyFor(model, effort)).local.sampleCount`), not `pair.resolved.parts.sampleCount`
   as the plan says.
   - Why: `parts.sampleCount` can come from the model-wide (`ANY_EFFORT`) or family bucket.
     Evidence from those buckets is identical at every effort, and `low` is iterated first, so a
     lower effort could win a tie on evidence that says nothing about that effort. R14.1 requires
     "the lower-effort pair has n >= 10".
   - For lane-default, `keyFor` maps to the family profile pair bucket, which is that pair's own
     evidence.
   - Decision options: plan wording vs exact pair. Evidence: `choiceScoreCell` bucket order in
     `score.ts`. Reversible: yes, one line.
4. `cellScore` is added only on the `scoreChoice` path, as the plan says. The capped `score()`
   path (used when no `choice` is given) carries no `cellScore`. B4 should read `parts.cellScore ??
   row cell score` when it moves the row `score` to the total.

## Out-of-scope observations

- `compile-reasons.ts:406-407` (B3) renders `learned X (exploration Y, n=Z)`, which after R15 makes
  exploration look like part of `learned`. Suggest rendering exploration as its own part.
- I did not run `assemble-gate.spec.ts`, `assemble-gate.trace.spec.ts` and the other project specs.
  They may assert the exact `parts` (now with `cellScore` on the choice path) or a capped `learned`.
  The orchestrator's combined project run will show them. I did not touch `spread.ts` or
  `compile-reasons.ts`: B2 leaves the row `score` as the cell score, so their checks for scores above
  100 are not reached by this batch.
