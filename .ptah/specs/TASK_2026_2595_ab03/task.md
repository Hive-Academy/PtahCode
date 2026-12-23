---
id: TASK_2026_2595_ab03
status: in_progress
type: BUGFIX
title: Let slow limit reads finish and give routing 5 seconds
depends_on: []
created: "2026-12-23T13:34:09.322Z"
updated: "2026-12-23T13:34:09.322Z"
description: "Routing stopped the Gemini usage command after 2 s, so its limits stayed unknown on every cold route."
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Routing stopped the Gemini usage command after 2 s, so its limits stayed unknown on every cold route.

Full context, plan and discussion live in [./context.md](./context.md).
