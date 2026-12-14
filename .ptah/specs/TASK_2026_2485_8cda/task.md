---
id: TASK_2026_2485_8cda
status: in_progress
type: BUGFIX
title: "Phase A: hand off at the handoff stage, deliver to busy sessions"
depends_on: []
created: "2026-12-14T18:55:29.062Z"
updated: "2026-12-14T18:55:29.062Z"
description: "Auto-handoff fires only at limit and waits for an idle session; fire at handoff stage, deliver at turn boundary while background work runs, set a compaction window default, explain 14.0M vs ~38M count."
parent: TASK_2026_2484_b68b
estimate: L
labels:
  - token-economy
  - session-budget
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Auto-handoff fires only at limit and waits for an idle session; fire at handoff stage, deliver at turn boundary while background work runs, set a compaction window default, explain 14.0M vs ~38M count.

Full context, plan and discussion live in [./context.md](./context.md).
