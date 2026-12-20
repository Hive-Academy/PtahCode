---
id: TASK_2026_2566_3b93
status: in_progress
type: BUGFIX
title: Stop saving output checkpoints for lanes without a parent session
depends_on: []
created: '2026-12-20T15:04:30.345Z'
updated: '2026-12-20T15:04:53.771Z'
description: >-
  Parentless lanes (pull request reviews) leave checkpoints that grow
  global-state.json to 56 MB and cause GB-size memory peaks
estimate: S
relates_to:
  - TASK_2026_2563_a2c6
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Parentless lanes (pull request reviews) leave checkpoints that grow global-state.json to 56 MB and cause GB-size memory peaks

Full context, plan and discussion live in [./context.md](./context.md).
