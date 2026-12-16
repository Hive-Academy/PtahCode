# Decisions

## D1 - Compute the DTO nextFire from the scheduler calculation, not refresh the persisted value on tick

**Decision**: `CronJobService` builds every job DTO with
`CronScheduler.nextFireFor(job)`; `CronScheduler.nextFire(id)` delegates to the same
method. `scheduled_jobs.next_run_at` stays a save-time snapshot and is no longer the
source of a reported next fire.

**Options considered**

1. Refresh `next_run_at` inside the timer callback (and reconcile it in `start()`).
2. Compute the reported value at read time from the cron expression (chosen).

**Evidence**

- The column is written only by `create`/`update`. A tick, a restart, a sleep/resume and
  a stopped scheduler all leave it behind, so option 1 needs a write at each of those
  events and still has windows where list/get disagree with nextFire (for example
  between wake and the late timer callback, or while `cron.enabled` is false).
- Option 2 has no such window: all three reads call the same probe, so they cannot
  disagree, and a restart needs no reconciliation pass.
- The value is display-only. `CatchupCoordinator` uses `lastRunAt`, not `nextRunAt`, and
  the UI already guards the field with `enabled`. Nothing consumes the stored value as
  logic, so making reads independent of it has no behavioural ripple beyond the fix.
- Cost: one croner probe is ~0.24 ms in this workspace (measured with 1000 probes of
  five expressions). Cron lists are user-driven (the dashboard does not poll), so a
  list of tens of jobs costs a few milliseconds.
- A third path was rejected: probing in `CronJobService` with its existing
  `probeFireTimes` would duplicate the calculation the scheduler already owns.

**Reversible**: yes. Deleting `nextFireFor` and mapping `job.nextRunAt` again restores
the old behaviour; no schema or contract changes.

## D2 - Disabled jobs report null in the DTO as well

`nextFireFor` returns null for a disabled job (same rule as `nextFire`), so
`ScheduledJobDto.nextRunAt` is null for a paused job instead of the leftover snapshot.
The MCP view already nulled it (`enabled ? iso(nextRunAt) : null`), the UI checks
`enabled` before displaying it, and the issue's expected behaviour says disabled jobs
return null. This makes the three read paths agree on the same rule.

## D3 - Keep the persisted column

Removing `next_run_at` would need a forward-only migration and touches stores, DTOs and
the RPC surface for no user-visible gain. It remains a save-time snapshot; the read path
no longer trusts it. A future cleanup can drop it once no consumer reads the raw row.
