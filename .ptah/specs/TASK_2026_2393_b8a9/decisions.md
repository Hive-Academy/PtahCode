# Decisions - TASK_2026_2393_b8a9

| # | Decision | Source | Evidence |
| --- | --- | --- | --- |
| D1 | Budget dimensions (weighted, raw, context, duration) never pause or deny tools; the highest phase is `asked-handoff`. | user | "advisory and never as a limiter" |
| D2 | Missing usage telemetry is not a budget event: no ask, no pause. | evidence | Fail-closed on missing data caused false handoff asks (memory `budget-monitor-telemetry-handoff`). |
| D3 | The ask tells the agent to finish its current task or milestone and hand off only at that boundary, never mid-task. | user | "without ... stopping without finishing its task or milestone" |
| D4 | Child session runtime cap becomes a reminder only: no pause, no interrupt, no automatic successor at the cap. Agent-initiated handoff stays. | user | Same statement; incident: idle child handed off at 120 min. |
| D5 | The lane repeat-call loop guard (ask at `repeatAt`, pause at 2x) is kept: it is a loop safety guard, not a budget cap. Reported to the user as kept. | evidence | lane-budget-guard.ts header: "There is no tool-call budget". |
| D6 | Default values (3,000,000 weighted, 90 min, 120 min) are unchanged; they now only time the advisory. Raising them is left to the user (cost setting). | evidence | Money-related defaults are user-reserved. |
| D7 | Session-level budget auto-handoff (frontend, 50M tokens) and the phantom tool-denial bug are follow-ups, not in this task. | evidence | Different code paths (libs/frontend/chat, sdk-permission-handler hard deny). |
| D8 | Route: classification BUGFIX/Full by rule (host pre-flight not called). Gate 0.1 rows recorded in context.md; impl-shared-sdk fallbackCause low-confidence (modelProposal o2, 0.4593); overallConfidence 0.5791; usage 2 requests, 953 input tokens. | ptah_route_decide | routeId f80607bf-d788-4e20-8116-d694d7b8f616 |
| D9 | Batch 1 moved from antigravity to a codex lane: the antigravity lane failed in 6 s (it rejects the `ptah_inspect` tool schema, regex lookahead unsupported). Both batches are codex; the code review is claude family (subagent). | evidence | agent 37408947 output |
| D10 | Budget-driven "fresh instead of resume" removed for lanes (lane-resume-gate) and subagents (subagent-resume-advice): refusing a resume for a budget reason is a limiter. | review | code-logic-review.md finding 1 |
| D11 | Review round 1: REVISE (1 blocking, 1 moderate, 2 minor), all four fixed in one round. Re-review: APPROVED. Its new Moderate finding (a lane resumed more than about 76 min after its first launch never gets the duration advisory, agent-budget-coordinator.ts:60,68-72) cannot break a lane config or lose data, so it is a named follow-up, not fixed here. | review | code-logic-review-fixes.md |
