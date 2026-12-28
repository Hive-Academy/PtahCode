---
id: TASK_2026_2584_b848
status: in_review
type: BUGFIX
title: Stop curator queue saturation and wait timeouts
depends_on: []
created: '2026-12-22T16:34:38.658Z'
updated: '2026-12-22T17:14:18.436Z'
description: >-
  Memory curator single queue times out 100-155 times per day; long passes
  starve other sessions and close-out.
estimate: M
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Memory curator single queue times out 100-155 times per day; long passes starve other sessions and close-out.

Full context, plan and discussion live in [./context.md](./context.md).
