# Context

## Issue

GitHub issue #1595 (upstream Hive-Academy/PtahCode):

> In Ptah Desktop 2.0.0, an enabled recurring schedule's `ptah_cron_list` and
> `ptah_cron_get` responses showed a November 22 next fire even after run history
> recorded a December 1 timer tick. A read of `ptah_cron_next_fire({ id })` for the
> same schedule returned the expected future occurrence. The tick was skipped
> because of the selected provider, and no job was run manually to test this.

Expected: all three reads agree on the next future occurrence for enabled jobs after a
timer tick or restart. Disabled jobs and jobs with no future occurrence return null.

## Observed data flow

- `scheduled_jobs.next_run_at` is persisted. It is written by
  `CronScheduler.create` and `CronScheduler.update` only (a croner probe at save time).
- `JobRunner` fires on a timer tick but never writes `nextRunAt` back; it only updates
  `lastRunAt`. Nothing else writes `next_run_at`, so after one tick the column names
  the slot that already fired.
- `CronJobService.list/get` mapped that stored `nextRunAt` into `ScheduledJobDto`.
  The MCP layer (`cron-namespace.builder.ts` `toJobView`) renders it as `nextFire`.
- `ptah_cron_next_fire` instead calls `CronScheduler.nextFire`, which probes the cron
  expression and timezone at read time.

So the two read paths had different sources: a stale snapshot versus a live
calculation. A restart does not help either: the snapshot survives the process, and
nothing reconciles it at boot.

## Scope

- `libs/backend/cron-scheduler/src/lib/cron-scheduler.ts`
- `libs/backend/cron-scheduler/src/lib/cron-job.service.ts`
- Their colocated specs, plus the `rpc-handlers` cron spec that builds the real
  service over a fake scheduler.

## Acceptance

- `list`, `get` and `nextFire` agree for the same id and timezone on the same clock,
  including when the persisted `nextRunAt` is in the past.
- Disabled jobs and jobs with no future occurrence return null from all three.
- A focused regression spec covers the three read paths against one fake clock.
