# Decisions

| Date | Decision | Evidence | Source |
|---|---|---|---|
| 2026-12-04 | No real Shape A incident in installed-app logs 12-01..12-04; the one hit is slash-command request text | research-report.md timeline; research-review.md | codex lane + claude review |
| 2026-12-04 | #1655 works live: user Stop -> human-stop, no continuation | electron-live-check.md | coordinator |
| 2026-12-04 | Keep batch 3 deferred; first add diagnostics: SDK task_notification, host enqueue/yield/direct streamInput dispatch, plus interrupt origins the report missed (chat-session.service.ts:2277 stop-intent, config-reinit, disposeAllSessions, spawner hard-stop) | research-report.md "Log events to collect"; research-review.md missed paths and native-turn yield-gate gap | codex lane + claude review |
| 2026-12-04 | Scope change: fix the causes now (user request); batch 3 no longer deferred | context.md "Scope change" | user |
| 2026-12-04 | Plan = plan-review.md "Recommended minimal scope" (3 batches), replacing implementation-plan.md Batches 0-5. Premise fix: SDK queues streamed input (sdk.d.ts:4770 priority 'later', :6281 queued_turn_count, :5095 drain loop), so only interrupt/abort sites cut tools | plan-review.md Q2/Q3 (claude, cross-side of codex plan) | claude review, accepted by coordinator |
| 2026-12-04 | No SDK capability required; automatic interrupt/retire paths use wait-for-quiet (result/idle) plus recheck before the side effect. Open user decision in implementation-plan.md withdrawn | plan-review.md Q4 | claude review |
| 2026-12-04 | Agent-issued `ptah_session_stop` counts as automatic (waits for quiet); the immediate "subagent Stop" is the UI control | user listed "subagent Stop" as human; plan-review.md Batch 2 | coordinator (announced to user) |
| 2026-12-04 | Never send priority 'now'; automatic sends use priority 'later' + non-human origin; verify 'later' live during a 30-40 s Bash after implementation | plan-review.md Q2 caveat | claude review |
| 2026-12-04 | Batches run sequentially on this worktree (one lane at a time): B1 agent-sdk+rpc-handlers, then B2 cli-agent-runtime, then B3 Electron quit | user rule: never two lanes on one worktree | coordinator |
