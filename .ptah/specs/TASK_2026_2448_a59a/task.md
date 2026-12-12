---
id: TASK_2026_2448_a59a
status: in_review
type: BUGFIX
title: Stop sessions claiming a worktree from read-only Bash commands
depends_on: []
created: '2026-12-12T16:25:54.302Z'
updated: '2026-12-12T16:25:57.909Z'
description: >-
  SessionAutoLinkService claims another session's worktree from git -C / cd
  read-only commands; count only working evidence, guard owned worktrees, repair
  rows at startup.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

SessionAutoLinkService claims another session's worktree from git -C / cd read-only commands; count only working evidence, guard owned worktrees, repair rows at startup.

Full context, plan and discussion live in [./context.md](./context.md).
