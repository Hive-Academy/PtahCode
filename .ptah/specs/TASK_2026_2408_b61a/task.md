---
id: TASK_2026_2408_b61a
status: in_review
type: FEATURE
title: >-
  Parse provider limit-window + reset, persist with lane outcome, fix verdict
  blocking
depends_on: []
created: '2026-12-06T12:34:27.604Z'
updated: '2026-12-06T15:42:59.550Z'
description: >-
  Parse five-hour/weekly limit window + reset timestamp from provider
  usage-limit errors, persist with lane outcome, and make deriveLaneLimitVerdict
  block until the parsed reset (R21.1 / kimi finding 7).
estimate: L
labels:
  - lane-routing
  - plan-limits
relates_to:
  - TASK_2026_2405_c2fb
  - TASK_2026_2404_442d
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Parse five-hour/weekly limit window + reset timestamp from provider usage-limit errors, persist with lane outcome, and make deriveLaneLimitVerdict block until the parsed reset (R21.1 / kimi finding 7).

Full context, plan and discussion live in [./context.md](./context.md).
