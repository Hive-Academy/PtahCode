---
id: TASK_2026_2555_3208
status: in_review
type: BUGFIX
title: Record the true decision fallback cause and call latency
depends_on: []
created: '2026-12-19T21:24:32.828Z'
updated: '2026-12-19T21:27:58.768Z'
description: >-
  Every phase the decision model does not decide records its real cause, and
  each decision call logs its duration and model.
estimate: S
labels:
  - routing
  - lane-routing
relates_to:
  - TASK_2026_2550_f664
  - TASK_2026_2546_0a2b
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Every phase the decision model does not decide records its real cause, and each decision call logs its duration and model.

Full context, plan and discussion live in [./context.md](./context.md).
