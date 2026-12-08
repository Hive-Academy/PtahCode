---
id: TASK_2026_2429_6205
status: in_review
type: BUGFIX
title: Stop leaking provider keys via shell env in ApiKeyStrategy
depends_on: []
created: "2026-12-07T20:48:14.166Z"
updated: "2026-12-07T20:48:14.166Z"
description: "Hotfix for #1715: drop the cross-variable ANTHROPIC_API_KEY env fallback for third-party providers and remove the global process.env writes in configureProviderApiKey."
estimate: S
labels:
  - security
  - auth-providers
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Hotfix for #1715: drop the cross-variable ANTHROPIC_API_KEY env fallback for third-party providers and remove the global process.env writes in configureProviderApiKey.

Full context, plan and discussion live in [./context.md](./context.md).
