# Context — phantom tool cancellations

User request (2026-12-04, /orchestrate): investigate follow-ups of the agent-stop fixes with CLI lanes.
This item: tool results that read "The user doesn't want to take this action right now. STOP..."
(Shape A) with no real user denial. PR #1655 (TASK_2026_2394_6a2a, merged 2026-12-04) added a
recovery guard and structured `[SessionLifecycle]` logs (false-cancellation-guard.ts) that should name
the trigger. Deferred "batch 3": queue host-generated messages behind a running tool turn.

## Log evidence collected (coordinator, 2026-12-04)
- Installed app `%LOCALAPPDATA%\Programs\Ptah` is 2.0.0.0, built before #1655: its logs contain only
  `[SessionLifecycle] Host interrupt or abort` (158 lines on 12-03/12-04), none of the new events
  (`Cancellation shape recognized`, `Permission callback disposition`, `Tool result classified`, ...).
- 4 days of installed-app logs contain one Shape A line (12-04 line 217473). Context excerpt:
  `.ptah/tmp/shapeA-1.log` in this worktree (git-ignored; contains session content, do not commit).
- New-event logs need a build containing #1655 (dev build planned by the coordinator).

## Gate 0.1
- Lane preference: user asked explicitly to use CLI lanes. Mode: enabled. Approval mode: lane-review.
- Type RESEARCH, depth Partial. Phases: research (lane) -> review (claude subagent, other family).

## Scope change (user, 2026-12-04)
User: "can we address and investigate those potential causes? and make sure they properly wait for a
turn completion so they don't interrupt a running tool call?"
Rule applied: every AUTOMATIC host path (message delivery, budget notice, config re-init, query
retirement/replacement, automatic deny, peer/parent steer by an agent) waits for the running turn,
including SDK-native turns the pump did not start. HUMAN actions (Stop, Send Now, subagent Stop, tab
close) stay immediate. App quit stays immediate but must not surface the Shape A text.
Flow: inventory + implementation-plan (codex lane) -> plan review (claude) -> batches -> code review -> PR.
