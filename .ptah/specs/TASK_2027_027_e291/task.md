---
id: TASK_2027_027_e291
status: in_review
type: BUGFIX
title: Cache and retry the own start time read of the worktree lease
depends_on: []
created: '2027-01-01T02:50:41.568Z'
updated: '2027-01-01T03:17:59.606Z'
description: >-
  The worktree lease fails when the PowerShell start time probe of the own
  process fails once. Cache it, share parallel probes, retry once.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

The worktree lease fails when the PowerShell start time probe of the own process fails once. Cache it, share parallel probes, retry once.

Full context, plan and discussion live in [./context.md](./context.md).
