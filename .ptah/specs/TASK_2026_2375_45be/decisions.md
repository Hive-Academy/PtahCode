# Decisions — TASK_2026_2375_45be

| # | Decision | Evidence / source |
|---|---|---|
| D1 | Task type FEATURE, depth Partial for Part A; Part B is a design document only. Overrides routing reminder CREATIVE/Full. | 5 known files, no UI; user asked to "see ways" for hardening (proposal, not build). |
| D2 | Remove `assertManualApprovalSettings` and its start-time and per-turn calls in `serve.ts`. | Explicit user instruction (security decision is user-reserved; user made it). |
| D3 | Remote turns follow the worker machine's persisted autopilot level (no new remote override). | Smallest change; engine already applies the persisted level to every turn (`serve.ts:174-177` comment). Per-session remote control goes to Part B. |
| D4 | Keep refusing `--auto-approve` / `PTAH_AUTO_APPROVE=true`. | The flag has no implementation besides the refusal; accepting it would silently do nothing. Nothing in the fleet units uses it. User can overturn. |
| D5 | Lanes: implement antigravity, research antigravity, review codex. | Routing roster dde7d73b; ptah_agent_list 2026-12-01. |
| D6 | Antigravity lanes a564a6e9 / 856ebc54 failed at toolbox build: `ptah_inspect` param `base.pattern` `^(?!-)...` uses lookahead, unsupported by Antigravity's Go regexp validator. Fallback: codex for implement + research; review by Claude subagent (different family from codex). Lookahead defect is a separate follow-up, not in this task's scope. | ptah_agent_wait output 2026-12-01 14:28Z |
| D7 | User approved machine security profiles (Trusted LAN / Remote-VPS / Strict) with all recommended defaults, per-machine overrides, Ptah-installed tunnel-only key, per-session level under a per-grant ceiling, and 3 steps (one task/PR each). | User message 2026-12-01 "approved with all your recommendations and defaults". |
| D8 | Keep `--auto-approve` refusal (D4) — user approved recommendations. Hardening work runs as separate tasks after this PR; this PR ships Part A + the design document. | Same message. |
