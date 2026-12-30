---
id: TASK_2026_2471_1722
status: in_review
type: BUGFIX
title: Pre-push di-lint passes on trees that CI di-lint rejects
depends_on: []
created: '2026-12-16T00:00:00.000Z'
updated: '2026-12-16T00:00:00.000Z'
description: >-
  Issue #1722: the pre-push di-lint gate can replay a cached PASS for a tree
  that CI rejects, because the scanner reads files the Nx task hash does not
  cover (git-ignored files, registration files outside the declared inputs).
estimate: S
labels:
  - ci
  - hooks
  - di
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Issue #1722: the pre-push di-lint gate can pass on a tree that CI's di-lint rejects.

Full context, measurements and decisions live in [./context.md](./context.md) and [./decisions.md](./decisions.md).
