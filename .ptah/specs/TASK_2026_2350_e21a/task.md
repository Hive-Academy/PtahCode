---
id: TASK_2026_2350_e21a
status: in_progress
type: REFACTORING
title: Kimi Code -- run via official kimi acp agent, remove CLI OAuth reuse
depends_on: []
relates_to: [TASK_2026_2337_6d89]
created: '2026-11-29T00:00:00.000Z'
updated: '2026-11-29T00:00:00.000Z'
description: >-
  Replace Kimi Code's reused CLI OAuth client, spoofed X-Msh-* headers, and
  credential-file rotation with the official kimi acp agent via the existing
  ACP adapter infrastructure. Add a CLI usage probe for the quota meter, or
  document the no-usage-source gap.
estimate: L
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here -- prose belongs in ./context.md. -->

Replace Kimi Code's reused CLI OAuth client, spoofed X-Msh-* headers, and credential-file rotation with the official kimi acp agent via the existing ACP adapter infrastructure. Add a CLI usage probe for the quota meter, or document the no-usage-source gap.

Full context, plan and discussion live in [./context.md](./context.md).

Note: created by hand after three ptah_task_create MCP timeouts (no partial folder was left behind by those calls). ID TASK_2026_2350_e21a was chosen above the highest ID visible in this worktree's .ptah/specs (2336) and above the sibling program's known in-flight IDs (2334, 2335, 2337, 2341) to avoid collision with parallel phases.
