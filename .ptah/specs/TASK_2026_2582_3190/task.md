---
id: TASK_2026_2582_3190
status: in_review
type: BUGFIX
title: Record per-session outcomes in close-out memory step
depends_on: []
created: '2026-12-22T15:19:49.730Z'
updated: '2026-12-22T15:29:42.398Z'
description: >-
  The close-out memory step fails with reason curation-failed and detail null.
  The loop over linked sessions merges failed, threw and stalled into one
  boolean, so the error and the session are lost. Record per-session outcomes,
  log each non-success, define partial-success reporting and retry behavior,
  find the real cause, add tests.
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

The close-out memory step fails with reason curation-failed and detail null. The loop over linked sessions merges failed, threw and stalled into one boolean, so the error and the session are lost. Record per-session outcomes, log each non-success, define partial-success reporting and retry behavior, find the real cause, add tests.

Full context, plan and discussion live in [./context.md](./context.md).
