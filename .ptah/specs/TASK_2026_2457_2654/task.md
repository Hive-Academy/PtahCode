---
id: TASK_2026_2457_2654
status: in_review
type: FEATURE
title: Show a header notice when Hands-on is refused during background work
depends_on: []
created: '2026-12-12T19:37:33.685Z'
updated: '2026-12-12T21:32:17.418Z'
description: >-
  Backend refuses the Hands-on restart while background work runs
  (canRestartQuery), so the query stays restricted but the header shows Hands-on
  On. Return a pending flag (e.g. sessionRolePending) and show "Hands-on applies
  after background work ends".
estimate: S
relates_to:
  - TASK_2026_2452_d902
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Backend refuses the Hands-on restart while background work runs (canRestartQuery), so the query stays restricted but the header shows Hands-on On. Return a pending flag (e.g. sessionRolePending) and show "Hands-on applies after background work ends".

Full context, plan and discussion live in [./context.md](./context.md).
