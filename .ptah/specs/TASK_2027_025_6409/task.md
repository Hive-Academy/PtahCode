---
id: TASK_2027_025_6409
status: in_review
type: BUGFIX
title: Keep a pinned display in the page after a resize
depends_on: []
created: '2027-01-01T02:46:50.209Z'
updated: '2027-01-01T02:46:57.384Z'
description: >-
  On a paired tablet the agent opens a display in landscape. The user taps "Keep
  current view". After a rotation to portrait the pinned display disappears from
  the page, because a pin did not count as asked for by the user. Pinning an
  open display now counts as asked for.
estimate: XS
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

On a paired tablet the agent opens a display in landscape. The user taps "Keep current view". After a rotation to portrait the pinned display disappears from the page, because a pin did not count as asked for by the user. Pinning an open display now counts as asked for.

Full context, plan and discussion live in [./context.md](./context.md).
