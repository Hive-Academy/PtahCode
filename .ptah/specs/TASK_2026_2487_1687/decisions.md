# Decisions

Task: GitHub issue #1687. Branch `fix/scheduled-run-success`.

## D1. A run with a refused tool call is recorded `failed`, not `succeeded`

- Options: keep `succeeded` and only add columns; record `skipped`; record
  `failed`.
- Evidence: `job_runs.status` has exactly `pending | running | succeeded |
  failed | skipped` (0004_cron.sql). `skipped` in this codebase means "ran to
  completion and deliberately did nothing, nothing to retry" (`types.ts`,
  `JobHandlerResult.outcome`), which is false here: the work was attempted and
  blocked, and a human can act on it. `failed` is the status the run history
  already uses for "this did not do its job".
- Implementation: the SDK terminal result can still be `success`, but when it
  reports a refused call (`permission_denials` or a `permission_denied`
  message) the runner throws `RunStoppedEarlyError`. `JobRunner.run` records it
  with `markFailed`, keeping the model's full final summary in `result_summary`.
- Reversible: yes, one branch in `job-runner.ts`.

## D2. Any refusal fails the run, even if the model recovered

- The model can be refused one call and finish the job another way. Detecting
  that reliably would mean parsing prose ("I stopped because ...") or guessing
  from turn order, and both lie in exactly the case this issue is about.
- A refusal under `bypassPermissions` is never a live user decision: the
  scheduled run is unattended (the permission mode is set in
  `sdk-query-runner.service.ts` `toolAccessOptions`). Treating it as a
  not-clean run is the conservative, honest reading, and `error_message`
  names the refused tools so the user can judge it.
- Reversible: yes; a later signal could narrow the rule.

## D3. Transcript: persist the last N tool calls, not the SDK session transcript

- What was implemented: `job_runs.tool_trace` (migration 0106), written by
  `JobRunner` from the SDK stream: the last 50 tool calls with redacted,
  500-character-capped input and result, and the refusal text on the refused
  call. It is exposed through `JobRunDto.toolTrace` and `ptah_cron_runs`
  (`CronRunView.toolTrace`), together with `terminalSubtype`, `numTurns` and
  `stopReason`.
- Why not the full transcript: a cron prompt run is an internal one-shot
  query, and those run with `persistSession: false` by design
  (`internal-query.types.ts`, `sdk-query-runner.service.ts`) so no
  `~/.claude/projects/<ws>/<id>.jsonl` exists. Even if it were persisted,
  `ptah_session_read` only reads child sessions known to the session spawner
  (`session-spawner.port.ts`, reason `unknown-child`), and a cron run is not a
  child session. Making it one is a product decision about retention,
  location and format of every scheduled run's transcript, not something to
  smuggle in through this bugfix.
- Open product decision: whether scheduled runs should persist their SDK
  session (disk growth, retention policy, privacy of prompts and tool output)
  and register it so `ptah_session_read` can read it. Until then the bounded
  trace answers "what did the run call, and what refused it".
- Reversible: the column is additive and nullable.

## D4. Redacted, safety-capped result summary; the warning keeps its cap

- `job_runs.result_summary` is TEXT with no SQL limit. The 500-character slice
  was the reason the observed summary ended mid-sentence, so the summary is now
  redacted (`redactRunOutput`) and capped only at a 32 KB (`32_768`-character)
  safety ceiling (`STORED_SUMMARY_CAP`) on both success and stopped-early
  paths. The MCP-unavailable warning (300 chars) and the model-cap note
  (200 chars) keep their own caps and are appended after the summary cap on
  success: they are decoration, not the model's answer.
- Error messages stay capped at 500 (`terminalText`) and the missing-outputs
  tail stays a redacted 500-character tail: those are diagnostics of a failed
  stream, not the run's result summary.

## D5. Refusal logging

- `system`/`permission_denied` messages are logged at `warn` with tool name,
  tool-use id, decision reason and type, and the rejection text, redacted and
  capped. `permission_denials` on the terminal result is logged too when it is
  the only source (it is the authoritative list). One line per refused call:
  the two sources are merged by tool-use id.
- The tool trace keeps the error tool result, so the rejection text survives
  even when neither SDK record names it.

## D6. Files deliberately not touched

- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`
  (open PR from another branch). No change here needs it: the run history
  reaches `ptah_cron_runs` through `cron-namespace.builder.ts` and
  `CronJobService`.
- The SDK option builders: `persistSession: false` is unchanged (see D3).
