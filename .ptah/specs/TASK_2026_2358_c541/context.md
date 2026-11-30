# TASK_2026_2358_c541: scheduled run terminal facts and required outputs (#1541)

Closes #1541. Release stream, ordered by the coordinator session (#1541, then #1530, #1519, #1531).

## Problem

`JobRunner.dispatch` (`libs/backend/cron-scheduler/src/lib/job-runner.ts:356-407`) drains the SDK
stream and marks the run `succeeded` with `summary ?? 'ok'` when:

- the stream ends with no `result` message (no terminal result at all);
- the `result` message has an error subtype other than `error_max_turns` or
  `error_during_execution` but still carries a `result` string (the string is read first);
- the job expected outputs (files, a verdict) that the agent never wrote.

The run row stores no SDK terminal subtype, turn count or stop reason, and an abort is recorded
as `skipped: aborted` with no source (caller signal, scheduler stop, user cancel).

## Plan

1. Migration (number from the coordinator): nullable columns on the cron run table
   `terminal_subtype TEXT`, `num_turns INTEGER`, `stop_reason TEXT`, `cancel_source TEXT`,
   `missing_outputs TEXT` (JSON array); on the cron job table `required_outputs TEXT` (JSON).
   The status CHECK is not changed.
2. `types.ts`, `run.store.ts`, `job.store.ts`: map the new fields; `IRunStore.setTerminalFacts`.
   `RequiredOutput = { kind: 'file'; path: string } | { kind: 'verdict'; marker: string }`.
3. `job-runner.ts`:
   - read the error subtype BEFORE the result prose; every `error_*` subtype fails the run;
   - no terminal result -> fail with `stream ended without a terminal result`;
   - persist subtype, num_turns, stop reason with the run (failures redacted and capped);
   - after success, check each required output (file exists and is non-empty under the job
     workspace root, no path escape; verdict marker present in the result text); a missing
     output fails the run and names it;
   - record the cancel source (`caller-signal`, `scheduler-stop`, ...) with the aborted run.
4. Shared DTO (`rpc.types.ts` `JobRunDto`) and the RPC mapper: add the optional fields.
   Create/update job inputs accept `requiredOutputs` (validated with zod at the RPC boundary).
5. Specs: job-runner, run.store, the migration.

## Out of scope

Renderer UI for the new fields (follow-up), provider fallback (#1530), persisted sessions (#1531).
