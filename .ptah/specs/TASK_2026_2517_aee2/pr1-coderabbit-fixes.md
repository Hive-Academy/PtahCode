# PR #1919 review fixes

All three findings were valid in the requested worktree. Ptah reported branch `feat/router-second-brain` there, while the brief named `feat/router-pr1`. The branch and pre-existing context.md edits were left untouched.

## 1. Exit-zero connection refusal — valid

A structured refusal set infrastructureMatched after the completed status had been stored. With no deliverables the notifier returned unverified, and classification returned early. The existing zero-tool-call check now runs before status is stored and marks an accepted refusal failed. The process exit code, quota and authentication precedence, and provider text safeguards are preserved.

Updated the Ptah CLI test to require failed status in both manager state and the completion signal, with exit code 0, infrastructure evidence and no quota writes. Checks A, C, E and F passed.

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts`

## 2. Fixed effort and suffix conflicts — valid

A fixed model bypassed the listing filter and could override the rule in both scoring paths. Both paths now reject an incompatible fixed selection using the same suffix check as the listing. Alternative and quota sibling selection skip a score if it fell back to another model.

Updated the conflicting fixed-model test and added matching and unpinned cases with and without choice evidence. Added a phase test that selects the compatible Gemini sibling when Claude is exhausted and excludes the conflicting option. Checks B, D, E and F passed. F includes the new phase spec.

- `libs/backend/lane-routing/src/lib/ranking/score.ts`
- `libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-pool.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts`

## 3. Prior-only promotion below the floor — valid

When the legacy winner failed the floor, promotion left the configured baseline in place. The scorer now uses the highest-total concrete pair already ranked after floor filtering, retaining the baseline if none qualifies.

Added a configured prior of 50, an ineligible low model at 90 and eligible high models at 70 and 80. The test requires the 80 model. Existing coverage checks the no-eligible-model fallback. Checks B, D, E and F passed.

- `libs/backend/lane-routing/src/lib/ranking/score.ts`
- `libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts`

## Focused checks

### A. Passed, 433 tests

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts
```

### B. Passed twice, 97 tests then 98 after adding the phase test

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts
```

### C. Passed

```sh
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
```

### D. Passed twice

```sh
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
```

### E. Passed, three warnings

```sh
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts libs/backend/lane-routing/src/lib/pipeline/phase-pool.ts
```

### F. Passed, three warnings

```sh
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts libs/backend/lane-routing/src/lib/pipeline/phase-pool.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts
```

Both ESLint runs had zero errors. Existing warnings in agent-process-manager.service.ts concerned an explicit any at line 843, file length at 908 and an empty arrow function at 3952.

The separate Ptah diagnostics tool exceeded its 1024 MB memory limit. The project TypeScript commands above completed successfully.
