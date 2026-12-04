# Context

Follow-up #5 of the CLI lane MCP parity work (parent record `TASK_2026_2391_6671`, PR #1644,
PtahCode review risk 3).

Worktree: `.claude-worktrees/fix-gateway-name-collision-1c40be09d1c3`, branch
`fix/gateway-name-collision`, from `origin/main` at `979b493b10`.

## Request

Gateway tool names are sanitized to `[A-Za-z0-9_]`. When two sanitized names collide, both get a
hash suffix. An upstream tool that is literally named like a suffixed name collides with the
suffixed sibling, and the duplicate-route guard silently skips the later tool.

Make the naming injective:

- Each upstream (server, tool) pair gets a unique, deterministic, stable exposed name.
- Each name is within the length limit of all lane CLIs.
- No tool is dropped.
- Names that do not collide stay unchanged.
- Add unit tests for the literal-suffix collision, multi-way collisions, order stability and length
  limits.

A parallel session (`refactor/retire-smithery`) can edit `gateway/server-sources.ts`. Keep this
change out of that file.

## Root cause (read from code)

1. `gateway-tool-list.ts:49-59` finds collisions only between the bare candidates of one server.
   A hashed name (`gateway-tool-naming.ts:194-195`) is not checked again. A literal tool can equal
   it. `gateway-tool-list.ts:61` then skips the later tool.
2. `assignGatewayAliases` (`gateway-tool-naming.ts:157-176`) has the same defect for servers. A
   suffixed alias (`zernio_<4 hex>`) can equal the literal base alias of another server. Two servers
   then share the `<alias>__` namespace and can drop tools.
3. `buildGatewayToolName` drops a tool whose name equals a host tool name.

## Constraints

- `GATEWAY_TOOL_NAME_MAX` stays 53 (`mcp__ptah__` plus the name fits 64).
- Decision 23 of `TASK_2026_2391_6671`: a contested name is retired, so a stored allow rule never
  moves to a different tool.

## Execution preference

- Gate 0.1: no stored preference. Lanes `enabled`. Approval `lane-review`.
- Route `c7e20a99-5ec4-4db4-ae52-debbab99155e`: implement = codex (`gpt-6.2-sol`, effort medium,
  source model); review = antigravity (`gemini-4-neon-high`, effort low, source ranking).
- `ptah_agent_list`: codex installed (confirmed room), antigravity, grok, kimi installed; copilot
  and claude disabled; cursor, opencode, pi not installed.

## Follow-ups

- #6 (security, start soon after merge): retire the bare alias when 2+ servers claim it. Today,
  as on `main`, a server with a smaller key (for example from a workspace `.mcp.json`) can take
  the bare alias and the stored `mcp__ptah__<alias>__*` allow rules. See decisions 12 and 13.
