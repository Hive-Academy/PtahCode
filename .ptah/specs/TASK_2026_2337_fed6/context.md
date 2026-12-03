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

## Decision (user, 2026-11-28)

**Retire agent generation and route the Setup step to the AI team builder.** No template source
is supported. The branch stacks on `feat/setup-background-runs` (PR #1533) by merge, because the
Setup run store, the step table and the readiness code exist only there.

Scope:

1. Every Setup place that offered or pointed to "Generate agents" / `analyze/agents` as a new
   start routes to the AI team builder (`/onboarding/team-builder`) instead.
2. Chat readiness and the Setup home do not count or show an agent-generation check. The agent
   step of readiness is satisfied by the team builder where the code models an agents step.
3. Re-entry for existing agent-generation runs stays (`analyze/generate`, D7 in
   TASK_2026_2330_2fc3), so a run in progress can finish or be cancelled.
4. Backend template code (`agent-recommendation.service.ts`, `template-storage.service.ts`, the
   bound generation RPC) stays in this task; existing runs need the RPC. Removal is a later
   cleanup.

## Related: bots epic (TASK_2026_2274_eb79, PR #1433 phase 1, paused)

The bots epic requirement UR1 (user-requested) generates reviewed bot drafts in the Setup wizard
beside the skills step, in bots phase 4. Its plan keeps bot generation separate from the legacy
agent-file writes that this task retires, and builds drafts from the subagent designer, not from
agent templates. So bots phase 4 is the planned successor of Setup agent generation. This task
must not change the skills step (`analyze-skills.page.ts`, `StackSkillStore`), the phase 4 entry
point. PR #1433 is 9 days behind main and will need a merge with the Setup changes.

## Superseded proposal (template source options)

1. Read-only template-list RPC.
2. `analyze/agents` selection and preview page on the existing preview and bound start APIs.
3. Show the "Generate agents" entry again and count it in readiness only when a template exists.
4. Keep `analyze/generate` for running runs (D7 in TASK_2026_2330_2fc3).
