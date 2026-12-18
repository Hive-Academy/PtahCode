# Decision model scoring implementation

Worktree branch `feat/gemini-decision-scoring` on the Gemini Decision 2 endpoint changes. All 442 focused tests passed across 16 suites. Both final TypeScript checks passed. ESLint exited successfully with one warning.

## 1. Confidence and ranking

The common choice validator gates refinement on `(N * p_max - 1) / (N - 1)`. One option or missing evidence yields no confidence signal. Legacy values below chance clamp to zero. A valid complete probability map can supply a missing confidence. Its keys must match the offered options, its values must be finite probabilities, and the selected option must be a maximum. Total mass and any reported confidence must agree within 1e-5. Incomplete maps cannot reweight candidates. System One already had optional probability and confidence fields. The Gemini adapter carries validated evidence through the same pipeline.

`CONFIDENCE_THRESHOLD = 0.5` accepts half the available lift above chance, inclusive. This requires 0.75 raw confidence for two options and 0.625 for four. A binary answer at 0.60 now falls back with a 0.20 proposal. This is an initial calibration based on the option count. Rejected proposals carry normalized confidence into route records and the session minimum. Accepted answer traces retain the provider probability.

For accepted complete maps, each offered option gets a local score adjustment of `PROBABILITY_SHIFT_WEIGHT * (p_i - 1/N)`. The weight is half the five-point closeness band, or 2.5 points. The maximum pairwise change is therefore 2.5 points. This can resolve close calls while preserving a larger lead. Only the final eligible lane/model options participate. No score is persisted or added to the candidate pool. Pins, floors, health, limits, eligibility and existing caps still apply. Ties preserve option order. When the original ranking beats the model choice, its result does not inherit the model's maximum probability. Without a usable distribution the single-choice path remains available.

## 2. Failure classification

The upstream HTTP, limit-state and bounded regex classifiers stay first. Direct quota and timeout signals also short-circuit classification. The existing failure input exposes only selected metadata, including failureKind. All questions use that same bounded state. No raw logs, new free-text input or model-controlled actions were introduced. Request limits, deadlines and transport guards remain in effect.

Gemini native receives one request with four independent affirmative noul questions. The response requires the expected keys and valid noul values in [0, 1]. Decisions use P(true) directly. A malformed or incomplete result leaves the failure unclassified. The strict cutoff `NOUL_THRESHOLD = 0.8` favors specificity because a capability label can affect lane quality. Exactly 0.8 does not qualify. Specific capacity causes take precedence when independent signals overlap.

| First qualifying predicate | Stored result |
| --- | --- |
| rate_limit | usage-limit |
| auth | auth |
| infra | infrastructure |
| capability | bad-output |
| None | Unclassified |

Non-noul endpoints retain the existing five-choice classifier with normalized confidence gating. The sole shared change adds `infrastructure` to the stored failure class union and schema. There was no generic value for an outage. Using a specific timeout would record a cause we do not know. The matrix treats infrastructure as a capacity failure and excludes capacity failures from quality penalties, including missing deliverables.

## 5. Combined pre-flight and phase decisions

Where the gate has phases and needs classification, the first fitting lane request includes the existing task type and depth questions. This covers the host gate and confirmed session cache misses. Fixed questions count toward the payload limit and share the call's usage. They preserve the two-phase cap. Each pre-flight field independently uses the existing skill-table fallback on weak evidence. The host can read the combined result and a confirmed session can reuse it without another request. A revision and settings check prevents a late response from repopulating an invalidated cache or overwriting a concurrent result.

A key collision or oversized payload can send lanes alone. A separate pre-flight request runs when needed and the remaining budget permits it, including for all-pinned phases. Host gates retain a one-request budget and session gates retain the two-request limit. Standalone pre-flight remains available before phases are known. Gate inputs still supply the task type and depth used to establish policy and eligibility.

## Coverage added or updated

- Phase planning and refinement cover the binary gate, equality at 0.75, singleton confidence, probability-only answers, missing evidence, close and wider score gaps, and an outside-band candidate.
- Failure tests cover deterministic bypass, independent Gemini predicates, the strict cutoff, overlapping causes, malformed results and legacy choice fallback. Matrix tests cover capacity exclusion.
- Gate, pre-flight and scope tests cover normalized proposals, one request for phases plus classification, weak depth fallback, pinned phases, colliding keys and session reuse. Cache tests cover stale and concurrent writes.

## Changed files

- `libs/backend/lane-routing/src/lib/decision-model/gemini-decision.ts`
- `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts`
- `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts`
- `libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts`
- `libs/backend/lane-routing/src/lib/matrix/local-derivation.ts`
- `libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts`
- `libs/backend/lane-routing/src/lib/matrix/outcome-figures.ts`
- `libs/backend/lane-routing/src/lib/pipeline/answer-validation.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-call.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-refine.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts`
- `libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.service.ts`
- `libs/backend/lane-routing/src/lib/routing-constants.ts`
- `libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.spec.ts`
- `libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.ts`
- `libs/backend/lane-routing/src/lib/scope/scope-check.service.spec.ts`
- `libs/shared/src/lib/types/lane-outcome.types.ts`
- `.ptah/specs/TASK_2026_2528_9e14/implement-report.md` (this report)

## Focused verification

Commands ran from the worktree root, one at a time. The table records every invocation in order. Repeated command IDs refer to the same exact command below.

| Run | Command | Result |
| --- | --- | --- |
| 1 | C1 | Failed. One gate return omitted batchedPreflight. Added the field. |
| 2 | C2 | Failed. 331 passed and 10 assertions used old confidence expectations. Updated fixtures and proposal expectations. |
| 3 | C3 | Passed. 182 tests in 3 suites. |
| 4 | C1 | Passed. |
| 5 | C4 | Failed. Replaced the restricted literal event name in a test with the project constant. |
| 6 | C5 | Failed. 428 passed and 3 route-off golden tests exposed a change in accepted answer traces. Preserved provider probabilities on accepted traces and kept the golden files unchanged. |
| 7 | C5 | Passed. 434 tests in 15 suites. |
| 8 | C1 | Passed. |
| 9 | C6 | Passed with the lint limitations below. |
| 10 | C7 | Passed. |
| 11 | C8 | Passed. 442 tests in 16 suites including the cache race cases. |
| 12 | C1 | Passed. |
| 13 | C7 | Passed. |
| 14 | C9 | Passed with the lint limitations below. |

### C1

```sh
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
```

### C2

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-call.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/decision-model/gemini-decision.spec.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts
```

### C3

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts
```

### C4

```sh
npx eslint libs/backend/lane-routing/src/lib/routing-constants.ts libs/backend/lane-routing/src/lib/pipeline/answer-validation.ts libs/backend/lane-routing/src/lib/pipeline/model-call.ts libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts libs/shared/src/lib/types/lane-outcome.types.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts libs/backend/lane-routing/src/lib/decision-model/gemini-decision.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/scope/scope-check.service.spec.ts
```

### C5

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-call.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/decision-model/gemini-decision.spec.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts libs/backend/lane-routing/src/lib/scope/scope-check.service.spec.ts libs/backend/lane-routing/src/lib/task-kind/decision-model-task-kind-classifier.spec.ts libs/backend/lane-routing/src/lib/decision-model/system-one.client.spec.ts libs/backend/lane-routing/src/lib/decision-model/decision-caller.spec.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/pipeline/preflight-answer.spec.ts
```

### C6

```sh
npx eslint libs/backend/lane-routing/src/lib/routing-constants.ts libs/backend/lane-routing/src/lib/pipeline/answer-validation.ts libs/backend/lane-routing/src/lib/pipeline/model-call.ts libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts libs/shared/src/lib/types/lane-outcome.types.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts libs/backend/lane-routing/src/lib/decision-model/gemini-decision.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/scope/scope-check.service.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts
```

### C7

```sh
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

### C8

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-call.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/decision-model/gemini-decision.spec.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts libs/backend/lane-routing/src/lib/scope/scope-check.service.spec.ts libs/backend/lane-routing/src/lib/task-kind/decision-model-task-kind-classifier.spec.ts libs/backend/lane-routing/src/lib/decision-model/system-one.client.spec.ts libs/backend/lane-routing/src/lib/decision-model/decision-caller.spec.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/pipeline/preflight-answer.spec.ts libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.spec.ts
```

### C9

```sh
npx eslint libs/backend/lane-routing/src/lib/routing-constants.ts libs/backend/lane-routing/src/lib/pipeline/answer-validation.ts libs/backend/lane-routing/src/lib/pipeline/model-call.ts libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts libs/shared/src/lib/types/lane-outcome.types.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.ts libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts libs/backend/lane-routing/src/lib/decision-model/gemini-decision.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/scope/scope-check.service.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.ts libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.spec.ts
```

## Open risks and limits

- Tests used mocks only. The confidence and noul cutoffs and the shift weight need validation against observed provider calibration. Metadata-only failure evidence can leave ambiguous cases unclassified.
- Older readers with a closed stored-class schema may reject the new infrastructure value. Deploy compatible readers with the writer.
- A standalone pre-flight already completed before phases are known cannot be combined retroactively. No host coordinator, provider CLI, platform-cli, cli-engine or renderer code changed.
- Final ESLint reported the existing file-length limit on route-decide.service.ts (988 lines, limit 700). The Nx module-boundary rule skipped because there was no cached project graph. No Nx, build, end-to-end, live-provider or workspace-wide checks ran.
