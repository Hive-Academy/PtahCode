# Batches — TASK_2026_2401_881a

| Batch | Scope | Executor | Projects | State |
|---|---|---|---|---|
| B-A | Provider attribution + sentinels + aliases (D2-D5) | codex lane f8b70243 (shared helper `usage-attribution.ts` written by orchestrator first) | shared (new `providers/provider-id-normalizer.ts`, usage sentinel helper), persistence-sqlite, agent-sdk (adapter/stream/stats owner), usage-analytics, rpc-handlers ledger reader | COMPLETE (393 tests, 4 tsc ok per report; orchestrator: SQL CASE now built from shared USAGE_PROVIDER_ALIASES, antigravity-cli/kimi aliases; sqlite 67/67) |
| B-B | Pricing: Kimi billing, display-id normalisation, Antigravity/Kimi priced (D6) | codex lane after B-A | shared `utils/pricing.utils.ts`, agent-sdk `provider-session-usage-ledger.ts`, usage-analytics sources | running (codex 6c95890c, resumed session) |
| B-C | Renderer: tier dialog model list (D1); provider labels/icons/accents for unknown, kimi-cli, sentinels; plan-limits stale card + duplicate Selected | Claude frontend-developer subagent (parallel to B-A) | libs/frontend/chat, libs/frontend/dashboard, libs/frontend/ui | COMPLETE (3 subagents, budget handoffs; fix 4b by orchestrator; chat-ui 5/5, dashboard 75/75 + 31/31, ui 120/120, tsc ok) |
