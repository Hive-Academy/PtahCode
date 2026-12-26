---
id: TASK_2026_2623_bd7a
status: in_review
type: BUGFIX
title: Redact compound credential names such as secretKey and dbPass
depends_on: []
created: '2026-12-26T14:58:59.824Z'
updated: '2026-12-26T15:05:39.978Z'
description: >-
  redactSecrets keeps values of secretKey, jwtSecretKey, accessKeyId and dbPass;
  knowledge ingestion then stores them.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

redactSecrets keeps values of secretKey, jwtSecretKey, accessKeyId and dbPass; knowledge ingestion then stores them.

Full context, plan and discussion live in [./context.md](./context.md).
