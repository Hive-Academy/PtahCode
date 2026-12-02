---
id: TASK_2026_2384_rq7s
status: in_review
type: BUGFIX
title: >-
  Review queue: FIFO, parallel PRs, transient retries, re-steer on new commits
depends_on: []
relates_to:
  - TASK_2026_2382_878f
created: '2026-12-02T14:56:44.000Z'
updated: '2026-12-02T17:15:00.000Z'
description: >-
  Stop losing PR reviews: oldest-first queue, 2 PRs in parallel, retry
  transient GitHub failures, re-steer running reviews on new commits instead of
  superseding them
estimate: L
labels:
  - review
  - reliability
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Stop losing PR reviews: oldest-first queue, 2 PRs in parallel, retry transient GitHub failures, re-steer running reviews on new commits instead of superseding them.

Full context, plan and discussion live in [./context.md](./context.md).
