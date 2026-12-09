# Batch B6a Report — Cron Marker Prefix Match (Item 7) & Failed-Run `result_summary` (Item 8)

Worktree: `/home/amun/ptah-extension/.claude-worktrees/lane-routing-burn-1734`  
Task folder: `.ptah/specs/TASK_2026_2430_ac97/`

## Skills Availability
- `javascript-typescript-jest`: **missing locally** — checked via `ptah_harness_search_skills` (`local` count: `0`, only remote `skills.sh` entries found) and `ptah_search_files` (`**/*jest*SKILL.md`: `0` files). Followed existing Jest conventions in `cron-scheduler` and `vscode-lm-tools`.

## Files Changed
1. `libs/backend/cron-scheduler/src/lib/job-runner.ts`
2. `libs/backend/cron-scheduler/src/lib/job-runner.spec.ts`
3. `libs/backend/cron-scheduler/src/lib/output-schema.ts`
4. `libs/backend/cron-scheduler/src/lib/run.store.ts`
5. `libs/backend/cron-scheduler/src/lib/run.store.spec.ts`
6. `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.ts`
7. `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.spec.ts`
8. `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts`

Unchanged from the optional write set:
- `libs/backend/cron-scheduler/src/lib/types.ts`: `IRunStore` is declared in `run.store.ts` and `JobRun.resultSummary: string | null` already existed.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts`: cron tool definitions live entirely in `cron.tools.ts` (0 cron references in `tool-description.builder.ts`).

## Design

### Item 7 — Cron marker prefix match
- **`job-runner.ts`**:
  - Exported `lineMatchesMarker(line: string, marker: string): boolean` implementing: trim `line`, then match when `trimmed === marker` or `trimmed.startsWith(marker) && /^[\s:]/.test(trimmed.slice(marker.length))`.
  - Updated `verifyOutputs` to keep `lines` as a trimmed `string[]` (instead of a `Set`) and check `lines.some((line) => lineMatchesMarker(line, output.marker))`.
  - Positive examples: `PASS`, `  PASS  `, `PASS: 13/13`, `PASS:13/13`, `PASS 13`, `PASS\t13`, `PREP-DONE: 13/13 scheduled`. Negative examples: `PASSED`, `xPASS`, `PREP-DONEX`, `prefix PREP-DONE: 13/13`, empty line.
- **`output-schema.ts`**:
  - Updated comment and added `.describe()` annotations on `requiredOutputsSchema`, the `file` branch and its `path` field, and the `verdict` branch and its `marker` field documenting the prefix-with-whitespace-or-colon matching rule and examples (`PREP-DONE: 13/13 scheduled` vs `PREP-DONEX`).
- **`cron.tools.ts` & `mcp-contract.sweep.spec.ts`**:
  - Added one sentence to `ptah_cron_create` describing `requiredOutputs` (updated workspace files or verdict marker lines matching exact or followed by whitespace/`:`), and listed `requiredOutputs` among the updatable fields in `ptah_cron_update`.
  - Updated `DESCRIPTION_BUDGETS` in `mcp-contract.sweep.spec.ts` for `ptah_cron_create` (`717` chars -> budget `799`) and `ptah_cron_update` (`263` chars -> budget `300`) using `ceil(len * 1.1) + 10`.

### Item 8 — `result_summary` on failed runs
- **`job-runner.ts`**:
  - Added `readonly tail?: string` to `MissingOutputsError`.
  - In `verifyOutputs`, when required outputs are missing, computes `const tail = terminalText(text.slice(-SUMMARY_CAP)) || undefined` (redacted via `redactMcpErrorText` and capped at `SUMMARY_CAP = 500` chars; `undefined` when output text is empty) and passes `tail` into `MissingOutputsError`.
  - In `JobRunner.run`'s catch block, passes `error.tail` as the 5th argument to `this.runs.markFailed(runId, error.message, undefined, error.outputs, error.tail)`. SDK-error paths stay unchanged per the plan.
- **`run.store.ts`**:
  - Extended `IRunStore.markFailed` and `RunStore.markFailed` with optional 5th parameter `resultSummary?: string`.
  - Updated `RunStore.markFailed` SQL to write `result_summary = ?` binding `resultSummary ?? null` (reusing the existing nullable `job_runs.result_summary` column; no DB migration).
- **`ptah_cron_runs` propagation**:
  - Verified `CronJobService.toRunDto` (`cron-job.service.ts:416`) and `toRunView` (`cron-namespace.builder.ts:208`) already forward `run.resultSummary` unconditionally for all run statuses including `'failed'`. Added a `ptah_cron_runs` handler test in `cron.tools.spec.ts` verifying failed runs return `resultSummary` in the serialized response.

## Verification Commands & Results

1. **Cron-scheduler focused Jest tests** — **PASS**
   ```bash
   npx jest --config libs/backend/cron-scheduler/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cron-scheduler/src/lib/job-runner.spec.ts libs/backend/cron-scheduler/src/lib/run.store.spec.ts
   ```
   Result: exit `0` — 2 test suites passed, 68 tests passed (including `lineMatchesMarker` positive/negative/whitespace/colon cases, `JobRunner` prefix match & redacted/capped failed-run tail cases, and `RunStore.markFailed` real in-memory `DatabaseSync` + `FakeJobRunsDatabase` tests).

2. **VS Code LM tools focused Jest tests (sweep + cron tools)** — **PASS**
   - `mcp-contract.sweep.spec.ts` (run after updating `DESCRIPTION_BUDGETS`):
     ```bash
     npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts
     ```
     Note: `mcp-contract.sweep.spec.ts` **PASSED** (78/78 tests); `cron.tools.spec.ts` in that combined run transiently failed on an in-flight edit in sibling `libs/backend/lane-routing/src/lib/pipeline/model-refine.ts` by a concurrent lane.
   - `cron.tools.spec.ts` (re-run once concurrent lane settled):
     ```bash
     npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.spec.ts
     ```
     Result: exit `0` — 1 test suite passed, 39 tests passed.

3. **TypeScript typecheck — `cron-scheduler`** — **PASS**
   ```bash
   npx tsc --noEmit --project libs/backend/cron-scheduler/tsconfig.lib.json
   ```
   Result: exit `0` — 0 errors.

4. **TypeScript typecheck — `vscode-lm-tools`** — **PASS**
   ```bash
   npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
   ```
   Result: exit `0` — 0 errors.

5. **ESLint on all changed files** — **PASS**
   ```bash
   npx eslint libs/backend/cron-scheduler/src/lib/job-runner.ts libs/backend/cron-scheduler/src/lib/job-runner.spec.ts libs/backend/cron-scheduler/src/lib/output-schema.ts libs/backend/cron-scheduler/src/lib/run.store.ts libs/backend/cron-scheduler/src/lib/run.store.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts
   ```
   Result: exit `0` — 0 errors (0 warnings in 7 files; 21 pre-existing warnings in untouched lines of `mcp-contract.sweep.spec.ts`).

## Notes
- No commits, staging, or pushes were performed.
- No files outside the B6a write set were modified.
