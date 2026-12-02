# B5b spawn and refusal audit

## Changed files

- `libs/backend/lane-routing/src/{index.ts,lib/di/tokens.ts,lib/evidence/routing-bypass.port.ts}`
- `libs/backend/cli-agent-runtime/src/index.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-caller-workspace-resolver.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/{protocol-dispatcher.ts,spawn-bypass-audit.ts,spawn-bypass-audit.spec.ts,agent-spawn-limits.transport.spec.ts}`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-server.handler.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/{agent-tool.dispatcher.ts,stdio-mcp-server.service.ts}`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts`
- `apps/ptah-electron/src/di/routing-bypass-composition.spec.ts`

## Acceptance mapping

| Criterion | Test |
| --- | --- |
| R2-1 and F 2.15 | `attributes a nested spawn from the generated authenticated lane URL only to that lane` |
| R2-7 and superseded plan R5 | `uses stable refusal IDs across fresh clients and changed request IDs, with fresh IDs for force and unkeyed calls` in both transports |
| Plan §4, R2, F 2.1 and F 2.3 | `records only successful new starts and keeps dispatch working without a recorder`, `admits immediately, replies starting at the deadline, and replays the same lane`, `returns a starting reply with structured routing bypass over stdio at the deadline`, and `classifies $policy / $intent / $laneSelectedBy as $expected` |
| R3 and F 2.11 write attribution | `attributes a nested spawn from the generated authenticated lane URL only to that lane` and `skips unattributed calls and contains workspace and recorder failures` |
| R4 and F 2.2 refusal set | `does not record a %s refusal` and `records only successful new starts and keeps dispatch working without a recorder` |
| R2-2 composition and B5a token parity | `shares the routing bypass DI tokens with lane-routing` and `wires optional audit ports and SDK subscriptions in Electron phase order (SQLite: %s)` |
| R2-3 and F 2.7 / 2.10 rollback and persistence | B5a owns `reopens a database migrated to 0084 with audit services disabled and rejects an older migration bundle` and `migrates a fresh database through 0084 and ignores duplicate event IDs`. |
| R2-4 through R2-6 | Part C, assigned to B6. |
| R2-8 and F 2.14 | B5a owns `reports lifetime degradation through the reader on saturation and drains every admitted event`. B5c owns the RPC assertion. Dispatch calls the existing synchronous enqueue port. |
| R2-9 and R10 | The checks below include both CLI hosts and Electron. Renderer and evidence RPC criteria belong to the read-side batch. |
| R9 host compatibility | `composes the Electron route and policy ports for MCP lane dispatch`, `starts named and route-plus-pin nested lanes using the live CLI workspace policy`, and `starts named and route-plus-pin benchmark lanes from the boot workspace seam in %s` |
| F 2.4–2.6, 2.8–2.9, 2.12–2.13 | SDK producer, aggregation and evidence read criteria belong to the B5a and B5c deliverables. |

## Implementation notes

- An authenticated privileged agent credential binds the stable lane ID used for nested spawn ownership and audit attribution. The test uses the runtime URL generator through the HTTP handler and real credential registry.
- Stdio maps its host-provided working directory to the deepest configured folder when a workspace provider is present. A standalone stdio host can designate its launch directory as the workspace.
- The requested policy-off no-op applies to starts and refusals. R2-7 supplies the refusal identity formula used in this batch.
- Refusal recording sits on the per-request refusal return path so in-flight dedupe still allows fresh IDs for unkeyed refusals. Starts record once inside the actual execution attempt.
- The worktree skill catalog has no dedicated CLI implementation skill.

## Checks

```powershell
npx.cmd jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-bypass-audit.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-server.handler.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts
```

Exit 0. Six suites passed, 778 tests passed, one skipped. This first run preceded the final deadline assertions and stdio workspace-provider wiring.

```powershell
npx.cmd jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-bypass-audit.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-server.handler.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/stdio-mcp-server.service.spec.ts
```

Exit 0. Seven suites passed, 833 tests passed, one skipped.

```powershell
npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/di/routing-bypass-composition.spec.ts
```

Exit 0. Two suites passed, 73 tests passed.

```powershell
npx.cmd jest --config libs/backend/platform-cli/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-cli/src/implementations/spawn-routing-compat.spec.ts
```

Exit 0. One suite passed, one test passed. The fresh test settings directory emitted an ENOENT bootstrap warning.

```powershell
npx.cmd jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/bootstrap/harness-boot.spec.ts
```

Exit 0. One suite passed, 15 tests passed.

```powershell
npx.cmd tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
```

Exit 0. No diagnostics.

```powershell
npx.cmd tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
```

Exit 2. Two TS2345 errors in the existing `diagnostics-cache-invalidator.service.spec.ts` fixtures at lines 395 and 437. Both fixtures omit the required B5a `PostToolUsePayload.toolUseId`. Those fixtures are outside this batch.

```powershell
npx.cmd tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

Exit 0. No diagnostics.

```powershell
npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
```

Exit 0. No diagnostics.

```powershell
npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

Exit 0. No diagnostics.

```powershell
npx.cmd eslint apps/ptah-electron/src/di/routing-bypass-composition.spec.ts libs/backend/cli-agent-runtime/src/index.ts libs/backend/lane-routing/src/index.ts libs/backend/lane-routing/src/lib/di/tokens.ts libs/backend/lane-routing/src/lib/evidence/routing-bypass.port.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-caller-workspace-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-bypass-audit.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-bypass-audit.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-server.handler.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/stdio-mcp-server.service.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts
```

Exit 0. Zero errors and 77 warnings. The Nx module-boundaries rule skipped because there was no cached project graph.

```powershell
npx.cmd jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/stdio-mcp-server.service.spec.ts
```

Exit 0. One suite passed, 55 tests passed. This rerun verifies the final stdio workspace-provider wiring.
