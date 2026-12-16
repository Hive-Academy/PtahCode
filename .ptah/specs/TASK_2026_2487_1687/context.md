# Context

GitHub issue #1687 (upstream Hive-Academy/PtahCode): a scheduled run that gives
up after a refused tool call is still recorded as `succeeded`, its summary is
truncated, and nothing about the refusal or the run's tool calls survives.

Observed run `01M94X96YADQ6J9PXARF2F4V6C` (2026-12-06): `job_runs.status =
succeeded`, `error_message = null` after 8.7 min of an 80-turn budget; the
summary was cut mid-sentence ("I've stopped the morning prep because you
declined my last command. ..."); no permission line was logged between start
and end under `bypassPermissions`; the run's `sessionId` had no transcript and
`ptah_session_read` refused it as an unknown child session.

Intent: make a stopped run investigable afterwards.

- (2) Record the stop reason and turns used, and do not record a run that
  stopped early as `succeeded`.
- (3) Store the full result summary.
- (4) Log tool use and rejection text when a scheduled run gets a tool refusal
  under `bypassPermissions`.
- (1) Keep the last N tool calls and results so `ptah_cron_runs` can show them;
  the full SDK transcript is a separate retention product decision.

The task is a backend change in `cron-scheduler` and `persistence-sqlite`.
`libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` has an
open PR from another branch and must not be edited.
