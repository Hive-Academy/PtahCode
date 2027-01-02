---
id: TASK_2027_052_cb3e
status: in_progress
type: BUGFIX
title: Start child sessions with the workspace provider
depends_on: []
created: '2027-01-02T10:21:20.047Z'
updated: '2027-01-02T10:37:24.140Z'
description: >-
  ptah_session_start child sessions resolve the global provider instead of the
  workspace provider, ignore an explicit model, and leave worktrees behind on
  failure.
estimate: M
labels:
  - sessions
  - providers
relates_to:
  - TASK_2027_044_a2c7
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

ptah_session_start child sessions resolve the global provider instead of the workspace provider, ignore an explicit model, and leave worktrees behind on failure.

Full context, plan and discussion live in [./context.md](./context.md).
