# Context — TASK_2026_2531_ca19

## Origin
Split from TASK_2026_2530_1ca5 (PR #1931). User asked (2026-12-18): "how to allow for mentioning the
ptahcode in a pr so it reviews it? do we have this capability?" Answer: no. Triggers are only
`poll` and `manual` (`libs/backend/review-contracts/src/lib/review-run.schema.ts:101`). The poller
lists open PRs only; it reads only the bot's own issue comments (walkthrough upsert). No webhook,
no command parsing. User chose: implement as a separate FEATURE task after the bugfix PR.

## Research
`research-report.md` in this folder (grok lane, verified by the coordinator). Design sketch:
extend the poll tick (`ReviewSyncScheduleService.runTick`), read
`/issues/{n}/comments?since=<cursor>`, match `@<botLogin>` (+ optional `review`), ignore the bot's
own comments, accept only collaborators with write/maintain/admin, ack with an `eyes` reaction,
dedup by comment id, enqueue like a manual retry with a new `mention` trigger. Size M.

## Status
Created; not started. Next: FEATURE flow `plan` → document-review → `architecture` →
document-review → batch → implement → review → tests → completion, with CLI lanes (user
preference: lanes do the heavy lifting).
