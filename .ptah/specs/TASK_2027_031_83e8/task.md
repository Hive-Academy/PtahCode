---
id: TASK_2027_031_83e8
status: in_review
type: BUGFIX
title: Skip the jq-dependent gate specs when jq or bash is missing
depends_on: []
created: '2027-01-01T03:19:24.430Z'
updated: '2027-01-01T04:03:32.850Z'
description: >-
  sync-release-branch.spec.ts runs workflow shell steps that need jq and a POSIX
  shell; on a computer without them (Git for Windows has no jq) the whole-tree
  specs of the pre-push hook fail for an unrelated change. Skip only those tests
  with a clear message, and never in CI.
estimate: XS
labels:
  - ci
  - tests
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

sync-release-branch.spec.ts runs workflow shell steps that need jq and a POSIX shell; on a computer without them (Git for Windows has no jq) the whole-tree specs of the pre-push hook fail for an unrelated change. Skip only those tests with a clear message, and never in CI.

Full context, plan and discussion live in [./context.md](./context.md).
