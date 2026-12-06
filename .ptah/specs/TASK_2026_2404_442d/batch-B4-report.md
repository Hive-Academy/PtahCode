# Batch B4 report - Pipeline fixes (Component 3)

`LR/` = `libs/backend/lane-routing/src/lib/`. Nothing is committed.

## Files changed

- CREATED `LR/pipeline/review-coverage.ts` (R7). `reviewCoverageOf(phase, phases, resolutions)`
  returns `{covers, ignored, authors}`.
  - With `phase.reviews`, it covers each listed id that is earlier in plan order and resolved
    `chosen`. Every other listed id goes to `ignored` in the order given: a later id, the review's
    own id, or an id that was not chosen (R7.2a).
  - Without `reviews`, it covers every earlier non-review phase (`isReviewPhase`) that resolved
    `chosen` (R7.2). It never covers an earlier review phase implicitly (R7.3).
  - `authors` are the `KnownPhaseExecutor`s of `covers`. The function never throws.
- CREATED `LR/pipeline/question-order.ts` (R13.1).
  - `stakesOf(phase, covered = [])` returns `max(own weight ?? 0, ...covered weights ?? 0)`.
  - `questionGap(plan)` is the gap between the two highest in-band option scores of
    `laneQuestion(plan)`. It is `+Infinity` when the plan has fewer than two in-band options.
  - `byStakes(stakes, planOrder)` is a comparator: stakes descending, then gap ascending, then
    position in `planOrder`. Gaps are cached per comparator.
- MODIFIED `LR/pipeline/phase-plan.ts`.
  - R14 wiring: `choice.effortFloor = policy.effort` when the phase kind is in
    `EFFORT_FLOOR_PHASE_KINDS` and the effort is not fixed by a pin or a rule `set.effort` (R14.5).
    `effortFixed` is now a local and its value is unchanged.
  - R18.1: `ChosenResolution.proposal` is now `{option, value, confidence, threshold}`.
  - R17: `computeLaneOfferDispositions(plan, outcome, chosenId?)`. After a request is sent, the
    chosen id is recorded `offered: true` and is never given a `prunedCause`.
  - `earlierAuthorsOf` is kept unchanged with an `@deprecated` JSDoc. B5 deletes it.
- MODIFIED `LR/pipeline/phase-resolve.ts` (R18.1). A rejected answer's proposal goes through the
  new `decodeProposal`, which sets `value = laneId + '/' + model` of
  `offered[optionIndex(option)]` (null when the label is out of range) and
  `threshold = CONFIDENCE_THRESHOLD`.
- MODIFIED `LR/pipeline/assemble-gate.ts`.
  - R17: `computeLaneOfferDispositions` receives the chosen id. `pushExcluded` takes `chosenId`
    and skips it for both constraint exclusions and pruned rows (defence in depth).
  - R15.1: the chosen row `score` is `effectiveTotal(selected)`. The cell score stays in
    `parts.cellScore` on the choice path (B2).
  - The `modelProposal` pass-through now carries `value` and `threshold`, and the schema accepts
    them (B1).
- MODIFIED `LR/pipeline/model-refine.ts`: a comment only (R13.3). It records that `input.phases`
  arrive in stakes order and that the stable filter and the slice give the same cut as `runPass`.
- Specs:
  - CREATED `pipeline/review-coverage.spec.ts` and `pipeline/question-order.spec.ts`.
  - MODIFIED, in the write set: `pipeline/phase-plan.spec.ts`, `pipeline/assemble-gate.spec.ts`,
    `pipeline/model-refine.spec.ts`, `pipeline/live-model-options.spec.ts` and
    `route-decide.rank-for-spawn.spec.ts`.
  - MODIFIED, outside the write set (see Deviation 1): `pipeline/route-off-golden.spec.ts`,
    `pipeline/__fixtures__/route-off-golden.json` and `route-decide.gate.spec.ts`.
  - `assemble-gate.trace.spec.ts` passes unchanged and needed no edit.

## Acceptance -> specs

| Req | Spec |
|---|---|
| R7.1 | `review-coverage.spec.ts` "covers exactly the listed earlier chosen phases (R7.1)" (`reviews:['implement','tests']` -> authors codex, opencode) |
| R7.2 | "covers every earlier non-review chosen phase when reviews is absent (R7.2)" (plan=codex, implement=codex, tests=opencode -> families {codex, opencode}); `phase-plan.spec.ts` "collects chosen earlier non-review authors ..., never previous reviews (R7.2, R7.3)" |
| R7.2a | "ignores a later, a self and a non-chosen reviews id (R7.2a)" (`ignored` = `['later','code-review','tests']`); "skips an earlier phase that is not resolved chosen" |
| R7.3 | "never covers an earlier review phase implicitly (R7.3)" (plan-review=grok is not covered) |
| R7.4 | "keeps a non-author family eligible for the review (R7.4)": `constrainPhase` with `coverage.authors` forbids exactly codex and opencode, and grok stays eligible; `live-model-options.spec.ts` "excludes the implementer lane from review after either model choice" (now built from `reviewCoverageOf(...).authors`) |
| R13.1 | `question-order.spec.ts`: "asks implement (12000) before plan (8000) and caps the third phase in pass 1"; "orders pass-2 reviews by the weight of the phases they cover" (plan-review covers plan 8000, code-review covers implement 12000, design-review weight 1000 -> code-review, plan-review asked, design-review capped); "breaks equal stakes by the smaller gap, then by plan order"; "keeps plan order when stakes and gaps tie"; `stakesOf` / `questionGap` units |
| R13.3 (unit) | `model-refine.spec.ts` "caps the same phases as the stakes-ordered caller cut (R13.3)": `runLaneRequest` on `byStakes`-ordered questions sends `['implement','plan']` and caps `{'tests'}`, which equals the caller's `slice(DECISION_QUESTIONS_PER_CALL)` |
| R14 wiring / R14.1 / R14.5 | `phase-plan.spec.ts` "sets the policy effort as the floor for %s (R14.1)" (7 kinds); "sets no floor for other kinds, a pin or a rule effort (R14.5)" |
| R14.7 | `route-decide.rank-for-spawn.spec.ts` "stores %s spawn facts at the policy effort floor on thin lower-effort evidence (R14.7)". The setup has 2 delivered `low` runs and 12 failed `high` runs. A `document-review` spawn stores `effort: 'high'` (the policy). The `implement` control, which has no floor, still picks `low` |
| R15.1 | `assemble-gate.spec.ts` R17 cases assert `row.score === trace total`; `live-model-options.spec.ts` "assembles a selected alternate ..." (score 75 == `selectedScore.total`, the cell score is 70); expectation edits in rank-for-spawn, route-off-golden and gate specs |
| R15.3 / A3 | `phase-plan.spec.ts` "keeps every ranked total equal to the sum of its parts after ordering (R15.3, A3)", with a call preference so the spread writes `preference`. It passes, so `orderScored` is unchanged (A3 confirmed) |
| R17 | `assemble-gate.spec.ts` "never excludes the chosen ranking pick the model was not offered (option-cap / payload-fit, R17)". The setup has 5 in-band lanes and a `low-confidence` answer, with the ranking pick outside the offer (option cap at width 4, payload-fit at width 2). Without `chosenId` the pick gets that `prunedCause`. With it, the pick is in no `excluded` entry and appears once in the trace, as `chosen`. Also covered by `model-refine.spec.ts` (`computeLaneOfferDispositions(..., 'fifth')` -> `offered: true`) |
| R18.1 (gate rows) | `phase-plan.spec.ts` "decodes a rejected proposal into executor/model and its threshold (R18.1)" (`o2` -> `<lane>/<model>`, `o9` -> `null`); `assemble-gate.spec.ts` R17 cases assert `row.modelProposal = {option:'o1', value:'<lane>/<model>', confidence:0.2, threshold:0.5}` |

## Behaviour changes

- R7: the coverage function exists, but the service does not use it yet. `route-decide.service.ts`
  still calls `earlierAuthorsOf`, which also covers earlier reviews. Picks change only when B5
  rewires the service.
- R13: there is no runtime change until B5 replaces the boolean sort in `runPass` with
  `byStakes`.
- R14: this is live now on both the gate and `rankForSpawn` paths. A plan, architecture, batch,
  review, document-review, visual-review or completion phase no longer picks a lower effort than
  the policy effort, or explores one, unless that exact pair has at least 10 runs. A pin or a
  routing rule with `set.effort` is not floored.
- R15.1: this is live now. The chosen row `score` is the candidate total, so it can be below the
  cell score (limit -5) or above 100 (preference). The reason text still prints `score <cell>`
  (see the out-of-scope observations).
- R17: this is live now. A ranking fallback after a rejected or invalid answer never lists its pick
  under `excluded` as `pruned`.
- R18.1: this is live now. Gate rows carry `modelProposal.value` and `threshold`.

## Decisions

- **The chosen id is marked offered only when a request was sent.** The options were to always
  record `offered: true` (the plan's wording) or to do so only after a send. When nothing was sent,
  every row is already `offered: false` with no `prunedCause`, so R17 already holds. Recording
  `offered: true` there would be false, and it would break the existing "no dispatch" expectation
  (`phase-plan.spec.ts`). The change is reversible.
- **`byStakes` takes an explicit `planOrder`** rather than relying on sort stability. This makes the
  third tie-break explicit in the API. Because `Array.prototype.sort` is stable, an unlisted id
  keeps its input order. B5 passes `plans.map((p) => p.phaseId)`.
- **`stakesOf` takes the covered weights as an argument** instead of the plan's
  `stakesOf(plan)`. `PhasePlan` does not know what it covers. B5 computes
  `reviewCoverageOf(...).covers` and maps the ids to phase weights.
- **`ChosenResolution.proposal.value` and `threshold` are required.** They are not optional,
  because the gate path now always sets them. `ModelProposalSchema` keeps them optional for
  pre-flight and older records (B3 note). B5 can make them required on the schema.

## Deviations

1. **Expectation edits in 3 files outside the B4 write set.** The R15.1 row-score change (a B4
   source change) broke one exact row-score assertion in each file. The brief says any other
   failure is mine, so I changed only those numbers:
   - `pipeline/route-off-golden.spec.ts:405,457` guards: 67 -> 60, 64 -> 59.
   - `pipeline/__fixtures__/route-off-golden.json`: the same two `"score"` values.
   - `route-decide.gate.spec.ts` "performance-backed gate routing": 90 -> 85.

   Each new value equals that candidate's `total`, which the same spec already asserts. No other
   line in these files changed. `route-decide.gate.spec.ts` belongs to B5 and the golden files to
   B2.
2. `earlierAuthorsOf` is kept (as the brief requires), marked `@deprecated`. `ptah_lsp_references`
   was not needed: the spec callers were found with a grep, and both now use `reviewCoverageOf`.
   The only remaining caller is `route-decide.service.ts:67,595`.

## Exported names for B5/B6

- `reviewCoverageOf(phase, phases, resolutions): ReviewCoverage` and the `ReviewCoverage` type
  `{covers, ignored, authors}` (`LR/pipeline/review-coverage.ts`). For the R7 wiring,
  `authorsFor = [...verifiedEarlierAuthors, ...coverage.authors]`. `ignored` feeds the
  `reviews-ignored` warning, and `covers` plus the author families feed the card `reviews` block.
- `stakesOf(phase, covered?)`, `questionGap(plan)` and `byStakes(stakes, planOrder)`
  (`LR/pipeline/question-order.ts`). In `runPass`, replace the boolean sort with
  `sendable.sort(byStakes(stakes, plans.map((p) => p.phaseId)))`. Pass 1 uses
  `stakesOf(plan)`. Pass 2 uses `stakesOf(plan, coverage.covers.map(id -> phase))`.
- `computeLaneOfferDispositions(plan, outcome, chosenId?)` takes a new third parameter.
- `ChosenResolution.proposal` is now `{option, value: string|null, confidence, threshold}`.
- `PhasePlan.choice.effortFloor` is set for the floor kinds. `rankForSpawn` already inherits it
  through `plan.choice` (`route-decide.service.ts:348,351`), so B5 needs no extra wiring for R14.7.
- None of these names is in the lib barrel (`src/index.ts`). They are lib-internal, like their
  siblings.

## Verification

- Focused jest, run under the lock on the 8 B4 specs (review-coverage, question-order, phase-plan,
  assemble-gate, assemble-gate.trace, model-refine, live-model-options, rank-for-spawn):
  "Test Suites: 8 passed, 8 total; Tests: 125 passed, 125 total". Log: `.ptah/tmp/b4-jest.log`.
- `npm run verify -- --related -p @ptah-extension/lane-routing`, run once. Log:
  `.ptah/tmp/brief-b4-related.log`; the Jest output copied from the Nx cache is in
  `.ptah/tmp/brief-b4-related-jest.log`. Result: exit 1, "Test Suites: 3 failed, 1 skipped,
  54 passed, 57 of 58 total; Tests: 5 failed, 8 skipped, 1377 passed, 1390 total". The 5 failures:
  - the 2 known failures: `route-decide.gate.spec.ts` "produces the documented R2 review ranking
    and deciding factor" (B7) and `route-decide.preflight.spec.ts` "treats a low reported confidence
    as a skill-table fallback and keeps the label" (the `:449` proposal shape, B5);
  - 3 caused by R15.1, fixed afterwards (Deviation 1): gate "performance-backed gate routing" and
    route-off-golden `ranking-implement` / `ranking-configured`.
- Re-check of the two edited suites (focused jest, under the lock):
  `route-off-golden.spec.ts` + `route-decide.gate.spec.ts` gave "Tests: 1 failed, 115 passed,
  116 total". The one failure is the known R2-docs case, whose diff is still only
  `learned 5 -> 0` and its explanation text. Log: `.ptah/tmp/b4-jest2.log`.
  I did not re-run the full `--related` target, per the run-once rule.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/lane-routing`: exit 0, "2 tasks: 2
  succeeded". Log: `.ptah/tmp/brief-b4-lint.log`. The only later edits were the two comment and
  number edits in `route-off-golden.spec.ts`.
- `npx eslint` on the 15 changed source and spec files gave 0 errors and 1 warning:
  `assemble-gate.ts` `max-lines` (761 counted lines, maximum 700). The file was already over the
  limit before B4 (806 physical lines); B4 added 6 lines. Log: `.ptah/tmp/b4-eslint.log`.

## Out-of-scope observations

- The compiled `reason` still prints `score <cell score>` (from `chosenFactsOf`, `score:
  selected.score`). The row `score` is now the total, so the two numbers can differ in one row,
  for example "score 67" in the reason beside `score: 60`. Either `chosenFactsOf` passes the total
  (this changes the golden reasons), or the reason labels the number as the cell score. The brief
  (B5) or reasons owner should decide.
- `chosenFactsOf` still passes `modelProposalOption` (the opaque label) into the reasons. R18.1
  allows the label only in trace mode, so the brief projection (B5) must not surface it.
- Only the choice path sets `parts.cellScore`. On the legacy path (no evidence) the row parts have
  no named cell score, so R15.1's "cell score remains available" holds only when performance
  routing is on.
