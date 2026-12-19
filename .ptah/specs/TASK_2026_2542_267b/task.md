---
id: TASK_2026_2542_267b
status: in_review
type: BUGFIX
title: Stop stale and duplicate child session completion signals
depends_on: []
created: '2026-12-19T19:22:13.898Z'
updated: '2026-12-19T20:18:27.342Z'
description: >-
  Suppress parent turn signals while the child has queued input, mark signals
  stale after child stop, stop child CLI lanes on ptah_session_stop, guard
  auto-resume for stopped children.
relates_to:
  - TASK_2026_2377_2d42
  - TASK_2026_2540_7707
  - TASK_2026_2545_2224
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Suppress parent turn signals while the child has queued input, mark signals stale after child stop, stop child CLI lanes on ptah_session_stop, guard auto-resume for stopped children.

Full context, plan and discussion live in [./context.md](./context.md).
