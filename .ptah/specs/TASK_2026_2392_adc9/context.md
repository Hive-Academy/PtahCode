# TASK_2026_2392_adc9 — Keep MCP bearer tokens out of child-process argv

## Request

Follow-up #1 of CLI lane MCP parity (TASK_2026_2391_6671, merged PR #1644). A lane printed
process output that showed the loopback MCP bearer token of another Ptah/Claude session on its
command line. Argv is readable by every local user. Find every place where Ptah starts a child
process and passes an MCP bearer token (header, URL with token, config JSON) on argv. Move the
secret off argv (env var reference, stdin, or 0600 temp file removed on exit). Keep every lane's
MCP connection working. Add unit tests that assert no spawned argv contains the token.

## Classification

- Type: BUGFIX (security). Depth: Partial (known requirement, several libs).
- Flow: research -> plan (implementation-plan.md, cross-side review) -> implement -> verify ->
  independent code-logic review -> commit -> push + PR -> CI and review watch.

## Gate 0.1 — CLI lanes

- Preference source: none in memory (`ptah_memory_search` empty) -> no-preference default.
- Mode: `enabled`. Approval mode: `lane-review`.
- `ptah_agent_list` (2026-12-03): codex installed (confirmed room, weekly 5%), antigravity,
  grok, kimi installed; copilot and claude disabled; cursor, opencode, pi not installed.
- Cross-side reviewer: codex (different family from the Claude orchestrator).

## Coordinator

Child session `mcp-bearer-argv` of parent session 5055787b-2de7-4e45-9c2f-53afc3ab3d18.
Worktree: `.claude-worktrees/fix-mcp-bearer-argv-e8753e193e29`, branch `fix/mcp-bearer-argv`.
