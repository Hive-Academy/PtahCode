# B1 Kimi lane MCP credentials and attachment diagnostics

## Files changed

Paths below are relative to `libs/backend/cli-agent-runtime/src/lib/cli-agents/`.

- `lane-mcp-token-rule.ts` adds Kimi's privileged credential rule and requires an explicit entry for every `CliType`.
- `lane-mcp-token-rule.spec.ts` checks the rule against the registered system adapters, including native Codex. It also pins SDK assembly ownership for Claude and Ptah CLI.
- `agent-process-manager.service.ts` classifies a missing manager-issued credential when an MCP-capable lane has a port. It records the cause during spawn tracking and skips the handshake probe for that condition.
- `agent-process-manager.service.spec.ts` sends the manager-issued Kimi credential through the real adapter to a fake ACP peer. It checks the agent, workspace and phase scope and the HTTP `session/new.mcpServers` payload. It also covers the spawn-time warning and its retention at exit.
- `cli-adapters/kimi-cli.adapter.spec.ts` covers forwarding MCP options to the Kimi provider-session handle.

## Decisions

- Kept an exhaustive per-CLI credential table. Deriving privileges solely from a transport-support flag would make any capability change authorize privileged issuance. The table makes that change explicit, and the registry test detects drift. The existing exported capability function keeps its signature. This is reversible in the rule file.
- Used the existing `not-attached` status with the distinct `no-credential` warning. The status contract already carries the cause through that warning, so the fix fits the batch's write set and preserves existing consumers. This is reversible in the manager.

## Verification

Each command ran from the worktree root under the repository's `node scripts/verify.mjs --exec` lock wrapper.

```bash
P=libs/backend/cli-agent-runtime
D=$P/src/lib/cli-agents
npx jest --config "$P/jest.config.ts" --runInBand --coverage=false --runTestsByPath \
  "$D/lane-mcp-token-rule.spec.ts" "$D/agent-process-manager.service.spec.ts" \
  "$D/cli-adapters/kimi-cli.adapter.spec.ts"
npx tsc --noEmit --project "$P/tsconfig.lib.json"
npx eslint "$D/lane-mcp-token-rule.ts" "$D/lane-mcp-token-rule.spec.ts" \
  "$D/agent-process-manager.service.ts" "$D/agent-process-manager.service.spec.ts" \
  "$D/cli-adapters/kimi-cli.adapter.spec.ts"
```

Jest passed on the final run. The first run failed during manager suite setup with `ReferenceError: Cannot access 'mockSpawn' before initialization`. Moving the ACP fixture import below the existing process mocks resolved it. Node printed an ES module load warning for the Jest config, and Jest proceeded successfully.

```text
Test Suites: 3 passed, 3 total
Tests:       383 passed, 383 total
Snapshots:   0 total
Time:        32.089 s, estimated 63 s
[verify 2026-12-03T13:42:07.377Z] lock released after 36.0s, exit code 0
```

TypeScript passed without compiler diagnostics.

```text
[verify 2026-12-03T13:42:55.855Z] lock released after 48.4s, exit code 0
```

The separate scoped `ptah_get_diagnostics` calls returned unavailable after their 45-second time limit. The required standalone `tsc` command completed successfully.

ESLint exited successfully. It reported four warnings in the manager for an unused import, an explicit `any`, file length and an empty arrow function. The standalone run also reported that it skipped the module-boundary rule because no cached Nx project graph was available.

```text
✖ 4 problems (0 errors, 4 warnings)
[verify 2026-12-03T13:43:03.642Z] lock released after 7.6s, exit code 0
```

## Open risks

- The wire regression uses a fake ACP peer. Live Kimi authentication, HTTP MCP initialization against the host and the resulting tool inventory require the orchestrator's live lane re-audit.
