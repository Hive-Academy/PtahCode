---
id: TASK_2026_2611_6f4f
status: in_review
type: BUGFIX
title: Make the workspace context spec wait by elapsed time
depends_on: []
created: '2026-12-24T18:36:55.457Z'
updated: '2026-12-24T18:38:35.103Z'
description: >-
  workspace-context-manager.spec.ts fails intermittently in CI because waitFor
  counts event loop turns
estimate: XS
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

workspace-context-manager.spec.ts fails intermittently in CI because waitFor counts event loop turns

Full context, plan and discussion live in [./context.md](./context.md).
