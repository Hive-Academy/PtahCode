# Batch B5 report - Brief assembler and service wiring (Component 5)

`LR/` = `libs/backend/lane-routing/src/lib/`. Nothing is committed. Base: HEAD `92c531fe87`.

## Files changed

- CREATED `LR/brief/` (pure, no I/O, one concern per file):
  - `brief.types.ts`: `BriefInput`, `BriefPhaseFacts`, `BriefOption`, `BriefCoverage`.
  - `brief-input.ts`: `briefInputOf(GateFacts)` flattens `runGate` facts (plans, resolutions,
    coverage, gathered lanes and model-list status, seed flags, pass facts) into `BriefInput`.
  - `assemble-brief.ts`: `assembleDecisionBrief(input)`; cards, route fields, trace fields.
  - `do-args.ts` (`spawnDoOf`), `confidence-band.ts` (`limitOf`, `runnerUpOf`, `marginOf`,
    `decidedByOf`, `bandOf`, `confidenceOf`), `why.ts` (`chosenWhy`, `unavailableWhy`,
    `executorLabel`), `fallbacks.ts` (`fallbackOptionsOf`, `fallbacksOf`), `warnings.ts`
    (`chosenCardWarnings`, `reviewsIgnored`, `hasPartialLimit`, `warning`), `lanes-ledger.ts`
    (`unavailableExecutors`, `lanesLedger`, `routeWarnings`, `expiresAtOf`), `evidence-health.ts`
    (`evidenceHealth`), `preflight-wire.ts` (`toPreflightWire`).
  - `__fixtures__/reference-route.ts`: the 9-phase reference route (context.md 17:05Z lane
    states, worked-example picks, full UUID route id).
  - `trace-gate.test-support.ts` (spec-only): `decideTrace(service, args, ...)` decides a gate
    with `detail:'trace'` and reads it back as `GateResult` (`card.trace` rows).
  - Specs: `assemble-brief.spec.ts`, `do-args.spec.ts`, `confidence-band.spec.ts`,
    `fallbacks.spec.ts`.
- CREATED `libs/backend/lane-routing/src/testing/index.ts` (`@ptah-extension/lane-routing/testing`):
  `referenceRouteBriefInput`, `referenceRouteBrief`, `REFERENCE_LANES`, `REFERENCE_NOW_MS`,
  `REFERENCE_ROUTE_ID`, types `BriefInput`, `BriefOption`, `BriefPhaseFacts`.
- MODIFIED `tsconfig.base.json`: path `@ptah-extension/lane-routing/testing`.
- MODIFIED `LR/route-decide.service.ts`:
  - R7: review authors come from `reviewCoverageOf(phase, phases, resolutions).authors`
    (plus verified earlier authors). Coverage is stored per review phase and returned from
    `runGate`; `phaseContexts.earlierAuthors` receives the same covered authors.
  - R13: `runPass` takes an `order` comparator. Pass 1 uses `byStakes(stakesOf(phase))`, pass 2
    uses `stakesOf(phase, coveredPhases)`; plan order is the third key. The boolean
    `primaryCount >= MIN_OPTIONS_PER_PHASE` sort is gone (single-option plans sort last within
    equal stakes because their gap is `+Infinity`).
  - `runGate` also returns `resolutions`, `coverage`, `passes` (`PassFacts {asked, notAsked}`:
    `asked` = ids in `outcome.offered` of a sent request; `notAsked` = `outcome.questionCap` and
    `context.limited`, minus asked; both in plan order) and `usageUnreported`
    (`requests > 0 && tally.unreported`).
  - `computeGate` returns `brief(detail)`, which assembles, validates with
    `DecisionBriefSchema` (failure throws `schemaError('route decide brief failed schema', ...)`)
    and is called by `decide()` after `commit`. `decide()` now returns
    `RouteDecideOutput = PreflightResult | DecisionBrief`.
  - `decideHostGate`, `rankReminderRoster`, `rankForSpawn` and `commit` are unchanged in
    signature and keep reading `GateResult` (R20.3).
- MODIFIED `LR/pipeline/phase-plan.ts`: deleted `earlierAuthorsOf` (no callers left; grep over
  `libs/backend` finds none).
- MODIFIED `LR/pipeline/assemble-gate.ts`: `effortCheckOf` is exported (one word). The brief
  needs the same disposition for fallback pairs (R2.4); duplicating it would fork the rule.
- MODIFIED `LR/reasons/compile-reasons.ts` (coordinator decision 1) and its spec, and
  regenerated `pipeline/__fixtures__/route-off-golden.json` (see "Reason text format").
- MODIFIED `libs/backend/lane-routing/src/index.ts`: exports `type RouteDecideOutput` and
  `toPreflightWire`.
- MODIFIED specs: `route-decide.gate.spec.ts`, `route-decide.preflight.spec.ts`, and (outside
  the write set, see Deviation 2) `route-decide.rank-for-spawn.spec.ts`,
  `pipeline/route-off-golden.spec.ts`. `route-decide.reminder-roster.spec.ts` needed no edit.

## Reason text format (final, for B7's docs example)

1. The chosen `reason` prints the candidate total, the same number as the row `score` (R15.1):
   `score ${prior + learned + exploration + preference + limit + override}` when parts exist,
   else the scored value. Golden: `score 67` -> `score 60`, `score 64` -> `score 59`.
2. Exploration is its own part, outside `learned` (R15.3):
   `prior 50 (neutral), learned +0 (n=0), exploration +5, preference +0, limit -5`.
   `learned +X (n=N)` appears when the sample count is known, else `learned +X`; the
   `exploration` piece appears only when the part is set. The old
   `learned +0 (exploration +5, n=0)` is gone everywhere (12 golden strings, 1 spec string).
   The docs JSON example in `agent-orchestration.md` must use this format and `learned: 0`.

## Acceptance -> specs

| Req | Spec |
|---|---|
| R1.1 | `assemble-brief.spec.ts` "carries no trace field in brief mode"; `route-decide.gate.spec.ts` "returns the brief by default with no trace field and valid against its schema" (end to end through `decide()`) |
| R1.2 | `assemble-brief.spec.ts` "keeps every brief value identical in trace mode and adds the trace"; gate spec "stores the same route records for a brief and a trace call, and the same brief values" |
| R1.5 | `assemble-brief.spec.ts` "fits the 12,288-byte budget minified" (asserts `Buffer.byteLength(JSON.stringify(brief)) <= 12288` on the reference fixture; the measured byte count is in the assertion object) |
| R2.1, R2.2, R2.4, R2.5 | `do-args.spec.ts` (lane args, Ptah CLI `ptahCliId`+`modelTier`, lane-default model and unsent effort omitted, subagent `Agent` without route, child-session `ptah_session_start {model, effort}`); schema-compat against `AgentSpawnArgsSchema`/`SessionStartArgsSchema` is B6's `route-brief.contract.spec.ts` |
| R3 | `assemble-brief.spec.ts` "names the decisive factor in every why within 160 characters" (+ exact plan `why`); unavailable `why` counts per rule in "projects an unavailable row ..." |
| R4 | `confidence-band.spec.ts` `bandOf` table (incl. n=18 margin 8 unknown evidence -> high), "band ignores model confidence (R4.3)", decidedBy precedence; `assemble-brief.spec.ts` "derives the band ..." and "is deterministic over two runs (R4.4)" |
| R5 | `fallbacks.spec.ts` "at least one fallback whenever two or more are eligible", "gives none ... with one eligible candidate", AD12 `on` table, distinct executors and route phase, near-limit |
| R6 | `assemble-brief.spec.ts` card-warning cases (`independence-weakened`, `reviews-ignored`, `model-proposal-rejected`, `effort-not-sent`, `lane-default-model`, `cold-evidence`, `decided-by-rotation`, `limit-unknown` "no usage source", `partial-limit`, `question-cap`); route warnings in the R9 case |
| R7.2a / R7.5 / R7.6 | `assemble-brief.spec.ts` "shows review coverage and reviewer family" and the warnings case; gate spec "finalizes review proposals ... never forbids an earlier reviewer (R7.3)", "accepts a review pin on the family an earlier review picked (R7.3)" (service wiring) |
| R8 | `assemble-brief.spec.ts` "lists whole-executor exclusions once and never the partially limited lane" (claude/copilot/cursor/pi; antigravity cards carry `partial-limit`); schema R8.1 check runs on every parse |
| R9 | "builds the lane ledger and the concentration warning" (codex 3 phases, window, antigravity `modelsAtLimit`, `near-limit-concentration` "3 primaries at weekly 91%") |
| R10 | "reports cold pairs and never suggests a review experiment" |
| R11.1-11.2 | "prefills the report and the learning contract"; `OutcomeReportArgsSchema` compat is B6 |
| R12 | "carries route identity, lifetime and the decision model"; "caps expiresAt at the reset of a chosen near-limit lane" |
| R13 (end to end) | gate spec "asks the heaviest phases first in each pass and lists the rest as not asked (R13)": pass 1 asks plan (8000) and implement (12000), caps tests; pass 2 asks plan-review (covers plan 8000) and code-review (covers implement 12000), caps design-review (1000); `notAsked` cards carry `question-cap`. Units in B4's `question-order.spec.ts` |
| R18.1 (wire) | `route-decide.preflight.spec.ts` "treats a low reported confidence ..." asserts `value` (a DEPTHS member) and `threshold`, and that `toPreflightWire` drops `option`; brief R1.1 test asserts no `"option"` key |
| R20.3 | gate spec record-equality test; `route-decide.reminder-roster.spec.ts` and `decideHostGate` tests pass unchanged |

### Parity map (R20.4, test plan 9)

The three named parity specs pass: `do-args.spec.ts` "no modelTier on non-Claude system CLI cards
(R2.5)", `confidence-band.spec.ts` "band ignores model confidence (R4.3)", `fallbacks.spec.ts`
"at least one fallback whenever two or more are eligible".

| Parity row (keep/move) | Spec |
|---|---|
| `stage` | gate spec brief tests (`DecisionBriefSchema` literal) |
| `routeId` + `do.args.route` | `assemble-brief.spec.ts` schema/identity case; `do-args.spec.ts` |
| `roster[]` -> `phases[]` | "passes the brief schema and carries one card per phase in order" |
| `overallSource` -> `decidedBy.mode` / trace | R12 case; R1.2 case (trace top level) |
| `overallConfidence` (move) | R1.2 case (trace only) |
| `excluded[]` (move) | R1.2 case (trace), R8 case (`unavailable[]`) |
| `reasons[]` (move) | R1.2 case (trace); R9 case (typed route warnings) |
| `usage.requests/inputTokens/outputTokens/costUsd` | R9 case (`outputTokens: null` when unreported); R1.2 case (`costUsd` trace only) |
| `phaseId`, `status`, `executor.*`, `model`, `taskKind`, `source` | `do-args.spec.ts`; R11 case; card shape cases |
| `executor.family` | R7.5 case |
| `tier` | `do-args.spec.ts` "no modelTier on non-Claude system CLI cards" |
| `effort` / `effortCheck` | `do-args.spec.ts` R2.4 case; "names the effort not sent ..." |
| `provenance` (`lane-default`) | "names the effort not sent and the lane default model" |
| `score` (move, total) | B4 row-score specs; reason format above |
| `confidence` (model self-report, move) | `confidence-band.spec.ts` R4.3 |
| `fallbackCause` (move) | R12 case (`question-cap`), warnings case (`model-proposal-rejected`) |
| `modelProposal` (move, decoded) | preflight spec R18.1; warnings case |
| `reason` / `explanation` (move) | R1.2 case (trace row carries them); `why` cases |
| `candidates[]`, `traceOmitted` (move) | B6 compaction spec (out of B5 scope) |
| Runner-up / alternatives | `fallbacks.spec.ts` |
| Unavailable `status`, `exclusionReason`, `excludedBy` counts, `pinRule`, `needsDisclosedFallback`, `source`, nulls | "projects an unavailable row with exclusion counts and no action" (+ schema invariants) |

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| `BriefInput` is a flattened facts object; `briefInputOf` adapts `runGate` facts (C4 listed plans/resolutions/gathered directly) | pass `PhasePlan`/`GatheredCall` to the assembler | A hand-built reference fixture needs `PhasePlan`, `SpreadResult`, `CandidateScore`, `PhaseConstraintResult`; the flat facts keep the fixture small and the assembler free of pipeline types. Same projection, same values | yes |
| `decide()` returns `PreflightResult | DecisionBrief`; pre-flight wire projection is `toPreflightWire`, applied by the MCP handler (B6) | return `PreflightWire` from `decide()` (plan) | `host-routing.coordinator.ts:687,780-781` (rpc-handlers) reads `modelProposal.option` from `decide()` for calibration and feeds the reuse cache; R20.3 says internal consumers keep the internal shape; rpc-handlers is outside B5 | yes |
| `decidedBy: 'model-choice'` only when `resolution.modelRefined` (the model picked another option than the ranking) | every `source: 'model'` card | worked example: implement `source: model`, decidedBy `evidence` ("decision model agreed") | yes |
| Phase-kind subagent `subagent_type` = `role ?? phaseKind` (A2) | mark unavailable | keeps `subagent:<type>` equal to the candidate id, so R8.1's schema check stays exact; never empty | yes |
| Child-session `do` sends `model`/`effort` (A5) | drop them | `SessionStartArgsSchema` accepts both (`session-tool-args.schema.ts:66-67`) | yes |
| Effort not sent (A1) = `not-in-native-list`, `lane-takes-no-effort`, `fallback-refused`, `cli-has-no-effort-flag` | only `not-in-native-list` | `EFFORT_DISPOSITIONS` comments (`lane-native-values.types.ts:12-22`) | yes |
| `modelsAtLimit` = at-limit pool keys, `window` = their labels (A8) | label patterns | keys are stable ids (`claude-gpt`); labels name the window | yes |
| `reviews-ignored` detail = the ignored id (not `lane`) | `lane` field | ids are allowed in details (R6.9); `lane` is for lanes | yes |
| `seed-unmatched` carries no `detail` | copy `catalogReason` | `catalogReason` is host text but may include model ids; R6.9 keeps details to ids/enums/numbers | yes |

## Behaviour changes

- `ptah_route_decide` gate calls now get the Decision Brief from `decide()`; `detail:'trace'`
  adds `card.trace` and the trace top-level fields. Wire compaction is still B6.
- R7 is live: a review no longer forbids the family of an earlier review (two gate expectations
  updated: the code review may now pick, or pin, the document reviewer's family).
- R13 is live: questions go to the highest-stakes phases first in each pass.
- The reason clause `score N` now equals the row `score`; exploration prints as its own part.

## Deviations

1. **vscode-lm-tools and rpc-handlers typecheck fail in a B6 file.**
   `namespace-builders/route-namespace.builder.ts:64` declares
   `decide(...): Promise<RouteDecideResult>`; `:206` now receives `Promise<RouteDecideOutput>`
   (TS2322). rpc-handlers fails on the same line through its import graph. B6 owns that file
   and must change the interface to `RouteDecideOutput`, run `toPreflightWire` on pre-flight
   results, and retarget compaction to `phases[i].trace`. I did not edit it (coordinator
   constraint).
2. **Spec edits outside the write set**, caused by the `decide()` return change:
   `route-decide.rank-for-spawn.spec.ts` (2 calls) and `pipeline/route-off-golden.spec.ts`
   (1 call) now call `decideTrace(...)`; no expectation changed in either. The golden JSON and
   `compile-reasons.spec.ts` edits are covered by coordinator decision 1.
3. `assemble-gate.ts`: `effortCheckOf` exported (see Files).
4. The B4 report's `GateArgs`/plans-based `BriefInput` (C4) became the flat facts input
   (Decisions row 1).

## Exported names for B6/B7/B8

- Barrel `@ptah-extension/lane-routing`: `type RouteDecideOutput`, `toPreflightWire(result)`,
  plus B1's `DecisionBriefSchema`, `RouteDecideWireSchema`, `DecisionBrief`, `BriefCard`, etc.
- `@ptah-extension/lane-routing/testing`: `referenceRouteBrief(detail?)`,
  `referenceRouteBriefInput(detail?)`, `REFERENCE_LANES`, `REFERENCE_ROUTE_ID`,
  `REFERENCE_NOW_MS`, types `BriefInput`, `BriefOption`, `BriefPhaseFacts`.
- B8 (`recent-usage-limit`): add the warning in `LR/brief/warnings.ts` `laneWarnings` from
  `LaneCandidate.recentLimit`; `limitOf` already returns `near` for a near-limit lane, which
  makes the band low.
- B7: reason format above; `decideTrace` in `LR/brief/trace-gate.test-support.ts` is the spec
  helper for reading rows.

## Verification

- `npm run verify -- --related -p @ptah-extension/lane-routing`, once. Log
  `.ptah/tmp/brief-b5-related.log`; Jest output copied from the Nx cache to
  `.ptah/tmp/brief-b5-related-jest.log`. Result: exit 1, "Test Suites: 1 failed, 1 skipped,
  60 passed, 61 of 62 total; Tests: 1 failed, 8 skipped, 1421 passed, 1430 total". The one
  failure is the known `route-decide.gate.spec.ts` "produces the documented R2 review ranking and
  deciding factor"; its diff is only the docs JSON example (`learned 5 -> 0` and the explanation
  string in the new reason format). B7 fixes the docs.
- After that run I added the unavailable-card case and the `pinRule` clause in
  `unavailableWhy`; focused re-run (under the lock) of the 4 brief specs + gate spec:
  "Tests: 1 failed, 150 passed, 151 total" (same known failure). Log
  `.ptah/tmp/brief-b5-final.log`.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/lane-routing,@ptah-extension/vscode-lm-tools,@ptah-extension/rpc-handlers`,
  once. Log `.ptah/tmp/brief-b5-lint.log`. Result: exit 1, "6 tasks: 4 succeeded, 2 failed".
  Lint passed for all three projects and lane-routing typecheck passed. vscode-lm-tools and
  rpc-handlers typecheck fail with the single TS2322 at
  `route-namespace.builder.ts:206` (Deviation 1, B6).
- `npx eslint` on `LR/brief`, the service, `compile-reasons.ts`, `phase-plan.ts` and the testing
  entry: 0 errors, 2 `max-lines` warnings (`compile-reasons.ts` 814 lines, already over before;
  `route-decide.service.ts` 933 counted lines, was over before at 942 physical lines). Log
  `.ptah/tmp/brief-b5-eslint.log`.

## Out-of-scope observations

- `route-decide.service.ts` is over `max-lines`; `runGate` could move its R7/R13 pass wiring
  into a `pipeline/` helper in a later split.
- `phaseContexts` and the final review `storePass` recompute coverage after earlier reviews
  resolve, while the pass-2 question used coverage from before; with an explicit
  `reviews:[<earlier review>]` the asked plan and the stored plan can differ. This predates B5
  (it was the same with `earlierAuthorsOf`).
- `compile-reasons.spec.ts:1208` builds parts that do not sum to its stated total (92 vs 87);
  only the wording changed there.
