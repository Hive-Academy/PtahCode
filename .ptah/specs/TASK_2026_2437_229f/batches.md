# Batches — TASK_2026_2437_229f

Design source: `implementation-plan.md` (sections 1-5, 8). Lane rules: `lane-rules.md` (copy into every brief).
Executors: CLI lanes (codex: confirmed room; claude, grok available). Required Skills: none.

| Batch | State | Write set | Depends on | Executor | Report |
| --- | --- | --- | --- | --- | --- |
| B1 shared | pending | `libs/shared/**` | — | lane | `report-B1.md` |
| B2a auth producers | pending | `libs/backend/auth-providers`: active-provider-resolver, auth-manager, workspace-provider-profile-resolver, provider-env-resolver, provider-auth-resolver, effective-route, provider-models.service, ambient-deletion.e2e.spec, di/register.spec + specs of these | B1 | lane | `report-B2a.md` |
| B2b auth consumers | pending | `libs/backend/auth-providers`: workspace-llm-resolver, background-target-resolver, stored-model-offer, draft-verification, api-key.strategy, quota/*, cli.strategy.spec + specs of these | B1 | lane | `report-B2b.md` |
| B3 agent-sdk | pending | `libs/backend/agent-sdk/**` | B1 | lane | `report-B3.md` |
| B4 hosts | pending | `libs/backend/rpc-handlers/**`, `libs/backend/cron-scheduler/**`, `libs/backend/cli-agent-runtime/**` | B1 | lane | `report-B4.md` |
| B5 renderer | pending | `libs/frontend/**`, `apps/**` | B1 | lane | `report-B5.md` |

B1 runs alone first. B2a/B2b/B3/B4/B5 run in parallel (disjoint files).
Acceptance per batch: scoped tsc + eslint + focused jest by the lane; coordinator re-runs `npm run verify -- --related -p <projects>` and `-t lint,typecheck`.
