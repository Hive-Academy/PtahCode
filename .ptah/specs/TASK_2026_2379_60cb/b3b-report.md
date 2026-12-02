# B3 part b — routing model and pool selection

Worktree `feat/host-routing-hooks` for TASK_2026_2379_60cb.

## Files changed

- `libs/backend/lane-routing/src/index.ts`
- `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts`
- `libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts`
- `libs/backend/lane-routing/src/lib/pipeline/gather.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts`
- `libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts`
- `libs/backend/lane-routing/src/lib/ranking/candidate.types.ts`
- `libs/backend/lane-routing/src/lib/ranking/hard-constraints.ts`
- `libs/backend/lane-routing/src/lib/ranking/score.spec.ts`
- `libs/backend/lane-routing/src/lib/ranking/score.ts`
- `libs/backend/lane-routing/src/lib/route-candidate-source.port.ts`
- `libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.service.ts`
- `libs/backend/lane-routing/src/lib/route/route-record.registry.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts`
- `libs/shared/src/lib/types/agent-process.types.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-pool.test-support.ts`

## Acceptance evidence

| Criterion | Evidence |
| --- | --- |
| H3 | `ranking/score.spec.ts`: “selects a concrete system CLI model within the family closeness band”, “promotes the strongest evidence-backed system CLI model and carries listing provenance”, “uses the configured fallback for a %s model listing”, and “uses lane-default when a usable listing has no concrete model profile”. `route-decide.rank-for-spawn.spec.ts`: “promotes concrete Codex with reported provenance and no policy-only routed effort”, “explains a lane-default fallback for listing %j”, and “carries the supported pair effort in gate and spawn facts with performance routing %s” cover provenance, both fallback reasons, and presence/absence of execution effort in both modes. |
| I3 | `pipeline/phase-plan.spec.ts`: “classifies explicit Claude and Gemini models against the same snapshot” uses one Antigravity snapshot with unofficial Claude/GPT at 100% and Gemini at 0%. “keeps a directly selected near-limit model eligible with the I5 penalty” asserts the effective pool's −10 adjustment. |
| I4 | `pipeline/phase-plan.spec.ts`: “recomputes the score on the free sibling and drops the full Claude alternate” and “excludes the full primary when the sibling is %s%% used” exercise substitution, alternate pruning, and the 95% and 100% controls. `route-decide.rank-for-spawn.spec.ts`: “ranks the free Gemini model with its own score and names both pools” pins raw score 72, total 77, and the reason. “excludes the full Claude pool if Gemini is %s%% used” covers the spawn ranking boundary. |
| I7 routing | `route-decide.rank-for-spawn.spec.ts`: “excludes a same-owner no-meter pool mark and scores a clean no-meter lane with zero limit adjustment” supplies a scoped, active error mark from the expected owner and asserts `at-limit` exclusion and H1’s zero adjustment for the clean control. |
| I3–I5 host plumbing | `route-namespace.builder.spec.ts`: “forwards separate unofficial Antigravity pool summaries and lookup status” pins both pool states and the row's lookup metadata. The classifier still owns unofficial thresholds. |

## Scope and deviations

- No acceptance deviations within B3 part b. The configured model fallback uses configured facts supplied by ranking inputs. Runtime request/route/setting precedence and outcome provenance belong to B4a/B4b, alongside transport delivery and I6.
- The `ranking-implement` golden test input dropped only its synthetic Codex promotion probe. Focused score and spawn tests now cover Codex promotion. The pinned off-mode JSON passed with no changed fields.
- The skill catalog had no matching CLI-specific implementation skill. The available `agent-lanes` skill covers agent orchestration.
- The supplemental Ptah diagnostics request timed out. The explicit project `tsc --noEmit` runs provide the typecheck evidence below.

## Focused checks

Final runs from the worktree root.

```powershell
npx.cmd --no-install jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts libs/backend/lane-routing/src/lib/pipeline/assemble-gate.spec.ts libs/backend/lane-routing/src/lib/reasons/compile-reasons.spec.ts libs/backend/lane-routing/src/lib/ranking/score.spec.ts libs/backend/lane-routing/src/lib/ranking/spread.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts
```

Exit 0. 10 suites passed, 375 tests passed.

```powershell
npx.cmd --no-install jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts
```

Exit 0. 2 suites passed, 33 tests passed, 4 snapshots passed. Node emitted a Jest config module-loader warning.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

Exit 0. No TypeScript errors.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
```

Exit 0. No TypeScript errors.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
```

Exit 0. No TypeScript errors.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
```

Exit 0. No TypeScript errors.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
```

Exit 0. No TypeScript errors.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
```

Exit 0. No TypeScript errors.

```powershell
npx.cmd --no-install eslint libs/backend/lane-routing/src/index.ts libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts libs/backend/lane-routing/src/lib/pipeline/gather.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/ranking/candidate.types.ts libs/backend/lane-routing/src/lib/ranking/hard-constraints.ts libs/backend/lane-routing/src/lib/ranking/score.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/route-candidate-source.port.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route/route-record.registry.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts libs/shared/src/lib/types/agent-process.types.ts libs/backend/lane-routing/src/lib/pipeline/model-pool.test-support.ts
```

Exit 0. 0 errors and 4 file-length warnings (`assemble-gate.ts`, `gather.ts`, `phase-plan.ts`, and `route-decide.service.ts`). ESLint skipped `@nx/enforce-module-boundaries` because no cached ProjectGraph was available.
