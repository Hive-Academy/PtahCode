---
id: TASK_2026_2384_4e84
status: in_review
type: BUGFIX
title: Refuse plan+deliverables on the Ptah CLI spawn path
depends_on: []
created: '2026-12-02T13:34:40.993Z'
updated: '2026-12-02T13:49:57.384Z'
description: >-
  Forward deliverables into PtahCliRegistry.spawnAgent and call
  laneDeliverablesPlanRefusal against the resolved permission, mirroring
  AgentProcessManager.doSpawn. Fixes #1605.
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Forward deliverables into PtahCliRegistry.spawnAgent and call laneDeliverablesPlanRefusal against the resolved permission, mirroring AgentProcessManager.doSpawn. Fixes #1605.

Full context, plan and discussion live in [./context.md](./context.md).
