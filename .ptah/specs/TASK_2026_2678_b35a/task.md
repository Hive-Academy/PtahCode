---
id: TASK_2026_2678_b35a
status: backlog
type: BUGFIX
title: Make offline-parent lane delivery survive restarts and stop endless retries
depends_on: []
created: "2026-12-29T14:24:25.245Z"
updated: "2026-12-29T14:24:25.245Z"
description: "Lane completions miss an offline parent after a restart, and a broken parent is resumed every 10 minutes without limit (issue #1576)."
estimate: M
labels:
  - sessions
  - P3
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Lane completions miss an offline parent after a restart, and a broken parent is resumed every 10 minutes without limit (issue #1576).

Full context, plan and discussion live in [./context.md](./context.md).
