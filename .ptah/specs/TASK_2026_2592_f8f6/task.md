---
id: TASK_2026_2592_f8f6
status: in_review
type: BUGFIX
title: 'Fix flaky lane-completion-outcome git evidence (paths: null)'
depends_on: []
created: '2026-12-23T12:23:09.758Z'
updated: '2026-12-23T13:29:32.199Z'
description: >-
  lane-completion-outcome.spec.ts 'persists run evidence separately and marks
  concurrent writers on both rows' fails on several unrelated PRs with source:
  null and paths: null in the lane-run-changes file. Find the cause, decide
  whether the fault is in the test or in the product code, fix it without a bare
  retry or longer timeout, prove it with a repeated run of the spec.
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

lane-completion-outcome.spec.ts 'persists run evidence separately and marks concurrent writers on both rows' fails on several unrelated PRs with source: null and paths: null in the lane-run-changes file. Find the cause, decide whether the fault is in the test or in the product code, fix it without a bare retry or longer timeout, prove it with a repeated run of the spec.

Full context, plan and discussion live in [./context.md](./context.md).
