---
id: TASK_2027_044_a2c7
status: in_progress
type: BUGFIX
title: Use the workspace provider for a chat that runs in a worktree
depends_on: []
created: '2027-01-01T22:30:48.881Z'
updated: '2027-01-01T22:35:51.484Z'
description: >-
  A child or resumed Claude chat in a worktree read its provider from the
  worktree folder, fell back to the global default, and was refused when that
  was Codex.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

A child or resumed Claude chat in a worktree read its provider from the worktree folder, fell back to the global default, and was refused when that was Codex.

Full context, plan and discussion live in [./context.md](./context.md).
