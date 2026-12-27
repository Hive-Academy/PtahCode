---
id: TASK_2026_2470_1774
status: in_review
type: BUGFIX
title: De-flake the mcp-bench host-launcher guard-mode spec
depends_on: []
created: "2026-12-16T08:30:00.000Z"
updated: "2026-12-16T08:30:00.000Z"
description: GitHub issue #1774 - guard-mode spec is flaky on CI
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Fix the intermittent CI failure of `mcp-bench`
`src/transport/host-launcher.spec.ts` › "launchBenchHost › guard mode ›
catches a real-path handle the bench host released before the stop"
(GitHub issue #1774).

Full context and evidence live in [./context.md](./context.md) and
[./decisions.md](./decisions.md).
