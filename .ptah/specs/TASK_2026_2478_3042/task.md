---
id: TASK_2026_2478_3042
status: cancelled
type: FEATURE
title: "Give Codex (API) its own account home, independent of the ChatGPT home"
depends_on: []
created: "2026-12-14T16:08:52.047Z"
updated: "2026-12-14T16:08:52.047Z"
description: "Bind the Codex API key to a named codex-api account route instead of the ambient Codex home, so the Codex subscription and the Codex API key work at the same time"
estimate: L
relates_to:
  - TASK_2026_2475_6884
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Bind the Codex API key to a named codex-api account route instead of the ambient Codex home, so the Codex subscription and the Codex API key work at the same time

Full context, plan and discussion live in [./context.md](./context.md).

Status note (2026-12-29): cancelled because the goal is met by a different design: a codex-api lane with the key in the secure store (PR #1932). Multi-account Codex homes stay in issue #1733.
