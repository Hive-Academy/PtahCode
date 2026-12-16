---
id: TASK_2026_2483_1637
status: in_review
type: BUGFIX
title: "Harvest: later merge does not correct a cancelled-fallback verdict"
depends_on: []
created: '2026-12-16T00:00:00.000Z'
updated: '2026-12-16T00:00:00.000Z'
description: >-
  A cancelled spec without merge evidence must not reconcile its invocation
  events as failed, so a later merged record with a succeeded work review can
  still reach the rows.
labels:
  - skills
relates_to:
  - TASK_2026_2385_27d7
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here ? prose belongs in ./context.md. -->

GitHub issue #1637: a cancelled spec harvested before its merge resolved keeps
failed events even after a merged record with a succeeded review appears.

Full context, plan and discussion live in [./context.md](./context.md).
