---
id: TASK_2026_2701_6ed9
status: in_progress
type: BUGFIX
title: Quit Ptah cleanly when Linux shuts down
depends_on: []
created: "2026-12-30T13:43:00.712Z"
updated: "2026-12-30T13:43:00.712Z"
description: "Linux power-off kills Chromium helpers before Ptah quits, so the main process aborts with SIGTRAP and skips its quit cleanup."
estimate: M
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Linux power-off kills Chromium helpers before Ptah quits, so the main process aborts with SIGTRAP and skips its quit cleanup.

Full context, plan and discussion live in [./context.md](./context.md).
