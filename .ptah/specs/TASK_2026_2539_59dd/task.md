---
id: TASK_2026_2539_59dd
status: backlog
type: BUGFIX
title: Fix the plan-limit dials disclosure accessibility defects
depends_on: []
created: "2026-12-19T18:51:48.508Z"
updated: "2026-12-19T18:51:48.508Z"
description: "In InspectorLimitsDialsComponent, aria-controls points at a panel that is not in the DOM when closed, and Escape does not close the provider detail."
estimate: S
labels:
  - chat-ui
  - plan-limits
  - electron
relates_to:
  - TASK_2026_2537_175d
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

In InspectorLimitsDialsComponent, aria-controls points at a panel that is not in the DOM when closed, and Escape does not close the provider detail.

Full context, plan and discussion live in [./context.md](./context.md).
