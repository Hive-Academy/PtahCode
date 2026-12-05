# Context — TASK_2026_2405_c2fb

## User request (verbatim)
"we need a tool for agent to get usage for any cli we have, if its not properly returned"

Raised while TASK_2026_2404_442d (Decision Brief for `ptah_route_decide`) was in its architecture phase.

## Interpretation (decided from evidence; user can redirect)
An MCP tool the orchestrating agent calls to get **plan usage / limit state for one or all CLI lanes**
(codex, antigravity per model pool, kimi, grok, opencode, copilot, cursor, pi, claude, Ptah CLI agents),
that works even when the normal path "does not return it properly":
- forces a fresh probe instead of a cached snapshot (`refresh`),
- returns per-window usage with source, provenance (official / unofficial / local), age, reset time,
- when the source fails or is absent, returns the *reason* plus local fallback evidence: recent
  `usage-limit` lane failures, reset times parsed from limit errors, tokens/cost Ptah itself spent on the
  lane in the current window,
- one verdict per lane: confirmed-room / near-limit / at-limit / unknown(with why).

## Evidence that it is needed (live, 2026-12-05, from TASK_2026_2404_442d)
- `ptah_agent_list` showed grok "no usage source"; the router knew grok was `at-limit` (spawn bypass reason);
  the grok lane then failed in 7 s with stop-reason `usage-limit`.
- antigravity: Claude/GPT pool AT LIMIT vs Gemini pool unknown — usage is per model pool.
- opencode, copilot, cursor, pi: "no usage source".

## Overlap to avoid
Another session works in `.claude-worktrees/provider-usage-limits` (branch fix/provider-usage-limits, uncommitted,
81 files) on usage/cost fixes for Grok, Kimi and Antigravity readers, plan-limit ledger and provider session usage.
This task must NOT edit those readers/ledger files; it consumes `PlanUsageService` and the lane-outcome reader
read-only and adds the tool. Reader fixes stay with that session.

## Related
- TASK_2026_2404_442d R21 (recent usage-limit failures count as limit evidence) — this tool should expose the
  same evidence so the router and the agent see one truth.

## Phase table
| Phase | Kind | Executor | State |
|---|---|---|---|
| research | research | researcher-expert subagent | running |
