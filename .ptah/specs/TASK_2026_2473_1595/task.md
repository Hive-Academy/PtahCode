---
id: TASK_2026_2473_1595
status: in_review
type: BUGFIX
title: Cron list/get nextFire can remain in the past while next-fire calculation is current
depends_on: []
created: '2026-12-16T00:00:00.000Z'
updated: '2026-12-16T00:00:00.000Z'
description: >-
  GitHub issue #1595: scheduled_jobs.next_run_at is written only when a job is
  saved, so ptah_cron_list/get report a past next fire after a timer tick
  while ptah_cron_next_fire computes the future occurrence. Derive every DTO
  next fire from the scheduler calculation.
executor: opencode
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here ? prose belongs in ./context.md. -->

Issue #1595. Read the intent in [./context.md](./context.md) and the settled choices in
[./decisions.md](./decisions.md).
