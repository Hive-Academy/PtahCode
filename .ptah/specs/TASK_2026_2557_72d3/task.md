---
id: TASK_2026_2557_72d3
status: in_review
type: BUGFIX
title: Fix PtahCode Review never reaching a final state on some PRs
depends_on: []
created: '2026-12-19T21:37:01.843Z'
updated: '2026-12-19T22:32:12.759Z'
description: >-
  PtahCode Review sometimes stays pending forever (seen on PR #1940, #1943);
  find and fix the root cause, add a deadline so a lost signal always ends in a
  final state, and add a supported per-PR retry.
labels:
  - high-priority
relates_to:
  - TASK_2026_2542_267b
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

PtahCode Review sometimes stays pending forever (seen on PR #1940, #1943); find and fix the root cause, add a deadline so a lost signal always ends in a final state, and add a supported per-PR retry.

Full context, plan and discussion live in [./context.md](./context.md).
