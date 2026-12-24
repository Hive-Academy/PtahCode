---
id: TASK_2026_2575_b9c6
status: in_review
type: BUGFIX
title: Separate output-limit from timeout in review command runner
depends_on: []
created: "2026-12-21T14:22:53.321Z"
updated: "2026-12-21T14:22:53.321Z"
description: "A deterministic 1MB output-cap hit in the review git command runner is misclassified as a retryable timeout, permanently terminal-failing PR context review when a changed export has a very common name (e.g. \"main\")."
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

A deterministic 1MB output-cap hit in the review git command runner is misclassified as a retryable timeout, permanently terminal-failing PR context review when a changed export has a very common name (e.g. "main").

Full context, plan and discussion live in [./context.md](./context.md).
