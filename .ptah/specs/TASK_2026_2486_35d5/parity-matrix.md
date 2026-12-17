# Ptah MCP parity matrix (live probes, 2026-12-14)

Items: a lane policy id · b Ptah-first rule · c Need|Prefer table · d "MANDATORY Substitutions" · e Ptah identity ·
f STE rules · g project CLAUDE.md injected · h role (expected absent) · i two-way messaging · j verify/token rules · k ptah-ui hints

| Lane | Server / tool form | ptah tools | Live calls | a | b | c | d | e | f | g | h | i | j | k | Guidance channel |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| claude (sonnet) | `ptah` / `mcp__ptah__ptah_*` | 79 (21 eager, 58 deferred) | 3/3 | P | P | P | P | P | P | P | A | P | P | P (markdown only) | system prompt |
| codex | `ptah` / `mcp__ptah__ptah_*` | 79 (deferred) | 3/3 | P | P | P | A | A | A | self-loaded | A | P | P | P (tool description) | developer prompt + user msg |
| antigravity (gemini) | `ptah_lane` / `call_mcp_tool(ServerName, ToolName)` | 79 (+2) lazy | 3/3 | P | P | P | A | A | A | A | A | P | P | A | first user message only |
| grok | — | — | not run | | | | | | | | | | | | weekly limit reached (resets in 3 days) |
| llama code (ptah-cli) | — | — | not run | | | | | | | | | | | | local Ollama daemon refused connection |
| kimi | — | — | not run | | | | | | | | | | | | monthly limit reached |

Notes
- Every lane that ran can call the Ptah MCP server (3/3 each).
- The common lane policy (`ptah-lane-policy-v2`) reaches codex and antigravity. The Claude-only parts are the full
  "MANDATORY Substitutions" section, the Ptah identity, STE rules, injected project CLAUDE.md and ptah-ui hints.
- agy advertises `_meta.antigravity.systemPrompt { append: true }`; Ptah currently sends the policy in the user turn.
