# Decisions

| # | Decision | Source | Evidence |
| --- | --- | --- | --- |
| 1 | FEATURE, Full; lanes enabled; approval mode `lane-review` | host reminder, memory | memory `cli-lane-delegation-preference` |
| 2 | Replace "auto-route + turn stamp" with host-verified pins | code evidence, put to user | resolver already ranks every routeless pin, then admits it |
| 3 | Under `enforce`, an unverified pin is ignored; the router's choice starts and the agent is told why | **user** | AskUserQuestion 2026-12-19 |
| 4 | A user-named lane is valid until the next message the user types in that session; injected turns do not end it; children and lanes do not inherit it | **user** | AskUserQuestion 2026-12-19 |
| 5 | Plan review (codex, cross-family): REVISE. Findings 1-10 accepted, blocking claims re-checked in code | peer review | plan-review.md |
| 6 | Fallback trigger evidence = host dispatched the lane primary, not a full failure proof; lane primaries only | coordinator | keeps card recovery, stops picking a fallback first |
| 7 | A dropped pin is recorded as `refusal` + `routed` | coordinator | avoids a migration of the CHECK constraint |
| 8 | Unknown resume ID with an unverified lane is refused, not started fresh | coordinator | resume records are in memory; a fresh start loses context silently |
| 9 | Second review: REVISE. Both Blocking/Serious groups and all notes adopted as proposed | peer review | plan-review-2.md |
| 10 | Registry undo is per record, so overlapping failed sends can be undone in any order | batch C report, coordinator fix | user-lane-pin.registry.ts |
| 11 | Gateway text counts only with proof of a human author; absent proof neither grants nor clears | batch C report | Telegram and Slack adapters carried no bot flag |
| 12 | Text typed directly to a lane, peer session or subagent is not recorded (follow-up); fails closed | batch C report | recipient is resolved inside cli-agent-runtime and agent-sdk |
| 13 | Code review: REVISE. All findings fixed, two wider limits recorded as follow-ups | code review | code-review.md |
| 14 | Feedback provenance is required, so a new caller cannot record generated text by omission | code review S2 | agent-feedback-sender.token.ts |
