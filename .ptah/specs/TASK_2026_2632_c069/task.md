---
id: TASK_2026_2632_c069
status: in_review
type: DEVOPS
title: >-
  Speed up CI: fix Nx cache persistence, seed cache from main, purge skip/fixme
  tests
depends_on: []
created: '2026-12-26T18:39:30.526Z'
updated: '2026-12-26T18:42:59.112Z'
description: >-
  Fix Nx cache path so CI jobs persist task results, add push-to-main trigger so
  PRs restore a warm cache, skip platform-binary install on cache hit, and
  delete the skip/fixme test markers.
estimate: M
labels:
  - ci
  - performance
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Fix Nx cache path so CI jobs persist task results, add push-to-main trigger so PRs restore a warm cache, skip platform-binary install on cache hit, and delete the skip/fixme test markers.

Full context, plan and discussion live in [./context.md](./context.md).
