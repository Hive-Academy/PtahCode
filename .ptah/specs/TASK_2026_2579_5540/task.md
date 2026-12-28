---
id: TASK_2026_2579_5540
status: in_review
type: BUGFIX
title: Fix memory injector score floor above real RRF ceiling
depends_on: []
created: '2026-12-21T23:13:59.459Z'
updated: '2026-12-21T23:23:26.243Z'
description: >-
  MemoryPromptInjector's MIN_SCORE (0.05) sat above the real RRF-achievable
  maximum (~0.0385), so recalled memories never passed the filter and injection
  was always empty. Floor is now derived from the shared RRF_SEARCH_K constant.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

MemoryPromptInjector's MIN_SCORE (0.05) sat above the real RRF-achievable maximum (~0.0385), so recalled memories never passed the filter and injection was always empty. Floor is now derived from the shared RRF_SEARCH_K constant.

Full context, plan and discussion live in [./context.md](./context.md).
