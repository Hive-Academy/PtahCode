# Research: close-out never starts for child-created tasks

Date: 2026-12-12. Base: `main` at `e7eb60a07e`. Paths use `<home>` for the user home.

## Q1. Is there an earlier fix, and what did it cover?

Yes: TASK_2026_2415_82b2 (2026-12-06/07), three commits:

- `eeb9a922ae` fix(vscode-lm-tools): link task creation to the caller session.
  `ptah_task_create` now fires `onTaskCreated`, and `PtahAPIBuilder.linkTaskForCaller`
  (`libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts:1448-1482`)
  links the task to the calling session when that session's org row has a `worktreePath`.
- `06ddab4a67` canonicalizes the worktree path compare in that guard (Windows case).
- `495cc91a66` fix(task-end-hook,vscode-lm-tools): allow evidence-based close-out.
  `ptah_task_close_out` accepts an explicit `branch` (+ `prNumber`) when no link exists
  (`task-close-out.namespace.ts:165-180`). It did NOT relax the status check at `:149`.

So the earlier fix intends to cover this case (auto-link on create), but it fails for
child sessions (Q2). Its manual fallback is blocked by the `done` status check (Q3).

## Q2. Does ptah_session_start + ptah_task_create { worktreePath } auto-link the child?

The design says yes; in practice it does not. Root cause:

1. The spawner records the child org row under the MAIN root:
   `session-spawner.service.ts:2309-2316` calls `recordAgentStartedSession` with
   `workspaceRoot: child.workspaceRoot` (the repository root). The recorder keys the row by
   `metadata.workspaceId ?? hint` (`session-organization.service.ts:954-963`, rule D3).
2. The child's MCP server root is the WORKTREE: `retainMcpRoot(worktreePath)`
   (`session-spawner.service.ts:1466-1484`). So the child's MCP URL declares the worktree.
3. `linkTaskForCaller` looks up the caller org row with
   `getOrganization(normalizeWorkspaceRoot(resolveSessionWorkspaceRoot()), id)`
   (`ptah-api-builder.service.ts:1455-1460`). `resolveSessionWorkspaceRoot` returns the
   declared MCP root first (`workspace-root-resolver.ts:48-51`), which is the worktree path.
4. The row is under the main root, so the lookup misses, `callerWorktreePath` is
   undefined, and the hook returns at `:1461` without a link. The failure is silent.

Contrast: `resolveCallerWorktreePath` (`:1504-1517`) already uses the persisted
`metadata.workspaceId` as the store key, and the explicit `ptah_session_link_task` works
because the recorder resolves the key from metadata, not from the hint.

Evidence from the live store (`<home>/.ptah/state/ptah.sqlite`, read-only):

- `session_organization` rows of the three children (`7485e037…`, `70fc215b…`,
  `48981d7f…`) have `workspace_root = <home>/projects/PtahCode` and the worktree path and
  branch filled. `session_task_links` has no row for TASK_2026_2439_c68f,
  TASK_2026_2438_653b or TASK_2026_2445_a719.
- Live reproduction in this session: `ptah_task_create` for TASK_2026_2446_de7e ran at
  16:16:36.184Z. The only link row has `created_at` 16:16:37.713Z, which is my explicit
  `ptah_session_link_task` call. The auto-link did not fire.

Should it link? Yes. At create time the host knows the child session id, its org row
(worktree, branch) and the task id. This is exactly what the earlier fix intended.

## Q3. Should manual ptah_task_close_out accept in_review with merged-PR evidence?

Yes. `task-close-out.namespace.ts:149` requires `status === 'done'`, but the overlay
derives `done` only after a close-out record exists (`task-status-overlay.ts:33`). So the
manual path cannot start the first close-out for a task whose carrier is `in_review`.
The automatic scan already treats `in_progress`, `in_review` and `done` as eligible when
a merged PR is confirmed (`task-pr-reconcile-scan.ts:102`). The manual path then confirms
the merge through the PR-status port (`:173-180`) before it starts a run, and an unlinked
run never removes anything (`linked:false`, auto-remove forced off). Use the same status
set as the scan.

## Q4. Is the running Electron build older than main?

The running app is the installed `/opt/Ptah` build, version 2.1.2 (crashpad annotation
`_version=2.1.2`; `app.asar` dated 2026-12-11 22:23 +0200). Tag `electron-v2.1.2` is
`886b308a01` (2026-12-11 22:16 +0200). All three TASK_2026_2415 commits are ancestors of
`electron-v2.1.2`. No commit after that tag changes the relevant files
(`ptah-api-builder.service.ts`, `task-end-hook`, `session-organization`,
`session-children`). So the build is older than `main` but not older than the fix:
the defect is in the fix itself, not a stale build.

## Side observation (not fixed here)

The parent session row `0ae30ce5…` (`started_by = user`) has `worktree_path` of the child
worktree `fix-codex-signin-mode-card-…`. A parent that starts a child should not take the
child's worktree. If that parent links a task, the scan uses the wrong worktree. Follow-up.
