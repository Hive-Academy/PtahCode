---
id: TASK_2026_2355_5e2b
status: in_progress
type: BUGFIX
title: 'Child-session start: rollback, shared links, queue visibility'
depends_on: []
created: '2026-11-29T14:05:00.000Z'
updated: '2026-11-29T14:05:00.000Z'
description: >-
  Fix child-session start failures: rollback of locked partial worktrees,
  node_modules link create/remove with each worktree, serialized sibling
  checkouts, queued/provisioning/failed starts in the Sessions panel, failed
  start records that disappear, and ptah_task_create timeouts under load.
estimate: L
relates_to:
  - TASK_2026_2353_7e1a
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Fix the child-session start failures found on 2026-11-29.

Full context lives in [./context.md](./context.md).
