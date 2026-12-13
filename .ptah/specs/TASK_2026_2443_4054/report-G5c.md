# TASK_2026_2443_4054 · G5c

**Status: partial.** The three write-set files are done. One existing spec fails, and the HTTP surface drops the new field. Both fixes are outside the write set.

The MCP spawn schema and the `execute_code` namespace accept `nativeConnectionId` (`antigravity-cli` or `gemini-api`) on an explicit `cli: 'antigravity'` lane only. Ptah CLI lanes, auto-detected lanes and other CLIs are refused.

## Changed files

All paths are under `libs/backend/vscode-lm-tools/src/lib/code-execution/`.

- `mcp-core/agent-spawn-args.schema.ts`: added the optional `nativeConnectionId` enum, `agentSpawnConnectionRefusal` and the refinement that uses it. The refusal does not echo the value. `.strict()` already rejects `env` and `apiKey`.
- `mcp-stdio/agent-tool.dispatcher.ts`: the stdio spawn request now forwards `nativeConnectionId`.
- `namespace-builders/agent-namespace.builder.ts`: added `assertNativeConnection`. It applies the same refusal and rejects `env`, `apiKey`, `apiKeyEnv`, `credentialKind`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `CODEX_API_KEY` and `OPENAI_API_KEY`. It also refuses a route that moves a `gemini-api` request to a different lane.

## Checks

- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json`: exit 0.
- `npx eslint <3 changed files>`: exit 0, 0 errors, 2 `max-lines` warnings (dispatcher 1009 lines, builder 979 lines, limit 700).
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath <10 agent spawn, tool and namespace specs>`: exit 1. 544 of 545 tests passed. 1 failed (blocker 2).
- A temporary schema probe (`npx tsx`, deleted after the run): both valid ids and an omitted id passed. Cross-family ids, a `codex-api` id, a sentinel id, `env` and `apiKey` were refused. No message contained the sentinel. `npx` downloaded `tsx@4.23.15` to run it.
- No test run covers the new builder check or the dispatcher line.

## Blockers for the coordinator (outside the write set)

1. **Silent downgrade on HTTP.** `mcp-core/protocol-dispatcher.ts` (about line 1487) builds `spawnRequest` field by field and omits `nativeConnectionId`. The schema now accepts `gemini-api`, but `ptah_agent_spawn` over HTTP then runs on the agy CLI sign-in. Add `nativeConnectionId: spawnArgs.nativeConnectionId,`. Do not merge without this line.
2. **Failed spec.** `agent-spawn-surface-parity.spec.ts:100` fails because `buildAgentSpawnTool` in `mcp-core/tool-description.builder.ts` does not advertise `nativeConnectionId`. Add this property:
   `nativeConnectionId: { type: 'string', enum: ['antigravity-cli', 'gemini-api'], description: 'Antigravity CLI only: omitted uses the agy sign-in; gemini-api bills the saved Gemini API key.' }`

## Open issues

- Specs are needed outside the write set: `agent-spawn-args.schema.spec.ts` (accept and refuse cases), an HTTP and stdio forwarding case, and a namespace case for the overrides.
- The `ptah.agent` help text does not mention `nativeConnectionId`.
- G5b must forward the field from `AgentProcessManager` to the adapter. This lane did not check that work.
- Not checked: whether the spawn limit gate applies agy CLI quota to a `gemini-api` lane.
- The worktree also contains changes from other lanes. This lane did not edit them.

## Coordinator integration (G-W8)

- Blocker 1 fixed: `mcp-core/protocol-dispatcher.ts` HTTP spawn request forwards `nativeConnectionId`.
- Blocker 2 fixed: `mcp-core/tool-description.builder.ts` advertises `nativeConnectionId` with the enum from
  `AGENT_SPAWN_NATIVE_CONNECTION_IDS`.
- Specs added: `agent-spawn-args.schema.spec.ts` (accept, refuse, no echo, overrides, tool advertises the field),
  `agent-spawn-surface-parity.spec.ts` (HTTP and stdio forward both ids; codex lane refused on both),
  `agent-namespace.builder.spec.ts` (forward, refuse cross-lane id, unknown id, env and apiKey overrides).
- Focused jest (4 specs): 286 passed, then schema spec 110 passed after a TS4111 fix. Logs `.ptah/tmp/g5c-coord-jest*.log`.
- Still open for the phase review: `ptah.agent` help text; whether the spawn limit gate applies agy CLI quota to a
  `gemini-api` lane.
