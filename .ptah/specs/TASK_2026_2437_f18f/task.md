---
id: TASK_2026_2437_f18f
status: backlog
type: BUGFIX
title: "Defer only the stale chain, not the whole batch, in retirement apply"
depends_on: []
created: "2026-12-11T13:01:46.060Z"
updated: "2026-12-11T13:01:46.060Z"
description: "9ec6 r4 F1+F2: a stale-predecessor deferral defers the whole batch instead of its chain; deferred rows share the changed-since-preview reason code."
estimate: S
labels:
  - task-sources
  - review-followup
relates_to:
  - TASK_2026_2436_9ec6
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

9ec6 r4 F1+F2: a stale-predecessor deferral defers the whole batch instead of its chain; deferred rows share the changed-since-preview reason code.

Full context, plan and discussion live in [./context.md](./context.md).
