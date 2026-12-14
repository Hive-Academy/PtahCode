# Decisions — TASK_2026_2454_c4c3

| # | Decision | Evidence | Reversible |
|---|----------|----------|------------|
| 1 | Type BUGFIX, depth Partial. PR 1 = issues 1+2. Issue 3 (atmospheric nodes) waits for the screenshot and design notes from the parent. | Parent brief. | yes |
| 2 | Tab status `loaded` and `sleeping`, and turn phase `idle`, map to `idle`, not `completed`. A child session stays open and steerable after each turn. | Parent answer. | yes |
| 3 | PR 1 adds a pure model hook: optional `outcome` on `OwnedChild` and persisted children. completed/handed-off -> completed, stopped -> cancelled, interrupted/failed/timed-out -> failed, unknown -> fall back. The projection source passes no outcome yet. | The renderer cannot read the registry outcome (`SessionChildOutcome` is backend and tool text only). | yes |
| 4 | `stopped` maps to the existing `cancelled` state. | Parent answer. | yes |
| 5 | FOLLOW-UP PR (same task, new branch from `main`, after PR 1 merges): wire the host-to-renderer outcome field (backend + RPC type + projection source) so a real stopped or failed outcome shows on the canvas. PR 1 description must say that this wiring is not done yet. | Parent answer. | yes |
| 6 | The hover card becomes non-interactive and the `bridge` element is removed. The pinned card stays interactive and dismissible. | Root cause: the `bridge` div and the card are `pointer-events-auto` and cover neighbor plates. | yes |
| 7 | Review round 1 (Claude, implementer Codex): fix Serious stale `livePhase` (live registry wins), outcome only over non-live states, pinned-card flash, Escape guards, primary-button pointerdown. | code-logic-review.md | yes |
| 8 | NOT fixed in PR 1: (a) fallback root node without `rootSessionId` in `command-center-page.controller.ts` still has no `updatedAt` (file owned by the voice task); (b) persisted-only child with no live data now shows `idle` instead of `unknown`, so the scene dimming of `unknown` children without a tab stays unused for source-built nodes. Parent asked that finished children never show "unknown". | Parent brief + review items 2, 7 | yes |
