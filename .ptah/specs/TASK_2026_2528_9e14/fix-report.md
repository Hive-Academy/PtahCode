# Gemini decision scoring fix round

Checked the review against the merged worktree and the supplied wire research, including the AI Studio disagreement on noul criteria. All ten findings were valid. The merged shared infrastructure class and scoring exclusions remain unchanged. Changes are confined to lane-routing and this report.

## Findings and regression coverage

| Finding | Verdict | Changes and evidence |
| --- | --- | --- |
| 1 | Valid | In decision-model-failure-classifier.ts each affirmative cause is in its own instructions with true and false conditions and a data-only boundary. NoulQuestion in gemini-decision.ts allows omission of criteria. The classifier spec checks all four serialized predicates, polarity, distinctness and absence of criteria. |
| 2 | Valid | phase-resolve.ts preserves agreement with the final rotation pick, including reported confidence. A different weighted winner must beat chance and the pick’s probability when offered. Only the selected answer carries its confidence. phase-plan.spec.ts exercises actual spread rotation at 75/72 with 90% confirmation, rejected indirect changes and a four-way indirect refinement with null reported confidence. |
| 3 | Valid | An empty weighted intersection checks the selected lane’s reviewer-family exclusion. The phase-plan regression removes both offers while leaving two other eligible reviewers and expects ranking with a null cause. |
| 4 | Valid | gemini-decision.ts accepts extra fields on individual noul answers and extracts only their probabilities. Classifier tests cover an extension, extra question, wrong type, missing key, invalid probability and blocked feedback. |
| 5 | Valid | The fallback classifier passes complete probability maps to validateChoiceAnswer. It rejects malformed or discarded maps even with separate confidence. Tests cover flat and nested answers, incomplete, nonnumeric, non-argmax and unnormalized maps and a valid map. With six merged options the raw cutoff is 7/12, so 0.58 fails and 0.59 passes. |
| 6 | Valid | preflight-reuse-cache.ts advances a session epoch on markUnknown. route-decide.service.ts compares the captured selection with both the opened caller and current selection before saving. Cache and gate specs exercise same-revision reconfirmation, selection changes at open and changes during dispatch. |
| 7 | Valid | model-refine.ts tries lane-only at each width before dropping alternates or narrowing. The gate carries failed pass causes into pre-flight without another classification attempt. Specs check four-option retention, session split versus host budget, payload rejection and an outer deadline with a hanging mock. |
| 8 | Valid | Structured prompts label each fixed and lane question by schema key and place guidance in the lane section. model-refine.spec.ts checks the combined schema, prompt order, one completion and independent answer mapping. |
| 9 | Valid | Only standalone pre-flight emits its own summary. Gate usage includes all calls and embedded pre-flight has zero incremental usage. Gate tests check a single summary for batched and unset callers and count tokens once. |
| 10 | Valid | Added the cases above plus empty offers, three- and four-way cutoffs, sub-uniform clamping, direct distribution validation and overlapping noul precedence from usage-limit through auth, infrastructure and capability. |

## Focused checks

Run from the worktree root, sequentially. Provider calls were mocked.

Initial Jest command failed because the new reviewer fixture did not narrow the eligible constraint union. Five suites passed with 228 tests. After fixing the fixture the same command passed all 277 tests in six suites.

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.spec.ts libs/backend/lane-routing/src/lib/decision-model/gemini-decision.spec.ts
```

After strengthening reviewer and cache race coverage, the expanded final run passed all 312 tests in eight suites.

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.spec.ts libs/backend/lane-routing/src/lib/decision-model/gemini-decision.spec.ts libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts libs/backend/lane-routing/src/lib/pipeline/preflight-answer.spec.ts
```

TypeScript and ESLint both passed before and after the final test changes. ESLint had zero errors and the existing max-lines warning in route-decide.service.ts (1,001 counted lines on the final run). Scoped Ptah TypeScript diagnostics also reported zero errors.

```sh
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
npx eslint libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts libs/backend/lane-routing/src/lib/decision-model/gemini-decision.ts libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.spec.ts
```

## Remaining limits

No live provider, Electron runtime, workspace-wide or CI checks were run. Provider behavior is based on the supplied contract and mocks. A host with one dispatch available uses skill-table fallback when the full lane offer fits only without classification. No shared, renderer or CLI files changed.
