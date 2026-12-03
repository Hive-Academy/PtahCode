# Fix round for TASK_2026_2391_6671

The B1–B4 work remains in the assigned worktree. The fix round uses the existing Jest fake ACP agent and the adapter-local fake vendor I/O.

| Finding | Change | Regression coverage |
| --- | --- | --- |
| S1 | `mcp-core/antigravity-tool-compaction.ts:77,110` supplies items to bare arrays and preserves scalar item types on collapse. Complex array items and collapsed objects use object schemas. | `antigravity-tool-compaction.budget.spec.ts` walks every compacted host declaration, asserts the exact route shape, checks scalar items and preexisting bare arrays, and exercises canonical argument validation. |
| M1 | `antigravity-tool-compaction.ts:19,38` uses Go-style sizing for declarations, descriptions and collapse candidates. The budget stays at 1,400 B. | The budget suite independently serializes the HTML characters as escapes and checks every host tool. It also covers a description and schema containing all three characters. |
| M2 | `antigravity-tool-compaction.ts:186` retains oversized declarations with a bounded description. `protocol-dispatcher.ts:629` warns with the tool name and final byte size. | The budget suite checks the warning callback payload. `lane-mcp-gateway-parity.spec.ts:172` checks the dispatcher logger and confirms the tool stays listed. |
| M3 | `namespace-builders/agent-namespace.builder.ts:651` suppresses messaging when the prepared spawn retains a resume ID. Fresh handoffs still render the fresh contract. | `agent-namespace.builder.spec.ts:554` checks an explicit resumed dispatch and the existing fresh-fallback case checks the handoff. |
| m1 | `cli-adapter.utils.ts:477` and active policy assertions use `ptah-lane-policy-v2`. | `cli-adapter.utils.spec.ts:120`, `lane-policy-sync.spec.ts:15`, and the adapter policy assertions use v2. Two recorded Antigravity NDJSON captures retain their historical v1 content. |
| m2 | `cli-adapter.utils.ts:487` restores changed-file scope, the read-only file-tool rule, and the visual-verification rule. | `cli-adapter.utils.spec.ts:104` checks the argv preamble budget and the suite checks the 3,400-byte cap. `lane-policy-sync.spec.ts:111` pins the restored rules. |
| m3 | `cli-adapter.utils.ts:546` requires a credential and attributed endpoint. `provider-session-lane-handle.ts:483` uses negotiated attachment state. `pi-cli.adapter.ts:873,921` clears the credential from its prompt inputs. | `pi-cli.adapter.spec.ts:457` checks fresh and resumed Pi with an injected port and token, no MCP configuration, and the explicit final-message fallback. The ACP rows assert actual attachments. |
| F8 | `claude-cli.adapter.ts:266` renders the lane contract into the SDK system prompt once when building the launch options. Both named and ambient launches share those options. | `lane-parity.spec.ts:160` checks the combined SDK system prompt and first turn for fresh and resumed Claude, including the authenticated `ptah` server. |

## Spawn matrix

| Adapter | Fixture and assertion |
| --- | --- |
| Copilot, Antigravity, Grok, Kimi | `lane-parity.spec.ts:40` runs the real adapter and ACP setup against the shared fake transport. Fresh and resumed negotiations offer one authenticated attachment and emit each instruction once. Antigravity uses `ptah_lane`. The Copilot fake explicitly advertises HTTP MCP. |
| Codex | `codex-app-server-lane.adapter.spec.ts:379` reuses the app-server context fixture and checks the `ptah` profile entry and per-open bearer secret across fresh and restored dispatch. |
| Cursor | `cursor-cli.adapter.spec.ts:592` checks the actual SDK create/resume options and sent prompt through the existing fake SDK. |
| OpenCode | `opencode-cli.adapter.spec.ts:1990` checks the spawned child's single `mcp.ptah` entry, authenticated URL and argv prompt on fresh and resumed runs. |
| Pi | `pi-cli.adapter.spec.ts:457` checks both paths through the fake RPC child. Pi MCP transport remains the follow-up recorded in decision 10. |
| Native Claude | `lane-parity.spec.ts:160` checks fresh and resumed SDK options and mailbox content. |
| Ptah CLI | `ptah-cli-registry-auto-compact-argv.spec.ts:362` checks SDK assembly and the first turn using the existing registry fixture. The namespace spec separately verifies the explicit-resume assembly decision. |

## Decisions

- Native Claude uses the SDK system prompt for the contract. Putting it in the first user turn would require separate changes to the named admission and ambient mailbox paths. The shared options builder reaches both. Placement is reversible.
- The parity cases for Codex, Cursor, OpenCode, Pi and Ptah CLI live with their existing vendor fixtures. Centralizing those cases in `lane-parity.spec.ts` would require extracting their file-scoped mocks. Coverage spans the requested matrix across the scoped suites, with the ACP and Claude rows in `lane-parity.spec.ts`. Test placement is reversible.
- Explicit Ptah CLI resume uses the prepared session ID to suppress messaging. The resume gate clears that ID on a fresh handoff. The dedicated namespace test checks the resulting delivery flag.

## Verification

The checks ran from the assigned worktree, one heavy command at a time.

### Jest

```bash
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-parity.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-reporting-contract.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-mcp-token-rule.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cursor-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/grok-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/kimi-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-spawn-options.role.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-auto-compact-argv.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts

npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.budget.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts

npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/shared/src/lib/tool-guidance/tool-substitutions.spec.ts
```

```text
cli-agent-runtime (exit 0)
Test Suites: 16 passed, 16 total
Tests:       1081 passed, 1081 total
Time:        33.478 s

vscode-lm-tools (exit 0)
Test Suites: 5 passed, 5 total
Tests:       4 skipped, 620 passed, 624 total
Time:        26.643 s

shared (exit 0)
Test Suites: 1 passed, 1 total
Tests:       81 passed, 81 total
Time:        1.101 s
```

Node emitted its Jest config ESM-loading warning on all three runs.

### TypeScript

```bash
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
```

All six TypeScript checks exited 0 with empty output.

### ESLint

```bash
npx eslint \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-parity.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cursor-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/grok-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-spawn-options.role.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-auto-compact-argv.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.budget.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts
```

```text
exit=0
✖ 95 problems (0 errors, 95 warnings)
```

ESLint also reported that no cached Nx ProjectGraph was available, so its module-boundary rule was skipped.

Scoped `ptah_get_diagnostics` returned “TypeScript check still running after 45s” on both calls and marked 22 files unchecked. The six direct TypeScript checks above completed successfully.

## Remaining verification

The scoped checks exercise fresh and resumed integration paths with fake vendor I/O. Vendor acceptance and Copilot’s stdio bridge remain outside this round. The runtime and shared TypeScript checks cover the requested libraries. This round did not run separate platform-cli or cli-engine checks.
