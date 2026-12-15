---
id: TASK_2026_2473_b7c0
status: backlog
type: BUGFIX
title: Classify deterministic PR lookup errors and retry worktrees
depends_on: []
created: "2026-12-14T12:54:40.481Z"
updated: "2026-12-14T12:54:40.481Z"
description: "Two deferred findings from PR 1819: GitInvalidRefError is reported as a retryable lookup failure, and an existing close-out run keeps its first worktree path on a manual retry."
estimate: M
relates_to:
  - TASK_2026_2469_028c
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Two deferred findings from PR 1819: GitInvalidRefError is reported as a retryable lookup failure, and an existing close-out run keeps its first worktree path on a manual retry.

Full context, plan and discussion live in [./context.md](./context.md).
