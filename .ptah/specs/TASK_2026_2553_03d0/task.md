---
id: TASK_2026_2553_03d0
status: in_progress
type: BUGFIX
title: Fix voice reply pile-up with reply coalescing
depends_on: []
created: '2026-12-19T20:46:35.424Z'
updated: '2026-12-19T20:49:17.615Z'
description: >-
  Coalesce queued user voice messages and session/lane signals into one spoken
  reply; drop stale unplayed replies; keep user barge-in.
estimate: M
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Coalesce queued user voice messages and session/lane signals into one spoken reply; drop stale unplayed replies; keep user barge-in.

Full context, plan and discussion live in [./context.md](./context.md).
