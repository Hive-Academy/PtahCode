---
id: TASK_2026_2603_340f
status: in_progress
type: BUGFIX
title: Show the Tailscale permission step after a failed serve add
depends_on: []
created: '2026-12-23T20:02:02.149Z'
updated: '2026-12-23T20:08:06.784Z'
description: >-
  A failed tailscale serve add leaves a stale ownership record and shows a false
  exposure warning that hides the permission-denied step.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

A failed tailscale serve add leaves a stale ownership record and shows a false exposure warning that hides the permission-denied step.

Full context, plan and discussion live in [./context.md](./context.md).
