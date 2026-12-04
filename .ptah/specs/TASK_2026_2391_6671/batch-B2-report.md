# B2 — Antigravity MCP declaration budget

All 80 declarations returned by the host builder for a privileged Antigravity coding lane fit the 1,400-byte budget. The list contains the 11 tools missing from the live inventory. The dispatcher applies the same budget to gateway tools after appending them to the host list. Gateway tools retain their position and deferred status. Codex and untagged requests still receive the original declarations.

## Files changed

All four source and test files are under `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`.

- `antigravity-tool-compaction.ts` measures UTF-8 bytes of `JSON.stringify({name, description, parameters: inputSchema})`. It trims descriptions, strips JSON Schema annotations where needed, and applies the authorized fallback to complex parameters if the schema still exceeds the budget.
- `protocol-dispatcher.ts` applies compaction to the ordered host and gateway list for Antigravity.
- `antigravity-tool-compaction.budget.spec.ts` checks the real host list, caller isolation, exact JSON escaping, schema shape, and canonical validation. The route test sends full nested arguments and checks that invalid input returns the `phases.0.weight` error and never reaches the routing service.
- `protocol-dispatcher.spec.ts` checks compaction of an oversized gateway tool and compares the Codex list byte for byte before and after.

## Cached declaration sizes

The two before columns use the 2026-12-03 live Antigravity cache under `~/.gemini/antigravity-cli/mcp/ptah_lane/`. The budget columns use the specified JavaScript serialization. Antigravity escaped `<` and `>` in six before files, accounting for the differences in those columns. After values come from the actual `tools/list` response in the B2 budget test. The last five rows are the largest other declarations in the before cache.

| Tool | Before on disk (B) | Before by budget (B) | After by budget (B) |
| --- | ---: | ---: | ---: |
| `ptah_agent_message` | 1,562 | 1,562 | 788 |
| `ptah_task_list` | 1,573 | 1,573 | 902 |
| `ptah_get_symbol_index` | 1,580 | 1,580 | 781 |
| `ptah_context_enrich_file` | 1,605 | 1,605 | 843 |
| `ptah_grep` | 1,623 | 1,623 | 519 |
| `ptah_outcome_report` | 1,912 | 1,912 | 1,035 |
| `ptah_task_create` | 1,945 | 1,945 | 794 |
| `ptah_task_update` | 2,041 | 2,041 | 657 |
| `ptah_route_decide` | 2,450 | 2,440 | 1,136 |
| `ptah_agent_spawn` | 3,510 | 3,510 | 1,372 |
| `ptah_session_start` | 3,724 | 3,724 | 1,400 |
| `execute_code` | 1,520 | 1,515 | 1,091 |
| `ptah_harness_install_mcp_server` | 1,471 | 1,471 | 491 |
| `ptah_read_symbol` | 1,420 | 1,420 | 957 |
| `ptah_browser_navigate` | 1,397 | 1,397 | 1,397 |
| `ptah_code_search_symbols` | 1,331 | 1,326 | 1,326 |

## Decisions

- Decision 12 authorized an Antigravity-only fallback. With an empty description and schema annotations stripped, `ptah_session_start`, `ptah_route_decide`, and `ptah_agent_spawn` measured 3,724 B, 1,925 B, and 1,525 B. Keeping their full schema would exceed the budget, and dropping any of the tools would defeat the inventory fix.
- The fallback collapses the top-level complex parameters with the greatest byte savings first and stops when the schema and required validation hint fit. This preserves the full shape of the other parameters wherever possible. The order is deterministic and can be changed in the presentation layer independently of the canonical contracts.

## Checks

Run from the assigned worktree.

```bash
P=libs/backend/vscode-lm-tools
D="$P/src/lib/code-execution/mcp-core"
npx jest --config "$P/jest.config.ts" --runInBand --coverage=false --runTestsByPath \
  "$D/antigravity-tool-compaction.budget.spec.ts" "$D/protocol-dispatcher.spec.ts"
npx tsc --noEmit --project "$P/tsconfig.lib.json"
npx eslint "$D/antigravity-tool-compaction.ts" "$D/antigravity-tool-compaction.budget.spec.ts" \
  "$D/protocol-dispatcher.ts" "$D/protocol-dispatcher.spec.ts"
```

Jest exited 0. Node printed its ESM config-loading warning. The output tail was

```text
Test Suites: 2 passed, 2 total
Tests:       4 skipped, 464 passed, 468 total
Snapshots:   0 total
Time:        57.734 s, estimated 99 s
```

TypeScript exited 0 with no output.

ESLint exited 0. The 76 warnings were in the dispatcher files, including unused imports and file length. ESLint skipped `@nx/enforce-module-boundaries` because this worktree had no cached project graph. The output tail was

```text
✖ 76 problems (0 errors, 76 warnings)
```

Scoped `ptah_get_diagnostics` completed on retry and reported `Errors: 0 | Warnings: 0`.

## Open risks

- Model visibility after the change still needs a live Antigravity run. The measurements above cover the builder and dispatcher. The 1,400 B target leaves margin for the cache serializer observed in the earlier run.
- Antigravity sees less detail for the collapsed parameters and may need field-level validation feedback to supply complete nested arguments. The canonical host schemas still validate those calls.
- Arbitrary upstream schemas can exceed the budget even after projection, for example because of long required names or large enums. The dispatcher keeps these declarations in the list. Antigravity may still omit them from the model inventory.
- The ACP profile and request-type comments retain the historical size estimate. Both are outside B2's write set.
