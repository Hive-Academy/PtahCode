# Decisions

| # | Decision | Source | Evidence |
|---|---|---|---|
| D1 | Keep small read-only lookups; soft cap 5 per turn, enforced in a PreToolUse hook; deny reason says to delegate | user | task brief |
| D2 | `Agent` only with `run_in_background: true`; synchronous call denied with a reason | user | task brief |
| D3 | Per-tab "Hands-on" header toggle restarts the session without the role; typed "do it yourself" never lifts it | user | task brief |
| D4 | Provider that cannot block tools: run with a visible warning, never refuse | user | task brief |
| D5 | Built as phase P3 of TASK_2026_2403_92eb (`relatesTo`); P3 row updated in same PR | user | task brief |
| D6 | Pre-flight: FEATURE, Partial depth (requirements fixed by user). Two lanes (backend, renderer), codex implementer; review by a different family | coordinator | orchestration skill |
| D7 | The read cap counts code lookups only (Read, Grep, Glob, ptah_grep, read_symbol, inspect, code_search_symbols, search_files, relevance_rank, ast_analyze, enrich_file, get_dependents, lsp_*). Status, task, memory and session/agent read tools are not counted, so status reports never fail | coordinator | status tools are core orchestrator duty |
| D8 | Contract fields `sessionRole` and `sessionRoleEnforced` added by the coordinator before the lanes start so both lanes compile against one definition | coordinator | file-disjoint lanes |
| D9 | Role change restarts only an idle session; the Hands-on toggle is disabled while a turn runs | coordinator | a restart must not discard a running turn |
| D10 | Hands-on persona drops only the orchestrator-rules paragraph (separate exported constant); speech-format paragraph stays | coordinator | sibling task owns speech paragraph |
| D11 | Review (Claude Opus lane, independent of Codex implementers) verdict REVISE: fix S1 (restart kills background subagents), S2 (parent-delivery and watchdog resume drop the role), M3 (omitted `run_in_background` is the SDK background default, so allow it), M4 (browser branch exempts subagents), minor 5-7 | coordinator | code-logic-review.md |
| D12 | `ptah_artifact_publish` is NOT denied: the orchestrator reports status through artifacts (rail Display tab reads them) | coordinator | review finding 8; reporting is not engineering work. Open for the user to overturn |
| D13 | Subagent inheritance of `disallowedTools` is not proven from the repo, so the persona is safe in both cases: `ptah_session_start` (child session) and `ptah_agent_spawn` (CLI lane) are THE delegation routes for any work that edits files or runs commands; a background subagent (`run_in_background: true`) is for read-only research and lookups only. The deny logic is unchanged | user (follow-up instruction after PR #1778) | review finding 4; persona `COMMAND_CENTER_ORCHESTRATOR_RULES` |
| D14 | Re-review verdict REVISE: fix finding 1 (Hands-on slash keeps recovery role), 2 (failed Hands-on restart), 4 (recovery map leak) in fix round 3. Finding 3 (no UI notice when the Hands-on restart is refused because background work runs) becomes a follow-up task | coordinator | code-logic-re-review.md; rule: Moderate that cannot lose data or break lanes is a later task |
