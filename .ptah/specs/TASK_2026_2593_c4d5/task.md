---
id: TASK_2026_2593_c4d5
status: in_review
type: DEVOPS
title: Reduce memory use of local Jest runs
depends_on: []
created: '2026-12-23T12:40:59.030Z'
updated: '2026-12-23T13:47:43.308Z'
description: >-
  Move the Jest cache off tmpfs, use isolatedModules for backend specs,
  type-check specs in CI, and limit parallel local runs.
estimate: M
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Move the Jest cache off tmpfs, use isolatedModules for backend specs, type-check specs in CI, and limit parallel local runs.

Full context, plan and discussion live in [./context.md](./context.md).
