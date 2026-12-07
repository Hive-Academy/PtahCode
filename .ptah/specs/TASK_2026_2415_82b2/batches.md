# Batches

File-disjoint, run in parallel.

## Batch A — link tasks to the creating session (scope item 1)
Write set:
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts` (only the
  `case 'ptah_task_create':` block, ~:3277-3284)
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts`
  (only the `create()` function ~:1101-1178, and the `TasksNamespaceDependencies` interface
  ~:171; do NOT touch `ready()` ~:912-1074 or `update()` ~:1180-1222 bodies — those lines are
  Phase 0 territory per context.md)
- `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts` (only the
  `tasks: this.buildNamespaceSafe('tasks', () => buildTasksNamespace({...}))` call ~:1037-1046)
- New/updated specs for all three.

Status: pending.

## Batch B — explicit close-out from merged PR evidence (scope item 2)
Write set:
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts` (request/type only;
  avoid the ~:114 overlay-notify region reserved for Phase 0)
- Whichever single file actually implements the dispose "no live worktree" outcome for the
  close-out pipeline (resolve the open question in context.md first; likely
  `libs/backend/task-end-hook/src/lib/steps/dispose-evaluate.step.ts`, possibly instead inside
  `task-close-out.service.ts`'s own `cleanupSteps` — pick exactly one, document which and why in
  decisions.md)
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts`: spec-only addition
  (no production change) proving the scan still skips an unlinked task with `no-session-link`.
- New/updated specs for every production file touched.

Status: pending.

## Batch C — backfill the 5 merged tasks (scope item 3)
Depends on A + B merged and the app rebuilt/reloaded. If not runnable this session, write the
exact `ptah_task_close_out` calls (taskId + branch + prNumber for each of the 5 tasks) in the PR
body and report them.

Status: pending.
