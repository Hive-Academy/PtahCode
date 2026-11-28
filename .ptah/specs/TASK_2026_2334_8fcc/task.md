---
id: TASK_2026_2334_8fcc
status: in_progress
type: BUGFIX
title: Claude - remove OAuth plan-usage reader, use official SDK/CLI usage surface
depends_on: []
created: "2026-11-28T00:00:00.000Z"
updated: "2026-11-28T00:00:00.000Z"
description: "Remove Claude Code OAuth token reuse and private /api/oauth/* calls; get plan usage from official SDK rate_limit_event and a zero-turn CLI/SDK usage probe."
estimate: M
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Remove Claude Code OAuth token reuse and private /api/oauth/* calls; get plan usage from official SDK rate_limit_event and a zero-turn CLI/SDK usage probe.

Full context, plan and discussion live in [./context.md](./context.md).

relatesTo: TASK_2026_2337_6d89 (program folder is in the sibling worktree `provider-internal-apis`; `ptah_task_create` timed out repeatedly, so this folder was claimed by hand per the fallback procedure documented in `registry.md`'s header comment — exclusive mkdir on an unused `TASK_2026_NNNN_xxxx` name).
