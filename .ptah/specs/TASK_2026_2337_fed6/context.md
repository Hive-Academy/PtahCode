# Context — Restore a supported start for Setup agent generation

Follow-up of TASK_2026_2330_2fc3 (PR #1533). User decision 2026-11-28: defer the agent-generation
start to this task. PR #1533 hides the new-start entry ("Generate agents") and keeps re-entry for
existing agent-generation runs. Chat readiness counts 2 checks (project scan, skills).

## Findings (from the Batch 14 lane, impl-report-batch14.md in TASK_2026_2330_2fc3)

- Commit `9065bd9ae8` retired the old Choose agents and Generate agents pages on purpose.
- `libs/backend/agent-generation/src/lib/services/agent-recommendation.service.ts:43` has an
  intentionally empty built-in agent catalog.
- `libs/backend/agent-generation/src/lib/services/template-storage.service.ts:49` reads only the
  downloaded cache under `~/.ptah/templates/agents/`.
- `content-manifest.json:234-238` ships an empty `templates.files` list. A fresh Electron
  profile therefore has no template source.
- The bound generation API needs selected agent IDs and a confirmed preview token
  (`libs/backend/rpc-handlers/src/lib/handlers/wizard-generation-rpc.handlers.ts:316`, `:486`).

## Open product decision (needs the user)

Which template source is supported: ship templates in the content manifest, a remote catalog, or
retire agent generation and route the step to the AI team builder.

## Proposed implementation after the decision

1. Read-only template-list RPC.
2. `analyze/agents` selection and preview page on the existing preview and bound start APIs.
3. Show the "Generate agents" entry again and count it in readiness only when a template exists.
4. Keep `analyze/generate` for running runs (D7 in TASK_2026_2330_2fc3).
