---
id: TASK_2026_2502_7278
status: in_review
type: BUGFIX
title: Stop inotify watch exhaustion from per-root spec watchers
depends_on: []
created: '2026-12-16T18:05:39.738Z'
updated: '2026-12-16T19:53:31.601Z'
description: >-
  The desktop app holds 65,029 of 65,536 inotify watches; chokidar watches every
  file of .ptah/specs for every workspace root ever warmed.
estimate: M
labels:
  - file-watcher
  - inotify
  - linux
  - performance
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

The desktop app holds 65,029 of 65,536 inotify watches; chokidar watches every file of .ptah/specs for every workspace root ever warmed.

Full context, plan and discussion live in [./context.md](./context.md).
