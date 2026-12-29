---
id: TASK_2026_2689_fceb
status: backlog
type: BUGFIX
title: "Settle each bot run once, even after an interrupt"
depends_on: []
created: "2026-12-29T17:02:12.844Z"
updated: "2026-12-29T17:02:12.844Z"
description: "A late result without a message id must not settle the next bot run; an abandoned interrupt cleanup must not skip the next run's only turn end."
estimate: S
labels:
  - bots
relates_to:
  - TASK_2026_2684_73a0
  - TASK_2026_2261_63e3
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

A late result without a message id must not settle the next bot run; an abandoned interrupt cleanup must not skip the next run's only turn end.

Full context, plan and discussion live in [./context.md](./context.md).
