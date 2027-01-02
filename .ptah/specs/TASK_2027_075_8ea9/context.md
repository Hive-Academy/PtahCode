# Windows real-git lease owner identity flake

## Goal

Stabilize the "lease owner identity" failure in libs/backend/vscode-core/src/services/git-info.service.worktrees.real-git.spec.ts on Windows CI.

## Source

Goal register session, 2 January 2027 (registered in PR #2292). Platform stability item of the goal register.

## Acceptance

- The cause is identified and fixed in code or spec.
- The spec passes on Windows CI without a rerun.

## Next step

Collect the failing Windows job logs.
