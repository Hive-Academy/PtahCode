# Review fixes for TASK_2026_2397_c4d1

## Findings

| Finding | Status | Evidence |
| --- | --- | --- |
| Cold index consumed the pre-claim deadline | Fixed | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:1041` |
| A written carrier could be reported as an unknown outcome | Fixed | `libs/backend/task-specs/src/lib/task-writer.service.ts:617` and `:990` |
| Immediate list visibility was ambiguous | Fixed | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:1180` and `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:123` |
| Detached write could reject and logging could block result publication | Fixed | `libs/backend/task-specs/src/lib/task-writer.service.ts:546`, `:685` and `:1394` |

## Changes

- The readiness deadline covers worktree validation. Index startup runs with a rejection handler after that timer has cleared. Its optional wait is capped at one second and reduced or skipped to preserve the writer's remaining pre-claim budget.
- The writer records the validated carrier and request ID before notifying the index. It publishes success immediately when two seconds or less remain, and the response timer can also return the recorded success. The notification still holds the root's write in flight until it finishes.
- Create returns `indexPending: true` when index visibility has yet to be confirmed. The MCP result includes the carrier's ID and tells the caller to reuse it or use the same `requestId` when retrying. The tool description gives the same guidance.
- Create catches detached write rejections and protects error and warning diagnostics. Regression tests cover a slow validated worktree with a stalled index, a late carrier, a gated warm index before and after list convergence, and throwing diagnostic sinks. The earlier bounded-wait tests now assert that create has already settled when the expected wait ends.

## Tests

Ran each check separately from the worktree root. The logs are in `.ptah/tmp/`. The nine Jest suites passed all 326 tests.

| Command | Final result | Log |
| --- | --- | --- |
| `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath 'libs/backend/task-specs/src/lib/task-writer.settle.spec.ts'` | 18/18 | `tc2-writer-settle-rerun.log` |
| `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath 'libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.readiness.spec.ts'` | 6/6 | `tc2-readiness.log` |
| `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath 'libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts'` | 122/122 | `tc2-namespace.log` |
| `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath 'libs/backend/task-specs/src/lib/task-writer.service.spec.ts'` | 19/19 | `tc2-writer-service.log` |
| `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath 'libs/backend/task-specs/src/lib/task-writer.create-race.spec.ts'` | 6/6 | `tc2-writer-race.log` |
| `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath 'libs/backend/task-specs/src/lib/task-writer.conflict.integration.spec.ts'` | 10/10 | `tc2-writer-conflict.log` |
| `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath 'libs/backend/task-specs/src/lib/task-writer.metadata.spec.ts'` | 38/38 | `tc2-writer-metadata.log` |
| `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath 'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts'` | 96/96 | `tc2-tool-description.builder.log` |
| `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath 'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts'` | 11/11 and 4/4 snapshots | `tc2-effective-tool-list.log` |
| `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` | Exit 0 | `tc2-tsc-task-specs.log` |
| `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` | Exit 0 | `tc2-tsc-vscode-lm-tools.log` |
| `npx eslint 'libs/backend/task-specs/src/lib/task-writer.service.ts' 'libs/backend/task-specs/src/lib/task-writer.settle.spec.ts' 'libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts' 'libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts' 'libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.readiness.spec.ts' 'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts'` | Exit 0, 0 errors and 3 max-lines warnings | `tc2-eslint-rerun.log` |

The first settle run passed 17 of 18 tests. The late-carrier fixture failed to reach its notifier gate. The next run exhausted the Node heap because the mock invoked itself. The final run gated the original mock implementation directly and passed all 18 tests. The final lint run also cleared the test fixture's non-null assertion warning.

Scoped `ptah_get_diagnostics` reached its 1024 MB cap for task-specs. The standalone task-specs type check completed successfully. The vscode-lm-tools diagnostics returned a 45 s wait limit on the first request and reported 0 errors and 0 warnings on the retry. Logs are `tc2-diagnostics-task-specs.log`, `tc2-diagnostics-vscode-lm-tools.log` and `tc2-diagnostics-vscode-lm-tools-retry.log`.

## Decisions

- Reserved one second for the writer when budgeting the optional warm-up. The reserve applies only to the optional wait. If required validation leaves less than a second, the warm-up runs in the background and the writer gets all the time that remains. The reserve is reversible in the namespace constant.
- Used the additive create result flag. The warm-index regression confirms that the listing can remain temporarily empty after a successful create. The returned task ID, request ID and guidance give the caller enough information to continue while the index catches up. The writer retains the published result for idempotent replay.

## Follow-ups

No remaining review findings. ESLint reports file-length warnings for the writer, the tasks namespace builder and the tool description builder.
