# TASK_2026_2414_0b2e — P5a: S1 sidebar "Task folder not found"

Child of program TASK_2026_2412_64ac (task sources phase 0). The approved plan lives on branch
`feat/task-staleness-phase0`, worktree `C:\projects\PtahCode\.claude-worktrees\task-staleness-phase0`:

- `.ptah/specs/TASK_2026_2412_64ac/implementation-plan.md`: P5 section, P5a scope (Comp 16 subset, Comp 18), D16–D18, D24.
- `.ptah/specs/TASK_2026_2412_64ac/implementation-plan-review-r2.md`: carry-in note 3 (TaskLinkResolver
  unbound fallback) and the P5a prose note (Comp 16 match returns `openRoot`).
- `.ptah/specs/TASK_2026_2412_64ac/batches.md`: P5a batches.
- `.ptah/specs/TASK_2026_2412_64ac/task-description.md`: acceptance criteria 0f-S1.1–S1.7.

## Bug

The chat session sidebar TASK section shows "Task folder not found" for live tasks whose folder exists
only in the session's worktree. Session RPCs and the inspector read from the main checkout root.

## Scope (D24)

- `describeWorktrees` (no network).
- Worktree access for the per-task read methods via `resolveTaskRoot`, without starting an index in
  the sibling root (D17/D18, `notifyStatusOverlayChanged` gated on `isStarted`).
- A shared `TaskLinkResolver` with a `(taskId, sessionWorktreePath)` lookup, used by `session:list`
  and the session-organization handlers.
- The renderer inspector reads the task from the resolved root.
