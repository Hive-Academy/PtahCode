# Research — Child-process / SDK-query env assembly and provider auth scoping

TASK_2026_2428_322d. Tracing only; no fix is proposed.

All paths are relative to the worktree root
`C:\projects\PtahCode\.claude-worktrees\refactor-provider-auth-env-scoping-44b61cc3d077`.

---

## Scope and method

### What was searched

- `ptah_grep` (regex mode) across the workspace for `\.\.\.process\.env`,
  `env:\s*\{`, `spawn\(|execFile\(|execFileSync\(|fork\(|spawnSync\(`,
  `authEnv`, `process\.env\[[^\]]+\]\s*=|delete process\.env\[`,
  `ALL_TIER_ENV_KEYS\s*(=|:)`, `AUTH_ENV_VARS\s*(=|:)`,
  `envLocked|secureMcpServersDelivery`, `useOffThreadSpawner\(`.
  Spec files were excluded from the structural sweeps (`glob: !**/*.spec.ts`)
  except where a spec is cited as a behaviour pin.
- `ptah_read_symbol` / `Read` on every env-building function body cited below.
- The installed Claude Agent SDK (`0.3.329`) and the installed MCP SDK were read
  directly out of `node_modules`. `ptah_grep` refuses paths outside the worktree
  root (`node_modules` here is a symlink to `C:/projects/PtahCode/node_modules`),
  so those two reads used the shell — this is the one documented fallback.

### Evidence provenance

Rows are marked **[first-hand]** where I read the cited body myself in this
session, and **[delegated]** where the `file:line` came from a read-only tracer
subagent and I did not re-open the body. Every delegated claim that the tracer
itself could not confirm is carried through as `UNCONFIRMED` rather than
promoted. The whole of Section B, Section D, the SDK-internal finding in
Section C, and rows A1–A6, A12, A14, A19, A21 are first-hand.

### UNTRACED

- **`@anthropic-ai/claude-agent-sdk` internals beyond the env seam.** I read the
  two env sites in `sdk.mjs` (lines 164 and 171 of the minified bundle) and
  confirmed `env` reaches the custom spawner. I did not audit the ~13 `core-*.mjs`
  chunks for any further env mutation. Nothing in those two sites merges
  `process.env` into a caller-supplied `env`, but a mutation elsewhere in the
  bundle is **UNTRACED**.
- **The Cursor SDK's own process/env behaviour.** `cursor-cli.adapter.ts:493-495`
  creates an in-process SDK agent with `apiKey` as an option; whether that SDK
  spawns a child and with what env is outside this workspace. UNTRACED.
- **Remote (SSH) execution on the far side.** I confirmed no `SendEnv`/`SetEnv`
  is used (`libs/backend/remote-machines/src`, 0 hits) so no env crosses the
  wire; what the remote host's own shell env contains is UNTRACED and out of
  scope.
- **The scheduler edges for two background paths**: what timer/queue invokes the
  memory curator, and what drains skill-synthesis lanes. The *env and auth* of
  both are traced (rows B/A17, A18); only the trigger is UNTRACED.
- **`AgentProcessManager.executeSpawn`'s internal adapter dispatch**
  (`agent-process-manager.service.ts:776` → `:781` → `:824`). Both terminal env
  builders it can reach are traced (`cli-adapter.utils.ts:328`,
  `claude-sdk-lane-options.ts:37-45`), but the selecting hop between them was not
  read continuously. UNTRACED.
- **`scripts/**` and `apps/ptah-electron/scripts/**` and e2e harnesses.** Several
  spread `process.env` into children (e.g. `scripts/agent-usage/probe-plan-usage.ts:164`).
  Deliberately out of scope as non-shipped tooling; listed in Section E only.

---

## Table A — Spawn/query paths

Base-env vocabulary used in the table:

- **`process.env` spread** — `{ ...process.env, ... }`; everything in the host
  env reaches the child unless a later spread overwrites it.
- **filtered copy** — an explicit allowlist of names read out of `process.env`.
- **explicit object** — built from values that are not the host env.
- **implicit inherit** — no `env` passed to the spawn call, so the OS/Node gives
  the child the parent's full env.

| # | Path name | Entry point `file:line` | Env builder `file:line` | Base env | Provider auth injected from | Strips other providers' vars before spawn? | Notes |
|---|---|---|---|---|---|---|---|
| A1 | **Interactive chat SDK session (ambient route)** | `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:576` (`invokeWithLoadedQuery`) | `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2013-2032` | **`process.env` spread** (`:2014`) | the `effectiveAuthEnv` carrier (`:2016`), itself `authEnvOverride ?? this.authEnv` (`:1396-1398`) — the DI-singleton `AuthEnv` the auth strategies mutate in place | **No.** No delete, no allowlist. Scoping is only "last spread wins": `effectiveAuthEnv` overwrites a key it *sets* (`:2016`); a key it does not set survives from `process.env` | `NO_PROXY` forced to local hosts (`:2017`). `envLocked: false` at `:576` → `secureMcpServersDelivery` may rewrite `options.env` (`mcp-servers-delivery.ts:187`) **[first-hand]** |
| A2 | **Interactive chat SDK session (named Claude account route)** | `sdk-query-runner.service.ts:591` (`invokeNamedQuery`) | `sdk-query-options-builder.ts:2004-2012` → `certifiedNamedEnv` `libs/backend/agent-sdk/src/lib/helpers/claude-certified-launch.ts:426-446` | **explicit object** — a frozen copy of the certified launch env plus run-policy keys set to `'1'` (`claude-certified-launch.ts:443-445`). No ambient spread anywhere | the certified launch context; auth is the on-disk Claude config dir (`CONFIG_DIR_KEYS`, `claude-certified-launch.ts:396`), never an env credential | **Yes, by construction.** `launchEnvCertified` (`:332-339`) refuses any key not in `CLAUDE_CERTIFIED_ENV_KEYS` (`:14-62`), which contains no `ANTHROPIC*`/`CLAUDE*`/cloud-provider name; a digest mismatch throws `route-changed` (`:437-442`) | `envLocked: true` at `:591`, so the MCP-header fallback **throws** instead of widening the certified env (`mcp-servers-delivery.ts:151-153`). A named route reaching the ambient helper also refuses: `libs/backend/agent-sdk/src/lib/helpers/claude-account-route-env.ts:13-14` **[first-hand]** |
| A3 | **One-shot SDK query (all background callers funnel here)** | `sdk-query-runner.service.ts:703` (`buildOneShotOptions`), spawner attached `:818` | `sdk-query-runner.service.ts:783-798` | **`process.env` spread** (`:784`) | `input.auth?.env ?? this.authEnv` (`:710`); `input.auth.env` is an `OneShotAuthOverride` (`:173-178`) built by a resolver, else the mutated global `AuthEnv` | **Partially — only the 3 identity keys, and only when an override exists.** `clearLeakedProviderIdentity(process.env, input.auth.env)` (`:787`, defined `:160-171`) blanks `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_BASE_URL` (`:140-144`) that the override does not itself set. With no `input.auth`, the branch is skipped (`:786`) and nothing is stripped | The 15 tier/metadata keys are **not** in `PROVIDER_IDENTITY_ENV_KEYS`, so an ambient `ANTHROPIC_DEFAULT_*_MODEL*` survives unless `authEnv` or `buildTierEnvDefaults` sets it **[first-hand]** |
| A4 | **SDK model-catalog probe (ambient)** | `libs/backend/agent-sdk/src/lib/helpers/sdk-model-service.ts:1481` | `sdk-model-service.ts:1433-1440` | **`process.env` spread** (`:1434`) | `authEnv` param defaulting to `this.authEnv` (`:1386`) | **No** — the file's own header states the env is `{ ...process.env, ...authEnv }` (`:106`) | `authEnv` keys may be explicitly `undefined` and are spread last, which is noted as intentional at `:1431-1435` **[first-hand]** |
| A5 | **SDK model-catalog probe (named account)** | `sdk-model-service.ts:680` (`probeAccountModels`) | `certifiedNamedEnv` via `sdk-model-service.ts:649` | **explicit object** (certified) | certified launch | **Yes** — same allowlist as A2 | **[delegated]** for the `:649` call site; the builder it reaches is first-hand |
| A6 | **Claude CLI lane / Ptah-CLI lane (ambient route)** | `libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts:290` | `claude-sdk-lane-options.ts:37-45` → `buildSafeEnv` `libs/backend/agent-sdk/src/lib/helpers/build-safe-env.ts:46-87` | **filtered copy** — 32 named platform keys read individually (`build-safe-env.ts:50-81`) | the `authEnv` argument only (`build-safe-env.ts:83`), plus `buildTierEnvDefaults(authEnv)` (`:82`) | **Yes, by omission.** No `ANTHROPIC_*`, `OPENAI_*`, `GEMINI_*`, `GOOGLE_*` or `CURSOR_*` name appears on the allowlist, so an ambient value cannot reach the child at all. There is no `delete` statement — absence is structural | This and A2 are the only genuinely scoped generic paths. `firstByteTimeoutEnv({ ...process.env, ...authEnv })` (`:85`) deliberately re-reads the host env, but for exactly one non-auth key (`CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS`, `:90`) **[first-hand]** |
| A7 | **Claude CLI lane (named route)** | `claude-sdk-lane-options.ts:290` | `claude-sdk-lane-options.ts:42-43` → `certifiedNamedEnv` | **explicit object** (certified) | certified launch | **Yes** — "no safe-env or auth-env entry reaches it" (`claude-sdk-lane-options.ts:33-35`) | `envLocked: certified !== undefined` (`:304`) **[first-hand for the builder, delegated for `:290`/`:304`]** |
| A8 | **Ptah-CLI registry lane (API-key providers)** | `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts:965-988` | `buildAuthEnv` `ptah-cli-registry.ts:1553-1589` → consumed by `buildSafeEnv` | **filtered copy** (via A6) | **OS/secret-store provider key**: `ANTHROPIC_BASE_URL` at `:1577-1580`, `authEnv[authEnvVar] = apiKey` at `:1581-1584`; proxy variant `startProxyAuthEnv` `:1452-1487` | **Yes, by omission** (A6's allowlist) | Native-subscription providers get an **empty** `AuthEnv` on purpose so ambient `~/.claude` wins (`:1570-1572`). Pinned by `ptah-cli-registry-anthropic-api.spec.ts:78` / `:116-121` **[delegated]** |
| A9 | **Ptah-CLI spawn-options assembly** | `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-spawn-options.service.ts:231` | does **not** build the child env; its only env use is `buildSafeEnv(authEnv)` at `:294` to resolve `CLAUDE_CONFIG_DIR` for the skill guard | n/a | n/a | n/a | The real env build is downstream in A6 **[delegated]** |
| A10 | **Rival-CLI lane spawn — shared helper `spawnCli`** | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:312` | `cli-adapter.utils.ts:328` | **`process.env` spread** — `{ ...process.env, ...CLI_CLEAN_ENV, ...options.env }` | whatever the calling adapter puts in `options.env` | **No.** `CLI_CLEAN_ENV` (`:373-377`) sets exactly `FORCE_COLOR:'0'`, `NO_COLOR:'1'`, `NODE_NO_READLINE:'1'` — a three-key colour/readline overlay, not a filter. Nothing is deleted | Callers: `opencode-cli.adapter.ts:1048`, `pi-cli.adapter.ts:630`, `antigravity-cli.adapter.ts:553`, `cli-adapter.utils.ts:412`, `cli-stdout-probe.ts:43` **[delegated]** |
| A11 | **ACP lane base env — shared helper `laneAcpBaseEnv`** | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/lane-acp-spawn.ts:20-22` | same | **`process.env` spread** — `{ ...process.env, ...CLI_CLEAN_ENV }` | none at this layer | **No** (same reason as A10) | Consumed by `provider-session-lane-handle.ts:416`, `copilot-cli.adapter.ts:115`, `background-run/provider-session-background-runner.ts:431`, and wired in Electron at `apps/ptah-electron/src/di/provider-session-composition.ts:513`, `:670` **[delegated]** |
| A12 | **ACP child env merge** | `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:918` | `buildAcpSpawnEnv` `libs/backend/acp-runtime/src/lib/acp-spawn-env.ts:20-43` | **explicit and complete** — `{ ...baseEnv }` for `mode:'merge'`, `{}` for `mode:'replace'` (`:28`); the spawner "inherits nothing on its own" (`:1-6`) | the profile's `set` block (`:35`) | **Only if the profile declares `remove`** (`:36-41`). In practice **no**: `baseEnv` is A11's full host spread, and a repo-wide sweep found **no profile setting `remove` or `mode:'replace'`** | The contract documents the consequence out loud: "host variables (secrets included) reach the agent as they reach a lane" — `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts:44-48` **[first-hand for `acp-spawn-env.ts`; delegated for the call site and the zero-`remove` sweep]** |
| A13 | **antigravity (agy, ACP)** | `cli-adapters/antigravity-cli.adapter.ts:588` → `:596` → `runAcp` `:386` | A11 base + profile overlay `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:314-335` (`set` at `:316-319`) | **`process.env` spread** (A11) | `IAuthSecretsService.getProviderKey` (`antigravity-cli.adapter.ts:260`, `:412-414`) → `{ GEMINI_API_KEY: key }` at `antigravity-acp-profile.ts:292-297`, spread into `set` at `:317` | **No** — the profile returns `{ mode:'merge', set }` only (`:331`), never `remove` | Also sets `NODE_PTY_USE_CONPTY=0` on Windows (`:318`). Host `ANTHROPIC_API_KEY` reaches the agy child unchanged **[delegated]** |
| A14 | **copilot (ACP)** | `copilot-cli.adapter.ts:138-147` | A11 (`provider-session-lane-handle.ts:416`); profile adds no env — `profiles/copilot-acp-profile.ts:10` returns `{ args: ['--acp'] }` | **`process.env` spread** (A11) | **nothing injected** — copilot uses its own `/login` (`copilot-acp-profile.ts:9`) | **No** (`copilot-acp-profile.ts:10`) | Model-catalog path uses the same base env (`copilot-cli.adapter.ts:111-120`) **[delegated]** |
| A15 | **grok (ACP)** | `grok-cli.adapter.ts:249-257` | A11; profile env none — `profiles/grok-acp-profile.ts:184-188` | **`process.env` spread** (A11) | nothing — adapter header states it "stores none and passes no per-lane env" (`grok-cli.adapter.ts:19`) | **No** | **[delegated]** |
| A16 | **kimi (ACP)** | `kimi-cli.adapter.ts:156-164` | A11; profile env none — `profiles/kimi-acp-profile.ts:49-51` | **`process.env` spread** (A11) | nothing injected; `HOME`/`USERPROFILE` read only for binary discovery (`kimi-cli.adapter.ts:35`) | **No** | **[delegated]** |
| A17 | **opencode** | `opencode-cli.adapter.ts:797` | explicit object at `:859` (`const env: NodeJS.ProcessEnv = {}`), filled `:862`/`:871`, handed to `spawnCli` at `:1050` | **`process.env` spread** — the explicit object is only an *overlay*; A10's `:328` supplies full host inheritance | only `OPENCODE_CONFIG_CONTENT` (`:862`, `:871`). No provider key is written | **No** — the only env written is `OPENCODE_CONFIG_CONTENT` (`:859-875`) | Host provider keys are *read* as a sign-in signal: `OPENCODE_PROVIDER_ENV_KEYS` `:121-131` (incl. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`), consumed at `:690` **[delegated]** |
| A18 | **pi** | `pi-cli.adapter.ts:505` | **no env builder** — `spawnCli(...)` at `:630-641` passes no `env` key | **`process.env` spread** via A10 `:328` | nothing injected; `PI_PROVIDER_ENV_KEYS` `:122-131` read for detection only, used at `:487` | **No** (no `env` argument at all) | Every provider key on the host is visible to the `pi` child **[delegated]** |
| A19 | **cursor** | `cursor-cli.adapter.ts:394`, agent created `:493-495` | **none** — in-process SDK, no child env built | n/a | `process.env['CURSOR_API_KEY']` first, then the injected resolver `getProviderKey('cursor')` — `:253-268` | n/a | `settingSources: []` (`:472`) blocks ambient Cursor *config*, not env. Whether the Cursor SDK spawns its own child: **UNCONFIRMED** **[delegated]** |
| A20 | **Codex app-server lane** | `cli-adapters/codex/codex-app-server-lane.adapter.ts:481` | `libs/backend/codex-runtime/src/lib/codex-app-server-process.ts:255-274` | **filtered copy** — allowlist regex over `Object.entries(process.env)` (`:258-271`); no blanket spread | **no env auth at all**; `CODEX_HOME` (`:273`) is the only non-OS key. The API key is delivered over JSON-RPC `account/login/start` — `libs/backend/auth-providers/src/lib/providers/codex/codex-provider.types.ts:37-41` | **Yes, structurally.** The anchored regex at `:268` admits 12 host names; the `.filter` (`:267-271`) drops everything else, including every `ANTHROPIC_*`, `OPENAI_*`, `GEMINI_*`, `GOOGLE_*` | Lane contexts pass **no** `wrapSpawnRequest` (`codex-runtime/src/lib/codex-context.ts:229-294`), so the allowlist is final for lanes; the hook exists at `:208-210`, applied `:276`. See Section D **[first-hand for `:245-285`; delegated for the lane call site and `codex-context.ts`]** |
| A21 | **MCP gateway stdio child** | `HostedStdioClient.open` `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/stdio-server-host.ts:484-490`, env at `:487` | `buildStdioChildEnv` `stdio-server-host.ts:167-171` | **filtered copy** — `{ ...getDefaultEnvironment(), ...entryEnv }` (`:170`), the MCP SDK's own fixed allowlist | **none** — no provider credential reaches this child. The entry's own `env` comes from MCP server config, expanded per-variable at `gateway/server-sources.ts:548-551` | **n/a — no provider var is ever present.** Documented at `stdio-server-host.ts:16-20` ("The Ptah process env is never passed whole, so provider keys and tokens never reach a third-party process"); pinned by `stdio-server-host.spec.ts:212` | `StdioServerHost.spawn` (`:231-234`) only delegates to `createSdkTransport` (`:631-633`) and does not touch env. The MCP SDK re-applies the same allowlist at spawn — see Section C **[first-hand]** |
| A22 | **Claude SDK child spawn seam (off-thread worker)** | `sdk-query-runner.service.ts:372-373` sets `options.spawnClaudeCodeProcess` → `libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.ts:949` | `off-thread-process-spawner.ts:964` — `env: stripUndefinedEnv(options.env)` | **caller-supplied `options.env` only.** No `process.env` merge in this file, and none in the worker (`off-thread-process-spawner-source.ts:313` — `env: message.env`) | pass-through | **No** at this layer — it neither adds nor filters auth | Faithful pass-through on all four variants: `spawn` `:964`, `spawnProcess` `:1003`, worker `:360`, inline `:1105-1107`. The worker thread has its *own* `process.env` copy (`spawn-worker-pool.ts:180`, `new Worker(..., { eval: true })`, no `SHARE_ENV`) but it never reaches the child **[first-hand for `:946-1010` and `:252-259`; delegated for the worker/inline sites]** |
| A23 | **Electron utility processes** (search, tree-sitter, integrity, embedder, voice, WAL checkpoint, workspace-watch) | `apps/ptah-electron/src/services/platform/electron-utility-worker-process.ts:31` | **none** | **implicit inherit** — `utilityProcess.fork(workerPath, [], { serviceName })`, no `env` key | main-process `process.env` | **No** | All seven factories funnel through that one `fork`: `electron-search-worker-factory.ts:29`, `electron-tree-sitter-worker-factory.ts:19`, `electron-integrity-worker-factory.ts:26`, `electron-embedder-worker-factory.ts:22`, `electron-voice-worker-factory.ts:22`, `electron-wal-checkpoint-worker-factory.ts:22`, `electron-workspace-watch-host-factory.ts:62` **[delegated]** |
| A24 | **Review command runner** | `apps/ptah-electron/src/services/review/review-command-runner.ts:130` | **none** | **implicit inherit** — `spawn(cmd, args, { cwd, shell:false, windowsHide:true, ... })`, no `env` | main-process `process.env` | **No** (the file contains zero `env` tokens) | The review *lane* env is not here; it is A10/A6 via `review-lane-gateway.ts:220` → `AgentProcessManager.spawn` **[delegated]** |
| A25 | **Provider-session orphan-sweep PID probe** | `apps/ptah-electron/src/di/provider-session-orphan-sweep.ts:319` (POSIX), `:307` (Windows) | `:323` | **`process.env` spread** — `{ ...process.env, LC_ALL: 'C' }` (POSIX); Windows branch passes no `env` → **implicit inherit** | n/a (identity probe, not an LLM call) | **No** (`:323`) | **[delegated]** |
| A26 | **Claude CLI path resolver (`where`/`which`)** | `libs/backend/agent-sdk/src/lib/detector/claude-cli-path-resolver.ts:243` | **none** | **implicit inherit** (no `env` in the spawn options) | n/a | **No** | Only taken when no `processSpawner` is injected (`:236-238`); otherwise it goes off-thread (`:237`) **[delegated]** |
| A27 | **CLI provider login command** | `libs/backend/cli-engine/src/lib/platform/cli-platform-commands.ts:148` | **none** | **implicit inherit** (`spawn(file, args, { stdio, windowsHide })`) | n/a | **No** | This is the interactive *login* command, and it inherits the live chat provider's `ANTHROPIC_*` (Section B) **[delegated]** |
| A28 | **Codex account-usage probe** | `libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.ts:533` → `spawn` `:647` | `:659` | **`process.env` spread** — `{ ...process.env, CODEX_HOME: this.codexHome.path }` | `CODEX_HOME` (Codex's own on-disk auth) plus whatever ambient `process.env` carries | **No** (`:659`) — nothing blanked | Entry points: `apps/ptah-electron/src/activation/bootstrap.ts:599`, `apps/ptah-electron/src/di/codex-runtime-composition.ts:288`, `:422`. Notably this spawns the *same vendor binary* as A20 but with the opposite env policy **[delegated]** |
| A29 | **Claude idle `/usage` plan-limit probe** | `libs/backend/agent-sdk/src/lib/helpers/plan-limits/claude-idle-usage-probe.service.ts:108-143`, env at `:134` | `probeEnv` `:67-78`; named-route branch → `buildCertifiedClaudeEnv` `claude-certified-launch.ts:374-398` | **filtered copy** — ambient branch filters `Object.keys(process.env)` by `isCertifiedClaudeEnvKey` (`:71-74`); named branch uses the certified builder. Never a spread | a Claude CLI config directory (`CLAUDE_CONFIG_DIR`), from the quota target at `libs/backend/auth-providers/src/lib/quota/readers/claude-cli-plan-usage.reader.ts:25-30`, `:46-47` | **Yes, by construction** — the allowlist admits no provider credential key | Zero-turn: `maxTurns:0`, `persistSession:false`, `settingSources:[]`, `tools:[]` (`:135-141`); self-disables if ever billed (`:100`, `:113`) **[delegated]** |
| A30 | **Memory curator** | `SdkInternalQueryCuratorLlm.extract` `libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts:97-109`, `.resolve` `:111-124` → `SdkBackgroundRunner.run` `libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.ts:53-93` (auth forwarded `:80-81`) | A3 (`sdk-query-runner.service.ts:783-798`) | **`process.env` spread** (A3) | `ProviderAuthResolver.resolve(providerId, scope)` via `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts:93`, snapshot frozen at `:37` → secret storage (`provider-auth-resolver.ts:275`, `:294`) or a proxy token (`:323-344`) | **Yes** — `buildLaneEnv` blanks `CHAT_AUTH_KEYS` (`provider-auth-resolver.ts:518-520`) *and* A3's `clearLeakedProviderIdentity` fires | Falls back to the active provider when its own is unresolvable — `libs/backend/skill-synthesis/src/lib/lanes/lane-resolver.service.ts:26-30` citing `sdk-internal-query.curator-llm.ts:84-91` **[delegated]** |
| A31 | **Skill-synthesis lanes** | `LaneResolverService.resolve` `libs/backend/skill-synthesis/src/lib/lanes/lane-resolver.service.ts:193-282` (auth at `:206-209`); run at `LaneRunnerService.callOnce` `lane-runner.service.ts:636` | A3 | **`process.env` spread** (A3) | same `ProviderAuthResolver` as A30, bound at `libs/backend/skill-synthesis/src/lib/di/tokens.ts:63` + `lane-resolver.service.ts:179` | **Yes** — `buildLaneEnv` + `clearLeakedProviderIdentity` | This is the `override` that `lanes/lane.types.ts:86-102` warns about: it is `buildLaneEnv`'s return, surfaced as `ResolvedSkillLane.auth` (`lane.types.ts:111`) typed `LaneAuthOverride` (`:99-102`). Unresolvable auth **stalls, never falls back** (`lane-resolver.service.ts:21-30`, `:273-280`) **[delegated]** |
| A32 | **Cron-triggered LLM call** | `JobRunner.dispatch` `libs/backend/cron-scheduler/src/lib/job-runner.ts:460-521`; auth `:480`; call `:500-521` (`...(auth ? { auth } : {})` at `:503`) | A3 | **`process.env` spread** (A3) | `IWorkspaceLlmResolver` (`job-runner.ts:461-473`) → `OneShotAuthOverride` from an isolated workspace profile: `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts:341-344` (`env: { ...profile.authEnv }`) | **Partially, by a *different* mechanism.** The profile snapshot starts from `createIsolatedSnapshot()` (`workspace-provider-profile-resolver.ts:186-192`), which pre-sets every `ALL_TIER_ENV_KEYS` to present-`undefined` (`:188-190`); plus `clearLeakedProviderIdentity`. It does **not** route through `buildLaneEnv` | **Degrades to ambient**: when no snapshot can be built it logs "the query rides the process-wide auth" and returns no `auth` (`workspace-llm-resolver.ts:329-339`), so `job-runner.ts:503` omits `auth` entirely and A3's strip is skipped **[delegated]** |
| A33 | **Commit-message generation** | `CommitMessageGenerator.generate` `libs/backend/agent-sdk/src/lib/commit-message/commit-message-generator.service.ts:111-125`; auth `:159-160`; call `:175-198` | A3 | **`process.env` spread** (A3) | `IWorkspaceLlmResolver` (`:21`, `:99`) — same isolated snapshot as A32 | **Partially** — as A32; `decision.kind === 'override'` at `:125` means the no-override (ambient) case is reachable | **[delegated]** |
| A34 | **Setup / workspace-analysis agents** | `AgenticAnalysisService.analyzeWorkspace` `libs/backend/agent-generation/src/lib/services/wizard/agentic-analysis.service.ts:218`, call `:237-250`; siblings `enhanced-prompts.service.ts:1121-1124`, `content-generation.service.ts:511-513`, `:677`, `multi-phase-analysis.service.ts:357-362` | A3 | **`process.env` spread** (A3) | `background-target-resolver.ts:162-198` (setup) and `:227`, `:252-267` (workspace); setup auth frozen at `:198` via `workspace-llm-resolver.ts:1041` | **Partially** — isolated snapshot + `clearLeakedProviderIdentity`; not `buildLaneEnv` | Can return `auth: null` (`background-target-resolver.ts:267`) → full ambient inherit. Scope is hardcoded `'mainAgent'` (`:162`, `:216`, `:227`), i.e. these background runs read the *foreground* tier mapping **[delegated]** |
| A35 | **Generic background-run fallback target** | `BackgroundModelRouter.run` `libs/backend/agent-sdk/src/lib/background-run/background-model-router.ts:65-66`, `:73-124`; target `background-target-resolver.ts:216` | A3 | **`process.env` spread** (A3) | **none** — `authSource: 'fallback-active'` carries no `auth` snapshot | **No** — `input.auth` is absent so `clearLeakedProviderIdentity` is skipped (`sdk-query-runner.service.ts:786`); the run rides ambient `process.env` | Gated: a `fallback-active` target whose provider was only "checked-on-open" is refused (`background-model-router.ts:106-107`); `auth === null && authSource === 'pinned'` installs `assertAmbientProviderCurrent` (`background-target-resolver.ts:100-108`) **[delegated]** |
| A36 | **Task close-out / skill-trajectory harvest** | `TaskCloseOutService.learn` `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:198-239`, harvest `:229` → `SpecHarvesterService.harvestTask` `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts:290` | **none** | **n/a — no LLM call and no child process** | n/a | n/a | File/DB work only: `SpecHarvesterService` has zero `env`/`authEnv`/`internalQuery` references. The LLM-bearing half of skill synthesis is A31. Whether close-out has *any* LLM step: **UNCONFIRMED** **[delegated]** |
| A37 | **Conversation / chat title generation** | `SessionTitleService.retitle` `libs/backend/agent-sdk/src/lib/helpers/session-title.service.ts:46` | **none** | **n/a — no child process, no env** | rides the already-running session | n/a | Not an independent auxiliary call: it dynamically imports the SDK (`:46`) and calls `renameSession` (`:56`) on the existing session. No `env`/`auth` token in the file **[delegated]** |
| A38 | **`session-quota-probe`** | `libs/backend/agent-sdk/src/lib/helpers/plan-limits/session-quota-probe.service.ts` | **none** | **n/a** | n/a | n/a | Despite the name it spawns nothing; it exports the `ClaudePlanUsage` type A29 imports (`claude-idle-usage-probe.service.ts:29`) **[delegated]** |
| A39 | **`fix-path`** (PATH repair at boot) | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/fix-path.ts:151`; invoked at `apps/ptah-electron/src/activation/bootstrap.ts:292` | `:162`, `:173` | **mutates the host `process.env['PATH']` globally** | n/a (PATH only) | n/a | POSIX only (`:157-160` returns early on Windows). Its own login-shell probe at `:96-112` passes no `env` → implicit inherit. Listed because it proves the boot sequence writes the parent env every child then inherits **[delegated]** |
| A40 | **Remote machines — SSH stdio transport / probes** | `libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts:108-123`; `ssh-host-trust.ts:638-642`; `ssh-tunnel-key.ts:266` | `ssh-host-trust.ts:639-641`; `ssh-tunnel-key.ts:266` | transport: **implicit inherit** (no `env`); host-trust: **`process.env` spread** + `ELECTRON_RUN_AS_NODE`; tunnel-key: **`process.env` spread** + `LC_ALL` | ambient (local `ssh` client only) | **No** | **Nothing crosses to the remote host**: no `SendEnv`/`SetEnv` anywhere in `libs/backend/remote-machines/src` (0 hits); args are `ServerAlive*`, `ExitOnForwardFailure`, `-W`, destination (`ssh-stdio-transport.ts:110-121`) **[delegated]** |

---

## Section B — The `authEnv` / `effectiveAuthEnv` contract

### B.1 Declaration and shape

`AuthEnv` is declared at **`libs/shared/src/lib/types/auth-env.types.ts:6-37`**: 18
optional string keys, every one of them `ANTHROPIC_*`.

- 3 credential/routing keys: `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`,
  `ANTHROPIC_AUTH_TOKEN` (`:7-9`).
- 3 tier model keys: `ANTHROPIC_DEFAULT_{SONNET,OPUS,HAIKU}_MODEL` (`:10-12`).
- 6 tier metadata keys (`_NAME`, `_DESCRIPTION`) (`:19-24`).
- 3 tier capability keys (`_SUPPORTED_CAPABILITIES`) (`:34-36`), documented at
  `:25-32` as an **allowlist**, not a hint: "once set, any capability absent from
  the list is reported unsupported, overriding the SDK's built-in per-model
  detection."

The file header states the intent (`:2-5`):

> Authentication environment variables as a value object. Instead of mutating
> process.env, auth configuration produces this object. Consumers merge it with
> process.env when needed: `{ ...process.env, ...authEnv }`

**The stated intent is only half-kept.** The value object exists, but the
strategies write *both* it and the real `process.env` — see B.3.

### B.2 Who produces it

There is **one process-global `AuthEnv` singleton**, bound to the DI token
`AUTH_PROVIDERS_TOKENS.SDK_AUTH_ENV` and injected into `AuthManager`
(`libs/backend/auth-providers/src/lib/auth/auth-manager.ts:102-103`), exposed to
`agent-sdk` through `getAuthEnv()` (`:132-134`).

It is **mutated in place** by the auth strategies: `AuthManager` hands the same
object to every strategy's `configure` (`auth-manager.ts:310` —
`authEnv: this.authEnv`). The consuming side states the consequence plainly at
`libs/backend/agent-sdk/src/lib/helpers/sdk-model-service.ts:708-710`:

> `this.authEnv` is the process-global env object the auth strategies MUTATE
> IN PLACE, so reading it per call is what makes a provider switch visible
> here without any notification wiring.

Cleanup deletes from both carriers at once — `auth-manager.ts:404-409`:

```ts
private clearAllAuthEnvVars(): void {
  for (const varName of AUTH_ENV_VARS) {
    delete this.authEnv[varName as keyof AuthEnv];
    delete process.env[varName];
  }
}
```

`AUTH_ENV_VARS` is only the three credential keys (`auth-manager.ts:65-69`) —
the 15 tier/metadata keys are cleaned by a separate path
(`provider-models.service.ts:1385`, `clearAllTierEnvVars`).

The **second** producer is per-run and isolated, not global:

- `ProviderAuthResolver.resolve(...)` → `buildLaneEnv` — see B.4.
- `WorkspaceProviderProfileResolver` → `profile.authEnv`, consumed by
  `WorkspaceLlmResolver` as `env: { ...profile.authEnv }`
  (`libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts:341-344`).
  Its base is `createIsolatedSnapshot()`
  (`workspace-provider-profile-resolver.ts:186-192`), which pre-sets every
  `ALL_TIER_ENV_KEYS` entry to present-`undefined`.

### B.3 Writers of the real `process.env` (the inheritance source)

Every "implicit inherit" and "`process.env` spread" row in Table A reads these:

| `file:line` | Keys written |
| --- | --- |
| `auth-providers/src/lib/auth/strategies/api-key.strategy.ts:431-433` | sets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`; **deletes** `ANTHROPIC_API_KEY` |
| `api-key.strategy.ts:607-608`, `:652-653` | sets `ANTHROPIC_BASE_URL` and `process.env[authEnvVar]` (the provider's own key name, dynamic) |
| `auth/strategies/local-native.strategy.ts:143-144` | sets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (Ollama placeholder) |
| `local-native.strategy.ts:211-212` | sets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` = the real API key |
| `auth/strategies/local-proxy.strategy.ts:91-92` | sets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` |
| `auth/auth-manager.ts:407` | deletes the 3 `AUTH_ENV_VARS` |
| `provider-models.service.ts:858`, `:942`, `:946`, `:949`, `:1159`, `:1366`, `:1369`, `:1385` | sets/deletes the `ANTHROPIC_DEFAULT_*` tier family |
| `rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:423`, `:493` | sets/deletes `process.env[providerInfo.envVar]` when the user pastes or removes an API key in the UI |
| `cli-agent-runtime/.../cli-adapters/fix-path.ts:162`, `:173` | sets `PATH` (POSIX only) |
| `apps/ptah-electron/src/main.ts:80`, `activation/dev-settings.ts:9` | sets `PTAH_SETTINGS_DIR` (dev only) |

Scope discipline is documented at
`libs/shared/src/lib/types/rpc/rpc-providers.types.ts:38-52`: `setModelTier` /
`clearModelTier` guard their `this.authEnv[...] = …` / `process.env[...] = …`
writes with `if (scope === 'mainAgent')`, so a `lane`-scoped tier reaches config
only. The same comment flags the exception (`:50-52`): "`applyPersistedTiers`
has no scope parameter at all and writes globals unconditionally".

### B.4 Consumers, and where each falls back to `process.env`

**`effectiveAuthEnv`** is declared once, in the options builder —
`sdk-query-options-builder.ts:1396-1398`:

```ts
const named = namedInputLaunch(input);
const effectiveAuthEnv: AuthEnv = named
  ? certifiedNamedEnv(named.route, named.launch)
  : (authEnvOverride ?? this.authEnv);
```

That is the **precedence rule for an interactive session**: a named Claude
account route wins outright and is built from the certified launch; otherwise a
per-session `authEnvOverride` (from a `ProviderProfile`) wins; otherwise the
mutated global singleton. `effectiveAuthEnv` then drives the base-URL check
(`:1427`), model resolution (`:1403-1406`), availability validation (`:1428-1435`),
betas (`:2436-2437`), the system prompt (`:2485`) and the child env (`:2004-2032`).

The **one-shot** precedence is the parallel rule —
`sdk-query-runner.service.ts:710-714`:

```ts
const authEnv = input.auth?.env ?? this.authEnv;
const effectiveBaseUrl =
  input.auth?.baseUrl ??
  input.auth?.env.ANTHROPIC_BASE_URL ??
  authEnv.ANTHROPIC_BASE_URL;
```

Full consumer chain of the global singleton (`this.authEnv`):

| Consumer | `file:line` | Falls back to `process.env`? |
| --- | --- | --- |
| `SdkQueryOptionsBuilder` ctor | `sdk-query-options-builder.ts:1281` | **Yes** — the child env spreads `process.env` first (`:2014`) for every non-named run |
| `SdkQueryRunner` ctor | `sdk-query-runner.service.ts:311` | **Yes** — `:784` |
| `SessionLifecycleManager` ctor | `helpers/session-lifecycle-manager.ts:429`, forwarded `:494` | inherits the builder's behaviour |
| `SdkModelService` ctor | `sdk-model-service.ts:490` | **Yes** — `:1434` |
| `buildSafeEnv(authEnv)` | `build-safe-env.ts:46` | **No**, except one non-auth key: `firstByteTimeoutEnv({ ...process.env, ...authEnv })` (`:85`) re-reads the host env for `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` only |
| `buildTierEnvDefaults(authEnv)` | `sdk-model-service.ts:229-242` | **No** — reads only `authEnv`, and returns `{}` outright for direct Anthropic (`:230-232`) |
| `getActiveProviderId(authEnv)` | `sdk-query-options-builder.ts:240-250` | No (pure read) |
| `ProfileModelCache.get` | `helpers/profile-model-cache.ts:24` | No (cache key) |
| `secureMcpServersDelivery` | `mcp-servers-delivery.ts:155` | **Yes, and silently**: `const baseEnv = options.env ?? process.env;` then `:187 options.env = { ...baseEnv, ...moved }` — a path with no `options.env` acquires a full `process.env` copy here |

#### The precedence logic that performs the stripping

**`ProviderAuthResolver.buildLaneEnv`** —
`libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:516-522`:

```ts
buildLaneEnv(values: AuthEnv): AuthEnv {
  const base: Record<string, string | undefined> = { ...process.env };
  for (const key of CHAT_AUTH_KEYS) {
    base[key] = undefined;
  }
  return { ...base, ...values } as AuthEnv;
}
```

`CHAT_AUTH_KEYS` (`:68-73`) is the 3 credential keys **plus** the spread of
`ALL_TIER_ENV_KEYS` (declared `sdk-model-service.ts:174-179`), i.e. all 18
`AuthEnv` names. The reason the tier half is spread rather than hand-listed is
recorded at `:50-66`: a previous hand-list fell nine keys behind, which let the
chat provider's `_SUPPORTED_CAPABILITIES` allowlist silently gate the resolved
provider's features.

The mechanism is carried by **present keys whose value is `undefined`**, and the
contract doc (`:491-514`) is explicit about why:

> `base[key] = undefined` ASSIGNS rather than `delete`s, so each stripped key is
> still an own enumerable property of the returned object. That is load-bearing,
> not incidental. The consumer at `agent-sdk/.../sdk-query-runner.service.ts`
> builds the subprocess env as `{ ...process.env, ...buildTierEnvDefaults(authEnv),
> ...authEnv, ... }` — it re-spreads the FULL ambient `process.env` and this
> return value lands after it. A present-but-`undefined` key wins that last
> spread and blanks the ambient value. A key that has been `delete`d does not
> appear in the spread at all, so the chat provider's `process.env` value
> survives untouched and the strip silently becomes a no-op.

and names the operations that break it (`:504-514`): a JSON round-trip, an
`Object.entries(...).filter(([, v]) => v)`, a Zod `.parse()` with a
`Record<string, string>` shape, or a `structuredClone` through an IPC boundary.

**`clearLeakedProviderIdentity`** is the narrower, one-shot-only strip —
`sdk-query-runner.service.ts:160-171`, keys at `:140-144`:

```ts
const PROVIDER_IDENTITY_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
] as const;
```

with the rationale at `:146-158`: "`options.env` starts from `process.env`, and
the interactive chat session writes its own credentials there […] Without this, a
one-shot that overrides to an API-key provider still receives the chat session's
proxy token and can be routed to the wrong backend entirely." It emits **only
keys the ambient env actually carries**, to keep the key *set* byte-comparable
with the no-override path (`:156-158`). It covers 3 of the 18 keys; the 15 tier
keys are not in its list.

### B.5 Does the SDK child inherit `process.env`? — settled

Installed SDK: `@anthropic-ai/claude-agent-sdk` **0.3.329**
(`C:/projects/PtahCode/node_modules/@anthropic-ai/claude-agent-sdk/package.json`).
Two sites in the minified bundle decide this:

- `sdk.mjs:171` — `let Pt = M ? {...M} : {...process.env};` and then `env:Pt`
  passed into the launch. `M` is the caller's `options.env`.
- `sdk.mjs:164` — the destructuring default `env:c={...process.env}` followed by
  `env:c` in the object handed to `this.options.spawnClaudeCodeProcess`.

**Conclusion: when `options.env` is supplied, the SDK uses exactly a shallow copy
of it and does NOT merge `process.env`.** When `options.env` is omitted or
`undefined`, the SDK substitutes a full `process.env` copy. The SDK then adds its
own non-auth keys to that object (`CLAUDE_CODE_ENTRYPOINT`,
`CLAUDE_AGENT_SDK_VERSION`, `CLAUDE_CODE_SDK_READS_SESSION_STATE`, and
`CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING` when checkpointing is on).

This is what makes A2/A6/A7/A29 genuinely scoped: their filtered env is the
child's complete env, not a layer over the host's. It is also why a path that
forgets to set `options.env` at all inherits everything.

Present-`undefined` keys survive the SDK's `{...M}` spread and are dropped at the
last hop by `stripUndefinedEnv` (`off-thread-process-spawner.ts:252-259`, applied
`:964`) — so the blanking resolves correctly to "key absent from the child", and
no `process.env` spread happens after it.

---

## Section C — Inheritance risk per path

What a stale or foreign provider variable already sitting in `process.env` does
to each child.

| # | Risk if `process.env` already holds a foreign/stale provider var | Proof line |
| --- | --- | --- |
| A1 | **Inherits.** Any `ANTHROPIC_*` key that `effectiveAuthEnv` does not set reaches the chat child verbatim — including all 15 tier/metadata keys, where a stale `_SUPPORTED_CAPABILITIES` silently disables working features (`auth-env.types.ts:25-32`). | `sdk-query-options-builder.ts:2014` |
| A2, A7 | **Isolated.** The child env is the certified object only; an off-allowlist key makes the launch refuse rather than pass through. | `claude-certified-launch.ts:332-339`, `:437-442` |
| A3 | **Inherits, with a 3-key exception.** With an override present, the 3 identity keys are blanked; a stale tier key still reaches the child and can remap a tier for a provider that never declared it. With no override, nothing is stripped. | `sdk-query-runner.service.ts:784` vs `:786-788`, `:140-144` |
| A4 | **Inherits.** A stale `ANTHROPIC_BASE_URL` points the catalog probe at the wrong endpoint, and the wrong catalog is then cached. | `sdk-model-service.ts:1434`, header `:106` |
| A5 | **Isolated.** Certified env. | `sdk-model-service.ts:649` |
| A6, A8 | **Isolated.** No provider name is on the 32-key allowlist, so an ambient value cannot be copied; only the passed `authEnv` supplies auth. | `build-safe-env.ts:50-81` |
| A9 | n/a — builds no child env. | `ptah-cli-spawn-options.service.ts:294` |
| A10, A17, A18 | **Inherits everything.** `CLI_CLEAN_ENV` sets three colour keys and deletes nothing, so a host `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY` reaches the opencode and pi children. For these two CLIs the risk is behavioural as well as credential: both *read* provider keys as a sign-in signal (`opencode-cli.adapter.ts:121-131`, `:690`; `pi-cli.adapter.ts:122-131`, `:487`), so a stale ambient key can make the lane believe it is signed in to a provider the user did not choose. | `cli-adapter.utils.ts:328`, `:373-377` |
| A11, A12, A13, A14, A15, A16 | **Inherits everything.** The ACP base env is a full host spread and no profile declares `remove`, so every ACP agent child (agy, copilot, grok, kimi) sees the live chat provider's credentials. A13 additionally injects `GEMINI_API_KEY` *on top of* an inherited `ANTHROPIC_AUTH_TOKEN`. | `lane-acp-spawn.ts:21`, `acp-spawn-env.ts:28`, `:36-41`; the contract admits it at `provider-session-open-request.ts:44-48` |
| A19 | n/a for env (in-process SDK), but note the auth precedence reads the ambient env **first**: `process.env['CURSOR_API_KEY']` before the secret resolver, so a stale host key wins over stored credentials. | `cursor-cli.adapter.ts:253-268` |
| A20 | **Isolated.** The anchored allowlist regex admits 12 host names; no provider key can pass. | `codex-app-server-process.ts:267-271` |
| A21 | **Isolated twice over.** Ptah applies the MCP SDK allowlist (`stdio-server-host.ts:170`) and the SDK applies it again at spawn (`client/stdio.js:73-77`). Neither list contains a provider key. | `stdio-server-host.ts:167-171`; `node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js:15-48` |
| A22 | **Neutral.** A faithful pass-through: it cannot introduce a leak and cannot stop one. Whether the child is scoped is decided entirely by the three upstream `env:` builders (A1/A2, A3, A4). | `off-thread-process-spawner.ts:964`, `:1003`; worker `off-thread-process-spawner-source.ts:313` |
| A23 | **Inherits everything** (Electron `utilityProcess.fork` with no `env`). These workers are Ptah's own code (sqlite, tree-sitter, voice), so the exposure is internal rather than third-party — but a credential is nonetheless in each worker's address space. | `electron-utility-worker-process.ts:31` |
| A24, A26, A27 | **Inherits everything** (no `env` argument). A27 is the worst of the three in principle: an interactive provider **login** command runs with a different provider's credentials already in its env. | `review-command-runner.ts:130`; `claude-cli-path-resolver.ts:243`; `cli-platform-commands.ts:148` |
| A25, A40 | **Inherits**, but the children are `ps`/`ssh`-class utilities that do not read `ANTHROPIC_*`; and A40 forwards nothing to the remote host. Low consequence, same mechanism. | `provider-session-orphan-sweep.ts:323`; `ssh-host-trust.ts:639-641`; `ssh-tunnel-key.ts:266` |
| A28 | **Inherits everything.** The ambient spread hands every `ANTHROPIC_*` value to the Codex native binary — the *same binary* that A20 runs under a 12-name allowlist. Whether Codex reads any of them is **UNCONFIRMED**; the asymmetry is not. | `codex-account-usage.service.ts:659` vs `codex-app-server-process.ts:267-271` |
| A29 | **Isolated.** Both branches filter by `isCertifiedClaudeEnvKey`. | `claude-idle-usage-probe.service.ts:71-74`; `claude-certified-launch.ts:383-394` |
| A30, A31 | **Protected by the strongest strip available** — all 18 `AuthEnv` keys blanked by `buildLaneEnv`, then the 3 identity keys again by `clearLeakedProviderIdentity`. The residual risk is not inheritance but the fragility of the present-`undefined` carrier: any clone/filter/parse between `buildLaneEnv` and the final spread un-strips it with no error. | `provider-auth-resolver.ts:518-520`, warning `:504-514`; `lane.types.ts:86-102` |
| A32, A33, A34 | **Partially protected, with an ambient fallback.** The isolated snapshot blanks the tier keys (`workspace-provider-profile-resolver.ts:188-190`) and `clearLeakedProviderIdentity` blanks the 3 identity keys — but when no snapshot can be built the resolver returns no `auth` and the run is explicitly documented to "ride the process-wide auth", at which point A3's strip is skipped entirely and the background run executes on the chat provider's credentials. | `workspace-llm-resolver.ts:329-339`; `job-runner.ts:503`; `sdk-query-runner.service.ts:786` |
| A35 | **Inherits by design.** `authSource: 'fallback-active'` carries no `auth`, so there is nothing to strip against; the run is *intended* to use the active provider. Gated by `background-model-router.ts:106-107`. | `background-target-resolver.ts:216`; `sdk-query-runner.service.ts:786` |
| A36, A37, A38 | **No risk** — no child process and no env on these paths. | `spec-harvester.service.ts:290`; `session-title.service.ts:46`, `:56` |
| A39 | **Not a child risk — a source risk.** It writes the parent `process.env['PATH']` at boot, which is what makes "the parent env" a moving target for every later spawn. | `fix-path.ts:162`, `:173`; `bootstrap.ts:292` |

---

## Section D — Codex app-server allowlist

**Location.** The task brief expected the allowlist in
`cli-agent-runtime/.../cli-adapters/codex/`. It is **not there** — there is no env
construction in that directory at all. The allowlist lives in
**`libs/backend/codex-runtime/src/lib/codex-app-server-process.ts:255-274`**,
inside `initialize`, where the `ProcessSpawnRequest` is assembled
(`:249-275`).

**Exact contents** (`:255-274`):

```ts
env: {
  // Match the evidence harness's names; retain host home/temp paths because
  // execution profiles do not provide the harness's isolated scratch paths.
  ...Object.fromEntries(
    Object.entries(process.env)
      .map(
        ([key, value]) =>
          [
            process.platform === 'win32' ? key.toUpperCase() : key,
            value,
          ] as const,
      )
      .filter(([key]) =>
        /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|LANG|LC_ALL|HOME|USERPROFILE|TMP|TEMP|TMPDIR)$/.test(
          key,
        ),
      ),
  ),
  CODEX_HOME: this.profile.normalizedHome,
},
```

The complete child env is therefore **at most 13 entries**: the 12 allowlisted
host names (upper-cased first on win32, `:263`) plus `CODEX_HOME` (`:273`).

**Can `ANTHROPIC_*` pass through?** **No.** The regex at `:268` is fully anchored
(`^(...)$`) and name-exact — no prefix, no wildcard — and the `.filter`
(`:267-271`) drops every other `process.env` entry. `ANTHROPIC_API_KEY`,
`ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, every `ANTHROPIC_DEFAULT_*` tier
key, `OPENAI_API_KEY` and `CODEX_API_KEY` are all excluded. Note the filter
runs on the **upper-cased** key on win32, so a lower/mixed-case host variant
cannot sneak past by casing either.

Two caveats, both bounded:

1. **`wrapSpawnRequest` can widen it.** `:276` applies
   `this.wrapSpawnRequest?.(spawnRequest) ?? spawnRequest`; the hook is declared
   at `:208-210`. For **lanes** this is inert: lane contexts construct the
   process without a wrapper (`libs/backend/codex-runtime/src/lib/codex-context.ts:229-294`
   passes spawner, executable, profile, handlers and logger only), so the
   allowlist is final. **[delegated]**
2. **Auth does not travel in env at all.** The Codex API key is delivered over
   JSON-RPC `account/login/start`, documented as never touching the spawn env
   allowlist —
   `libs/backend/auth-providers/src/lib/providers/codex/codex-provider.types.ts:37-41`.
   Host `OPENAI_API_KEY`/`CODEX_API_KEY` are read host-side only for redaction
   (`cli-adapters/codex/codex-app-server-lane-rejection.ts:67`). **[delegated]**

**The contrast worth recording:** `codex-account-usage.service.ts:659` spawns the
*same Codex binary* with `{ ...process.env, CODEX_HOME }` — the full host env.
Two call sites, one vendor binary, opposite env policies.

---

## Section E — Observations

All claims carry a `file:line`. Anything I could not verify is marked.

### E.1 There are five different env-scoping mechanisms, and they do not agree

| Mechanism | Keys it neutralises | `file:line` | Used by |
| --- | --- | --- | --- |
| Certified allowlist (46 names) | everything else, by construction | `claude-certified-launch.ts:14-62` | A2, A5, A7, A29 |
| `buildSafeEnv` allowlist (32 names) | everything else, by omission | `build-safe-env.ts:50-81` | A6, A8 |
| Codex allowlist (12 names) | everything else, by filter | `codex-app-server-process.ts:267-271` | A20 |
| MCP SDK allowlist (12 win32 / 6 posix) | everything else | `stdio-server-host.ts:170`; MCP SDK `client/stdio.js:15-30` | A21 |
| `buildLaneEnv` present-`undefined` blanking (18 keys) | the 18 `AuthEnv` names only | `provider-auth-resolver.ts:518-520` | A30, A31 |
| `clearLeakedProviderIdentity` (3 keys) | the 3 identity keys only | `sdk-query-runner.service.ts:160-171` | A3 and everything funnelling through it |
| `CLI_CLEAN_ENV` | **nothing** (sets 3 colour keys) | `cli-adapter.utils.ts:373-377` | A10, A11 and all ACP lanes |

Four allowlists with four different contents, two blanket-spread-plus-strip
designs with different key coverage, and one "clean env" that cleans no
credential. The four allowlists overlap heavily but not exactly: `PATHEXT`,
`SYSTEMDRIVE` and `TZ` are in `CLAUDE_CERTIFIED_ENV_KEYS` (`claude-certified-launch.ts:16`,
`:18`, `:50`) and absent from `buildSafeEnv`; `NODE_OPTIONS`, `NODE_PATH` and the
`npm_config_*` pair are in `buildSafeEnv` (`build-safe-env.ts:70-74`) and absent
from the certified list.

### E.2 The name `CLI_CLEAN_ENV` does not describe what it does

`cli-adapter.utils.ts:373-377` sets `FORCE_COLOR:'0'`, `NO_COLOR:'1'`,
`NODE_NO_READLINE:'1'` and deletes nothing. It is applied immediately after a
full `{ ...process.env }` spread in both shared lane helpers
(`cli-adapter.utils.ts:328`, `lane-acp-spawn.ts:21`), where a reader scanning for
a sanitiser will find it and stop. Its own doc comment (`:369-372`) is honest
about the ANSI-only purpose; the identifier is not.

### E.3 The ACP `remove` mechanism exists and no profile uses it

`AcpSpawnEnv.remove` is declared (`acp-spawn-env.ts:13-14`) and implemented
(`:36-41`) specifically to drop names after the merge. A repo-wide sweep found
**no profile or lane setting `remove`, and none setting `mode: 'replace'`**
(only unrelated hits in `worktree-hook-handler.ts:345`,
`agent-pack-download.service.ts:106`, `command-rail.testing.ts:91`). Every ACP
agent therefore runs on the full host env by default, and the contract doc states
the consequence rather than preventing it
(`provider-session-open-request.ts:44-48`: "host variables (secrets included)
reach the agent as they reach a lane"). **[delegated for the sweep]**

### E.4 The same vendor binary gets two opposite env policies

`codex-app-server-process.ts:255-274` (12-name allowlist) and
`codex-account-usage.service.ts:659` (`{ ...process.env, CODEX_HOME }`) both spawn
Codex. The second is a background usage probe reached from
`apps/ptah-electron/src/activation/bootstrap.ts:599` and
`apps/ptah-electron/src/di/codex-runtime-composition.ts:288`, `:422`, i.e. it runs
without a user asking. **[delegated for the entry points]**

### E.5 `buildTierEnvDefaults` is spread in four separate env builders

`sdk-model-service.ts:229-242` is called at `build-safe-env.ts:82`,
`sdk-query-options-builder.ts:2015`, `sdk-query-runner.service.ts:785` and
`sdk-model-service.ts` itself. It reads only `authEnv` and returns `{}` for
direct Anthropic (`:230-232`), so it adds no leak — but four call sites
reconstructing "the tier half of the env" independently is the duplication that
`provider-auth-resolver.ts:50-66` records as having already caused one nine-key
drift.

### E.6 One-shot identity stripping covers 3 of 18 keys

`PROVIDER_IDENTITY_ENV_KEYS` (`sdk-query-runner.service.ts:140-144`) is the 3
credential keys. `CHAT_AUTH_KEYS` (`provider-auth-resolver.ts:68-73`) is all 18.
A one-shot that arrives with an `OneShotAuthOverride` built *outside*
`buildLaneEnv` — which is the case for cron (A32), commit messages (A33) and
setup/analysis (A34), all of which use `WorkspaceLlmResolver` instead — gets the
isolated snapshot's tier blanking plus the 3-key clear, but not `buildLaneEnv`'s
full 18. Two different answers to "which keys constitute the chat provider's
identity" coexist in the same call path.

### E.7 The strip is carried by a representation that routine operations destroy

`provider-auth-resolver.ts:491-514` documents this at length and names the four
operations that silently un-strip it. The codebase contains at least one such
operation on an env object in the same chain: `stripUndefinedEnv`
(`off-thread-process-spawner.ts:252-259`). It is **safe where it sits** — it runs
at `:964`/`:1003`, after the last `process.env` spread, so dropping the keys
yields the intended "absent from the child". But it is exactly the shape the
warning describes, sitting in the same path, distinguished from a bug only by
ordering. Its own comment (`:245-251`) justifies it on key-set-parity grounds and
does not mention the strip contract.

### E.8 `secureMcpServersDelivery` falls back to `process.env` and can rewrite a built env

`mcp-servers-delivery.ts:155` — `const baseEnv = options.env ?? process.env;` —
then `:187` assigns `options.env = { ...baseEnv, ...moved }`. A caller that
reached this function without setting `options.env` acquires a full host-env copy
as a side effect of MCP header handling. It is called on every SDK launch
(`sdk-query-runner.service.ts:366` via `:576`, `:591`, `:818`;
`claude-sdk-lane-options.ts:300`). The named path is protected —
`envLocked: true` (`sdk-query-runner.service.ts:591`) makes it **throw**
(`mcp-servers-delivery.ts:151-153`) rather than widen the certified env — and the
lane path sets `envLocked: certified !== undefined`
(`claude-sdk-lane-options.ts:304`). The **interactive** (`:576`) and
**one-shot** (`:818`) paths pass `envLocked: false`.

### E.9 Two carriers hold the same secret, and only one is the documented one

`auth-env.types.ts:2-5` states the design: "Instead of mutating process.env, auth
configuration produces this object." In practice the strategies write both — the
`AuthEnv` singleton (`auth-manager.ts:310`) *and* real `process.env`
(`api-key.strategy.ts:431-433`, `:607-608`, `:652-653`;
`local-native.strategy.ts:143-144`, `:211-212`; `local-proxy.strategy.ts:91-92`;
`llm-rpc-app.handlers.ts:423`). Every "no strip" row in Table A is a consequence
of the second write, not the first: if `process.env` held no provider credential,
a full spread would be harmless. `sdk-query-runner.service.ts:150-154` names this
directly as the reason `clearLeakedProviderIdentity` has to exist.

### E.10 Ambient env is read *before* stored credentials in at least one adapter

`cursor-cli.adapter.ts:253-268` resolves `process.env['CURSOR_API_KEY']` first and
only then the injected secret resolver. Every other traced adapter reads the
resolver or a config dir. **[delegated]**

### E.11 Non-shipped tooling repeats the full-spread pattern

Out of scope for the audit but worth recording as prior art that a reader may
copy: `scripts/agent-usage/probe-plan-usage.ts:164`
(`{ ...process.env, CODEX_HOME: home }`), `scripts/drain-observation-queue.ts:445`,
`scripts/nav-benchmark/nav-benchmark.ts:236`,
`libs/backend/rpc-handlers/src/lib/utils/skills-sh-cli.ts:111`,
`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/run-check.tool.ts:507`,
`libs/backend/workspace-intelligence/src/project-analysis/toolchain-probe.ts:119`,
`libs/backend/vscode-core/src/utils/exec-git.ts:840`,
`libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts:632`.
These spawn git/npm/nx-class tools, not model endpoints. **[delegated — found by
grep, bodies not read]**

### E.12 UNCONFIRMED items carried forward

- Whether `freezeAuth` (`background-target-resolver.ts:37`) preserves
  present-`undefined` keys. It is a spread, which does preserve them, so it
  should be safe — but no spec pins `freezeAuth` specifically, and this is
  precisely the operation class `provider-auth-resolver.ts:504-511` warns about.
  **UNCONFIRMED.**
- Whether `ptah_task_close_out` has any LLM step at all. Its `learning` step
  (`task-close-out.service.ts:198-239`) calls only `SpecHarvesterService.harvestTask`,
  which has no LLM or env surface. The handoff edge from harvest output to a lane
  enqueue was not found. **UNCONFIRMED.**
- Whether the Codex binary reads any `ANTHROPIC_*` value handed to it at
  `codex-account-usage.service.ts:659`. The spread is confirmed; the consequence
  is not. **UNCONFIRMED.**
- `IAuthSecretsService.getProviderKey`'s implementation. Only call sites were read
  (`antigravity-cli.adapter.ts:413`, `cursor-cli.adapter.ts:237`); that it is OS
  secret storage rather than a disk file is **UNCONFIRMED.**
- `ptah-cli/helpers/ptah-cli-credential-source.ts` — a grep for
  `getProviderKey|secret|keytar|SecretStorage` returned 0 matches, so where that
  file sources credentials is **UNCONFIRMED.**
- `PTAH_LANE_ENV_SPEC: 'host'` appears only in
  `provider-session/lane-acp-spawn.spec.ts:56` and is set by no source file read.
  Presumably a test fixture. **UNCONFIRMED.**
- Any env mutation in the SDK's `core-*.mjs` chunks beyond the two `sdk.mjs` sites
  in B.5. **UNCONFIRMED.**
