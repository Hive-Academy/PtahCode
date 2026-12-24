---
id: TASK_2026_2607_eb1e
status: in_progress
type: BUGFIX
title: Wire the bundled script runtime for the Linux worker and CLI hosts
depends_on: []
created: '2026-12-24T13:29:13.828Z'
updated: '2026-12-24T14:58:41.005Z'
description: >-
  Hosts that run the engine outside Electron main (packaged Linux worker, CLI
  engine hosts) pass the bundled runtime path to the engine.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Hosts that run the engine outside Electron main (packaged Linux worker, CLI engine hosts) pass the bundled runtime path to the engine.

Full context, plan and discussion live in [./context.md](./context.md).
