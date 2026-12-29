---
id: TASK_2026_2700_e4c0
status: in_progress
type: BUGFIX
title: Use a linear-time base64 check before image regex validation
depends_on: []
created: '2026-12-29T22:19:10.526Z'
updated: '2026-12-29T22:41:47.630Z'
description: >-
  Large base64 image strings can overflow the regex stack in schema checks; add
  one shared linear check, size check first, at the 5 sites.
estimate: S
labels:
  - workflow-speed-up
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Large base64 image strings can overflow the regex stack in schema checks; add one shared linear check, size check first, at the 5 sites.

Full context, plan and discussion live in [./context.md](./context.md).
