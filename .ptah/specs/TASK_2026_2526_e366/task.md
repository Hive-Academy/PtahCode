---
id: TASK_2026_2526_e366
status: cancelled
type: FEATURE
title: Auto-clear terminal child sessions after result delivery (opt-in)
depends_on: []
created: '2026-12-18T14:16:47.063Z'
updated: '2026-12-18T14:32:03.162Z'
description: >-
  Opt-in setting (default off) that clears a finished child session after its
  result is delivered, via clearFinishedAndCloseTabs for that child only.
estimate: M
relates_to:
  - TASK_2026_2512_e30c
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Opt-in setting (default off) that clears a finished child session after its result is delivered, via clearFinishedAndCloseTabs for that child only.

Full context, plan and discussion live in [./context.md](./context.md).

Status note (2026-12-29): cancelled because PR #1923 delivered it and PR #1930 then removed its delivery-time trigger, so the goal as written no longer exists.
