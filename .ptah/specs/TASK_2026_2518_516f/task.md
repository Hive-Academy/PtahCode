---
id: TASK_2026_2518_516f
status: in_review
type: BUGFIX
title: Fix remote access confirmed-device slot race
depends_on: []
created: "2026-12-17T19:13:08.084Z"
updated: "2026-12-17T19:13:08.084Z"
description: "Serialize device confirm with admission, let a new pairing replace an unconfirmed device, close superseded sockets."
estimate: M
relates_to:
  - TASK_2026_2458_c54c
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Serialize device confirm with admission, let a new pairing replace an unconfirmed device, close superseded sockets.

Full context, plan and discussion live in [./context.md](./context.md).
