---
id: TASK_2026_2388_2db8
status: in_progress
type: BUGFIX
title: Notify host when a tab closes while another tab shows the session
depends_on: []
created: '2026-12-02T19:44:59.875Z'
updated: '2026-12-02T19:55:44.277Z'
description: >-
  Fix #1577: renderer skips any host notification when a closed tab's session is
  still shown elsewhere, stranding tab bindings and stream-end records.
labels:
  - github-1577
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Fix #1577: renderer skips any host notification when a closed tab's session is still shown elsewhere, stranding tab bindings and stream-end records.

Full context, plan and discussion live in [./context.md](./context.md).
