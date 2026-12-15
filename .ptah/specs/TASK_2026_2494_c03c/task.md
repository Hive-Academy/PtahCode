---
id: TASK_2026_2494_c03c
status: in_progress
type: BUGFIX
title: Harden OpenAI proxy tool-call streaming and Ptah CLI lane liveness
depends_on: []
created: '2026-12-15T19:17:59.997Z'
updated: '2026-12-15T19:18:05.657Z'
description: >-
  Buffer and validate tool-call JSON in the OpenAI translation proxy before it
  reaches the SDK, and add a stall guard in the Ptah CLI stream loop, to stop a
  malformed tool call from hanging a lane forever.
estimate: M
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Buffer and validate tool-call JSON in the OpenAI translation proxy before it reaches the SDK, and add a stall guard in the Ptah CLI stream loop, to stop a malformed tool call from hanging a lane forever.

Full context, plan and discussion live in [./context.md](./context.md).
