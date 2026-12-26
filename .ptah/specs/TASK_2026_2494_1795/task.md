---
id: TASK_2026_2494_1795
status: in_review
type: BUGFIX
title: 'Scope the Antigravity CLI profile so isolated profiles show no real quota'
depends_on: []
created: '2026-12-16T13:30:00.000Z'
updated: '2026-12-16T13:52:00.000Z'
description: >-
  Fix GitHub issue #1795: an isolated Electron profile showed the developer's
  real Antigravity quota. Resolve the Antigravity CLI profile from the effective
  home (HOME first on Windows when it is a native path), scope the agy child
  environment to that home, and refuse the keyring-backed usage probe when the
  profile holds no account material of its own.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Fix issue #1795: Antigravity quota leaked from the OS-level account into an isolated Electron profile.

Full context, evidence and decisions live in [./context.md](./context.md) and [./decisions.md](./decisions.md).
