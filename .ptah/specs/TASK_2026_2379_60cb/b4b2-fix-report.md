# B4b part 2 review fixes

## Findings addressed

- **1. Slow-start replies.** `protocol-dispatcher.ts` and `agent-tool.dispatcher.ts` include the resolved `routingBypass` in the deadline-generated `starting` reply after `beginSpawn` succeeds and the admission accepts the reply. Route refusals and errors returned before the deadline still use their tool-error paths. The bypass metadata stays on the response.
- **5. Stdio attempt isolation.** `agent-tool.dispatcher.ts` keeps the gate inside each deduped attempt. Cleanup and failure formatting use that attempt’s gate. The successful reply captures the gate when the attempt returns.

## Regression tests

- `protocol-dispatcher.spec.ts` — “includes the HTTP routing bypass in the admitted slow-start reply”
- `agent-tool.dispatcher.spec.ts` — “includes the stdio routing bypass in the admitted slow-start reply”
- `agent-tool.dispatcher.spec.ts` — “fails the second admitted ticket when a deduped retry throws before its gate.” This test deliberately invokes the same dedupe callback twice. The first attempt reaches execution, and the second fails during the model preview. It checks that only the second ticket is passed to `failSpawn`.
- `agent-spawn-limits.transport.spec.ts` — “returns a starting reply with structured routing bypass over stdio at the deadline.” The existing deadline test now checks that the reason appears in structured content and stays out of the text and runtime request.

## Checks

Jest passed all six suites with 694 tests passed, one skipped, and four snapshots passed. Node printed a TypeScript Jest config module-loading warning.

```powershell
npx.cmd --no-install jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/stdio-mcp-server.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts
```

ESLint exited 0 on the five edited TypeScript files with 77 warnings and zero errors. The Nx module-boundaries rule skipped because a cached project graph was unavailable.

```powershell
npx.cmd --no-install eslint libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts
```

`ptah_get_diagnostics` returned no result within its 45-second wait. The scoped project checks use the requested `tsc --noEmit` commands.

All seven TypeScript checks exited 0 without diagnostics.

```powershell
npx.cmd --no-install tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json
```
