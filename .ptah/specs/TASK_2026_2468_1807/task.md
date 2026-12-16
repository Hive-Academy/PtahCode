---
id: TASK_2026_2468_1807
status: in_review
type: BUGFIX
title: "Plan limits: mixed lane groups hide configured account cards"
depends_on: []
created: '2026-12-16T00:00:00.000Z'
updated: '2026-12-16T08:05:00.000Z'
description: >-
  Fix GitHub issue #1807: a lane group with runs on more than one account
  must not mark its owners as represented, so the Inspector still shows the
  configured account cards, their quota windows and the request meter.
estimate: S
labels:
  - plan-limits
  - chat-ui
relates_to:
  - TASK_2026_2402
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Fix GitHub issue #1807: a lane group with runs on more than one account must not mark its owners as represented, so the Inspector still shows the configured account cards, their quota windows and the request meter.

Full context, plan and discussion live in [./context.md](./context.md).
