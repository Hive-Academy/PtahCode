# Sibling board staleness and multi-root refresh (P5b follow-up)

Source: P5b code-logic review (codex), `TASK_2026_2432_0585/code-logic-review.md`, findings 5-7. These were deferred
from the P5b fix round because they are Moderate and lose no data (orchestration lean rule 4).

1. **Multi-root invalidation** (`tasks-rpc.handlers.ts` ~1797, ~1817, ~1021, ~1030): a sibling write broadcasts only to
   the first open folder that admits it. Broadcast to every open board that can show that sibling.
2. **Visible-board staleness** (`tasks-store.service.ts` ~1565, ~3357; `git-task-folder-visibility.service.ts` ~352;
   `sibling-task-reader.ts` ~144): the worktree TTL is only evaluated on board load, so a removed or externally edited
   sibling copy can linger past 60 s. Reconcile on a bounded interval while the board is visible, or add a host signal.
3. **Case folding** (`sibling-task-reader.ts` ~49, ~133, ~164): ids that differ only by case collapse on case-sensitive
   filesystems. Use per-filesystem folder identity, and keep each holder's real folder name for reads.
4. **Bulk run drops the active workspace's refresh after a switch** (P5b re-review r2, Moderate;
   `tasks-store.service.ts` ~1573, ~3002): notifications for workspace B during a bulk run for A collapse into one
   boolean; completion refreshes only A. Coalesce suppressed notifications per workspace key and reconcile them after
   the run.
5. **D15 failed caller attribution** (PR #1741 CodeRabbit, `ptah-api-builder.service.ts` ~1472): when
   `resolveCallerLiveSessionId` throws or reports an unresolved or provisional state, `resolveCallerWorktreePath` falls back
   to the raw tab id, finds no row, and the guard treats `null` as "no link". Distinguish failed attribution from a confirmed
   absent link, and refuse in that case.
6. Item 3 (case folding) is also CodeRabbit thread `sibling-task-reader.ts:164` on PR #1741.
7. **List view shows no worktree badges** (PR #1741 visual review defect 1, Moderate;
   `task-list.component.ts` ~393-550): sibling rows say "Open this worktree to start the task."
   without naming the worktree, and open-root rows with copies have no "also in N worktrees"
   badge. Design spec §3.4 kept list view unchanged (K1.5), so this needs a small design call.
8. **Detail header disabled reason** (visual review defect 5, Minor;
   `task-detail-header.component.ts` ~187): the reason sits under Change status rather than
   Start in chat, and does not name the worktree.
