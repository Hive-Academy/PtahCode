---
id: TASK_2026_2690_3e10
status: backlog
type: BUGFIX
title: Stop work after the container smoke test
depends_on: []
created: "2026-12-29T17:05:14.912Z"
updated: "2026-12-29T17:05:14.912Z"
description: "boot-order.spec lets the install-scope migration start run after the test ends, which logs \"Cannot log after tests are done\" 16 times per ptah-electron run."
estimate: XS
labels:
  - test
  - electron
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

boot-order.spec lets the install-scope migration start run after the test ends, which logs "Cannot log after tests are done" 16 times per ptah-electron run.

Full context, plan and discussion live in [./context.md](./context.md).
