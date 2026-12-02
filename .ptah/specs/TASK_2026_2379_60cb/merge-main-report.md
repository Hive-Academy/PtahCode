# Merge main into TASK_2026_2379_60cb

Reviewed `38fa1e2d17` and `a893e8da12`. All six conflicted files were resolved in the worktree. The coordinator owns staging and committing.

## Conflict resolutions

- `agent-process-manager.service.ts`
  1. Kept the guarded ledger read and used the shared pool table to filter registered resets to the actual run model. Owner-wide evidence remains applicable, and a sibling pool reset cannot supply the lane reset.
  2. Kept the pool owner-mark path and reset precedence (error, matching cached window, 15-minute pool cooldown). Retained main's guard against writing owner-wide quota evidence when the model has no known pool. The fallback stop reset path also writes the canonical scope.
  3. Passed the successful model's scope, canonical pool key and legacy short key to the ledger. This preserves clearing of unknown-reset evidence on the same model or pool and leaves sibling scopes out of the success signal. The ledger still controls whether a mark can clear. Preserved B4a route model and effort handling.
- `agent-process-manager.service.spec.ts` reconciles the success expectation with those three scopes and checks canonical evidence for main's exit-zero provider notice.
- `lane-limit-classifier.ts`
  1. Combined main's reset duration spellings and standalone provider notice with the branch's explicit quota-exceeded wording without a duration.
  2. Parses a duration when present and allows an unknown reset for explicit quota wording. Bare exhaustion still needs quota wording or a duration.
  3. Kept main's eight-day cap and standalone notice classifier alongside the branch's pool-aware ledger evidence builder.
- `lane-limit-classifier.spec.ts` retains coverage for the provider's third-party quota notice and the branch's rule for bare exhaustion.
- `lane-limit-lookup.service.ts`
  1. Retained Copilot and no-usage-source owner resolution imports. Pool identity comes from shared helpers.
  2. Uses shared applicability and resolves a known model before falling back to the supplied scope. Antigravity lookup ignores unmapped, unscoped grouped windows, while the returned snapshot retains its original data.
- `lane-limit-lookup.service.spec.ts` retains both sides' coverage for no-meter owner isolation, canonical and legacy marks, grouped limits and unknown groups.

## Shared pool identity and auto-merge review

- `model-pools.ts` owns the pool keys, model matching and provider group names. Shared applicability resolves legacy short keys when reading existing marks and windows. `antigravity-pool.ts` delegates to the shared table and preserves the short-name API used by Electron's review gateway. The `cli-agent-runtime` index can keep its exports.
- `window-state.ts` now has one 100% exhaustion path. Main's fresh unofficial window with a future reset and the branch's 90% near-limit threshold for mapped pools coexist. The merged spec distinguishes unmapped windows without a reset from main's full windows with a reported reset.
- `lane-state.spec.ts` retains both sets of coverage. Shared applicability keeps unscoped windows. Antigravity lookup filters unmapped groups before applying limits.
- `inspect.spec.ts` covers rejected bases and accepts `origin/main`. The effective tool snapshot matches both merge parents, and the source uses `INSPECT_GIT_BASE_PATTERN_SOURCE` in the tool description and validation paths.
- The review gateway retains model substitution and the review lane code retains main's multi-day stop handling.

## Verification

The initial Jest pass identified an unknown-model success regression and conflicting shared window-state logic. The resolutions above corrected both. Results below are from the final Jest run.

### Jest

- `npx.cmd --no-install jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.spawn-effort.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts`  
  Exit 0. 560 passed across 6 suites.
- `npx.cmd --no-install jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/plan-limits/model-pools.spec.ts libs/shared/src/lib/utils/plan-limits/lane-state.spec.ts libs/shared/src/lib/utils/plan-limits/window-state.spec.ts`  
  Exit 0. 101 passed across 3 suites.
- `npx.cmd --no-install jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/inspect.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts`  
  Exit 0. 167 passed and 4 skipped across 3 suites. All 4 snapshots passed.
- `npx.cmd --no-install jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/lanes/review-lane-attempt.spec.ts libs/backend/review-core/src/lib/lanes/review-lane-selection.service.spec.ts libs/backend/review-core/src/lib/stages/lens-stage.runner.spec.ts`  
  Exit 0. 57 passed across 3 suites.
- `npx.cmd --no-install jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/services/review/review-lane-gateway.spec.ts`  
  Exit 0. 45 passed in the Electron review gateway suite.

### TypeScript

- `npx.cmd --no-install tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.lib.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.spec.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/review-core/tsconfig.spec.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` — exit 0.
- `npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` — exit 0.

### ESLint and worktree checks

- `npx.cmd --no-install eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/antigravity-pool.ts libs/shared/src/lib/utils/index.ts libs/shared/src/lib/utils/plan-limits/index.ts libs/shared/src/lib/utils/plan-limits/lane-state.ts libs/shared/src/lib/utils/plan-limits/model-pools.ts libs/shared/src/lib/utils/plan-limits/window-state.ts libs/shared/src/lib/utils/plan-limits/window-state.spec.ts`  
  Exit 0, zero errors, and five warnings. The process manager has an unused import, an explicit `any`, a file-length warning, and an empty callback. The lookup service has an unused import. ESLint skipped `@nx/enforce-module-boundaries` because the cached project graph was unavailable.
- `& 'C:/Program Files/Git/usr/bin/grep.exe' -rn '^<<<<<<<' libs apps` returned no matches (exit 1). The equivalent `rg -n '^<<<<<<<' libs apps` also returned no matches.
- `git diff --check` reported no whitespace errors. The six resolved files still appear in the unmerged index until the coordinator stages them.

