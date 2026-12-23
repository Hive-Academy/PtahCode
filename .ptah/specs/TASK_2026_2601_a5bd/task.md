---
id: TASK_2026_2601_a5bd
status: in_progress
type: FEATURE
title: Bundle a dedicated runtime for script execution
depends_on: []
created: "2026-12-23T17:18:59.637Z"
updated: "2026-12-23T17:18:59.637Z"
description: "Ship a pinned Node runtime that only the execute_code child process uses; select it with a start-up probe and fall back with a warning."
estimate: L
relates_to:
  - TASK_2026_2600_81af
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Ship a pinned Node runtime that only the execute_code child process uses; select it with a start-up probe and fall back with a warning.

Full context, plan and discussion live in [./context.md](./context.md).
