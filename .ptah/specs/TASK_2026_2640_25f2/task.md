---
id: TASK_2026_2640_25f2
status: in_progress
type: BUGFIX
title: Give persistence-sqlite tests a 30 s time limit
depends_on: []
created: '2026-12-27T21:04:34.964Z'
updated: '2026-12-27T21:04:53.503Z'
description: >-
  Real-disk SQLite tests exceed the 5 s Jest default on slow Windows runners and
  fail the publish build.
estimate: XS
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Real-disk SQLite tests exceed the 5 s Jest default on slow Windows runners and fail the publish build.

Full context, plan and discussion live in [./context.md](./context.md).
