# Decisions — TASK_2026_2401_881a

| # | Decision | Evidence | Source |
|---|---|---|---|
| D0 | BUGFIX, Partial; lanes enabled, approval lane-review | route_decide pre-flight (0.85/0.80); memory cost-mode expired 2026-11-27 | route + memory |
| D1 | Tier dialog lists models via `ptahCli:listModels {id}` (instance key) instead of `provider:listModels` | research-report R1 | evidence |
| D2 | One shared provider-id normaliser: `claude`, `claude-cli`, `claude-subscription` -> `anthropic`; `codex` -> `openai-codex`. Applied on write and at read/aggregation (so old rows merge) and in replay/live dedup | R2 alias split, duplicate rows | evidence |
| D3 | Historical rows with provider `unknown` whose model is a Claude family id are attributed to `anthropic` at read time; other unknown rows show "Unattributed" | 89.9% of cost under Unknown; model ids are claude-* | evidence; reversible (read-time only, no data rewrite) |
| D4 | New rows: the SDK adapter passes `providerProfile?.providerId ?? capacityRoute?.providerId` to the stats owner | R2 sdk-agent-adapter.ts:1200,1727 | evidence |
| D5 | Sentinels `__session_residual__` / `__unattributed__` get human labels in one shared helper used by dashboard + sidebar | R2 | evidence |
| D6 | Kimi billing mode becomes `subscription` (same as Antigravity/Grok); display-style ids like "Opus 5.5 (medium)" are normalised before price lookup | R2 pricing gaps; Kimi Code is a membership plan | evidence |
| D7 | Anthropic Admin usage/cost API (needs `sk-ant-admin` key) is out of scope; reported to the user as a follow-up | a normal key cannot call it | user-reserved (new credential type) |
| D8 | One CLI lane at a time (3.3 GB free of 13.9 GB); frontend batch runs as an in-process Claude subagent | memory `lane-concurrency-memory-limit` | evidence |
| D10 | User (16:25): Claude 5-hour usage at 93% — all heavy work (review, fixes, CI fixes) goes to CLI lanes; orchestrator stays thin | user instruction | user |
| D11 | Kimi Code aliases (`kimi-for-coding`, `kimi-for-coding-highspeed`, `kimi-code/*` forms) are estimated at the published `kimi-k2.7-code` API rate, basis covered-by-subscription | no published per-token rate for the alias | user (19:33) |
| D12 | Grok as a main-chat provider is out of scope; Grok analytics uses its disk-reported cost | research report | evidence |
| D9 | Router picked antigravity for all implement phases by tie-break; antigravity shows Claude/GPT weekly limit reached, so backend batches go to codex (confirmed room). Review: Claude code-logic-reviewer (different family from codex) | ptah_agent_list limits | evidence |
