# Task Context - TASK_2026_2525_6e8d

## User Request

Implement P3 of TASK_2026_2512_e30c. Keep task folder publication in TaskWriterService. Require a valid task before writing orchestration state or starting a task-linked session.

## Task Type

REFACTORING

## Complexity

M

## Strategy

- Both consumers and task-specs have scope:extension and type:feature. The ESLint constraints allow this direction. The shared taskCarrierError helper in task-specs verifies canonical containment of the folder and carrier, a regular file and a successful parseTaskFile result. It reports the carrier path and recommends ptah_task_create.
- Fresh starts use resolveRoot(), which selects the caller's scoped workspace and checks it against open workspace folders. Validate there before Git work, including on same-branch retries. A new worktree comes from baseRef and can lack the caller's uncommitted task. Validation does not copy or publish files into the child checkout.
- Attach validates in the canonical existing worktree for both recorded and unrecorded task IDs. Keep the existing branch-exists refusal for failed attach proof. Fresh starts use invalid-arguments. When both references are supplied, the resolved folder must match .ptah/specs/<taskId>.
- setState validates the ID before joining paths and checks the carrier before reading and merging state. It never creates directories. getState and getNextAction stay read-only.

## CLI Lanes

One implementation lane in feat/task-writer-only-publisher. No nested lanes.

## Conversation Summary

Updated both orchestration skill copies and the epic's P3 row. Existing writer tests cover creation, adoption and exclusion of invalid carriers. Added consumer tests for rejected writes, absent folders, invalid carriers, retry handling and attach validation.

## Focused checks

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.start-guard.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.succession.spec.ts
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/orchestration-namespace.builder.spec.ts
npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-writer.service.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json
npx eslint libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/orchestration-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/orchestration-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/types.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.ts libs/backend/task-specs/src/index.ts libs/backend/task-specs/src/lib/task-carrier.ts
```


## Review fixes

State reads and writes reject links and nonregular files. Updates use an exclusive temporary file and rename in the verified directory, with a directory identity check before publication. Both consumers verify the resolved folder name and require task.md directly in that folder. Creation advice applies only to absent tasks. Existing invalid folders require repair. Updated the session guidance and both skill references.

Focused reruns passed 820 Jest test executions across six specs and three TypeScript checks. ESLint reported zero errors and two existing warnings in the spawner and its spec.

```sh
npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-carrier.spec.ts
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.start-guard.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.succession.spec.ts
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/orchestration-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tools.spec.ts
npx tsc --noEmit --project libs/backend/task-specs/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/orchestration-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/orchestration-namespace.builder.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts libs/backend/task-specs/src/lib/task-carrier.ts libs/backend/task-specs/src/lib/task-carrier.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tools.ts libs/backend/task-specs/src/index.ts
```
