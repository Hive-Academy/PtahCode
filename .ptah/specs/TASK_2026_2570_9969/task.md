---
id: TASK_2026_2570_9969
status: backlog
type: BUGFIX
title: Make backlog-recovery row-claim and draft-write atomic
depends_on: []
created: "2026-12-20T16:01:02.488Z"
updated: "2026-12-20T16:01:02.488Z"
description: "Close the remaining cross-process duplicate-memory race left open by TASK_2026_2561_30db: claim observation rows and write memory drafts in one transaction, not two separate steps."
estimate: M
labels:
  - memory-curator
  - follow-up
relates_to:
  - TASK_2026_2561_30db
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Close the remaining cross-process duplicate-memory race left open by TASK_2026_2561_30db: claim observation rows and write memory drafts in one transaction, not two separate steps.

Full context, plan and discussion live in [./context.md](./context.md).
