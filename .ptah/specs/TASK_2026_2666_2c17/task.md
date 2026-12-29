---
id: TASK_2026_2666_2c17
status: backlog
type: FEATURE
title: Avoid full review runs for head changes without new reviewable code
depends_on: []
created: "2026-12-29T14:23:58.930Z"
updated: "2026-12-29T14:23:58.930Z"
description: "Every new PR head starts a full 4-lens review, including merge-from-main and docs-only heads, which wastes runs and keeps PRs from settling (issue #1708)."
estimate: L
labels:
  - review
  - P2
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Every new PR head starts a full 4-lens review, including merge-from-main and docs-only heads, which wastes runs and keeps PRs from settling (issue #1708).

Full context, plan and discussion live in [./context.md](./context.md).
