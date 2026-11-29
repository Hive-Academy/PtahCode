---
id: TASK_2026_2353_7e1a
status: in_progress
type: BUGFIX
title: 'Raise the worktree git timeout to 30 minutes'
depends_on: []
created: '2026-11-29T12:00:00.000Z'
updated: '2026-11-29T12:00:00.000Z'
description: >-
  Child-session starts fail when `git worktree add` exceeds the 5 min
  WORKTREE_GIT_TIMEOUT_MS on a slow disk (measured 13 min checkout). Raise
  the budget to 30 min. Rollback, link and UI fixes follow in a separate task.
estimate: S
relates_to:
  - TASK_2026_2337_6d89
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Raise WORKTREE_GIT_TIMEOUT_MS from 5 to 30 minutes so child-session worktree checkouts on slow
disks finish instead of being killed mid-checkout.

Full context lives in [./context.md](./context.md).
