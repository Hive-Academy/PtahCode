---
id: TASK_2026_2476_4bd0
status: in_progress
type: BUGFIX
title: Fix instance model picker to use instance key slot
depends_on: []
created: '2026-12-14T14:52:57.928Z'
updated: '2026-12-14T15:03:32.676Z'
description: >-
  Instance rows in the model/effort popover load models through
  provider:listModels (provider-wide key slot) instead of ptahCli:listModels
  (instance key slot), so a CLI instance with only an instance-level key shows a
  false no-key error.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Instance rows in the model/effort popover load models through provider:listModels (provider-wide key slot) instead of ptahCli:listModels (instance key slot), so a CLI instance with only an instance-level key shows a false no-key error.

Full context, plan and discussion live in [./context.md](./context.md).
