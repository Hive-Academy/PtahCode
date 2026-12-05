---
id: TASK_2026_2407_9e83
status: in_progress
type: BUGFIX
title: Recover from phantom tool cancellations after CLI stream exit
depends_on: []
created: '2026-12-05T21:47:20.140Z'
updated: '2026-12-05T21:47:24.457Z'
description: >-
  Resume the session and deliver the guard's queued auto-continuation when the
  Claude CLI exits after an ambiguous cancellation; add CLI stderr/debug,
  callback timing and trigger instrumentation.
estimate: M
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Resume the session and deliver the guard's queued auto-continuation when the Claude CLI exits after an ambiguous cancellation; add CLI stderr/debug, callback timing and trigger instrumentation.

Full context, plan and discussion live in [./context.md](./context.md).
