# Live fix round 3

The second live Electron run listed the parity gateway tools and returned `parity-echo:antigravity` from echo. The `big_schema` call failed upstream validation. The cached Antigravity declaration advertised a two-item `pair` with string-only items, while the upstream fixture declares a string followed by an integer. See `.ptah/tmp/electron-evidence/lane-mcp-parity-hTWNoH/antigravity.json:84` and `apps/ptah-electron-e2e/src/support/parity-echo-mcp-server.mjs:45`.

## Change and tests

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts:85` projects heterogeneous legacy and prefix tuples to ordered, structurally deduplicated `items.anyOf` alternatives. Homogeneous tuples keep a single item schema.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts:128` keeps explicit tuple bounds and fills absent bounds for closed tuples. Fallback compaction preserves array bounds at line 152, including the existing `phases` bounds. The annotation-stripping pass projects from the original schema at line 233 so deduplication sees the stripped alternatives. Size accounting still measures the final declaration.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.budget.spec.ts:87` checks the array-items invariant and bound retention through fallback. The gateway regression at line 141 covers the live `pair` shape, homogeneous tuples, ordered deduplication, closed-tuple bounds, the 1,400-byte budget, and the original declaration served to Codex.

## Decisions

- Recorded heterogeneous tuple projection in `decisions.md:30` (row 26). A single item schema suits homogeneous tuples. Antigravity's observed `anyOf` support allows both types to be advertised for heterogeneous tuples. The upstream schema remains authoritative for position-specific validation. This projection is reversible within the Antigravity compaction path.
- Retained existing bounds whenever fallback compaction simplifies an array. This applies the same length-preservation rule to tuples and ordinary arrays without carrying tuple metadata through the compaction passes. The two `phases` expectations now reflect that behavior.

## Verification

```text
$ npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.budget.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tool-handlers.compaction.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts
Test Suites: 3 passed, 3 total
Tests:       26 passed, 26 total
Snapshots:   0 total
Time:        16.677 s, estimated 19 s
Exit 0

$ npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
Exit 0 (no output)

$ npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
Exit 0 (no output)

$ npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.budget.spec.ts
Exit 0 (no output)
```

Scoped Ptah diagnostics reported `Errors: 0 | Warnings: 0`. Jest emitted a Node module-format warning for `jest.config.ts` and completed successfully. The Electron live run and Playwright were out of scope for this verification.
