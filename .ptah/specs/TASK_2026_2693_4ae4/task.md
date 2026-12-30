---
id: TASK_2026_2693_4ae4
status: backlog
type: BUGFIX
title: Never signal pid 0 or 1 from specs or the Pi shell cleanup
depends_on: []
created: "2026-12-29T18:26:07.992Z"
updated: "2026-12-29T18:26:07.992Z"
description: "A pid file that is still empty parses to pid 0; the spec cleanup then kills the whole process group and Jest exits with no summary. Add guarded pid helpers and use them in the specs and the default kill deps."
estimate: S
labels:
  - test
  - electron
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

A pid file that is still empty parses to pid 0; the spec cleanup then kills the whole process group and Jest exits with no summary. Add guarded pid helpers and use them in the specs and the default kill deps.

Full context, plan and discussion live in [./context.md](./context.md).
