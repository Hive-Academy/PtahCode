# Decisions — TASK_2026_2519_67d3

| # | Decision | Evidence | Source |
| --- | --- | --- | --- |
| 1 | Type FEATURE, depth Partial. Plan by Codex, cross-side plan review by Gemini (lane-review mode). | context.md Gate 0.1. | Orchestrator |
| 2 | Drop plan batch 2 (MCP effective-list rendezvous) from this release. Tool counts and schema bytes are stable per profile and are measured offline (TASK_2026_2516_6255 context.cjs). The rendezvous couples the MCP server to SDK launches and has the most failure modes. Telemetry keeps first-call usage and host section lengths (batches 1 and 3). | implementation-plan.md batch 2; release tomorrow. | Orchestrator (risk) |
| 3 | Lanes: L1 Codex = batches 1+3 (telemetry). L2 Codex = batches 5+6+7 (text cuts; owns the golden fixture). L3 Codex = batch 4 (STE child opt-out). Code review cross-family by Gemini. L1 must not change emitted SDK options, so the golden fixture stays with L2. | File sets in implementation-plan.md. | Orchestrator |
| 4 | Each cut ships only if the dev A/B (base / main / branch, Haiku) shows no loss of task success. | User decision 2026-12-17. | User |
| 5 | Plan review round 1 REVISE (2 Blocking, 3 Serious, 1 Moderate, 1 Minor). All accepted as amendments A1–A7 in implementation-plan.md; batch 4 and lane L3 dropped (A4). | plan-review.md | Peer |
| 6 | Code review (Gemini, cross-family): APPROVED with 2 Minor; both fixed in 40e7e00390 with tests; re-review APPROVED. | code-logic-review.md | Peer |
| 7 | Dev A/B harness: Playwright `_electron` probe (not committed) launches each Ptah Dev build with an isolated HOME and the real Claude login, Haiku, yolo autopilot, 4 prompts x 2 fixtures (PtahCode clone, Hive-Academy/roocode-generator clone), seeded bugs. Runs must be sequential: parallel dev instances lost the Ptah MCP server; those results were discarded. The branch build predates 40e7e00390 (telemetry-only fix, no prompt text change). | A/B logs; transcripts | Orchestrator |
