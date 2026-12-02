---
id: TASK_2026_2389_1846
status: in_progress
type: BUGFIX
title: Fix resume/offline-parent activation race (#1580)
depends_on: []
created: '2026-12-02T19:47:39.791Z'
updated: '2026-12-02T20:04:04.770Z'
description: >-
  Tab-rebind signal in chat:resume arrives too late, letting an offline-parent
  activation win a tab it no longer owns.
labels:
  - bug
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Tab-rebind signal in chat:resume arrives too late, letting an offline-parent activation win a tab it no longer owns.

Full context, plan and discussion live in [./context.md](./context.md).
