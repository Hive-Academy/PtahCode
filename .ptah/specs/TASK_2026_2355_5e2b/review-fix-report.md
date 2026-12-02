# Child-session start review fixes

## Findings

1. Checkout intents have a durable pre-spawn fence, capture the Git PID and OS start time, and record when Git and its output pipes close. Lease-protected reconciliation distinguishes absent, complete, incomplete, and unknown liveness. Confirmed stopped checkouts with safely removable artifacts can be cleaned up on a child retry. Stopped attempts on independent branches can proceed separately. A stale `index.lock` still blocks cleanup when its writer cannot be established. Git can delegate the index write to a child, and observing the root PID exit alone does not identify that writer. This part remains open.
2. Retry reconciles the previous attempt. Completion reuses its ID. Confirmed absence or successful cleanup terminalizes the previous attempt and releases the branch claim. Unknown liveness and blocked cleanup preserve the refusal.
3. An optional fetch has a separate budget. A cold cache can use the existing tracking ref while pre-claim time remains. An exhausted pre-claim deadline still returns the typed no-claim error.
4. The client operation ID remains a follow-up in `followups.md`.
5. Lease tickets include the OS start identity with the PID. Confirmed PID reuse reclaims the ticket. A live or unidentifiable owner retains the fence. Legacy tickets still have the original PID-only check.
6. The spawner rechecks the parent, workspace, and branch after resolving skill files and claims the startup record synchronously. Concurrent retries join the winner.

## Source and regression coverage

| Finding | Source | Regression coverage |
| --- | --- | --- |
| 1 | `worktree-mutation.ts:227`, `worktree-mutation.ts:307`, `child-worktree.provisioner.ts:277`, `child-worktree.provisioner.ts:472`, `worktree-node-modules.ts:276` | `worktree-mutation.spec.ts` covers restart before spawn, process persistence, and transition from unknown liveness to stopped after a late close. |
| 2 | `session-spawner.service.ts:711` | `session-spawner.service.spec.ts` covers completion with the original ID, absence and cleaned incompleteness with a fresh ID, unsafe incomplete cleanup, and unknown liveness after a host restart. |
| 3 | `git-task-folder-visibility.service.ts:159`, `git-task-folder-visibility.service.ts:478` | `git-task-folder-visibility.service.spec.ts` covers a cold cache with a cached tracking ref and the typed error on actual deadline exhaustion. |
| 5 | `process-start-time.ts:8`, `worktree-mutation.ts:81` | `worktree-mutation.spec.ts` covers PID reuse and a live holder across multiple polls. Windows PowerShell probes have a five-second execution limit. |
| 6 | `session-spawner.service.ts:570`, `session-spawner.service.ts:657` | `session-spawner.service.spec.ts` starts two identical path-backed skill requests and asserts one provider dispatch and one child ID. |

## Decisions

- Kept the index lock fence where the actual writer cannot be proven to have exited. A root Git PID can outlive or exit before a delegated writer. The implementation plan requires exclusive ownership and absence of a writer before deleting an index lock. Completing this case requires a writer-specific proof or explicit checkout ownership of the index lock.
- Preserved the digits-only ticket format so existing hosts can still see tickets issued by the new code. Older tickets carry an issuance timestamp and lack a comparable process start identity.

## Verification

- `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts` â€” passed 169 tests. The initial run also identified two stale provisioner mocks and a widened TypeScript literal. The rerun passed after correction.
- `npx.cmd jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts` â€” passed 36 tests.
- `npx.cmd jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-core/src/utils/worktree-mutation.spec.ts libs/backend/vscode-core/src/utils/worktree-node-modules.spec.ts libs/backend/vscode-core/src/utils/exec-git.spec.ts` â€” passed 92 tests, including the additional Git timeout observer assertions.
- `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` â€” passed.
- `npx.cmd tsc --noEmit --project libs/backend/vscode-core/tsconfig.lib.json` â€” passed.
- `npx.cmd tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` â€” passed.
- `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` â€” passed.
- `npx.cmd tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` â€” passed.
- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` â€” passed.
- `npx.cmd eslint libs/backend/vscode-core/src/utils/worktree-mutation.ts libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts libs/backend/vscode-core/src/utils/worktree-mutation.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.spec.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts libs/backend/vscode-core/src/index.ts libs/backend/vscode-core/src/utils/exec-git.ts libs/backend/vscode-core/src/utils/process-start-time.ts libs/backend/vscode-core/src/utils/worktree-node-modules.ts` â€” exit 0, with one `max-lines` warning in `session-spawner.service.ts`.
- `npx.cmd eslint libs/backend/vscode-core/src/utils/exec-git.spec.ts` — passed.
- `ptah_get_diagnostics scoped to the six changed source files` â€” unavailable at the 45-second service limit. The direct project typechecks above completed.

Host skill discovery and loading were unavailable in this lane. No skill was assigned for this task.

## Changed files

- `libs/backend/vscode-core/src/index.ts`
- `libs/backend/vscode-core/src/utils/exec-git.ts`
- `libs/backend/vscode-core/src/utils/exec-git.spec.ts`
- `libs/backend/vscode-core/src/utils/process-start-time.ts`
- `libs/backend/vscode-core/src/utils/worktree-mutation.ts`
- `libs/backend/vscode-core/src/utils/worktree-mutation.spec.ts`
- `libs/backend/vscode-core/src/utils/worktree-node-modules.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts`
- `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts`
- `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts`
- `.ptah/specs/TASK_2026_2355_5e2b/followups.md`
- `.ptah/specs/TASK_2026_2355_5e2b/review-fix-report.md`
