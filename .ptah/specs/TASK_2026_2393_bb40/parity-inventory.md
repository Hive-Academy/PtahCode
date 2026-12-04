# Parity inventory — remove v1 MCP intent support

User approval (2026-12-03, AskUserQuestion): "there is no old usage so far so lets completely
delete it", then "All old-format support": "Cancel the Restore feature. Remove the code that reads
the old format and keeps the old servers. Ptah then has no list of old servers anywhere."

| Capability | Where today | Backing API | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| Read a v1 file and map every server to `retired` | mcp-intent-store.ts:107-117, 827-830, 1091-1106 | `McpIntentStore.read` | remove (approved) | none; a v1 file is an unknown version and fails loud, file untouched | store spec |
| Keep retired servers in the v2 file | mcp-intent-store.ts:148-159, 189 | `McpIntentStore.write` | remove (approved); an empty `retired: {}` key stays in writes for 2.0.0 readers | same | store spec |
| `listRetired()` / `RetiredMcpIntent` | mcp-intent-store.ts:238, 454-468 | store | remove (approved) | none | tsc |
| `has()` true for retired keys (`managedByPtah`) | mcp-intent-store.ts:475-478 | store | remove (approved) | `has` = active records only | store spec |
| Install-scope migration creates ledger items for v1 MCP servers | install-scope-migration.service.ts:292-295, 551-579, 1281-1285 | `InstallScopeRetiredMcpSource` | remove (approved) | none | migration specs |
| `mcpRetiredItemId` helper | harness-sync.types.ts:133-136 | shared | remove (dead after the row above) | none | tsc |
| Existing ledgers with `kind: 'mcp'` items still load and show in the notice | LedgerItemSchema, notice RPC | ledger file | keep | unchanged | migration / notice specs |
| skills.sh retirement (registry, proof, reap) | migration service | unchanged | keep | unchanged | existing specs |
