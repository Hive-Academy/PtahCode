# Context

Type BUGFIX, depth Partial (parent request). Flow: research -> plan (inline) ->
implement (CLI lane) -> review (different family) -> completion.

Worktree: `.claude-worktrees/fix-closeout-session-link-360287a5af35`, branch
`fix/closeout-session-link`. Coordinator: child session `1e30b505-0c7a-4195-a766-93b2ace32c84`
(parent `58074372-7f41-47bc-b89a-05cb754b7367`).

Gate 0.1: lanes enabled (parent instruction: codex has room, claude and grok available;
omit `permission`). Approval mode: lane-review.

Findings: `research-report.md`.

## Plan

1. `PtahAPIBuilder.linkTaskForCaller` (`ptah-api-builder.service.ts:1448`): key the caller
   org-row lookup by the persisted `metadata.workspaceId` (rule D3, same as the recorder
   and `resolveCallerWorktreePath`), fall back to the session root only when metadata has
   no workspace. Async, fire-and-forget, never throws. Specs: child case where the MCP
   declared root is the worktree but the row is under the main root.
2. `task-close-out.namespace.ts:149`: accept `in_progress`, `in_review` and `done` (same
   set as `task-pr-reconcile-scan.ts:102`). Merge evidence stays mandatory. Specs.
3. `CLAUDE.md:150` wording: "a task with a merged PR".
