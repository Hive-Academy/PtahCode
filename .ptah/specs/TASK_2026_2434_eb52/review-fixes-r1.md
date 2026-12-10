# TASK_2026_2434_eb52 — review fixes, round 1

Worktree `fix/task-sibling-followups`. All paths and commands below are relative to its root. Each source listed includes its adjacent `.spec.ts` file unless indicated otherwise.

| Review finding | Files | Fix and regression coverage | Focused checks |
| --- | --- | --- | --- |
| Serious — D15 caller attribution | `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts` | Use the canonical session ID and normalized workspace returned by live caller resolution for the organization lookup. An identified caller with unknown workspace or identity takes the guard's refusal path. Tests put a native session's link under A while another workspace is active and check that a session with only a cwd cannot perform the lookup. Sessionless calls, confirmed absent links and hosts without the organization store retain their existing behavior. | API builder Jest, Task namespace Jest, API builder TypeScript, Electron TypeScript, ESLint |
| Moderate — sibling target also open | `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` | After a successful indexed status or metadata write, preserve the target's index notification and send a full invalidation to each other open board with a matching non-hygiene worktree registration. Both RPC tests select the other checkout's row, verify three notifications, and include unrelated and hygiene-only registrations. | RPC Jest, RPC TypeScript, Electron TypeScript, ESLint |
| Moderate — mixed filesystem case identity | `libs/backend/task-specs/src/lib/sibling-task-reader.ts` | Probe conflicting spellings against fresh directory entries and require alias evidence from both directories for differently spelled holders. Drop missing holders from conflicting groups and read carriers by their actual folder names. Two tests cover a sensitive sibling alongside an insensitive open/copy pair, and removal of one cached holder while the remaining pair stays merged. | Reader Jest, Task specs TypeScript, Electron TypeScript, ESLint |
| Moderate — first scan versus host TTL | `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` | Schedule the next minute from completion of the initial board RPC and subsequent scheduled fetches. Ordinary background cache hits do not postpone an armed timer. The fake host takes five seconds to scan and retains its first response for a further sixty seconds. The first scheduled RPC sees the changed rows and copy metadata. | Tasks UI Jest, Tasks UI TypeScript, Renderer TypeScript, ESLint |
| Moderate — detail hides the board | `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts`, `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts` | The mounted view and scheduler use the same detail visibility signal. An eligible return to the board coalesces with an outstanding refresh. A mounted-component test invokes the scheduled callback with detail open, then clicks Back and verifies a single board RPC. | Tasks UI Jest, Tasks UI TypeScript, Renderer TypeScript, ESLint |
| Moderate — periodic scan owns no action banner | `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` | Scheduled and detail-return fetches update board data without writing the shared error banner. A regression starts with a failed create and checks its message after a successful tick, an RPC error result and a transport rejection. | Tasks UI Jest, Tasks UI TypeScript, Renderer TypeScript, ESLint |
| Minor — reader state after a suppressed push | `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` | Bulk reconciliation reuses push detail refresh and reader restoration for the selected checkout. Selection, workspace and request guards protect newer navigation. The existing two-workspace regression now opens a directory and document in B, finishes the run in A, and verifies both remain open with refreshed content. | Tasks UI Jest, Tasks UI TypeScript, Renderer TypeScript, ESLint |
| Minor — Start button accessible name | `libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts` | The button derives its accessible name from its visible text, “Start in chat”. The enabled-control regression checks the phrase and the sibling-control test retains the disabled-reason association. | Tasks UI Jest, Tasks UI TypeScript, Renderer TypeScript, ESLint |

## Focused checks

PowerShell ran with `$env:NODE_OPTIONS='--max-old-space-size=6144'`, `$env:npm_config_offline='true'`. Checks ran serially. Repeated invocations are recorded below.

- **API builder Jest** — PASS — 68 tests.

  `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts`

- **Task namespace Jest** — PASS — 137 tests, including refusal of omitted-path mutations on a lookup failure.

  `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts`

- **RPC Jest** — PASS — 335 tests.

  `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`

- **Reader Jest** — PASS — 17 tests.

  `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/sibling-task-reader.spec.ts`

- **Tasks UI Jest** — First run failed with 315 passed and one failure because the header still exposed the old explicit name. Second run passed all 316 after removing the overriding label. The final run also passed all 316 tests, including the assertion that a quick return from detail preserves the scheduled deadline.

  `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.spec.ts`

- **API builder TypeScript** — PASS.

  `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json`

- **RPC TypeScript** — PASS.

  `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`

- **Task specs TypeScript** — PASS.

  `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json`

- **Tasks UI TypeScript** — PASS on all three runs.

  `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`

- **Electron TypeScript** — PASS.

  `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`

- **Renderer TypeScript** — PASS on all three runs.

  `npx tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json`

- **ESLint** — Both runs passed. The first had four warnings. Removing the new test’s non-null assertion left three max-lines warnings and zero errors on the final run.

  `npx eslint libs/backend/task-specs/src/lib/sibling-task-reader.ts libs/backend/task-specs/src/lib/sibling-task-reader.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.spec.ts`

## Outcome

All eight findings have regression coverage. The final focused Jest runs passed 873 tests across seven suites. All six TypeScript projects passed. The mounted Angular tests verified the renderer behavior and accessibility change. No live Electron renderer was connected for visual inspection.
