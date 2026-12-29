# Decisions — TASK_2026_2516_6255

| # | Decision | Evidence | Source |
| --- | --- | --- | --- |
| 1 | Type RESEARCH, depth Minimal (research then cross-side review). No code change in this task. | User item 2: "Measure first, then propose reductions." | Request |
| 2 | Lanes enabled; measurement by Codex (gpt-6.3-astra, medium), cross-side review by Antigravity Gemini (gemini-4-neon-high, medium). | User asked for Gemini, Codex and other CLI agents; `ptah_agent_list` 2026-12-17. | Request + evidence |
| 3 | Gemini verdict REVISE (4 Serious, 3 Moderate, 1 Minor, all on proposals; measurements reproduce). One revision round by the same Codex lane. | research-review.md; TASK_2026_2299 note at protocol-dispatcher.ts:722 confirmed by the orchestrator. | Peer |
| 4 | The program table row D is set to merged in this first PR, with the follow-up 1 result. | User request; #1900 merged as b5d02ec22d. | Request |
| 5 | Re-review round 2 by the same Gemini lane: all 8 findings resolved, APPROVED. | research-review.md "Re-review (round 2)". | Peer |
