---
id: TASK_2026_2525_6e8d
status: in_progress
type: REFACTORING
title: Make TaskWriterService the only publisher of task folders
depends_on: []
created: '2026-12-18T14:16:34.309Z'
updated: '2026-12-18T14:35:47.320Z'
description: >-
  P3 of TASK_2026_2512_e30c: session start taskFolder/taskId and
  orchestration.setState require an existing valid task.md; setState never
  creates a task folder.
estimate: M
relates_to:
  - TASK_2026_2512_e30c
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

P3 of TASK_2026_2512_e30c: session start taskFolder/taskId and orchestration.setState require an existing valid task.md; setState never creates a task folder.

Full context, plan and discussion live in [./context.md](./context.md).
