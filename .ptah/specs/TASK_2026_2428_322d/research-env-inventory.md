# Provider auth / routing environment-variable inventory — TASK_2026_2428_322d

Read-only inventory. No source file was edited, no build/test/verify command was
run. Every row below was verified by reading the cited `file:line` in this
worktree (`C:\projects\PtahCode\.claude-worktrees\refactor-provider-auth-env-scoping-44b61cc3d077`).
Paths are workspace-relative to that worktree root.

---

## Scope and method

### Patterns run (all via `ptah_grep`, ripgrep engine)

| # | Pattern | Glob | Result |
| - | ------- | ---- | ------ |
| 1 | `process\.env\[['"]([A-Z0-9_]*(?:ANTHROPIC\|OPENAI\|CODEX\|GEMINI\|GOOGLE\|CLAUDE\|XAI\|GROK\|MOONSHOT\|KIMI\|OPENROUTER\|ZAI\|Z_AI\|COPILOT\|CURSOR\|OLLAMA\|DEEPSEEK\|MISTRAL\|BEDROCK\|VERTEX)[A-Z0-9_]*)['"]\]` | workspace | 284 matches / 71 files (truncated) |
| 2 | same as #1 | `!**/*.spec.ts` | 36 matches / 25 files (complete) |
| 3 | `process\.env\.[A-Z0-9_]*(?:ANTHROPIC\|OPENAI\|CODEX\|GEMINI\|CLAUDE\|GOOGLE\|XAI\|GROK\|MOONSHOT\|KIMI\|OPENROUTER\|COPILOT\|CURSOR\|OLLAMA)[A-Z0-9_]*` (dot access) | workspace | 4 matches, all comments/docs + `scripts/codex-start-probe.ts:211` |
| 4 | `(process\.env\[[^\]]+\]\s*=\|process\.env\.[A-Za-z_]+\s*=\|delete process\.env)` — **all** env writes, not just provider ones | `!**/*.spec.ts` | 79 matches / 40 files (complete) |
| 5 | `['"](ANTHROPIC_API_KEY\|ANTHROPIC_AUTH_TOKEN\|ANTHROPIC_BASE_URL\|ANTHROPIC_CUSTOM_HEADERS\|ANTHROPIC_MODEL\|ANTHROPIC_SMALL_FAST_MODEL)['"]` | `!**/*.spec.ts` | 63 matches / 27 files (complete) |
| 6 | `['"](OPENAI_API_KEY\|OPENAI_BASE_URL\|OPENAI_API_BASE\|GEMINI_API_KEY\|GOOGLE_API_KEY\|GOOGLE_GENAI*\|XAI_API_KEY\|GROK_API_KEY\|GROK_HOME\|MOONSHOT_API_KEY\|KIMI_API_KEY\|KIMI_CODE_HOME\|OPENROUTER_API_KEY\|Z_AI_API_KEY\|ZAI_API_KEY\|GITHUB_TOKEN\|GH_TOKEN\|COPILOT*\|CURSOR_API_KEY\|OLLAMA*\|DEEPSEEK_API_KEY\|MISTRAL_API_KEY\|CODEX_API_KEY\|CODEX_HOME\|CLAUDE_CONFIG_DIR\|CLAUDE_CODE_USE_BEDROCK\|CLAUDE_CODE_USE_VERTEX\|AWS_*\|CLOUD_ML_*)['"]` | `!**/*.spec.ts` | 53 matches / 34 files (complete) |
| 7 | `(ANTHROPIC\|OPENAI\|CODEX\|GEMINI\|GOOGLE\|XAI\|GROK\|MOONSHOT\|KIMI\|OPENROUTER\|ZAI\|COPILOT\|CURSOR\|OLLAMA\|DEEPSEEK\|MISTRAL)_[A-Z_]*(KEY\|TOKEN\|URL\|MODEL\|HEADERS\|HOME\|BASE)` (string-literal / constant / object-literal construction) | `!**/*.spec.ts` | 682 matches / 160 files (truncated; high noise from `CODEX_RUNTIME_TOKENS` and `.ndjson` fixtures) |
| 8 | `(SENSITIVE\|REDACT\|sanitizeEnv\|scrubEnv\|stripProviderEnv\|PROVIDER_ENV\|AUTH_ENV_KEYS\|ALLOWED_ENV\|envAllowlist\|ENV_ALLOW\|sanitizeProviderEnv\|AUTH_ENV_VARS\|stripAuthEnv)` | `!**/*.spec.ts` | 135 matches / 35 files (complete) |
| 9 | `(effectiveAuthEnv\|accountingAuthEnv)` | `!**/*.spec.ts` | 59 matches / 9 files (complete) |
| 10 | `(apiKeyEnv\|authEnvVar\|secretEnvVar\|envKeys\|apiKeyEnvVar)` | `!**/*.spec.ts` | 68 matches / 25 files (complete) |
| 11 | `(effectiveAuthEnv\|accountingAuthEnv\|authEnv\??:\|AuthEnv\b)` | `libs/shared/**/*.ts` | 30 matches / 10 files (complete) |
| 12 | `CLAUDE_CERTIFIED_ENV_KEYS\|CLAUDE_SETTINGS_SAFE_ENV_KEYS`, `certifiedNamedEnv\|buildCertifiedClaudeEnv\|resolveClaudeConfigDir`, `SDK_AUTH_ENV`, `clearLeakedProviderIdentity`, `OAuthProxyStrategy` | workspace | all complete |
| 13 | `process\.env\[['"](ANTHROPIC_*\|CLAUDE_*\|CODEX_*\|OPENAI_*\|GEMINI_*\|GROK_*\|KIMI_*\|CURSOR_*\|OPENROUTER_*\|Z_AI_*)['"]\]` | `**/*.spec.ts` | 235 matches / 42 files (full file list obtained via a native `Grep` count pass) |

Follow-up reads were done with `ptah_inspect` / `ptah_read_symbol` on the
enclosing function of every production hit listed in Tables A–D.

### Gaps and honesty notes

- **GAP 1 — pattern #7 was truncated** (556 of 682 matches not shown). The
  truncation was dominated by `.ndjson` fixtures under
  `libs/backend/acp-runtime/src/lib/__fixtures__/` and by the identifier
  `CODEX_RUNTIME_TOKENS` (matches `CODEX_..._TOKEN`). The in-scope *variable
  names* were recovered by the narrower, non-truncated patterns #2, #4, #5, #6
  and #8, so I believe Tables A/B/D are complete for `process.env` access and
  for named-literal lists. A *purely computed* env key (e.g.
  `` process.env[`${vendor}_API_KEY`] ``) would still be missed; pattern #4
  found no such computed write outside `process.env[envVar]` /
  `process.env[authEnvVar]` / `process.env[providerInfo.envVar]`, which are all
  in Table A with their key sources named.
- **GAP 2 — no in-scope variables found for several families.** `AWS_*`,
  `CLOUD_ML_*`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`,
  `ANTHROPIC_CUSTOM_HEADERS`, `ANTHROPIC_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`,
  `COPILOT_*`, `GH_TOKEN`, `GITHUB_TOKEN`, `MOONSHOT_API_KEY`, `KIMI_API_KEY`,
  `OLLAMA_HOST`, `GOOGLE_API_KEY` are **not read or written anywhere in
  production code** in `libs/` or `apps/`. Bedrock/Vertex appear only indirectly
  as *refused* Claude-settings keys (`awsAuthRefresh`, `awsCredentialExport`,
  `gcpAuthRefresh`, `apiKeyHelper`, `forceLoginOrgUUID`) at
  `libs/backend/agent-sdk/src/lib/helpers/claude-certified-launch.ts:253-259`.
  `MOONSHOT_API_KEY` / `KIMI_API_KEY` appear only in a doc comment at
  `libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts:71-72`
  explaining why they are *excluded*.
- **GAP 3 — `tools/` and `scripts/` are outside the stated `libs/`+`apps/`
  scope.** Hits there are listed separately in Section F and are **not** in
  Tables A/B, which cover `libs/` and `apps/` only (plus one `libs/.../tools/`
  dev harness, flagged as such).
- **GAP 4 — not covered:** Angular renderer (`libs/frontend/**`) was searched
  and carries no `process.env` provider read/write (only a `authEnvVar:
  'ANTHROPIC_API_KEY' as const` test fixture at
  `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings.fixtures.ts:119`
  and marketplace MCP `envKeys` display code, which is MCP-server env, not
  provider auth).
- **GAP 5 — `ptah_grep` with a `path` scoped to a directory plus a `glob`
  returned 0 matches spuriously** (e.g. `path:
  libs/backend/auth-providers/src/lib/auth/strategies`, `glob: !**/*.spec.ts`).
  Where that happened I re-verified with a file-scoped grep or
  `ptah_ast_analyze`. Any claim that rests on a zero-hit scoped grep is marked
  `UNCONFIRMED` below.

---

## Table A — Global `process.env` WRITES (production code)

Only `libs/` and `apps/`. "Reverted?" means: is there a code path that removes
or restores the value this site wrote.

| file:line | variable(s) | enclosing function | what value | when it runs | reverted / cleaned up? | notes |
| --------- | ----------- | ------------------ | ---------- | ------------ | ---------------------- | ----- |
| `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts:431` | `ANTHROPIC_BASE_URL` | `ApiKeyStrategy.configureProxyProvider` | the started translation-proxy URL | on provider configure (auth method change / provider switch) | yes — `AuthManager.clearAllAuthEnvVars` on the next configure | also writes the same value to `authEnv` at :428 |
| `.../api-key.strategy.ts:432` | `ANTHROPIC_AUTH_TOKEN` | `ApiKeyStrategy.configureProxyProvider` | proxy token *placeholder* (not the real key) | on provider configure | yes — same | mirror of `authEnv.ANTHROPIC_AUTH_TOKEN` at :429 |
| `.../api-key.strategy.ts:433` | `ANTHROPIC_API_KEY` (**delete**) | `ApiKeyStrategy.configureProxyProvider` | deleted | on provider configure | n/a (it *is* the cleanup) | `authEnv.ANTHROPIC_API_KEY` is set to `''` at :430, **not** deleted — asymmetric |
| `.../api-key.strategy.ts:607` | `ANTHROPIC_BASE_URL` | `ApiKeyStrategy.configureProviderApiKey` (env-fallback branch) | registry/custom base URL for the provider | on provider configure | yes — `clearAllAuthEnvVars` | |
| `.../api-key.strategy.ts:608` | `process.env[authEnvVar]` → `ANTHROPIC_API_KEY` **or** `ANTHROPIC_AUTH_TOKEN` (`getProviderAuthEnvVar`) | `ApiKeyStrategy.configureProviderApiKey` (env-fallback branch) | the **real provider key** found in the env snapshot | on provider configure | yes — `clearAllAuthEnvVars` covers both names | key name is data-driven (`provider-registry.ts:737`) |
| `.../api-key.strategy.ts:652` | `ANTHROPIC_BASE_URL` | `ApiKeyStrategy.configureProviderApiKey` (SecretStorage branch) | registry/custom base URL | on provider configure | yes | |
| `.../api-key.strategy.ts:653` | `process.env[authEnvVar]` → `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | `ApiKeyStrategy.configureProviderApiKey` (SecretStorage branch) | the **real provider key from SecretStorage** | on provider configure | yes | this is the broadest secret leak into the global env |
| `libs/backend/auth-providers/src/lib/auth/strategies/local-native.strategy.ts:143` | `ANTHROPIC_BASE_URL` | `LocalNativeStrategy.configure` | local Ollama base URL | on provider configure | yes | |
| `.../local-native.strategy.ts:144` | `ANTHROPIC_AUTH_TOKEN` | `LocalNativeStrategy.configure` | `OLLAMA_AUTH_TOKEN_PLACEHOLDER` | on provider configure | yes | placeholder, not a secret |
| `.../local-native.strategy.ts:211` | `ANTHROPIC_BASE_URL` | `LocalNativeStrategy.configureCloudDirect` | `OLLAMA_CLOUD_DIRECT_BASE_URL` | on provider configure | yes | |
| `.../local-native.strategy.ts:212` | `ANTHROPIC_AUTH_TOKEN` | `LocalNativeStrategy.configureCloudDirect` | the **real ollama.com API key** | on provider configure | yes | real secret into global env |
| `libs/backend/auth-providers/src/lib/auth/strategies/local-proxy.strategy.ts:91` | `ANTHROPIC_BASE_URL` | `LocalProxyStrategy.configure` | LM Studio proxy URL | on provider configure | yes | |
| `.../local-proxy.strategy.ts:92` | `ANTHROPIC_AUTH_TOKEN` | `LocalProxyStrategy.configure` | `LOCAL_PROXY_TOKEN_PLACEHOLDER` | on provider configure | yes | placeholder |
| `libs/backend/auth-providers/src/lib/auth/auth-manager.ts:407` | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (**delete**, loop over `AUTH_ENV_VARS` at :65-69) | `AuthManager.clearAllAuthEnvVars` | deleted | start of every `doConfigureAuthentication` (:271) and on `clearAuthentication` | n/a (it is the cleanup) | deletes from **both** `this.authEnv` (:406) and `process.env` (:407). Does **not** cover tier vars — those go through `ProviderModelsService.clearAllTierEnvVars()` called separately at :272 |
| `libs/backend/auth-providers/src/lib/provider-models.service.ts:858` | `process.env[TIER_ENV_VAR_MAP[tier]]` → one of `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL` | `ProviderModelsService.setModelTier` | the chosen model id | on user tier change, **only** when `scope==='mainAgent'` and the provider is the active one (:854-855) | by `clearModelTier` / `clearAllTierEnvVars` | |
| `.../provider-models.service.ts:942` | same tier `_MODEL` var | `ProviderModelsService.clearModelTier` | the derived fallback tier | on user tier clear | yes | |
| `.../provider-models.service.ts:946` | same tier `_MODEL` var (**delete**) | `ProviderModelsService.clearModelTier` | deleted when no fallback | on user tier clear | n/a | |
| `.../provider-models.service.ts:949` | `ANTHROPIC_DEFAULT_<TIER>_MODEL_{NAME,DESCRIPTION,SUPPORTED_CAPABILITIES}` (**delete**, loop over `TIER_METADATA_ENV_VAR_MAP[tier]`) | `ProviderModelsService.clearModelTier` | deleted | on user tier clear | n/a | |
| `.../provider-models.service.ts:1159` | all three `ANTHROPIC_DEFAULT_*_MODEL` | `ProviderModelsService.applyPersistedTiers` | resolved effective tier ids | on provider activation (`switchActiveProvider`) | by `clearAllTierEnvVars` | |
| `.../provider-models.service.ts:1366` / `:1369` | `ANTHROPIC_DEFAULT_<TIER>_MODEL_NAME` / `_DESCRIPTION` / `_SUPPORTED_CAPABILITIES` (set at :1366, delete at :1369) | `ProviderModelsService.applyTierMetadata` → local `write()` | model label / description / capability allowlist | on every tier apply or set | yes | `_SUPPORTED_CAPABILITIES` is an SDK **allowlist** (`libs/shared/src/lib/types/auth-env.types.ts:26-33`) |
| `.../provider-models.service.ts:1385` | all 12 keys of `ALL_TIER_ENV_KEYS` (**delete**) | `ProviderModelsService.clearAllTierEnvVars` | deleted | on every auth configure (`auth-manager.ts:272`) and provider switch | n/a | mirrors the delete into `this.authEnv` at :1384 |
| `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:423` | `process.env[PROVIDER_INFO[provider].envVar]` → `ANTHROPIC_API_KEY` \| `OPENROUTER_API_KEY` \| `Z_AI_API_KEY` (map at :61-79) | `LlmRpcHandlers.registerSetApiKey` handler for `llm:setApiKey` | the **raw user-entered API key** | per RPC call (user saves a key in Settings) | only by `llm:removeApiKey` (:493); **not** by `clearAllAuthEnvVars` for `OPENROUTER_API_KEY` / `Z_AI_API_KEY` | see Section F-4: these two names are **not** in `AUTH_ENV_VARS`, so they are never cleaned by an auth reconfigure |
| `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:493` | same three names (**delete**) | `LlmRpcHandlers.registerRemoveApiKey` handler for `llm:removeApiKey` | deleted | per RPC call | n/a | |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/fix-path.ts:162`, `:173` | `PATH` | `fixPath` | merged PATH | startup / on demand | no | **not provider auth**, listed for completeness of global env mutation |
| `apps/ptah-electron/src/main.ts:80`, `apps/ptah-electron/src/activation/dev-settings.ts:9` | `PTAH_SETTINGS_DIR` | `main` / `prepareDevelopmentSettings` | dev settings dir | startup | no | **not provider auth** |
| `apps/ptah-electron-e2e/src/support/electron-launcher.ts:122` | `PTAH_E2E_DB_PATH` | `launchPtah` | db path | e2e startup | no | **not provider auth**, e2e harness |

**Out-of-`libs`/`apps` writes** (listed for completeness, not counted above):

| file:line | variable | enclosing function | notes |
| --------- | -------- | ------------------ | ----- |
| `tools/mcp-bench/src/memory-skills/host/recording-bootstrap.ts:224`, `:226` | `CODEX_HOME` | `bootstrapIsolatedCodexAuth` | writes the isolated Codex home to the injected `env` and, when that is not `process.env`, **also** to the real `process.env`. Never reverted. |
| `tools/review-eval/ubuntu-bwrap-launcher.ts:64` | `CODEX_HOME` | `makeUbuntuBwrapRequest` | `--setenv CODEX_HOME /tmp/codex` on the bwrap command line (not a `process.env` write) |

**Confirmed non-writers** (strategies that touch only the per-call carrier):
`libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts:496`
and `:520` — `ApiKeyStrategy.configureDirectApiKey` writes
`authEnv.ANTHROPIC_API_KEY` **only**, with an explicit comment (:491-495)
citing GitHub issue #1582 that a global write "would leak this key to every
child process the host spawns, including unrelated CLI lanes (agy, Grok)".
`oauth-proxy.strategy.ts` (whole file, 77 lines, verified with
`ptah_ast_analyze`) and `cli.strategy.ts` contain **no** `process.env` access at
all.

---

## Table B — Global `process.env` READS (production code)

"Per-call fallback available?" = does an `authEnv` / `effectiveAuthEnv` /
injected-env parameter exist at that site that could carry the value instead.

| file:line | variable | enclosing function | purpose | per-call carrier available at that site? | consumer category |
| --------- | -------- | ------------------ | ------- | ---------------------------------------- | ----------------- |
| `libs/backend/auth-providers/src/lib/auth/auth-manager.ts:266-268` | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` | `AuthManager.doConfigureAuthentication` | snapshot the ambient env **before** `clearAllAuthEnvVars` wipes it, so strategies can use it as an env fallback (`envSnapshot` passed down to `ApiKeyStrategy`) | no — this *is* the capture point; `this.authEnv` is injected but is wiped at :271 | auth resolution |
| `libs/backend/auth-providers/src/lib/auth/active-provider-resolver.ts:45` | `ANTHROPIC_API_KEY` | `createAuthCredentialProbe` → `hasAnthropicApiKey` | "is a direct Anthropic key available" probe, ORed with SecretStorage | no — probe takes only `authSecrets` + `ambientLogin` | auth resolution |
| `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:101` | `ANTHROPIC_API_KEY` | `resolveDirectApiKey` | direct-Anthropic key: stored credential, else env | no — signature takes only `authSecrets` | auth resolution |
| `libs/backend/rpc-handlers/src/lib/migrations/keyless-api-key-auth-migration.ts:33` | `ANTHROPIC_API_KEY` | `migrateKeylessApiKeyAuthMethod` | do **not** migrate `authMethod` away from `apiKey` when an ambient key exists | no — takes `workspace` + `secrets` | auth resolution (one-shot migration at startup) |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:402` | `ANTHROPIC_AUTH_TOKEN` (via `(options.env ?? process.env)`) | `SdkQueryRunner.launch` | refuse a launch whose token is the retired `CODEX_PROXY_TOKEN_PLACEHOLDER` | **yes** — `options.env` is preferred; `process.env` is the fallback | auth resolution / spawn guard |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:784` (inside `buildOneShotOptions`, :703-828) | **all** of `process.env` spread into the child `env` | `SdkQueryRunner.buildOneShotOptions` | base of the one-shot child env; `authEnv` is spread **over** it at :789, and `clearLeakedProviderIdentity(process.env, input.auth.env)` (:787, fn at :160-171) blanks `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_BASE_URL` the override does not itself set | yes — `authEnv` param | spawn env |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:787` | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` (`PROVIDER_IDENTITY_ENV_KEYS`, :140-144) | `clearLeakedProviderIdentity` | detect which ambient provider-identity keys exist so they can be blanked | yes (`override: AuthEnv`) — the ambient read is the point | spawn env / sanitizer |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:1452` | `CLAUDE_CONFIG_DIR` (via `resolveClaudeConfigDir([effectiveAuthEnv, process.env])`) | `SdkQueryOptionsBuilder.build` | the config dir the Claude child will read | **yes** — `effectiveAuthEnv` is checked first | auth resolution / spawn env |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:1754` | `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` | `SdkQueryOptionsBuilder.build` → `resolveSubagentPromptCacheTtl` | host env override of the subagent prompt-cache TTL setting | no (setting + env only) | model/feature selection |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2014` | **all** of `process.env` spread into the child `env` | `SdkQueryOptionsBuilder.build` (non-named branch) | base of the interactive child env; `effectiveAuthEnv` spread over it at :2016 | yes — `effectiveAuthEnv` | spawn env |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2022` | all of `process.env` (merged for `firstByteTimeoutEnv`) | `SdkQueryOptionsBuilder.build` | keep a user-set `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` | yes | spawn env |
| `libs/backend/agent-sdk/src/lib/helpers/build-safe-env.ts:50-81` | ~30 platform keys (`PATH`, `HOME`, `USERPROFILE`, `APPDATA`, `XDG_*`, `NODE_*`, …) — **no provider key** | `buildSafeEnv` | minimal child env; `authEnv` is spread over it at :83 | yes (`authEnv` param) | spawn env (allowlist, see Table D) |
| `libs/backend/agent-sdk/src/lib/helpers/build-safe-env.ts:33` | `PTAH_ENABLE_EXPERIMENTAL_BETAS` | `experimentalBetaEnv` | force experimental betas on for any base URL | no | spawn env / feature flag |
| `libs/backend/agent-sdk/src/lib/helpers/build-safe-env.ts:85`, `:107` | all of `process.env` (default arg) | `buildSafeEnv` / `firstByteTimeoutEnv` | first-byte timeout default source | yes | spawn env |
| `libs/backend/agent-sdk/src/lib/helpers/plan-limits/claude-idle-usage-probe.service.ts:71-73` | every `process.env` key passing `isCertifiedClaudeEnvKey` | `probeEnv` | build the usage-probe child env from the certified allowlist | partially — `configDir` param selects the named branch (:69) | usage probe / spawn env |
| `libs/backend/agent-sdk/src/lib/helpers/plan-limits/claude-idle-usage-probe.service.ts:75-76` | `CLAUDE_CONFIG_DIR` | `probeEnv` (ambient branch) | point the probe at the ambient login dir | no in the ambient branch | usage probe |
| `libs/backend/agent-sdk/src/lib/session-stats/usage-source-registry.ts:12` | `CLAUDE_CONFIG_DIR` | `ClaudeUsageSourceRegistry.listRoots` | the default transcript root `<dir>/projects` | no — class takes only `ClaudeUsageProfileRoots` | usage probe / telemetry |
| `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:746` | `CLAUDE_CONFIG_DIR` | `claudeProbeSourceKey` | cache-key component for an idle probe with no named route and no usage dir | no — takes `PlanOwnerTarget` | usage probe (cache key) |
| `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:648` | `GROK_HOME` | `cliStorePath('grok')` | the Grok CLI credential-store dir, for the owner key | no — module-level function, no env param | auth resolution / usage probe |
| `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:650` | `KIMI_CODE_HOME` | `cliStorePath('kimi')` | the Kimi CLI config dir, for the owner key | no | auth resolution / usage probe |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:20-23` | `CODEX_HOME`, `HOME`, `USERPROFILE` | `isCodexHomeExplicitlyEmpty` | detect an explicitly-blank Codex home | **yes** — `environment` param defaults to `process.env` | auth resolution |
| `libs/backend/auth-providers/src/lib/providers/codex/codex-home-resolver.ts:23,25` | `CODEX_HOME` | `CodexHomeResolver` ctor | resolve the Codex home path | **yes** — `environment` ctor arg defaults to `process.env` | auth resolution |
| `libs/backend/codex-runtime/src/lib/codex-home-path.ts:6,10` | `CODEX_HOME` | `resolveCodexHome` | resolve the Codex home path | **yes** — `environment` param defaults to `process.env` | auth resolution |
| `libs/backend/harness-sync/src/lib/targets/mcp/codex-home.ts:51` | `CODEX_HOME` | `codexHomeDir` | Codex home for MCP config sync | partially — `options.codexHome` / `options.homeDir` override, but no env injection | diagnostics / config sync |
| `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:26` | `CODEX_HOME` | `CodexSource` ctor default param | Codex session-ledger root | **yes** — the ctor arg can be injected | usage probe |
| `libs/backend/usage-analytics/src/lib/sources/grok.source.ts:17` | `GROK_HOME` | `GrokSource` ctor default param | Grok session root | **yes** — ctor arg | usage probe |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane-rejection.ts:67` | `CODEX_API_KEY`, `OPENAI_API_KEY` | `terminalModelAdvice` | collect secret **values** so the rejection text can be scrubbed of them | no — takes `text` + `CliCommandOptions` | diagnostics / redaction input |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cursor-cli.adapter.ts:254` | `CURSOR_API_KEY` | `CursorCliAdapter.resolveCursorApiKey` | Cursor key: **env wins** over the injected resolver's secret | no — resolver is injected but env takes precedence | auth resolution |
| `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:1873` | `CURSOR_API_KEY` | `AgentRpcHandlers.getCursorApiKeyStatus` | report `envSet` / `stored` / `configured` booleans to the UI | no | diagnostics |
| `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:712` | `CLAUDE_CONFIG_DIR` (via `resolveClaudeConfigDir([authEnv, process.env])`) | `AgentRpcHandlers.mainSessionClaudeConfigDir` | config dir for the settings card's synced-skills read | **yes** — resolved `SDK_AUTH_ENV` is checked first | diagnostics |
| `libs/backend/rpc-handlers/src/lib/chat/session/chat-subagent-context-injector.service.ts:430` | `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` | `ChatSubagentContextInjectorService.resolveEffectiveTtl` | TTL shown in resume guidance | no | diagnostics |
| `libs/backend/rpc-handlers/src/lib/handlers/subagent-rpc.handlers.ts:380` | `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` | `SubagentRpcHandlers.withCacheInfo` | TTL reported with subagent cache info | no | diagnostics |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts:690` | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY` (`OPENCODE_PROVIDER_ENV_KEYS`, :121-131) | `OpencodeCliAdapter.ensureTokensFresh` | "credentials present" signal when no `auth.json` is found — **presence only** | no | auth resolution |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts:487` | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `MISTRAL_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `OPENROUTER_API_KEY` (`PI_PROVIDER_ENV_KEYS`, :122-131) | `PiCliAdapter.ensureTokensFresh` | "credentials present" signal — presence only | no | auth resolution |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-write-dac-preflight.ts:106` | `PTAH_CODEX_SKIP_WRITE_DAC_PREFLIGHT` | `CodexLaneWriteDacPreflight.applies` | skip the preflight | no | feature flag (not provider auth) |
| `libs/backend/auth-providers/src/lib/accounts/claude-ambient-login-status.ts:24` | all of `process.env` (via `NODE_AMBIENT_STATUS_HOST.env()`) | `NODE_AMBIENT_STATUS_HOST` | host env for `ambientProbeEnv` filtering | **yes** — `ClaudeAmbientStatusHost` is injectable (:18-21) | auth resolution / spawn env |
| `libs/backend/auth-providers/src/lib/accounts/claude-route-certifier.ts:262`, `:402` | all of `process.env` (into `buildCertifiedClaudeEnv(process.env, …)`) | `ClaudeRouteCertifier.recheckFailure` / `.prepare` | build/verify the certified named-account env | no env param at these sites | auth resolution / spawn env |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts:412` *(indirect)* | — | `AntigravityCliAdapter.runAcp` | builds `apiKeyEnv` from a **stored** key, not from `process.env` | n/a | spawn env |
| `libs/backend/acp-runtime/src/lib/kimi-native-turn-usage.ts:85` | `KIMI_CODE_HOME` | `captureKimiWireCursor` | wire-log root | **yes** — `env` is a required parameter, `process.env` is never read | usage probe |
| `apps/ptah-electron/src/di/codex-lane-composition.ts:127,129,131` | `CODEX_HOME`, `HOME`, `USERPROFILE` | local `home()` in `…` lane composition | Codex home for the lane | **yes** — reads `input.env`, not `process.env` | auth resolution |
| `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:131-142` | `CODEX_HOME`, `HOME`, `USERPROFILE` | local `home()` | Codex home for the CLI-engine lane | **yes** — `input.env` | auth resolution |
| `libs/backend/codex-runtime/src/lib/codex-app-server-process.ts:273` | `CODEX_HOME` (written into the spawn request, not read from `process.env`) | `CodexAppServerProcess.initialize` | pin the child's Codex home to `this.profile.normalizedHome` | yes | spawn env |

**Out-of-`libs`/`apps` reads** (not counted above): `scripts/agent-usage/claude-transcript.reader.ts:92` (`CLAUDE_CONFIG_DIR`, `claudeProjectsDir`), `scripts/codex-start-probe.ts:211` (`process.env.CODEX_HOME`), `libs/backend/codex-runtime/tools/evidence-failure-notes.ts:141` and `libs/backend/codex-runtime/tools/evidence-harness.ts:216` (`CODEX_HOME`, dev evidence harness inside a lib's `tools/` folder).

---

## Table C — Non-global provider env carriers

| declaring file:line | carrier | shape | who populates | who consumes |
| ------------------- | ------- | ----- | ------------- | ------------ |
| `libs/shared/src/lib/types/auth-env.types.ts:6-37` | `AuthEnv` (18 optional string fields) | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_DEFAULT_{SONNET,OPUS,HAIKU}_MODEL`, each `…_MODEL_NAME`, `…_MODEL_DESCRIPTION`, `…_MODEL_SUPPORTED_CAPABILITIES` | the auth strategies (`api-key`/`local-native`/`local-proxy`), `ProviderModelsService`, `ProviderAuthResolver`, `PtahCliRegistry.buildAuthEnv`, `WorkspaceProviderProfileResolver` | `SdkQueryOptionsBuilder`, `SdkQueryRunner`, `SdkModelService`, `ModelResolver`, `buildSafeEnv`, `StreamTransformer`, `SessionLifecycleManager`, `SessionHistoryReaderService`, `SdkMessageTransformer`, `OutputStyleSessionActivationService`, `ConfigRpcHandlers`, `OutputStyleRpcHandlers`, `ProviderRpcHandlers` |
| `libs/backend/auth-providers-tokens/src/lib/tokens.ts:3` | DI token `SDK_AUTH_ENV = Symbol.for('SdkAuthEnv')` | one **process-wide mutable `AuthEnv` singleton** registered at `libs/backend/auth-providers/src/lib/di/register.ts:73` | mutated in place by `AuthManager` (`auth-manager.ts:102,406`), `ApiKeyStrategy` (:87), `ProviderModelsService` (:281) | injected into 13 production classes (see grep #12 list); read as `this.authEnv` |
| `libs/shared/src/lib/types/provider-profile.types.ts:10-17` | `ProviderProfileAuthEnv` | the 6 credential + `_MODEL` keys only — **no** `_NAME`/`_DESCRIPTION`/`_SUPPORTED_CAPABILITIES`, **no** `CLAUDE_CONFIG_DIR` (asserted at `libs/shared/src/lib/types/provider-account-binding.spec.ts:162-165`) | `WorkspaceProviderProfileResolver.buildSetupProfile` (:791-795), `.buildDirectThirdPartyProfile` (:1084-1088) | `SdkAgentAdapter.startChatSession` (:1192), `.resumeSession` (:1705) as `effectiveAuthEnv` |
| `libs/shared/src/lib/types/provider-profile.types.ts:20-32` | `ProviderProfile` | `{ accountBinding?, accountBindingId?, providerId, authEnv, model, baseUrl?, cliJsPath?, defaultMaxTokens?, reasoningEffort? }` | `WorkspaceProviderProfileResolver` | `SdkAgentAdapter`; schema at `libs/shared/src/lib/types/provider-profile.schemas.ts:19` |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:173-175` | `OneShotAuthOverride` | `{ readonly env: AuthEnv; readonly baseUrl?: string }` | `ProviderAuthResolver.resolveThirdPartyApiKey` (:303-308), `.resolveLocalNative` (:316-320), `.resolveProxyProvider` (:323+), `.resolveCli` (:287), `.buildDraftOverride` (:660-665) | `SdkQueryRunner.buildOneShotOptions` (`input.auth.env`, :787) |
| `libs/backend/agent-sdk/src/lib/helpers/session-registry.service.ts:185`; `session-lifecycle-manager.ts:394`; `stream-transformer.ts:218`; `live-session-stats-publisher.ts:83` | `accountingAuthEnv: Readonly<AuthEnv>` | frozen `AuthEnv` snapshot pinned to a session | `SessionRegistry.register` (:392, from `accounting.authEnv`) | `SessionQuotaProbeService.sessionRoute` (:255,:266), `SessionControl.applyAutoCompactConfig` (:948) / `.applySessionAutoCompactWindow` (:1056), `LiveSessionStatsPublisher.price` (:548) / `.mainContext` (:583), `SdkAgentAdapter.refreshInitialization` (:1009) |
| `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts:1593` | `effectiveAuthEnv: Readonly<AuthEnv>` (frozen) | per-query frozen snapshot | `SessionQueryExecutor.executeQuery` | `classifyUsageCostSource` (:1606), `resolveCapacityRoute` (:1609), `sdkFirstByteTimeoutMs` (:1743), passed on as `authEnvOverride` (:1857) |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:1396-1398` | local `effectiveAuthEnv: AuthEnv` | `certifiedNamedEnv(route, launch)` for a named run, else `authEnvOverride ?? this.authEnv` | `SdkQueryOptionsBuilder.build` | the whole `build()` body incl. the child `env` (:2016) and `buildBetas` (:2106) |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2485-2486` | local `effectiveAuthEnv` | `authEnvOverride ?? this.authEnv` | `SdkQueryOptionsBuilder.buildSystemPrompt` | `getActiveProviderId(effectiveAuthEnv)` |
| `libs/backend/agent-sdk/src/lib/helpers/claude-certified-launch.ts:276-292` | `ClaudeActualLaunch` / `ClaudeCertifiedLaunchContext.env` | `Readonly<Record<string, string|undefined>>`, **allowlist-only** plus both `CLAUDE_*CONFIG_DIR` keys, digest-pinned | `buildCertifiedClaudeEnv` (:374-398) | `certifiedNamedEnv` (:426-446) → SDK child `env`; `ClaudeRouteCertifier.checkLaunch` (:344) |
| `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts:97` | `AcpVendorProfile` / `AcpSessionOptions.apiKeyEnv?: Readonly<Record<string,string>>` | opaque key→value map merged into the ACP spawn env | `antigravityApiKeyEnv` (`antigravity-acp-profile.ts:292-297`, emits `{ GEMINI_API_KEY: <key> }`), `AntigravityCliAdapter.runAcp` (:412) | `antigravityAcpProfile.authMethod` (:312), `.buildSpawn` (:317), `openAcpProviderSession` (`acp-provider-session-runtime.ts:149`) |
| `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts:101` | `apiKeyEnv?: Readonly<Record<string,string>>` | same shape, on the provider-session open request | `apps/ptah-electron/src/di/provider-session-composition.ts:524`, `rpc-handlers/.../provider-session-open-request.ts:287` | `provider-session-open-request.ts:305` → ACP runtime |
| `libs/shared/src/lib/providers/provider-registry.ts:50,63` | `ProviderAuthEnvVar = 'ANTHROPIC_AUTH_TOKEN' \| 'ANTHROPIC_API_KEY'`; field `authEnvVar` on every provider entry | per-provider choice of which header the key becomes (`x-api-key` vs `Bearer`) | the entry files (`anthropic-api-lane-entry.ts:10`, `claude-cli-provider-entry.ts:29`, `codex-provider-entry.ts:46`, `local-provider-entry.ts:37,80,116`, `opencode-provider-entry.ts:70,94`, `provider-session-provider-entries.ts:22,39,63`, `requesty-provider-entry.ts:35`, `sakana-provider-entry.ts:50`, `provider-registry.ts:211,225`), plus custom entries (schema `:390`, default `:400`, `customEntryToAnthropicProvider:499`) | `getProviderAuthEnvVar` (:737) → `ApiKeyStrategy` (:573), `ProviderAuthResolver` (:302,:659), `WorkspaceProviderProfileResolver` (:790,:1079), `PtahCliRegistry.buildAuthEnv` (:1583), `custom-provider-probe.ts:244` (header choice) |
| `libs/backend/auth-providers/src/lib/auth/auth-strategy.types.ts` (via `AuthConfigureContext.authEnv`) | `authEnv: AuthEnv` on the strategy-configure context | the shared singleton, passed as a parameter | `AuthManager` | every `IAuthStrategy.configure` |
| `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts:1561-1588` | `PtahCliRegistry.buildAuthEnv` return value | a fresh `createEmptyAuthEnv()` per CLI sub-agent; **empty** for `provider.nativeAuth` (:1570-1572) | the registry | `buildSafeEnv(authEnv)` → Ptah CLI sub-agent spawn |
| `libs/backend/auth-providers/src/lib/accounts/claude-ambient-login-status.ts:18-21,41-45` | `ClaudeAmbientStatusHost.env()` + `ambientProbeEnv` | certified-allowlist-filtered record plus `CLAUDE_CONFIG_DIR` / `CLAUDE_SECURESTORAGE_CONFIG_DIR` (:14) | `NODE_AMBIENT_STATUS_HOST` (:23-26) or a spec fake | the ambient `claude auth status` child |
| `libs/backend/agent-sdk/src/lib/helpers/plan-limits/claude-idle-usage-probe.service.ts:68-78` | `probeEnv` return value | `Readonly<Record<string,string>>` | `buildCertifiedClaudeEnv` for a named dir, else certified-filtered `process.env` + `CLAUDE_CONFIG_DIR` | the `/usage` probe child |
| `libs/backend/skill-synthesis/src/lib/lanes/lane-resolver.service.ts:218-223` | `lane.auth.env` (an `OneShotAuthOverride.env`) | read-only; logs `ANTHROPIC_BASE_URL` + the three `_MODEL` tiers | `ProviderAuthResolver.resolve` | the skill-synthesis lane runner |

Supporting constants for the `AuthEnv` tier half:
`TIER_ENV_VAR_MAP` (`libs/backend/agent-sdk/src/lib/helpers/sdk-model-service.ts:132-136`),
`TIER_METADATA_ENV_VAR_MAP` (`:148-171`), `ALL_TIER_ENV_KEYS` (`:174-180`).
`NATIVE_CLAUDE_AUTH_ENV` (`:110-117`) is an `AuthEnv` whose 6 keys are
explicitly `undefined` precisely because the spawn env is
`{ ...process.env, ...authEnv }` and the proxy strategies write
`process.env.ANTHROPIC_BASE_URL` — an omitted key would let the global value
survive the spread.

---

## Table D — Env allowlists, sanitizers and redactors

| file:line | mechanism | keys / patterns it covers | in-scope keys it MISSES |
| --------- | --------- | ------------------------- | ----------------------- |
| `libs/backend/auth-providers/src/lib/auth/auth-manager.ts:65-69` (`AUTH_ENV_VARS`), used at `:405-408` (`clearAllAuthEnvVars`) and `:415-417` (`logEnvSummary`) | denylist-to-delete, on **both** `this.authEnv` and `process.env` | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` | `OPENROUTER_API_KEY`, `Z_AI_API_KEY` (written globally by `llm-rpc-app.handlers.ts:423`), `CURSOR_API_KEY`, `CODEX_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, `KIMI_CODE_HOME`, and all 12 tier keys (those are cleared separately via `clearAllTierEnvVars`, called at `:272`) |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-model-service.ts:174-180` (`ALL_TIER_ENV_KEYS`), used by `provider-models.service.ts:1382-1386` | denylist-to-delete on `authEnv` + `process.env` | the 3 `_MODEL` keys + 9 `_NAME`/`_DESCRIPTION`/`_SUPPORTED_CAPABILITIES` keys | nothing in its own remit (it is derived from the two maps, so a new tier/var is covered automatically) |
| `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:68-73` (`CHAT_AUTH_KEYS`) | keys cleared unconditionally then repopulated from the resolved provider, inside `buildLaneEnv` | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `...ALL_TIER_ENV_KEYS` (spread, not restated — the header at :50-66 records that hand-listing fell 9 keys behind) | `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_*`; non-Anthropic provider keys. This operates on the lane `AuthEnv`, never on `process.env` (file has **zero** `process.env` references — verified by file-scoped grep). |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:140-144` (`PROVIDER_IDENTITY_ENV_KEYS`) + `clearLeakedProviderIdentity` (:160-171) | blanks (`undefined`) ambient keys a one-shot override does not set, in the child env only | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` | the 12 tier keys (tier defaults are instead re-supplied via `buildTierEnvDefaults` at :785), `CLAUDE_CONFIG_DIR`, every non-Anthropic provider key — those are inherited from the `...process.env` spread at :784 |
| `libs/backend/agent-sdk/src/lib/helpers/claude-certified-launch.ts:14-62` (`CLAUDE_CERTIFIED_ENV_KEYS`, 47 names) + `isCertifiedClaudeEnvKey` (:295-297) + `buildCertifiedClaudeEnv` (:374-398) + `certifiedNamedEnv` (:426-446) + `certifiedEnvDigest` (:407-417) | strict **allowlist** for a named Claude child: `PATH`, `PATHEXT`, `SYSTEMROOT`, `SYSTEMDRIVE`, `WINDIR`, `COMSPEC`, `TEMP`, `TMP`, `TMPDIR`, `HOME`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH`, `APPDATA`, `LOCALAPPDATA`, `PROGRAMDATA`, `PROGRAMFILES`, `PROGRAMFILES(X86)`, `PROGRAMW6432`, `COMMONPROGRAMFILES`, `NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE`, `OS`, `USERNAME`, `USERDOMAIN`, `COMPUTERNAME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LANGUAGE`, `LC_ALL`, `LC_CTYPE`, `TERM`, `COLORTERM`, `TZ`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `XDG_RUNTIME_DIR`, `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`; plus `CONFIG_DIR_KEYS` (`CLAUDE_CONFIG_DIR`, `CLAUDE_SECURESTORAGE_CONFIG_DIR`, :247-250) forced to the route dir, and `CLAUDE_RUN_POLICY_KEYS` (`CLAUDE_CODE_DISABLE_WORKFLOWS`, `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`, :232-235) allowed only as `'1'` | by construction **no** `ANTHROPIC_*`, no provider key, no cloud selector. Nothing in scope is "missed" — this is the one carrier that is closed by default. Settings-side companion list `CLAUDE_SETTINGS_SAFE_ENV_KEYS` (:73-90, 16 names) and refused settings `AUTH_OVERRIDE_SETTINGS` (`apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `gcpAuthRefresh`, `forceLoginOrgUUID`, :253-259) |
| `libs/backend/auth-providers/src/lib/accounts/claude-ambient-login-status.ts:14,41-45` (`ambientProbeEnv`) | allowlist = `isCertifiedClaudeEnvKey` + `AMBIENT_DIRECTORY_KEYS` (`CLAUDE_CONFIG_DIR`, `CLAUDE_SECURESTORAGE_CONFIG_DIR`); values containing a line break are skipped | — | by design excludes `ANTHROPIC_*` and API keys ("an API key is not the Claude login", :38) |
| `libs/backend/agent-sdk/src/lib/helpers/build-safe-env.ts:46-87` (`buildSafeEnv`) | **allowlist** of ~30 platform keys, then `buildTierEnvDefaults(authEnv)`, `...authEnv`, `experimentalBetaEnv`, `firstByteTimeoutEnv` | platform only: `PATH`, `HOME`, `USERPROFILE`, `TMPDIR`, `TEMP`, `TMP`, `APPDATA`, `LOCALAPPDATA`, `SystemRoot`, `COMSPEC`, `HOMEDRIVE`, `HOMEPATH`, `windir`, `PROGRAMFILES`, `PROGRAMFILES(X86)`, `PROGRAMDATA`, `CommonProgramFiles`, `NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE`, `OS`, `NODE_OPTIONS`, `NODE_PATH`, `NODE_ENV`, `npm_config_prefix`, `npm_config_cache`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `LANG`, `LC_ALL`, `TERM`, `SHELL` | drops `CLAUDE_CONFIG_DIR` from the host env (documented as intentional at `ptah-cli-spawn-options.service.ts:287-290`), and drops `CODEX_HOME`, `GROK_HOME`, `KIMI_CODE_HOME`, `PATHEXT`, `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY`, `SSL_CERT_*`, `NODE_EXTRA_CA_CERTS` — note the certified list (above) **does** carry the proxy/cert keys, so the two allowlists disagree |
| `libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts:97-112` (`AGY_ENV_ALLOW`, `antigravityCliEnv`) | lowercase-compared **allowlist** for the agy usage child | 37 platform/proxy/cert names + `antigravity_home` | deliberately excludes `GEMINI_API_KEY`, `GOOGLE_API_KEY` and ADC vars (rationale at :90-95) |
| `libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts:77-92` (`KIMI_ENV_ALLOW`, `kimiCliEnv`) | lowercase-compared **allowlist** for the kimi usage child | same 37 names + `kimi_code_home` | deliberately excludes `KIMI_API_KEY`, `MOONSHOT_API_KEY` (rationale at :69-76) |
| `libs/backend/agent-sdk/src/lib/permission/permission-description.ts:145-170` (`sanitizeToolInput`) | **heuristic** key-name redactor on a tool input's `env` object | any key whose uppercase form contains `KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `API` | `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, `KIMI_CODE_HOME`, `OLLAMA_*` host values — not secrets, but they are routing identity and are shown in clear |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/sdk-error-summary.ts:25-46` (`redactSecrets`) | **value**-based: splits on caller-supplied secret values; plus `/auth/<id>` paths | whatever values the caller passes | nothing key-name based |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/lane-stderr-redaction.ts:22-87` (`redactLaneStderr`, `redactQuotedSecrets`) | regex: `Bearer …`, quoted `field: "secret"`, plus an exact MCP-token replace | — | no `ANTHROPIC_*`/`*_API_KEY` **name=value** form |
| `libs/backend/codex-runtime/src/lib/codex-stderr-tail.ts:8-21` (`redactCodexDiagnostics`) | regex: `Authorization:`, `Bearer`, `sk-…`, plus one `$1=[REDACTED]` name=value rule | — | a non-`sk-` key value assigned to e.g. `ANTHROPIC_AUTH_TOKEN=` depends on the `$1` capture group, which I did not read in full — `UNCONFIRMED` |
| `apps/ptah-electron/src/services/diagnostics/log-redaction.ts:7-34` | regex set: `*token`/`*secret`/`password`/`api[_-]?key` name=value, `Bearer`/`Basic`, `/auth/<43 chars>`, `sk-`/`pk-`/`rk-` prefixes | — | `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` values (routing identity, not matched); a bare `GEMINI_API_KEY` **name** without `=` |
| `apps/ptah-electron/src/replay/scenario-sanitizer.ts:4,424,1224-1253` | replay-recording sanitizer: `Bearer`/`Basic`, long base64, quoted values | — | not key-name driven for provider env |
| `libs/backend/memory-curator/src/lib/triggers/redact-secrets.ts:9-98` | 10 regex rules incl. `AKIA…`, `gh[pousr]_`, `xox…`, 32+ hex | — | provider env **names** are not part of the rule set |
| `libs/backend/review-core/src/lib/lanes/review-artifact.writer.ts:39-44`, `.../persistence/review-artifact.reader.ts:56-59`, `.../persistence/review-status-sync-read.ts:7-9`, `.../context/review-checks.service.ts:20-22` | four near-identical regex redactors (see Section F-6) | `gh[pousr]_`, `github_pat_`, `sk-…`, `Bearer`/`Basic`, `authorization\|x-api-key\|api[_-]?key\|access[_-]?token\|secret\|password` name=value, and (writer/reader only) `[A-Z][A-Z0-9_]*(TOKEN\|SECRET\|PASSWORD\|API_KEY)=…` | the `…API_KEY=` rule **misses `ANTHROPIC_AUTH_TOKEN`? no — `TOKEN` matches.** It misses `ANTHROPIC_BASE_URL=`, `CLAUDE_CONFIG_DIR=`, `CODEX_HOME=`, `GROK_HOME=`, `KIMI_CODE_HOME=`. `review-checks.service.ts` and `review-status-sync-read.ts` lack the `[A-Z_]*API_KEY=` rule the other two have. |
| `libs/backend/worker-runtime/src/lib/redact.ts:12-23` | `PAIRING_CODE`, `BARE_KEY`, `SECRET_FIELD`-keyed log fields | not read in full — `UNCONFIRMED` which names `SECRET_FIELD` covers | — |
| `libs/backend/agent-sdk/src/lib/helpers/redact-mcp-url.ts:18-148` | URL credential/query redaction | MCP URLs only | not provider env |
| `libs/backend/auth-providers/src/lib/quota/plan-credential.source.ts:38-65` (`PlanSecret`) | wrapper class whose `toJSON`/`toString`/inspect all return `[redacted]` | the wrapped value | — |
| `libs/backend/codex-runtime/tools/evidence-harness.ts:108-150` | dev evidence sanitizer (11 rules incl. emails, `gh*_`, `xox*-`, 48+ char tokens) | — | dev tool, outside `libs`/`apps` product path |
| `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-registry.utils.ts:117-122` (`sanitizeErrorMessage`) | 40+ char base64-ish runs → `[REDACTED]`, URLs → `[REDACTED_URL]` | — | shorter keys |
| `libs/backend/agent-generation/src/lib/services/output-validation.service.ts:24,408` (`SENSITIVE_PATTERNS`) | generated-output safety scan | not read in full — `UNCONFIRMED` | — |

---

## Section E — Spec files asserting on GLOBAL `process.env`

These are the tests that pin today's global-env behaviour; a scoping refactor
must change them. 42 spec files, 235 `process.env['<provider var>']`
occurrences. One line per assertion/mutation cluster.

**Assert on global state after production code ran (the behavioural pins):**

- `libs/backend/auth-providers/src/lib/auth/auth-manager.spec.ts:390-391` — `expect(process.env['ANTHROPIC_BASE_URL']).toBeUndefined()` and same for `ANTHROPIC_AUTH_TOKEN` after configure.
- `.../auth-manager.spec.ts:733-743` — seeds `ANTHROPIC_API_KEY`/`BASE_URL`/`AUTH_TOKEN` as "leftover"/"stale", then asserts `ANTHROPIC_API_KEY` is `undefined` (pins `clearAllAuthEnvVars`).
- `.../auth-manager.spec.ts:756-763`, `:868-873`, `:970-979` — seeds `ANTHROPIC_API_KEY`, asserts it is `undefined` afterwards.
- `.../auth-manager.spec.ts:1118-1125` — seeds `ANTHROPIC_BASE_URL='http://localhost:1234'`, asserts `undefined` afterwards.
- `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.spec.ts:442,466,480,535,655,965` — `expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined()` (pins the issue-#1582 `authEnv`-only direct-key behaviour).
- `.../api-key.strategy.spec.ts:709,812,887,1179` — `expect(process.env['ANTHROPIC_BASE_URL']).toBe(…)` / `.not.toBe(…)` (pins the global base-URL write).
- `.../api-key.strategy.spec.ts:811` — `expect(process.env['ANTHROPIC_AUTH_TOKEN']).toBe('env-zai-token')` (pins the global provider-token write).
- `.../api-key.strategy.spec.ts:1206` — `expect(process.env['ANTHROPIC_API_KEY']).toBe('gw-key')`.
- `libs/backend/auth-providers/src/lib/auth/strategies/local-native.strategy.spec.ts:221,283` — asserts the global `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL` writes.
- `libs/backend/auth-providers/src/lib/auth/strategies/local-proxy.strategy.spec.ts:150,212` — asserts global `ANTHROPIC_BASE_URL` is `'http://127.0.0.1:9501'`, then `undefined` after teardown.
- `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.spec.ts:442,494,550` — asserts `process.env['ANTHROPIC_API_KEY']` equals the key after `llm:setApiKey` and is `undefined` after `llm:removeApiKey`.
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts:1264,1279` — asserts `ANTHROPIC_API_KEY` is **unchanged** by the handler.
- `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-anthropic-api.spec.ts:66,86` — asserts the ambient `ANTHROPIC_API_KEY` is preserved.
- `libs/backend/skill-synthesis/src/lib/lanes/lane-runner.env-immutability.spec.ts:169,172` — asserts the global `ANTHROPIC_BASE_URL` and `ANTHROPIC_DEFAULT_HAIKU_MODEL` are **not** mutated by a lane.
- `libs/backend/agent-sdk/src/lib/helpers/claude-certified-launch.process-env.spec.ts:48` — asserts `process.env['CLAUDE_CONFIG_DIR']` still equals the foreign value (certified env must not mutate the host).
- `libs/backend/codex-runtime/src/lib/codex-app-server-process.spec.ts:944,1012` — asserts `process.env['CODEX_HOME']` is unchanged / equals `'/host/codex'`.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.stream.spec.ts:129` — `expect(selectedCodexUsageRoots()).toEqual([join(process.env['CODEX_HOME'],'sessions')])`.
- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/stdio-server-host.spec.ts:193,211` — seeds `ANTHROPIC_API_KEY='sk-ant-sentinel'` to prove it does not reach an MCP child.

**Mutate global env as setup/teardown only (save → set → restore):**

- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts:1182-1222,1338-1396` (`ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`), `sdk-model-service.spec.ts:520-556` (`ANTHROPIC_BASE_URL`), `sdk-query-options-builder.spec.ts:1238-1249,2640-2648,3241,3301-3307` (`CLAUDE_CODE_MAX_CONTEXT_TOKENS`, `CLAUDE_CODE_DISABLE_WORKFLOWS`, `CLAUDE_CONFIG_DIR`), `sdk-query-options-builder.capabilities.spec.ts:260-267` (`CLAUDE_CONFIG_DIR`), `claude-account-route-env.spec.ts:167`, `history/jsonl-reader.account-context.spec.ts:117-124`, `session-stats/usage-source-registry.spec.ts:6-16` (all `CLAUDE_CONFIG_DIR`).
- `libs/backend/auth-providers/src/lib/auth/active-provider-resolver.spec.ts:185-207`, `workspace-llm-resolver.spec.ts:423-567`, `workspace-provider-profile-resolver.spec.ts:740-746,1583-1649` (`ANTHROPIC_API_KEY`), `quota/provider-owner.resolver.spec.ts:399-426` (`GROK_HOME`).
- `libs/backend/cli-agent-runtime/.../cursor-cli.adapter.spec.ts` (16 occurrences, `CURSOR_API_KEY`), `codex/codex-app-server-lane.adapter.spec.ts:209-227,1889-1914` (`CODEX_HOME`, `OPENAI_API_KEY`), `antigravity-cli.adapter.acp.spec.ts:431-440` (`GEMINI_API_KEY`), `opencode-cli.adapter.spec.ts:424` (`ANTHROPIC_API_KEY`), `pi-cli.adapter.spec.ts:1143,1175` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`), `ptah-cli/helpers/ptah-cli-spawn-options.builtins.spec.ts:139-146,408-440` (`CLAUDE_CONFIG_DIR`).
- `libs/backend/harness-sync/.../codex-home.spec.ts:24-68`, `harness-reconciler.retire-local-edit.spec.ts:84-98`, `rival-targets.agent-model.spec.ts:78-94`, `workspace-target.overwrite-detach.spec.ts:71-87` (all `CODEX_HOME`).
- `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.set-config.spec.ts:979-1042` (`CURSOR_API_KEY`), `wizard-generation.preview-fidelity.spec.ts:617-632` (`CODEX_HOME`), `migrations/keyless-api-key-auth-migration.spec.ts:33-79` (`ANTHROPIC_API_KEY`).
- `libs/backend/codex-runtime/tools/evidence-harness.spec.ts:342-361`, `tools/mcp-bench/src/memory-skills/host/{memory-skills-host,recording-bootstrap}.spec.ts` (`CODEX_HOME`).
- E2E (not Jest): `apps/ptah-electron-e2e/src/specs/chat/{caller-attribution-evidence:101,live-follow-up-queue:249-250,provider-parity-live:167-168}.spec.ts` read `CODEX_HOME` / `CLAUDE_CONFIG_DIR` to build an isolated launch env.

---

## Section F — Observations

Every claim cites `file:line`. Items marked `UNCONFIRMED` were not verified by
reading the enclosing code.

### F-1. Three write clusters, one read-everywhere cluster

Global provider-env **writes** come from exactly three places:
(a) the three auth strategies that configure a *route*
(`api-key.strategy.ts:431-433,607-608,652-653`;
`local-native.strategy.ts:143-144,211-212`; `local-proxy.strategy.ts:91-92`),
(b) `ProviderModelsService` for the 12 tier keys
(`provider-models.service.ts:858,942,946,949,1159,1366,1369,1385`), and
(c) the `llm:setApiKey` / `llm:removeApiKey` RPC pair
(`llm-rpc-app.handlers.ts:423,493`). Everything else only reads. Each write site
already mirrors its value into a per-call `AuthEnv` on the adjacent line
(e.g. `api-key.strategy.ts:428-433` writes `authEnv` first, then `process.env`),
so the global half is strictly redundant *for the SDK query path* — the per-call
path is the one `SdkQueryOptionsBuilder` and `SdkQueryRunner` read
(`sdk-query-options-builder.ts:1396-1398`, `sdk-query-runner.service.ts:789`).

### F-2. One global write site has **no** `authEnv` mirror

`libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts:423` writes
the raw user key into `process.env[providerInfo.envVar]` and never touches
`AuthEnv`. For `provider === 'anthropic'` that means the global
`ANTHROPIC_API_KEY` is the *only* carrier this handler populates; the
`AuthEnv.ANTHROPIC_API_KEY` is filled later, on the next auth configure, by
`api-key.strategy.ts:520` reading the `envSnapshot` that
`auth-manager.ts:266` captured from `process.env`. So the global variable is
load-bearing state on this path, not a mirror.

### F-3. Direct Anthropic key is `authEnv`-only; third-party keys are global

`api-key.strategy.ts:491-496` and `:518-520` deliberately write **only**
`authEnv.ANTHROPIC_API_KEY` for the direct-Anthropic case, with a comment citing
GitHub issue #1582 ("a global `process.env` write here would leak this key to
every child process the host spawns, including unrelated CLI lanes (agy,
Grok)"). The *same file*, 100 lines later, writes the **third-party** provider's
real key globally at `:608` and `:653`. The stated hazard applies identically.
This is the single clearest inconsistency in the inventory.

### F-4. `AUTH_ENV_VARS` does not cover two keys the product writes globally

`auth-manager.ts:65-69` lists three names, and `clearAllAuthEnvVars` (`:404-409`)
is described at `:402` as the "single source of truth for cleanup".
`llm-rpc-app.handlers.ts:70,76` writes `OPENROUTER_API_KEY` and `Z_AI_API_KEY`
globally at `:423`. Neither is in `AUTH_ENV_VARS`, so an auth reconfigure or a
provider switch leaves them set for the rest of the process lifetime; only an
explicit `llm:removeApiKey` (`:493`) removes them. Latent bug: a user who sets
an OpenRouter key and then switches to a different provider still exports
`OPENROUTER_API_KEY` to every spawned child, including `opencode` and `pi`
lanes, whose `ensureTokensFresh` (`opencode-cli.adapter.ts:690`,
`pi-cli.adapter.ts:487`) treats its presence as "credentials are configured".

### F-5. Two base-URL precedence orders, and `''` vs `delete` asymmetry

- `api-key.strategy.ts:430` sets `authEnv.ANTHROPIC_API_KEY = ''` while `:433`
  **deletes** `process.env['ANTHROPIC_API_KEY']`. The empty string and the
  absent key behave differently under the spread
  `{ ...process.env, ...authEnv }` (`sdk-query-options-builder.ts:2014-2016`):
  `''` overrides an inherited value, absence does not.
  `sdk-model-service.ts:105-108` documents exactly this trap for
  `NATIVE_CLAUDE_AUTH_ENV`, and `workspace-provider-profile-resolver.ts:1080-1085`
  repeats the rule a third time in prose. Three independent explanations of the
  same hazard in three files is a sign the invariant has no single owner.
- `ApiKeyStrategy.configureProviderApiKey` env-fallback precedence is
  `envSnapshot[authEnvVar] ?? envSnapshot.ANTHROPIC_AUTH_TOKEN ??
  envSnapshot.ANTHROPIC_API_KEY` (`:595-597`), i.e. an ambient *Anthropic* key
  can be adopted as a *third-party* provider's credential — while `:577-591`
  refuses the opposite direction with an explicit security rationale.
  `UNCONFIRMED` whether any registry entry makes the `:597` branch reachable
  with `authEnvVar === 'ANTHROPIC_AUTH_TOKEN'`; the code path exists.

### F-6. Two incompatible platform allowlists for child processes

`CLAUDE_CERTIFIED_ENV_KEYS` (`claude-certified-launch.ts:14-62`, 47 names)
carries `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`,
`SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`, `PATHEXT`, `TZ`, `COLORTERM`.
`buildSafeEnv` (`build-safe-env.ts:50-81`, ~30 names) carries none of those, but
adds `NODE_OPTIONS`, `NODE_PATH`, `npm_config_prefix`, `npm_config_cache`,
`SystemRoot`/`windir` (lower-cased variants). The two agy/kimi usage allowlists
(`antigravity-cli-usage.source.ts:97-107`, `kimi-cli-usage.source.ts:77-87`) are
a third, near-identical pair that differ from each other only in the last entry
(`antigravity_home` vs `kimi_code_home`). Four allowlists, four different
platform baselines.

Similarly, four copies of the same redaction regex set exist at
`review-core/src/lib/lanes/review-artifact.writer.ts:39-44`,
`review-core/src/lib/persistence/review-artifact.reader.ts:56-59`,
`review-core/src/lib/persistence/review-status-sync-read.ts:7-9` and
`review-core/src/lib/context/review-checks.service.ts:20-22`; the last two lack
the `[A-Z][A-Z0-9_]*(TOKEN|SECRET|PASSWORD|API_KEY)=…` rule the first two have.

### F-7. Stale comments pointing at a strategy that no longer writes env

`sdk-query-runner.service.ts:151-153` states "`OAuthProxyStrategy` assigns
`process.env.ANTHROPIC_AUTH_TOKEN` when a proxy-backed provider is active", and
`sdk-query-runner.service.spec.ts:1178` repeats it. `oauth-proxy.strategy.ts` is
77 lines and contains **no** `process.env` reference at all (verified with
`ptah_ast_analyze`: members are `constructor`, `configure`, `teardown`,
`configureCodexOAuth`, all of which only return refusals —
`:35-48`, `:59-75`). The behaviour the comment names now lives in
`ApiKeyStrategy.configureProxyProvider` (`:431-433`). Reasoning about the
cleanup contract from these comments will be wrong.

### F-8. `CLAUDE_CONFIG_DIR` has three different resolution orders

- `sdk-query-options-builder.ts:1451-1453` — named run: certified launch env
  only; otherwise `[effectiveAuthEnv, process.env]`.
- `agent-rpc.handlers.ts:712` — `[authEnv, process.env]`.
- `ptah-cli-spawn-options.service.ts:291-295` — `[skillScope?.claudeConfigDir ?
  {…} : buildSafeEnv(authEnv)]`, i.e. **`process.env` is deliberately excluded**
  because `buildSafeEnv` drops the key (comment at `:287-290`).
- `usage-source-registry.ts:12`, `plan-usage.service.ts:746`,
  `claude-idle-usage-probe.service.ts:75` — `process.env` **only**, no
  `authEnv` consulted.

So the usage/quota probes can read a different Claude account directory than the
chat child that produced the transcripts, whenever `authEnv.CLAUDE_CONFIG_DIR`
differs from the host value. Note `ProviderProfileAuthEnv`
(`libs/shared/src/lib/types/provider-profile.types.ts:10-17`) has **no**
`CLAUDE_CONFIG_DIR` field at all — and
`libs/shared/src/lib/types/provider-account-binding.spec.ts:162-165` asserts
that absence as a type-level invariant. `AuthEnv` likewise has no such field
(`auth-env.types.ts:6-37`), so `resolveClaudeConfigDir([authEnv, …])` can only
ever fall through to `process.env`. **The `authEnv`-first branch at
`sdk-query-options-builder.ts:1452` and `agent-rpc.handlers.ts:712` is dead for
every typed `AuthEnv`** — it only does work because `resolveClaudeConfigDir`
takes `ReadonlyArray<object|undefined>` and reads the key with `Reflect.get`
(`synced-claude-skills.reader.ts:333-341`). Latent bug.

### F-9. `CURSOR_API_KEY` is the only provider key where the global env **wins**

`cursor-cli.adapter.ts:247,253-257` resolves the env var *before* the injected
secret resolver, and `agent-rpc.handlers.ts:1862-1876` mirrors that order into
the UI's `envSet`/`stored` report. Every other provider resolves SecretStorage
first (`api-key.strategy.ts:471`/`:575`, `provider-auth-resolver.ts:294`,
`workspace-provider-profile-resolver.ts:99-102`,
`cursor` excepted). A scoping refactor that moves `CURSOR_API_KEY` into a
per-call carrier changes user-visible precedence.

### F-10. Four independent `CODEX_HOME` resolvers with different fallbacks

| site | fallback chain | injectable env? |
| ---- | -------------- | --------------- |
| `codex-runtime/src/lib/codex-home-path.ts:5-12` (`resolveCodexHome`) | `CODEX_HOME`.trim() → `<homedir()>/.codex`, then `resolve()` | yes |
| `auth-providers/.../codex/codex-home-resolver.ts:18-26` | `override` → `CODEX_HOME` (**no trim**) → `<home()>/.codex` | yes |
| `harness-sync/src/lib/targets/mcp/codex-home.ts:44-54` | `options.codexHome` → `<options.homeDir>/.codex` → `CODEX_HOME` → `<homedir()>/.codex` | **no** |
| `usage-analytics/src/lib/sources/codex.source.ts:26` | `CODEX_HOME \|\| <os.homedir()>/.codex` (**no trim**) | via ctor arg |
| `apps/ptah-electron/src/di/codex-lane-composition.ts:126-135` and `cli-engine/src/lib/codex-lane-runtime-composition.ts:129-144` | `input.env['CODEX_HOME']` (throws on `''`) → `HOME \|\| USERPROFILE \|\| homedir()` + `/.codex`; the cli-engine copy additionally throws when `CODEX_HOME` is unset *and* `HOME===''` and no `USERPROFILE` | yes (`input.env`) |

`CODEX_HOME = '  '` (whitespace) therefore resolves to `~/.codex` under
`resolveCodexHome` but to the literal whitespace path under
`CodexHomeResolver` and `CodexSource`. `GROK_HOME`
(`provider-owner.resolver.ts:648`) and `KIMI_CODE_HOME` (`:650`) trim;
`usage-analytics/src/lib/sources/grok.source.ts:17` does not;
`acp-runtime/src/lib/kimi-native-turn-usage.ts:85` does not and additionally
resolves the home **relative to `cwd`** (`resolve(cwd, home, 'sessions')`),
which differs from every other reader. Latent bug.

### F-11. Heuristic key-name redaction will not cover routing identity

`permission-description.ts:158-163` redacts a tool-input env key when its name
contains `KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `API`. `ANTHROPIC_BASE_URL`,
`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME` and `KIMI_CODE_HOME` all pass
through in clear. These are not credentials but they are the routing and account
identity this task is scoping, and they reach permission prompts and logs.

### F-12. The one closed-by-default carrier is the named-Claude path

`CLAUDE_CERTIFIED_ENV_KEYS` + `buildCertifiedClaudeEnv` + `certifiedNamedEnv` +
`certifiedEnvDigest` (`claude-certified-launch.ts:14-62,374-446`) is the only
provider-env carrier in the workspace that is an allowlist with a digest and a
launch-time re-check (`claude-route-certifier.ts:262,344,402`), and the only one
whose header can truthfully say "every auth selector … is absent by
construction" (`:11-12`). Every other spawn path starts from
`...process.env` (`sdk-query-options-builder.ts:2014`,
`sdk-query-runner.service.ts:784`) or from a platform allowlist that still
spreads `...authEnv` over it (`build-safe-env.ts:82-86`).

### F-13. `ProviderAuthResolver` is already fully global-free

`libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts` (669 lines)
contains **zero** `process.env` references (verified by a file-scoped grep that
returned 0 while the same pattern returns 9 hits in the sibling
`api-key.strategy.ts`). It builds every lane `AuthEnv` from
`CHAT_AUTH_KEYS`-cleared + repopulated values (`:68-73`, `:303-308`, `:316-320`,
`:660-665`) and returns an `OneShotAuthOverride`. It is the existing precedent
for the shape a scoped refactor would generalise.
