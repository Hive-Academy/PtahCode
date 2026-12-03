# B3b review fixes

## Findings

1. Updated the off-mode golden header to describe the H1 no-meter adjustment and H3 legacy promotion. `ranking/score.spec.ts` now explicitly pins a weaker own-profile Codex model and its reported provenance in “promotes a weaker own-profile Codex model with its listing provenance in legacy mode”. The off-mode JSON fixture was unchanged.
2. Legacy `score()` supplies only `routedEffort` for a supported pair, so the roster and spawn facts preserve the display policy effort. “carries the supported pair effort in gate and spawn facts with performance routing %s” asserts legacy display `medium` with execution effort `high`, and the existing choice-mode `high` pair. Confirmed that legacy promotion requires an exact model profile and a usable phase cell. “uses lane-default when a usable listing has no concrete model profile” covers the family-only fallback.
3. Extracted the I3/I4 helpers into `pipeline/phase-pool.ts` and their scoring dependency into `pipeline/phase-score.ts`. The existing pool classification, sibling substitution, and alternate eligibility tests in `phase-plan.spec.ts` cover the move.
4. Added a preliminary hard-constraint check for a pooled model pin using neutral quota. The resolved model still supplies the quota state for the final constraint check. “discards the pinned model when the pinned reviewer is an earlier author” covers the rejected pin with a full requested pool and a free sibling.

## Focused checks

The initial lane-routing Jest run caught a widened string literal in the reviewer-pin test. The final rerun below passed after the fixture type was corrected.

```powershell
npx.cmd --no-install jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts libs/backend/lane-routing/src/lib/pipeline/assemble-gate.spec.ts libs/backend/lane-routing/src/lib/reasons/compile-reasons.spec.ts libs/backend/lane-routing/src/lib/ranking/score.spec.ts libs/backend/lane-routing/src/lib/ranking/spread.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts
```

Exit 0. 10 suites and 376 tests passed. The off-mode golden passed unchanged.

```powershell
npx.cmd --no-install jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts
```

Exit 0. 1 suite and 23 tests passed. Node emitted a Jest config module-loader warning.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

Exit 0. Passed with no TypeScript errors.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
```

Exit 0. Passed with no TypeScript errors.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
```

Exit 0. Passed with no TypeScript errors.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
```

Exit 0. Passed with no TypeScript errors.

```powershell
npx.cmd --no-install eslint libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-pool.ts libs/backend/lane-routing/src/lib/pipeline/phase-score.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/ranking/score.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts
```

Exit 0. Passed with no lint errors or file-length warnings. ESLint skipped `@nx/enforce-module-boundaries` because no cached project graph was available.
