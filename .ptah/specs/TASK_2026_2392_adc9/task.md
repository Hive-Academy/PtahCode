---
id: TASK_2026_2392_adc9
status: in_review
type: BUGFIX
title: Keep MCP bearer tokens out of child-process argv
depends_on: []
created: "2026-12-03T17:38:42.972Z"
updated: "2026-12-03T19:05:00.000Z"
description: Move MCP bearer tokens from spawned argv to env vars or 0600 temp files for SDK sessions and all CLI lanes
estimate: M
labels:
  - security
  - cli-lanes
  - mcp
relates_to:
  - TASK_2026_2391_6671
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Move MCP bearer tokens from spawned argv to env vars or 0600 temp files for SDK sessions and all CLI lanes

Full context, plan and discussion live in [./context.md](./context.md).
