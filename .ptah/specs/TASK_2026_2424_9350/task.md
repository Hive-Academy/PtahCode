---
id: TASK_2026_2424_9350
status: in_review
type: BUGFIX
title: Make path containment treat backslash per host OS
depends_on: []
created: "2026-12-07T16:40:35.769Z"
updated: "2026-12-07T16:40:35.769Z"
description: "isPathWithinRoots converts '\\' to '/' on every OS, so on POSIX a path can pass containment and then resolve outside the root; fix and audit callers."
executor: antigravity
estimate: S
labels:
  - security
  - path-containment
relates_to:
  - TASK_2026_2412_64ac
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

isPathWithinRoots converts '\' to '/' on every OS, so on POSIX a path can pass containment and then resolve outside the root; fix and audit callers.

Full context, plan and discussion live in [./context.md](./context.md).
