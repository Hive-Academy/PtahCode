# Batches

| Batch | Scope | Executor | State |
|---|---|---|---|
| B1 | Injective alias and tool names, routing, unit tests | codex lane | COMPLETE (review REVISE, fix round, re-review REVISE, surrogate fix done) |

## B1

Write set (all under `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/`):

- `gateway-tool-naming.ts`
- `gateway-tool-list.ts`
- `gateway-tool-naming.spec.ts`
- `mcp-gateway.service.spec.ts` (add routing cases only)

Required Skills: `javascript-typescript-jest` if the host lists it, else none.

Acceptance:

- Decisions 4-8 are implemented.
- All current assertions about non-colliding names still pass without edits.
- New tests: literal-suffix collision (hashed and truncated forms), multi-way collisions, order
  independence, length limits, no dropped tool, alias collisions, host tool name, routing of both
  tools through `McpGateway.callTool`.
