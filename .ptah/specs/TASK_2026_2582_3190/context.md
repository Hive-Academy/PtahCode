# TASK_2026_2582_3190: per-session outcomes in the close-out memory step

## Problem

The close-out `memory` step failed with reason `curation-failed` and `detail` null for three merged
tasks. The app log had no line with the close-out run ID. In `task-close-out.service.ts` the loop
over the linked sessions turned the result kinds `failed`, `threw` and `stalled` into one boolean.
The session and the reason were lost. One failed session marked the whole step failed, even when the
other sessions succeeded.

## Cause (proven from the app log)

For each of the three tasks, a `task-end` curation pass for a linked session ended as `stalled` with
the curator reason `curator-queue-wait-timeout` a few milliseconds before the learning step of the
same task ran. The pass never reached the curator: it waited more than 180 s in the single curator
job queue (`CURATOR_QUEUE_WAIT_CEILING_MS`) and gave up. The log shows 100 to 155 such timeouts per
day, so the queue is saturated by long passes (up to 500 queued observations per session). The
observations stay in the queue (`input left untouched for the next pass`), so no memory is lost.
The close-out step reported only the boolean.

The queue capacity is a separate problem and is not changed here.

## Change

- `memory-step-outcome.ts`: one outcome per session (kind, short code, and for an exception only its class name and error code),
  the `detail` format, and the reader for the sessions that already succeeded.
- `task-close-out.service.ts`: `curateMemory` curates every session on its own. An exception from
  the port is a `threw` outcome for that session only. Each session that did not succeed is logged
  once with the run ID, task ID, session ID, session reference, kind, code and error.
- Step state: `failed` with `curation-failed` when no session succeeded, `failed` with
  `curation-partial` when some did, `skipped` with `all-sessions-gated` when all were gated, `ok`
  otherwise. No new step state and no migration.
- Retry: the `detail` lists the sessions that succeeded (`done=`, hashed references). A retry,
  automatic or manual, curates only the other sessions.

## Detail format

`total=3 ran=1 gated=0 stalled=1 failed=0 threw=1 carried=0 done=<ref> | stalled:<ref>:<code> | threw:<ref>:<code>:<error>`

At most six issues are listed. The counts always cover every session.

## Retry of a failed close-out

Run `ptah_task_close_out { taskId, workspaceRoot }` for the task once the curator queue is idle.
Only the sessions without a finished pass are curated again.
