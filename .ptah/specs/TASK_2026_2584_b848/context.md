# TASK_2026_2584_b848: stop curator queue saturation

## Problem

The memory curator runs every pass through one `CuratorJobQueue` (one pass at a time, FIFO promise
chain) with one wait ceiling of 180 s (`CURATOR_QUEUE_WAIT_CEILING_MS`). A pass that waits longer is
dropped with `curator-queue-wait-timeout`. The app log shows 100 to 155 of these per day. The close-out
`memory` step of a task meets the same queue and fails (see PR #1980, task TASK_2026_2582_3190).

## Measurement (read-only, app logs of 11 days, 12 to 22 December)

No database write, no app restart. Numbers are counts of log lines of the curator.

| Item | Value |
| --- | --- |
| Queue timeouts (`curation pass never dispatched`) | 1138 in 11 days, 103 per day, peak 193 |
| Distinct sessions that timed out | 260 |
| Timeouts that repeat an earlier timeout of the same session | 878 (77 %) |
| Timeouts per session, median / p90 / max | 3 / 9 / 31 |
| Gap between two timeouts of one session, median / p90 | 22 min / 134 min |
| Observations read again by timed-out passes (each retry drains up to 500 rows) | 242 897 (median 177, 131 passes at the 500 cap) |
| Trigger of the timed-out pass | idle 49 %, episode 22 %, turn-complete 13 %, session-end 8 %, task-end 4 %, user-cue 3 % |
| Bursts (gap over 3 min between timeouts) | 512 bursts, 239 with one timeout, largest 16 timeouts in 14 min; one burst of 10 `session-end` passes in 162 s |
| Multi-window passes that were dispatched | 404, 1691 windows (2 windows 154, 8 windows 66) |
| Timeouts that fall inside the run of a multi-window pass | 170 of 1138 (15 %) |
| Median gap from a multi-window dispatch to the next one | 2 windows 117 s, 6 windows 243 s, 8 windows 189 s |

Cost of a timed-out pass: zero model calls and zero tokens. The pass never starts. The real losses are
(1) the sessions wait for curation, (2) each retry reads and rebuilds the same up to 500 observations,
(3) each attempt spends one slot of the hourly curate limit (20 per hour), (4) close-out and explicit
passes wait behind background passes.

What the log does not show: the run time of a pass and the wait of a pass that did get its turn. A
pass that works is not logged, and a one-window pass writes no line. This fix adds that line.

### Cause

1. One slot, FIFO, no priority. An explicit `memory:runNow` pass and the close-out pass of a task wait
   behind any number of background passes.
2. A pass keeps the slot for all its windows (2 to 8, 25 to 37 s each, then one resolve call). A
   queue of three ordinary passes already exceeds 180 s, so the fourth pass in a burst always times out.
3. A timed-out pass is not parked. It comes back by the next trigger, so the same session is drained,
   rebuilt and queued again (77 % of the timeouts).
4. 85 % of the timeouts fall outside the run of any logged multi-window pass. Burst arrival against a
   service rate of about one pass per minute explains this. A background pass can also hold the slot
   while it waits for the background-work governor inside a window (4 events per day with a 10 minute
   hold); this is not proved by the log.

## Options

A. Raise the ceiling only. Simple. A user pass still waits behind a whole background burst, and a
   long ceiling is the reason the ceiling was added (the RPC has no abort).
B. Separate queue per class (second slot). More concurrency: the user wants a low bill, and the
   database has one writer. Rejected as the last option.
C. Retry with backoff in the trigger service. Does not shorten any wait. The timeouts are free, so the
   retry only moves the load. Rejected.
D. One slot, three priority classes, cooperative slices, per-class ceilings, bounded depth,
   a pass that parks while the governor holds background work. Chosen.

## Chosen design (option D, revised after the independent plan review)

`CuratorJobQueue` keeps its name, its single slot and its error class. It changes inside.

- Classes: `user` (explicit action, `userInitiated`) before `close-out` before `background`. Within a
  class the order is first in, first out. The class comes from a new optional `priority` field of
  `CurateInput`. `runCuratePass` sets `close-out` for source `task-end`. `userInitiated` maps to
  `user`. The field is not part of the coalesce key.
- Slices: a pass gets a `turn` handle. Between two windows it calls `turn.yieldIfDue()`. The pass
  gives the slot back only if the slice length (60 s, about two windows) has passed AND a waiting
  pass has the same or a higher class. It re-enters at the tail of its class (round robin). The pass
  function stays alive: no observation is lost or run twice, the windows already extracted stay in
  memory, and the observations are marked once, after the pass. Slices cut only between windows.
  A resumed pass checks `signal.aborted` and `captureOwnerHolds` again; a failed check ends it with
  the existing `stalled` result.
- No group-order logic. `curate()` coalesces per `workspace::session` key, so one pass per key is live.
  Order of the windows of one pass is kept across slices (test).
- Ceilings of the first turn: user 180 s (unchanged), close-out 600 s, background 1200 s. A pass that
  has started has no ceiling between slices (a drop would waste paid windows). It may wait behind
  `user` and `close-out` passes, which are human or task driven.
- Bounded depth: at most 16 waiting background passes. A further one is deferred at once with the
  existing reason `curator-queue-wait-timeout` (log line says queue full). No new reason: the task-end
  hook and the renderer list the reasons exhaustively. The deferral stats carry `refundSlot: true`
  and `MemoryTriggerService.refundUndispatched` returns the hourly slot for it, so a full queue cannot
  burn the 20 per hour limit and block close-out with the `hourly-limit` gate. Timeouts after a wait
  keep charging the slot (cost is not raised).
- Promotion: one `promotePass(key)` in the service. A user join sets the pass handle to
  `userInitiated`, ends a governor wait (`admission.promote`), and raises the queue entry (waiting,
  yielded or parked) to class `user` (`jobQueue.promote(key, 'user')`). The `CuratorCallOptions` of the
  pass is built from the shared pass handle, so the next window and the resolve call use the user
  lane. The log line for a join to a started pass is updated. A close-out call that joins a pass raises
  the class to `close-out` (never lowers).
- Governor: a governed (non user) pass asks the governor itself before EACH model call, outside the
  slot. At the checkpoint it first yields the slot when its slice is spent, then, if the governor is
  busy, parks (`parkForGovernor`: one `AbortController` owned by the pass, one wait, no loop) and
  re-enters at the tail of its class. The wait ends at the governor's clear or at its own 600 s
  ceiling. Every call of the pass carries `governorAdmitted`, so the internal-query gate does not hold
  it a second time inside the slot (the flag skips only the governor term of the gate; slot terms,
  caps, the 60 s slot timeout and the shutdown rejection stay; user lane and other callers are
  unchanged). A parked pass keeps its queue entry, so promote and shutdown reach it. Why: a governed
  call waits in the gate up to 600 s and the pass holds the single slot meanwhile; a pass has up to
  nine calls (simulation: one busy phase times out the user pass; a governor busy for 2 hours pins the
  slot for an hour and times out close-out passes).
- Shutdown: `stop()` is also called when memory is switched off in the settings, and `start()` runs
  again later. So the queue is never closed for good. `MemoryCuratorService.stop()` calls
  `jobQueue.cancelAll()`: waiting passes settle with `CuratorQueueClosedError` (deferral
  `host-shutdown`), a running or parked pass stops at its next checkpoint with the same error, and the
  queue accepts new passes after that. The observations stay unmarked.
- Log: one compact line per finished pass, `[memory-curator] curator pass finished`: class, outcome,
  wait ms, run ms, slices, windows, depth at start. One line when a pass is dropped: reason, class, wait
  ms, depth. No session text, no observation text.
- No change of the hourly limit, of the number of windows, of the prompts, of the model calls per
  window, and no migration.

## Cost effect

- Model calls per completed pass: unchanged (windows plus one resolve).
- The hourly limit (20 per hour) is unchanged and is still the upper bound. Passes that time out after a
  wait still spend a slot as before. A queue-full deferral returns its slot (nothing was sent).
- A timed-out pass spent no call. Passes that complete after the fix were owed work: their observations
  stay unprocessed otherwise and the next trigger runs the same calls later. So calls per day rise only
  by the backlog that the saturated queue withheld, at most up to the hourly limit. A slice never runs a
  window twice.
- Calls saved: none by design; parking only moves a governor wait outside the slot, so passes behind
  it are not dropped and not repeated.
- Fewer reads (estimate): the 878 repeated timeouts each re-read up to 500 rows.

## Tests (each guarantee)

- Queue unit tests: priority order, round robin, ceilings, depth cap, promote (waiting, yielded, parked),
  cancelAll (waiting, running, reuse after), slice yield only when contended by same or higher class,
  park, depth and stats.
- Window runner: checkpoint runs between windows, not before the first and not after the last; an error
  from the checkpoint ends the pass with the error.
- Service: user join promotes a queued pass and its lane (window 2 and resolve use the user lane);
  stop settles waiting passes as `host-shutdown` and the queue works after `start()`; task-end passes
  use class `close-out`; a yielded pass makes the same number of model calls as a pass that did not
  yield; queue-full deferral returns the hourly slot (trigger test).
- Simulation (fake timers) with the measured load: the burst of 10 `session-end` passes in 162 s,
  windows drawn from the measured histogram, 30 s per window plus 30 s resolve. Legacy queue (kept
  in the spec as reference) against the new queue: timeouts, completion time, user wait, model calls.

## Not done

Retry backoff in the trigger service, a second slot, a new deferral reason, a persistent
checkpoint of partial drafts. A slice does not survive an app restart (the observations stay
unmarked, as today).

## Results

Simulation (fake timers, seeded, in `curator-job-queue.simulation.spec.ts`): the measured burst of 10
background passes in 162 s, plus one close-out pass at 90 s and one user pass at 120 s; windows from the
measured histogram; 30 s per window and 30 s per resolve.

| | Before (180 s FIFO chain) | After (this change) |
| --- | --- | --- |
| Passes that timed out | 10 of 12 (8 background, close-out, user) | 0 of 12 |
| Passes completed | 2 | 12 |
| User pass: wait for its first window | behind the running pass, then dropped at 180 s | 0 s in the simulation, at most one slice (60 s) plus one window in general |
| Close-out pass | dropped at 180 s | starts after the user pass, before every background pass that had not run |
| Slowest background first turn | not reached | 828 s (ceiling 1200 s) |
| Model calls for the 12 passes | 14 (2 passes) | 80 (12 passes); the same calls the retries would make later |
| Slot busy time | n/a | 2 400 s = 80 calls x 30 s, no idle gap while work waited |

After the independent code reviews: close-out join from the task-end gate (`raisePriority`), class kept
for a join during the governor wait, a cancel check before the resolve and write tail, an abort re-check
after each checkpoint.
