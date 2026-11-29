# TASK_2026_2353_7e1a — Raise the worktree git timeout

## Problem

`ptah_session_start` provisions each child worktree with `git worktree add`, bounded by
`WORKTREE_GIT_TIMEOUT_MS` (5 min). On a 5400 rpm disk shared with other sessions, a full
checkout (~15k files) took 13 min 17 s. The timeout killed git mid-checkout, the worktree
stayed registered and locked ("initializing"), and the rollback could not remove it. The
child start failed and was not shown in the Sessions panel.

## Change

`libs/backend/vscode-core/src/utils/exec-git.ts`: `WORKTREE_GIT_TIMEOUT_MS` 300_000 → 1_800_000.

## Out of scope (follow-up task)

- Rollback of a locked partial worktree (`worktree unlock` / `remove --force --force`).
- Shared-folder (`node_modules`) link create/remove with each worktree.
- Serialized sibling worktree creation.
- Queued, provisioning and failed starts visible in the Sessions panel; failed start records
  that disappear from `ptah_session_status`.
