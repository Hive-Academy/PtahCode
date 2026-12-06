---
id: TASK_2026_2410_3af1
status: in_progress
type: BUGFIX
title: Fix route_decide child-session card model for named-account parents
depends_on: []
created: "2026-12-06T12:38:18.983Z"
updated: "2026-12-06T12:38:18.983Z"
description: "CodeRabbit finding 4814950360 (PR #1684): child-session Decision Brief cards send a tier-id model that a named-account parent's host always rejects (model-catalog-unavailable) before provisioning. Plumb parent account state into SpawnDoContext and omit model for named-account parents."
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

CodeRabbit finding 4814950360 (PR #1684): child-session Decision Brief cards send a tier-id model that a named-account parent's host always rejects (model-catalog-unavailable) before provisioning. Plumb parent account state into SpawnDoContext and omit model for named-account parents.

Full context, plan and discussion live in [./context.md](./context.md).
