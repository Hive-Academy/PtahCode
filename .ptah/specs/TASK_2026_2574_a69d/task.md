---
id: TASK_2026_2574_a69d
status: in_review
type: BUGFIX
title: Give the provider-hang guard one grace window before it stops a turn
depends_on: []
created: '2026-12-21T13:52:04.151Z'
updated: '2026-12-21T14:17:52.515Z'
description: >-
  Account for a silent provider retry: one grace extension before
  provider-no-response, with the true total silence in the user message.
estimate: S
labels:
  - agent-sdk
  - watchdog
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Account for a silent provider retry: one grace extension before provider-no-response, with the true total silence in the user message.

Full context, plan and discussion live in [./context.md](./context.md).
