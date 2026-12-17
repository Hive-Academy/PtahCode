---
id: TASK_2026_2476_1593
status: in_review
type: BUGFIX
title: 'Codex child finishes its turn but parent status stays at starting'
depends_on: []
created: '2026-12-16T00:00:00.000Z'
updated: '2026-12-16T09:55:00.000Z'
description: >-
  The native Codex terminal settles SessionTurnStateRegistry but never reaches
  SessionSpawner.onTurnEnded, so a child's settled turn is never counted and
  ptah_session_status keeps showing "starting (first turn not started)".
estimate: M
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Fix GitHub issue #1593: a Codex child session finishes its native turn, but the parent status stays at `starting` with zero settled turns because the native terminal event never reaches `SessionSpawner.onTurnEnded`.

Full context and the trace live in [./context.md](./context.md); the settled choices in [./decisions.md](./decisions.md).
