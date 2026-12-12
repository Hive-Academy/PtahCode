# Context — #1731 log the Claude route and settle the 1M beta

- Issue: Hive-Academy/PtahCode#1731. Branch feat/claude-route-log. Worktree .claude-worktrees/feat-claude-route-log-c13b26b369c0.
- Type FEATURE, depth Partial (known requirements, 2 file-disjoint batches). Flow: batch -> implement -> review -> tests -> completion.
- Gate 0.1: lanes enabled (preference unknown, default). Approval mode lane-review (no document gate used: no plan/architecture documents).
- ptah_agent_list at start: codex confirmed room; claude, grok installed; antigravity Claude/GPT and kimi AT LIMIT.
- Research branch `docs/api-key-harness-research` is NOT on origin (fetch failed), so `research-report.md` of TASK_2026_2430_7576 could not be read. The issue text restates its findings; evidence comes from the code and the installed SDK instead.
- Sibling #1758 renames provider ids: this task renames none and does not touch ActiveProviderResolver / ProviderEnvResolver.

## Batches
| Batch | Lane | Write set | State |
| --- | --- | --- | --- |
| A backend route log + beta decision | codex | libs/backend/agent-sdk/src/lib/helpers/{sdk-query-options-builder.ts, claude-route-summary.ts(+spec), sdk-query-options-builder.betas.spec.ts} | pending |
| B renderer API-key note | claude | libs/frontend/chat/src/lib/settings/providers/{account-presentation.ts (accounts/), main-agent-reassign-popover.component.{ts,html,spec.ts}} | pending |
