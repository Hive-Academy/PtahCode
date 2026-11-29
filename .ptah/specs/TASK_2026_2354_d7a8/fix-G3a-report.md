## Change

`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:1431` maps the caller's SDK session ID to its tab ID before resolving the spawn route. As in route-decide, an unmapped caller retains its SDK ID and an absent caller has no routing key.

## Test

`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts:306` exercises automatic and pinned HTTP spawns with SDK session `sdk-a` mapped to `tab-a`. Both cases assert that the ranker receives `tab-a`.

## Verification

- Jest ran the transport and dispatcher specs. Both suites passed, with 504 tests passed and one skipped.
- Library TypeScript check passed.
- ESLint reported 0 errors and 76 warnings on the two files.
- The encoding checker printed the following lines.

```text
libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts head non-ascii lines 47 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
```

## Not done

No outstanding G3a work. Verification used the requested native commands. Ptah tools and skill discovery were unavailable.
