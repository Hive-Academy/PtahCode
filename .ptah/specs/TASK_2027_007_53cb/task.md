---
id: TASK_2027_007_53cb
status: in_review
type: BUGFIX
title: Return at once when a message to a busy child is held
depends_on: []
created: '2026-12-31T23:44:04.434Z'
updated: '2027-01-01T01:25:43.171Z'
description: >-
  ptah_session_send on a busy Codex or provider-session child waited for the
  whole turn; the call now returns when the message is held, and a later loss
  notifies the parent.
estimate: M
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

ptah_session_send on a busy Codex or provider-session child waited for the whole turn; the call now returns when the message is held, and a later loss notifies the parent.

Full context, plan and discussion live in [./context.md](./context.md).
