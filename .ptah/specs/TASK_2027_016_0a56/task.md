---
id: TASK_2027_016_0a56
status: in_review
type: BUGFIX
title: Make the schedule date test independent of the current year
depends_on: []
created: "2027-01-01T00:22:53.931Z"
updated: "2027-01-01T00:22:53.931Z"
description: cron-format.spec.ts used a fixed 2026 date as the current year and failed on main after the year changed.
estimate: XS
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

cron-format.spec.ts used a fixed 2026 date as the current year and failed on main after the year changed.

Full context, plan and discussion live in [./context.md](./context.md).
