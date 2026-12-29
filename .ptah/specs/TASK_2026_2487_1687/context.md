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

## Task description (moved from task.md)

**Status:** in_review  
**Type:** BUGFIX  
**Branch:** fix/scheduled-run-success  
**Issue:** #1687

## Symptom

A scheduled run that stopped early after a tool call was refused was recorded as
`succeeded` with `error_message = null`, its `result_summary` was cut at 500
characters, and the run kept no transcript. Under `bypassPermissions` nothing
logged which command was refused or why, and the SDK session id on the row had
no transcript to read.

## Root cause

`JobRunner.run` marked every dispatched prompt run `succeeded` unless the SDK
terminal message was an error subtype. A refusal is not an SDK error: the model
receives a rejection tool result, ends its turn, and the SDK reports
`subtype: 'success'`. The runner also sliced every stored summary to 500
characters and kept only the SDK session id, never the tool calls.

## Fix

See `decisions.md` and the PR.
