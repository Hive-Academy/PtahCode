# B4b part 2 spawn routing

## Changes

- `vscode-lm-tools` — HTTP and stdio dispatchers, the shared resolver, the stdio server's injected caller context, the spawn schema and tool builder, and their focused specs. Paths under `src/lib/code-execution` are `mcp-core/{protocol-dispatcher.ts,protocol-dispatcher.spec.ts,spawn-route-resolver.ts,spawn-route-resolver.spec.ts,agent-spawn-args.schema.ts,tool-description.builder.ts,agent-spawn-limits.transport.spec.ts}`, `mcp-stdio/{agent-tool.dispatcher.ts,agent-tool.dispatcher.spec.ts,stdio-mcp-server.service.ts,stdio-mcp-server.service.spec.ts}`, and `mcp-core/__snapshots__/effective-tool-list.spec.ts.snap`.
- `platform-cli` — `spawn-routing-compat.spec.ts` exercises the CLI workspace settings with the real stdio dispatcher. `jest.config.ts` reuses the existing WASM-path test stub and transpiles Marked. `tsconfig.spec.json` aligns with the CommonJS test settings already used by the dispatcher and CLI-engine.
- `cli-engine` — `harness-boot.spec.ts` exercises benchmark argument forwarding through a boot workspace seam. Its Jest config transpiles Marked for the dispatcher import.
- `ptah-electron` — `container.smoke.spec.ts` exercises the real Electron-registered API builder and routing namespace with fake process execution.
- No dedicated CLI implementation skill was found in the worktree skill catalog.
- The three effective-tool-list snapshot hashes for `ptah_agent_spawn` changed exclusively for the `routingSource` description.

## Acceptance evidence

| Item | Tests |
| --- | --- |
| A 1.19 | `composes the Electron route and policy ports for MCP lane dispatch`, `starts named and route-plus-pin nested lanes using the live CLI workspace policy`, and `starts named and route-plus-pin benchmark lanes from the boot workspace seam in %s`. |
| A 1.20 | `refuses before admission and starts a verified override with the nested caller`, `starts a justified provider pin with the nested parent session`, and `preserves nested stdio session and agent attribution during spawn`. Both transports retain the injected parent session. |
| Dogfood 33 | `uses a chosen route in one deduped stdio attempt` and `refuses an unjustified enforce pin and exposes a reason only in the bypass`. `advertises the shared pin and attribution schema for agent_spawn` checks the stdio tools/list alias. |
| I6 | `gates the effective pinned model and allows the sibling retry in %s` runs over HTTP and stdio with off, advise and enforce. It exercises the first sibling retry hint, no spawn on refusal, force on the pinned model, the same-pool control, and explicit retry on the free pool. |
| Stdio off and unpinned | `keeps unpinned stdio native with no ranking in %s` covers off with a throwing ranker and advise/enforce with no eligible lane. `uses a chosen route in one deduped stdio attempt` covers chosen. |
| Review 1 | Tools/list coverage verifies the compatibility description, and both dispatcher specs check `forwards task kind and ignores caller routing attribution`. The effective-tool-list snapshot updates only the three spawn hashes. |
| Review 3 | `passes through an unnamed HTTP resume when the host has no ranker` and `preserves unnamed resume on a host without ranking`. |
| Review 5 | `exposes pinReason only in the successful HTTP routingBypass` and `refuses an unjustified enforce pin and exposes a reason only in the bypass` check the bypass, logged fields and runtime arguments. |

## Scope and deviations

- Both transports keep the resolution audit available inside the deduped attempt for B5. Audit recording and execute_code spawn integration remain follow-up work.
- I6 runs both transport entry points in the existing shared `agent-spawn-limits.transport.spec.ts` fixture. The HTTP and stdio dispatcher specs separately exercise their response and privacy behavior.
- The host fixtures use fake process adapters and reuse the existing production host registrations. CLI-engine uses its checked-in `jest.config.cjs`.

## Focused checks

Every command below exited 0 on its final run.

| Command order | Result |
| --- | --- |
| 1. vscode-lm-tools Jest | 6 suites passed, 691 tests passed, 1 skipped, 4 snapshots passed |
| 2. platform-cli Jest | 1 suite passed, 1 test passed |
| 3. cli-engine Jest | 1 suite passed, 15 tests passed |
| 4. ptah-electron Jest | 1 suite passed, 70 tests passed |
| 5–11. TypeScript | All seven projects or project configurations passed with `--noEmit` |

Earlier runs surfaced obsolete routing-attribution assertions, the expected schema hash change, and fixture or CommonJS test-config errors. The final runs above include those fixes. The initial CLI-engine invocation with `jest.config.ts` failed because that project uses `jest.config.cjs`. The passing platform-cli run emitted a settings-load warning while bootstrapping the fresh test directory.

```powershell
npx.cmd --no-install jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limits.transport.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/stdio-mcp-server.service.spec.ts
npx.cmd --no-install jest --config libs/backend/platform-cli/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-cli/src/implementations/spawn-routing-compat.spec.ts
npx.cmd --no-install jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/bootstrap/harness-boot.spec.ts
npx.cmd --no-install jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts
npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json
npx.cmd --no-install tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

