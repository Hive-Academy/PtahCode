# TASK_2026_2489_25d5 — Phase A2: in-turn session budget and in-turn handoff notice

Program: TASK_2026_2484_b68b (session economics). Phase A (TASK_2026_2485_8cda, PR #1831) merged
as fcdae135ba: the automatic handoff now fires at the `handoff` stage and is delivered at the
next turn boundary through the backend next-turn queue.

## Problem

The session budget snapshot changes only on the SDK `result` message, so the stage cannot move
during a turn. Evidence (program context.md "Added scope"): one SDK turn ran 38 min and 223 API
calls (+6.79M weighted) across an auto-compaction. A next-turn advisory cannot help inside such
a turn.

## Scope (from program context.md "A2")

1. Update the session-budget snapshot from per-assistant-message usage during a turn, not only on
   the SDK `result`. Keep the stage monotonic; `result` stays the authoritative total.
2. When the stage reaches `handoff` inside a turn, post one short in-turn notice through
   `MainThreadNoticeQueue` (`libs/backend/agent-sdk/src/lib/helpers/main-thread-notice-queue.ts`),
   delivered as `additionalContext` at the next main-thread tool result. Once per session per
   stage. Decide whether a pending notice survives turn end (`session-budget.service.ts` clears
   notices at turn end) — the next-turn advisory from Phase A covers the turn boundary.
3. Optional: a per-turn advisory when one turn exceeds N calls or X weighted tokens.

Prior research: TASK_2026_2485_8cda/research-report.md Q1 (snapshot source), Q3 (in-turn path),
Q4 (used figure), D5.

## Mode

Lanes enabled (Gate 0.1 as in the program). Approval: lane-review. Depth: Partial
(plan -> implement -> review), backend only (agent-sdk, maybe shared types); no UI change
expected, so no visual check unless the plan adds one.

## PR #1831 open follow-ups (tracked separately)

See TASK for follow-ups (backlog): PtahCode review on dfea9dee62 left 2 Major edge cases and
CodeRabbit minors in `follow-up-queue.service.ts`; the user chose to merge and track them.
