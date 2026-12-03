# Implementation plan — keep MCP bearer tokens out of child argv

## 1. Findings (research)

| Path | Token transport today | Leaks to argv? |
| ---- | --------------------- | -------------- |
| Claude Agent SDK: chat sessions (`SdkQueryOptionsBuilder.buildMcpServers`, `sdk-query-options-builder.ts:2656-2661`) -> `SdkQueryRunner.invokeWithLoadedQuery` / `invokeNamedQuery` | `mcpServers.ptah.headers.Authorization` -> SDK `--mcp-config <json>` because `keepMcpServersOnArgv` forces `'argv'` (`sdk-query-runner.service.ts:299-301,373`) | **YES** |
| Claude Agent SDK: one-shot (`buildOneShotMcpServers`, `sdk-query-runner.service.ts:911`) | same funnel (`useOffThreadSpawner`, `:807`) | **YES** |
| Claude lanes + Ptah CLI agents (`ptah-cli-spawn-options.service.ts:341` -> `buildClaudeSdkLaneOptions`, `claude-sdk-lane-options.ts:256,293`) | `mcpServersDelivery: 'argv'` set explicitly; runner calls `queryFn` directly (`claude-sdk-lane-runner.ts:298,1129`) | **YES** |
| Codex lane + Codex chat | stdin JSON-RPC `thread/start` config; spawn argv is `['app-server']` | no |
| ACP lanes (copilot, kimi, grok, antigravity) + provider-session chat | stdin ACP `session/new`; spawn args from `profile.buildSpawn` carry no MCP flags | no |
| Cursor | in-process `@cursor/sdk` (`requestInit.headers`) | no |
| OpenCode | env `OPENCODE_CONFIG_CONTENT` (token in URL path `/auth/<token>/`) | no (from Ptah) |
| Pi | no token (`mcpToken: undefined`) | no |

Prompt text never carries the token (`carriesMessagingBlock` reads it as a boolean).

## 2. Design

One pure helper in `agent-sdk`, applied at every Claude SDK launch funnel.

### 2.1 New file `libs/backend/agent-sdk/src/lib/helpers/mcp-servers-delivery.ts`

- `CLAUDE_MCP_INITIALIZE_MIN_VERSION = '2.1.261'` (from `sdk.d.ts` `mcpServersDelivery` doc).
- `claudeSupportsMcpInitializeDelivery(version: string | undefined): boolean` — parses the leading
  `major.minor.patch` (accepts `"2.1.333 (Claude Code)"`); `false` when unparseable or older.
- `MCP_HEADER_ENV_PREFIX = 'PTAH_MCP_HEADER_'`.
- `class McpServersDeliveryRefusal extends SdkError` (or typed error) for the locked-env case.
- `secureMcpServersDelivery(options: Options, input: { claudeVersion?: string; envLocked?: boolean }): void`
  (mutates `options`, like `keepMcpServersOnArgv` did):
  1. `options.mcpServersDelivery === 'initialize'` -> return.
  2. Delivery is `'initialize'`-capable when `options.pathToClaudeCodeExecutable === undefined`
     (the SDK-bundled Claude Code) or `claudeSupportsMcpInitializeDelivery(claudeVersion)`.
     Then set `'initialize'` and return.
  3. Otherwise set `'argv'`. If no server has non-empty `headers`, return.
  4. `envLocked` -> throw the refusal (certified named launch: its env is digest-checked, so the
     fallback cannot add a variable; fail closed instead of leaking).
  5. Build NEW server objects (never mutate the caller's `mcpServers` map or entries): for each
     `http`/`sse` entry with `headers`, replace every header value with `${PTAH_MCP_HEADER_<n>}`
     and record `PTAH_MCP_HEADER_<n> = value`. A value that already is exactly such a reference
     is kept (idempotent second call). Set
     `options.env = { ...(options.env ?? process.env), ...recorded }` (the SDK builds the child env
     as `options.env ? {...options.env} : {...process.env}`).
  6. Claude Code expands `${VAR}` in command-line `--mcp-config` (`expandVars: true`,
     `scope: "dynamic"`), so the connection keeps working; argv shows only the reference.
- Remove `keepMcpServersOnArgv` (replace its use; update its spec). Export the new helper from the
  agent-sdk public index (cli-agent-runtime needs it).

### 2.2 Claude Code version sources

- `SdkRuntimeStateService`: add `setCliVersion(v: string | null)` / `getCliVersion()`; `reset()`
  clears it. `SdkAgentAdapter.doInitialize` sets it from `cliInstallation.version` next to
  `setCliJsPath`; `requestConfigReinit` path already resets via `cliInstallation = null` (check).
- `SdkModuleLoader`: cache `installation.version` in `getCliJsPath()`; add sync
  `getCachedCliVersion(): string | undefined`.
- `SdkQueryRunner.claudeVersionFor(executable)`: equal to `runtimeState.getCliJsPath()` ->
  `runtimeState.getCliVersion()`; else equal to the loader's cached path -> loader version; else
  `undefined` (fallback path, still safe).

### 2.3 Call sites

- `SdkQueryRunner.useOffThreadSpawner(options)` -> `secureMcpServersDelivery(options,
  { claudeVersion: this.claudeVersionFor(options.pathToClaudeCodeExecutable) })`.
- `SdkQueryRunner.invokeNamedQuery` -> same, with `envLocked: true` (order: before the observed
  options copy).
- `SdkQueryOptionsBuilder.build` named branch: set `mcpServersDelivery: 'initialize'` when
  `claudeSupportsMcpInitializeDelivery(named.launch.executable.version)`.
- `buildClaudeSdkLaneOptions`: remove `mcpServersDelivery: 'argv'`; add input
  `claudeVersion?: string`; after building, call `secureMcpServersDelivery(options,
  { claudeVersion: certified ? certified.executable.version : input.claudeVersion,
    envLocked: !!certified })` BEFORE `withLaneToolGate`. Callers: `ClaudeCliAdapter.runSdk`
  passes `options.cliVersion`; `PtahCliRegistry.spawnAgent` passes
  `this.moduleLoader.getCachedCliVersion()` (after `getCliJsPath()` resolved).
- `buildClaudeLaneBootstrapOptions` (empty `mcpServers`): unchanged (`'argv'`, nothing secret).

### 2.4 Out of scope (recorded follow-ups)

- OpenCode: token in URL path inside `OPENCODE_CONFIG_CONTENT` env; not argv. Moving it to a
  header with `{env:VAR}` does not change exposure. Follow-up only if opencode is shown to copy
  config into argv.
- Fallback trade-off: on the `'argv'` fallback the token sits in the Claude Code process env, so
  that process's tool subprocesses inherit it (same user only). The `'initialize'` path, used
  for every Claude Code >= 2.1.261 and the bundled one, has no such exposure.
- User stdio MCP servers' own `env` values on the `'argv'` fallback (old Claude Code only): the
  `'initialize'` path already keeps them off argv.

## 3. Tests (all assert the token is absent from spawned argv)

1. `mcp-servers-delivery.spec.ts` (unit): version parsing table; bundled -> `'initialize'`;
   supported version -> `'initialize'`, servers untouched; unknown/old -> `'argv'`, every header
   value replaced, `JSON.stringify({ mcpServers })` contains no token, env holds it; caller map
   not mutated; idempotent; `envLocked` + old -> throws; no headers -> no env change.
2. `mcp-servers-delivery.sdk-argv.spec.ts` (real pinned SDK, pattern of
   `sdk-query-options-builder.auto-compact-argv.spec.ts`): run `query()` in a child Node with a
   fake `spawnClaudeCodeProcess`; for both outcomes assert no captured arg contains the token;
   `'initialize'` case: args contain `--await-initialize`, no `--mcp-config`, stdin initialize
   request carries the server; fallback case: `--mcp-config` holds `${PTAH_MCP_HEADER_0}` and the
   captured spawn env holds the token (assert by equality, never print).
3. `sdk-query-runner.service.spec.ts`: update `keepMcpServersOnArgv` cases; runner sets
   `'initialize'` for a known new version and env refs for unknown; `invokeNamedQuery` + old
   version throws.
4. `claude-sdk-lane-options` spec (new or existing): lane options carry no token in
   `JSON.stringify(options.mcpServers)` when version unknown; `'initialize'` when new; certified
   old version throws.
5. Existing argv specs (`ptah-cli-registry-auto-compact-argv.spec.ts`,
   `ptah-cli-registry-off-thread-spawn.spec.ts`, `claude-sdk-lane-runner.spec.ts`,
   `claude-cli.adapter.spec.ts`): update expectations; add a "no token in args" assertion where
   they already capture args.

## 4. Verification

- `npm run verify -- --related -p agent-sdk,cli-agent-runtime` and
  `npm run verify -- -t lint,typecheck -p agent-sdk,cli-agent-runtime` (+ `ptah-electron`
  typecheck since it hosts both).
- Live Electron lane MCP parity spec (`--grep "lane MCP parity"`) after build-dev, to prove the
  Claude lane still sees all host tools.
