# Ptah tool adherence investigation

The user observed agents, including CLI lanes, skip Ptah repository tools despite shared guidance. Determine whether the effective prompt omitted or diluted the rule, the MCP catalog omitted tools, the lane ignored available tools, or the host classified tool use incorrectly. Compare actual tool-call evidence before changing wording or routing.

The existing live fixture at revision `297d9ecca5` is a separate control. Its Codex and Claude lanes used the installed connector and guidance; Grok had a Ptah catalog but lacked the connector and guidance marker. Antigravity sign-in and Kimi blank results are separate inconclusive states. Preserve the smoke build and fixture worktrees.

This task uses the dedicated `fix/ptah-tool-adherence` worktree. A three-vendor read-only probe will write only reports in this task folder. Probe tasks will require code search and inspection without naming a preferred tool, so observed calls can test the effective policy. Then trace prompt assembly, guidance discovery, MCP catalog exposure, and host call accounting. Implement only a cause supported by the evidence and run scoped checks under the repository lock. Do not publish a live review or merge.

The earlier handoff path named in the parity request (`.claude-worktrees/fix-mcp-followups/.ptah/specs/TASK_2026_2398_52a5/HANDOFF.md`) is no longer present in this checkout. The preserved fixture evidence remains available and was read.

## Expanded scope, 5 December

The user asks for a proper solution across every main chat provider and CLI lane. Inventory the actual prompt and MCP delivery paths for each active provider, including readiness and failure reporting. Distinguish unavailable catalogs, denied calls, missing project guidance, and models choosing native tools despite a ready catalog. Extend the host contract and focused tests where a common guarantee is possible; keep provider-specific behavior explicit where it is not. The current Codex first-turn fix is the starting point, not the assumed final answer.
