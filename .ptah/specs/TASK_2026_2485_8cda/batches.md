# Batches — TASK_2026_2485_8cda

Total: 3 lane batches (B4 merged into B3), 2 waves. Executor per route card 1069cd41 (implement: codex gpt-6.2-sol max).
Plan validation: orchestrator against research-report.md and code spot-checks (decisions D4).

| Batch | Scope | Projects | Write set | Wave | Status |
| --- | --- | --- | --- | --- | --- |
| B1 | (c) tightenWindowTokens default 200000; autoHandoffAtLimit doc = handoff stage | shared, agent-sdk, platform-core | session-budget.types.ts (+spec), session-budget-config.provider.spec.ts, session-budget.service.ts (comments) (+spec) + platform-core file-settings-keys (orchestrator) | 1 | COMPLETE |
| B2 | (a) fire at stage >= handoff; (d) advisory wording | chat | session-auto-handoff-coordinator.service.ts (+spec), follow-up-queue.service.ts (stage predicate only) (+spec), session-handoff-prompts.ts (+new spec), text-asserting specs | 1 | COMPLETE (chat related tests pass; lint+typecheck 4 projects pass) |
| B3 | (b) automatic advisory via next-turn queue; Cancel via chat:queued-withdraw; not restored to composer on Stop | chat | follow-up-queue.service.ts (+spec), coordinator doc/onSettled | 2 | COMPLETE (chat related tests, lint, typecheck pass; commit 3f13d3b049) |
| B4 | settings label/help for autoHandoffAtLimit and tightenWindowTokens | chat (renders) | session-budget-settings.component.ts (+spec) | 2 | MERGED INTO B3 (3 strings; a separate max-effort lane is waste) |

Risks: B2 and B3 both edit follow-up-queue.service.ts -> sequential. B4 renders -> Electron visual
check (both themes) before PR ready. No checks on `chat` while a lane edits it.
