---
id: TASK_2026_2465_16d7
status: backlog
type: BUGFIX
title: Fix false positive in home-path privacy guard (case-insensitive /Users/ match)
depends_on: []
created: "2026-12-13T16:05:08.361Z"
updated: "2026-12-13T16:05:08.361Z"
description: "The home-path guard (scripts/check-home-paths.mjs) uses case-insensitive regex for the macOS /Users/ and Linux /home/ patterns, so lowercase text like the REST route \"/users/:id\" in .claude/skills/typescript-advanced-types/references/details.md matches as a home path. Fix: make the macOS/Linux patterns case-sensitive (real paths always use exact case), keep Windows patterns case-insensitive. Add tests for the false positive and for continued detection of real home paths."
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

The home-path guard (scripts/check-home-paths.mjs) uses case-insensitive regex for the macOS /Users/ and Linux /home/ patterns, so lowercase text like the REST route "/users/:id" in .claude/skills/typescript-advanced-types/references/details.md matches as a home path. Fix: make the macOS/Linux patterns case-sensitive (real paths always use exact case), keep Windows patterns case-insensitive. Add tests for the false positive and for continued detection of real home paths.

Full context, plan and discussion live in [./context.md](./context.md).
