---
id: TASK_2026_2571_19f7
status: cancelled
type: BUGFIX
title: Follow up on PR A review-deferred precision and race-condition gaps
depends_on: []
created: '2026-12-20T17:11:34.089Z'
updated: '2026-12-29T13:14:46.195Z'
description: >-
  PR A (TASK_2026_2559_0595, #1958) deferred 6 non-blocking items identified
  during its final review round: rework turn-start-time precision (C3), two
  task-close-out.service.ts concurrency findings (cleanup-waits-on-enrichment at
  :166, drain-admission race at :215), an injectable clock for
  WorktreeChangeTracker, the run_started_at-vs-created_at and git rm --cached /
  backslash-in-POSIX-names edge cases, and late facts arriving after the
  shutdown drain / a missing row after a forced stop.
estimate: M
relates_to:
  - TASK_2026_2559_0595
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

PR A (TASK_2026_2559_0595, #1958) deferred 6 non-blocking items identified during its final review round: rework turn-start-time precision (C3), two task-close-out.service.ts concurrency findings (cleanup-waits-on-enrichment at :166, drain-admission race at :215), an injectable clock for WorktreeChangeTracker, the run_started_at-vs-created_at and git rm --cached / backslash-in-POSIX-names edge cases, and late facts arriving after the shutdown drain / a missing row after a forced stop.

Full context, plan and discussion live in [./context.md](./context.md).
