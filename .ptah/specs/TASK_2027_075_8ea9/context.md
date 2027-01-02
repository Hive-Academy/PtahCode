# Stabilize the lease owner identity test on Windows

## Goal

Stabilize the "lease owner identity" failure in libs/backend/vscode-core/src/services/git-info.service.worktrees.real-git.spec.ts on Windows CI.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). Platform stability item of the goal register. Related to TASK_2027_027_e291 (PR #2264 fixed this error).

## Acceptance

- The cause is identified and fixed in code or spec.
- The spec passes on Windows CI without a rerun.
- If the failure does not recur after PR #2264, cancel this task.

## Next step

Collect the failing Windows job logs.
