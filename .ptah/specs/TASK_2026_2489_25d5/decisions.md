# Decisions — TASK_2026_2489_25d5

## D1 — Depth and flow
Partial (plan -> implement -> review), backend agent-sdk only. Plan by Codex lane, reviewed
in-process by the orchestrator (opposite side): APPROVED, see implementation-plan-review.md.

## D2 — Per-turn call/token warning
Deferred to Phase D (plan D6): thresholds need data across roles; a second prompt could compete
with the handoff notice.

## D3 — One implementation lane for four sequential batches
The batches share files (session-budget.service.ts, stream-transformer specs), so one Codex lane
runs them in order with focused checks after each, instead of four lanes. Effort high, not max.

## D4 — Review rounds
Code-logic review (Antigravity, gemini-4-neon-high; implementer Codex gpt-6.3-astra): REVISE with
3 Serious, 2 Moderate, 1 Minor; all confirmed and fixed with regression tests (fix-report.md).
Re-review: 6 fixed, 2 new defects from the fixes (Serious: reload forced autoHandoff false on a
'boundary' route; Moderate: shared realSessionId ownership on removal). Round 2 fixed both
(fix2-report.md); final re-review APPROVED (code-logic-rereview-2.md). A resultless turn end now
publishes a snapshot-only `session:stats` update so the renderer keeps Phase A eligibility.
