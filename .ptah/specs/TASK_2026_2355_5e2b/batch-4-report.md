# Batch 4 — Task creation

## Root cause

Task creation waited on index startup, optional worktree validation, cross-worktree and remote visibility, and local filesystem preparation before attempting the exclusive folder claim. Short Git calls could spend up to 60 seconds in the shared queue before their execution timeout began. Sibling and local filesystem reads and index startup had no request deadline. These are reachable sources of latency under load. There is no request-correlated incident trace identifying which phase consumed the original request or confirming the live MCP client deadline.

## Changed files and symbols

- `git-task-folder-visibility.service.ts` — `GitTaskFolderVisibility.listBeyondWorkspace` coalesces refreshes and reuses warm snapshots. Discovery, sibling reads, fetch and tree lookup carry correlated deadlines and phase traces. Git calls receive both queue and execution budgets. Timeout failures escape the ordinary visibility degradation path.
- `task-writer.service.ts` — `CreateTaskOptions`, `CreateTaskResult`, and `TaskWriterService.create` carry a request ID. The operation record is keyed by normalized root and request ID, rejects mismatched input, permits retry after a no-claim timeout, and retains the original phase when a retry waits on an unresolved claim. Exclusive claim and rescan behavior is preserved. Carrier results include the request ID.
- `tasks-namespace.builder.ts` — `TaskCreateArgsSchema` accepts a validated optional request ID. `buildTasksNamespace` generates missing IDs, bounds readiness and worktree validation, and propagates writer phase and outcome metadata.
- `git-task-folder-visibility.service.spec.ts` covers queue/execution deadline propagation, correlated traces, warm reuse, stalled discovery and stalled sibling reads.
- `task-writer.create-race.spec.ts` covers no claim on a visibility timeout, a safe retry, and repeated unknown claim outcomes that reconcile to one carrier.
- `tool-description.builder.ts` and `tool-description.builder.spec.ts` advertise and test the optional retry ID. `__snapshots__/effective-tool-list.spec.ts.snap` updates only the three task-create schema hashes.
- `task-writer.service.spec.ts` provides existing writer regression coverage.
- `tasks-namespace.builder.spec.ts` covers stalled readiness, generated identity, and forwarding supplied identity, deadlines and timeout metadata.

## Decisions

- Retained the previous lane's provisional 10-second pre-claim and 15-second reply budgets. The code proves the need for bounds, and the live client deadline is still unverified. The constants are reversible.
- Retained process-local operation records with a ten-minute expiry and 128-entry cap. An in-flight operation is never evicted to admit another create. Reconciliation is scoped to the host's retained records.

## Checks

- Pass (exit 0 on initial run and rerun) — `npx.cmd tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json`
- Pass (exit 0 on initial run and rerun) — `npx.cmd tsc --noEmit --project libs/backend/task-specs/tsconfig.spec.json`
- Pass (exit 0) — `npx.cmd tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json`
- Pass (exit 0) — `npx.cmd tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json`
- Pass (exit 0 on initial run and rerun, 57 tests) — `npx.cmd jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-writer.service.spec.ts libs/backend/task-specs/src/lib/task-writer.create-race.spec.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts`
- Pass (exit 0, 113 tests) — `npx.cmd jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts`
- Fail (exit 1, `prefer-const` in the operation record) — `npx.cmd eslint libs/backend/task-specs/src/lib/task-writer.service.ts libs/backend/task-specs/src/lib/task-writer.service.spec.ts libs/backend/task-specs/src/lib/task-writer.create-race.spec.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts`

- Pass (exit 0, 91 tests and 4 snapshots) — `npx.cmd jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts`
- Pass (exit 0, no errors and three file-length warnings) — `npx.cmd eslint libs/backend/task-specs/src/lib/task-writer.service.ts libs/backend/task-specs/src/lib/task-writer.service.spec.ts libs/backend/task-specs/src/lib/task-writer.create-race.spec.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.spec.ts`

- Scoped `ptah_get_diagnostics` deferred after 45 seconds. Native checks above classify the requested projects independently.

- ESLint skipped `@nx/enforce-module-boundaries` because a cached project graph was unavailable.

## Unverified

Live client deadline, a transport disconnect and retry, client-side transport tracing as a coordinator-approved follow-up, cross-process or post-restart reconciliation, and slow-disk reproduction remain unverified. The phase trace starts at namespace readiness on the host. Reconciliation uses the same request ID and workspace and is available while the writer retains the operation record. A caller that disconnects before receiving a generated ID can reconcile by supplying its own ID on the initial call. Source review used Ptah reads because the lane role prohibits Git commands. Skill discovery/loading was unavailable for this lane.

