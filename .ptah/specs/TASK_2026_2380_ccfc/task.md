---
id: TASK_2026_2380_ccfc
status: in_review
type: BUGFIX
title: Restore Kimi plan usage meter via official kimi web API
depends_on: []
created: '2026-12-01T18:56:44.274Z'
updated: '2026-12-01T20:30:23.766Z'
description: >-
  Replace the deleted private-endpoint Kimi quota reader with one that uses the
  official kimi web --json local server and GET /api/v1/oauth/usage.
estimate: M
relates_to:
  - TASK_2026_2379_60cb
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Replace the deleted private-endpoint Kimi quota reader with one that uses the official kimi web --json local server and GET /api/v1/oauth/usage.

Full context, plan and discussion live in [./context.md](./context.md).
