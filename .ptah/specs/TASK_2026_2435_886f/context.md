# TASK_2026_2435_886f — Inspector Task section redesign

## User request (2026-12-09)

"The task stats section that shows on the stats sidebar in the main chat view most of the time
doesn't show any details, but we need to redesign it inspired by the new task design cards we made
in the Kanban." The screenshot shows the header `TASK` + badge `TASK_2026_2434_eb52` and only
"⚠ Task folder not found". That task lives only in the sibling worktrees
`task-sibling-worktrees` and `task-retirement-queue`, not in the main checkout.

## Known facts

- Surface: `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts`
  (1543 lines). Absence text comes from `taskAbsence()` (~232).
- Resolution: `libs/backend/task-specs/src/lib/task-link-resolver.ts` searches the session worktree,
  then the other worktrees, then the open root (P5a, S1).
- Current `main` says "Task folder not found in this checkout or any worktree" with a detail line.
  The screenshot shows the short text, so the running app may be an older build. Root cause must be
  confirmed, not assumed.
- Design source: Kanban card `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts`
  (badges: status, type, estimate, worktree branch, "also in N worktrees", relations, rollup).

## Orchestration

- Type FEATURE (UI redesign of an existing surface), depth Partial → design + prototype +
  parity-inventory → cross-side document review → Gate 1.7 (lane-review) → implement → review →
  visual review (Electron, lane) → PR.
- Cost mode: the user is near the weekly limit. Non-Claude lanes do the work; codex reviews.
- Lanes: antigravity (Gemini `gemini-4-neon-high`; Claude models exhausted), codex
  (`gpt-6.2-sol`), opencode. kimi at monthly limit.

## User decisions (2026-12-09)

- U1 Scope: redesign + bugs A (stale not-found, Re-check), B (folder without task.md reported as
  moved/deleted), C (searched places + next step in the absence view), per `root-cause.md` §3/§5.
- U2 Removal approved: the deprecated `TaskSectionData.stage` field and its template span
  (`parity-inventory.md` § Proposed Removals).

## Phase log

| Phase | Executor | Output | State |
| --- | --- | --- | --- |
| design + root cause + parity | antigravity / gemini-4-neon-high (ui-ux-designer) | root-cause.md, parity-inventory.md, design-spec.md, prototype/ | delivered |
| design review (Gate 1.7, lane-review) | codex / gpt-6.2-sol | design-review.md | running |
| design review r2 | codex | design-review-r2.md | REVISE (2 Serious, contract-level) → folded into design-spec §8.1 by coordinator; Gate 1.7 passed with addendum (decision D-1 in decisions.md) |
