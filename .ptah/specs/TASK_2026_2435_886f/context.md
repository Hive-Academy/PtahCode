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
| code review r1 | codex | code-logic-review.md | REVISE (5 Serious, 2 Moderate) → fixed b8790ffd29 |
| code review r2 | codex | code-logic-review-r2.md | REVISE (F5 Serious, F4 partial) → fix round 2 running |
| Electron visual review | antigravity / gemini | visual-review.md, screenshots/ | REVISE (3 Serious, 3 Moderate, 1 Minor) on 27e6b687d4; V2 focus already fixed in r1; V1, V4–V7 queued to the fix lane |

## Follow-ups (not in this PR)

- **Shared Kanban badge contrast** (visual review V3, Serious a11y, pre-existing): the BUGFIX soft
  type badge in `libs/frontend/tasks-ui/src/lib/components/board/task-card-badges.component.ts`
  (~63–78) measures 4.17:1 in `anubis` dark (< 4.5:1). It already ships on the Kanban board; fixing
  it changes the board's look, so it gets its own task.
- Loading skeleton not captured in Electron (it settles in ~10–35 ms locally).
- **Same-tab session bounce** (code review r2 finding 4, Moderate, partial): a coalesced
  session-ID-only A→B→A bounce on one tab needs a session-assignment revision from
  `TabManagerService` (`libs/frontend/chat-state`), outside this task's write set. Deferred (D-3).
| PR | coordinator | #1747 | in review |
- **Evicted organization cache entry** (PR #1747 CodeRabbit, Minor, heavy lift): after more than 64
  other session ids are requested, the cache evicts the inspector's entry; `refreshOrganization`
  makes a new entry but the link keeps reading the old view, so Re-check reads the old root and
  pushes for that id are skipped. Fix: the link reads the refreshed entry after eviction.
