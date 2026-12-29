# TASK_2026_2533_90cd · PR3 B3 Model input R

Branch `feat/router-pr3-base-knowledge`. The lane changed these eight TypeScript files and this report.

- `libs/backend/lane-routing/src/lib/ranking/score.ts`
- `libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-payload.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-payload.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-refine.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts`
- `.ptah/specs/TASK_2026_2533_90cd/batch-b3r-report.md`

## Decisions

- Ranking projects only tags and confidence from the selected effort pair. Generic model summaries do not masquerade as pairs. User precedence is preserved. The existing adjusted prior and score decomposition remain unchanged with or without refinement.
- Primary and alternate options share the projection in `toOption`. The structured prompt and System One criteria use the same formatter. It selects up to three distinct tags in shared allowlist order and expresses prior uncertainty as a rounded percentage of one minus confidence. Provenance, raw confidence, source identifiers, free text, paths and URLs from strength evidence stay out of both formats.
- Each width and primary/alternate pass measures the UTF-8 bytes of the provider serialization. System One uses the client serializer including keep_alive where applicable and Gemini uses its own request format. Structured output measures the prompt and JSON schema together. On overflow the same questions, options, labels and outcome figures get a second try without hints. Only then can the fitter drop advisory questions, alternates or primary lanes. Original offered options still drive answer lookup and pruning.
- No changes to the off-mode golden spec or fixture. No writes to RPC handlers, shared, frontend or any other lane-routing files. No CLI skill specific to backend lane scoring was available. The UI skills are present and this batch has no UI work.

## Open point for gather and matrix owners

Late effort catalogs remain diagnostic in this batch. `pipeline/gather.ts` starts the matrix and model list concurrently, then calls `diagnoseCatalog`. By then `matrix/capability-matrix.store.ts` has already projected the seed and derived local evidence from it. Passing supported efforts only during ranking could change the prior without changing the smoothing anchor. Waiting on the catalog before starting matrix I/O would change deadline behavior.

Follow up across gather and the matrix store. Keep concurrent reads and bind the available catalog once before finalizing the routing snapshot, using the same generation, outcomes and time for projection and choice evidence. Preserve the existing missing-catalog fallback under timeout. Test that an unsupported nearby effort is excluded consistently from both prior and local anchor and that a timed-out catalog preserves the deadline and golden behavior. This requires a wider change than the model-input write set.

## Verification

- Final focused Jest passed 649 tests in all 26 direct importer suites, including all five requested suites. Cases cover exact byte limits, one-byte overflow, retention of alternates and labels, advisory questions, no false payload-fit pruning, real overflow, score preservation and allowlisting. The initial run had one new fixture failure with a tied generic summary. The revised fixture isolates pair resolution and exercises both choice modes.
- Library TypeScript and changed-file ESLint exited 0. Scoped `ptah_get_diagnostics` on the eight absolute TypeScript paths returned 0 errors and 0 warnings.
- Commands ran serially in the specified worktree. No Nx, verify wrapper, commit, push or pull-request commands ran.

```bash
export npm_config_offline=true
npx jest --config \
  libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/lane-routing/src/lib/brief/brief-input.spec.ts \
  libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.spec.ts \
  libs/backend/lane-routing/src/lib/decision-model/decision-caller.spec.ts \
  libs/backend/lane-routing/src/lib/decision-model/decision-payload.spec.ts \
  libs/backend/lane-routing/src/lib/decision-model/system-one.client.spec.ts \
  libs/backend/lane-routing/src/lib/matrix/outcome-figures.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/assemble-gate.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/assemble-gate.trace.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/live-model-options.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/model-call.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/preflight-answer.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/question-order.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/review-coverage.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/route-choice.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts \
  libs/backend/lane-routing/src/lib/ranking/challenger.spec.ts \
  libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts \
  libs/backend/lane-routing/src/lib/ranking/score.spec.ts \
  libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts \
  libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts \
  libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts \
  libs/backend/lane-routing/src/lib/scope/scope-check.service.spec.ts \
  libs/backend/lane-routing/src/lib/scoring/routing-diversity.spec.ts \
  libs/backend/lane-routing/src/lib/task-kind/decision-model-task-kind-classifier.spec.ts
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
npx eslint \
  libs/backend/lane-routing/src/lib/ranking/score.ts \
  libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts \
  libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts \
  libs/backend/lane-routing/src/lib/decision-model/decision-payload.ts \
  libs/backend/lane-routing/src/lib/decision-model/decision-payload.spec.ts \
  libs/backend/lane-routing/src/lib/pipeline/model-refine.ts \
  libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts
```
