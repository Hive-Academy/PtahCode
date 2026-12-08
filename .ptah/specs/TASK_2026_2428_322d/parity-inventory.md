# Parity inventory — provider auth env scoping (TASK_2026_2428_322d)

Issue #1715 — "Provider auth env leaks keys globally and to third-party providers".

This document is the contract that stops the redesign from silently dropping a capability. Rows
are derived from `research-env-inventory.md` Tables A–D, `research-spawn-paths.md` Table A and
`research-orchestrator-notes.md`, then **re-verified against source in this worktree** at commit
`2b876f45ca`. Where my reading disagrees with the research, the correction is called out in
`## Corrections to the research` and the row carries my number, not the research's.

**Decision vocabulary**

- `keep` — behaviour is bit-for-bit preserved; the capability's observable result does not change.
- `move` — the capability survives but its carrier, timing or scope changes; the change is stated.
- `remove-proposed` — the redesign proposes to drop it. **A reviewer may never approve these.**
  Each has an entry in `## User impact of every remove-proposed row`.
- `OWNED BY HOTFIX` — the sibling branch `fix/provider-key-env-fallback-leak` changes this line
  before our work lands. Our branches must not edit it as their own work. The user has already
  approved those changes for the hotfix.
- `UNCONFIRMED` — I could not verify it; carried forward rather than guessed.

---

## Corrections to the research (verified in source)

These matter because the plan's key set and cleanup design depend on them.

1. **`AuthEnv` has 15 keys, not 18.** `libs/shared/src/lib/types/auth-env.types.ts:6-37` declares
   3 credential/routing keys (`:7-9`), 3 tier `_MODEL` keys (`:10-12`), 3 `_NAME` (`:19-21`),
   3 `_DESCRIPTION` (`:22-24`) and 3 `_SUPPORTED_CAPABILITIES` (`:34-36`). The research says "18"
   throughout and separately says "the 15 tier/metadata keys"; both cannot be true. The real
   counts are **15 total = 3 credential + 12 tier**.
2. **`ALL_TIER_ENV_KEYS` is 12 keys and is already derived, not hand-maintained.**
   `sdk-model-service.ts:174-181` computes it from `TIER_ENV_VAR_MAP` (`:132-136`) and
   `TIER_METADATA_ENV_VAR_MAP` (`:148-171`). A fourth tier or a fourth per-tier var is picked up
   automatically. This is the existing precedent for the "derive, don't list" rule the plan adopts.
3. **`CHAT_AUTH_KEYS` already covers 100% of `AuthEnv`.** `provider-auth-resolver.ts:68-73` is
   `['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_BASE_URL', ...ALL_TIER_ENV_KEYS]`
   = 3 + 12 = 15 = every `AuthEnv` key.
4. **`research-orchestrator-notes.md` N-3's open question is now RESOLVED.** N-3 asks whether any
   `AuthEnv` key is currently absent from both cleanup lists. It is not:
   `AUTH_ENV_VARS` (3, `auth-manager.ts:65-69`) ∪ `ALL_TIER_ENV_KEYS` (12) = all 15 keys.
   **There is no current cleanup gap.** The structural defect — two unlinked lists whose union
   happens to be complete, with `auth-manager.ts:64` falsely calling its 3-key list the "single
   source of truth" — is real and is what the plan fixes. It is not a live leak.
5. **`llm:setApiKey`'s global write is NOT load-bearing state** (research F-2 / N-11 say it is).
   `llm-rpc-app.handlers.ts:426` awaits `persistToAuthSecrets` (`:457-470`), which writes
   `authSecrets.setCredential('apiKey', key)` for direct Anthropic and
   `authSecrets.setProviderKey(provider, key)` for third parties. Those are exactly the carriers
   `ApiKeyStrategy.configureDirectApiKey:471` and `configureProviderApiKey:575` read. The
   `process.env[providerInfo.envVar] = key` write at `:423` is therefore **redundant for provider
   auth on every one of its three providers**, and the only production readers of
   `OPENROUTER_API_KEY` / `Z_AI_API_KEY` are the opencode and pi sign-in detection lists
   (`opencode-cli.adapter.ts:124`, `pi-cli.adapter.ts:130` — verified: 4 matches in 3 files
   workspace-wide, non-spec).

   > **CORRECTED IN REVISION 2 (R-C / BD-3). The wording "behaviour-preserving" was wrong as an
   > unqualified claim.**
   >
   > ~~Deleting the write is behaviour-preserving for auth **and** fixes the false-sign-in
   > defect.~~ It is behaviour-preserving **only for the Ptah SDK strategies**, which read secret
   > storage (`api-key.strategy.ts:471`, `:575`). It is **not** behaviour-preserving for the
   > opencode and pi lanes.
   >
   > Re-verified in revision 2: `OPENROUTER_API_KEY` appears in exactly **three non-spec files** —
   > the two detection lists above and `llm-rpc-app.handlers.ts` as `PROVIDER_INFO.openrouter.envVar`
   > (`:70`; `z-ai` → `Z_AI_API_KEY` at `:76`), written at `:423`. Those children inherit the host
   > env, and **nothing else puts a Ptah-stored OpenRouter or Z.ai key into their environment.**
   > The global write is therefore what makes a key the user typed into Ptah's own UI work in those
   > lanes, and deleting it **alone** is a capability removal, not a no-op.
   >
   > **Resolution**: batch B7 is rewritten to delete the global write **and** have each adapter read
   > its own provider's stored key and pass it through `options.env` — so nothing is lost. The
   > "accept the loss" alternative is **O-6**, user-reserved. See the new rows in `## I.` below.
   >
   > What survives of this correction unchanged: the write is genuinely **redundant for provider
   > auth on all three of its providers**, and research F-2/N-11 are still wrong to call it
   > load-bearing *auth* state. The row below stays `move` — but it is `move` **because B7 moves the
   > delivery to `options.env`**, not because the deletion was free.

---

## Inventory

| capability | where today (file:line) | backing RPC / API / port | decision | new location | test that proves it |
| --- | --- | --- | --- | --- | --- |
| **A. Auth strategy configure paths** | | | | | |
| api-key direct Anthropic, key from SecretStorage | `auth-providers/.../strategies/api-key.strategy.ts:474-504`, write `:496` | `IAuthStrategy.configure` (`auth-strategy.types.ts:99`); key via `IAuthSecretsService.getCredential('apiKey')` `:471` | **keep** | `ResolvedAuthEnv` produced by the resolver; same values, no `process.env` | `api-key.strategy.spec.ts:442,466,480,535,655,965` (already assert the global stays undefined — these pass unchanged) |
| api-key direct Anthropic, key from ambient shell (`envSnapshot.ANTHROPIC_API_KEY`) | `api-key.strategy.ts:505-529`, write `:520`; source `auth-manager.ts:266` | same port; `AuthConfigureContext.envSnapshot` (`auth-strategy.types.ts:67-71`) | **move** — survives only if O-1 resolves to `honour` or `seed-once`; the carrier becomes an explicit `AmbientEnvSeed` input instead of a pre-clear snapshot of the global | resolver input, read once at startup | `api-key.strategy.spec.ts` env-fallback cases; **NEW TEST REQUIRED**: with O-1 = `ignore`, configure returns `configured:false` and no ambient value is adopted |
| api-key third-party **via translation proxy** (OpenRouter/Z.ai/Moonshot/custom) | `api-key.strategy.ts:346-458`; `authEnv` `:428-430`; **global writes `:431-433`** | same port; proxy via `ITranslationProxy`; real key to `providerModels.switchActiveProvider` `:438-440` | **move** — **OURS, not the hotfix.** This is issue #1715's primary site and the hotfix does not touch it. Drop `:431-433`; the proxy URL + placeholder live only in the resolved env | resolver `resolveProxyProvider` shape | `api-key.strategy.spec.ts:709,812,887,1179` assert the **global** base URL — **rewritten** to assert the resolved env; **NEW TEST REQUIRED**: after configure, `process.env['ANTHROPIC_BASE_URL']` and `['ANTHROPIC_AUTH_TOKEN']` are both `undefined` |
| api-key third-party, key from ambient shell (env-fallback branch) | `api-key.strategy.ts:593-631`; chain `:594-597`; `authEnv` `:605-606`; globals `:607-608` | same port | **remove-proposed (OWNED BY HOTFIX `fix/provider-key-env-fallback-leak`)** for the cross-provider chain `:596-597`; **move (OWNED BY HOTFIX)** for the globals `:607-608`. User has approved both for the hotfix | post-hotfix state is our baseline | `api-key.strategy.spec.ts:811` (`ANTHROPIC_AUTH_TOKEN` === `'env-zai-token'`) — the hotfix **deletes** this assertion; we must not re-add it |
| api-key third-party, key from SecretStorage | `api-key.strategy.ts:632-672`; `authEnv` `:650-651`; globals `:652-653`; key `:575` | same port; `IAuthSecretsService.getProviderKey` | **move (OWNED BY HOTFIX)** for `:652-653`. **What remains for us:** routing `configureProviderApiKey` through the immutable resolver so it returns a value instead of mutating a shared `authEnv` parameter | resolver `resolveThirdPartyApiKey` | `api-key.strategy.spec.ts:1206` (`ANTHROPIC_API_KEY` === `'gw-key'`) — hotfix rewrites; we assert the resolved-env equivalent |
| api-key guard: no ambient fallback when `authEnvVar === 'ANTHROPIC_API_KEY'` | `api-key.strategy.ts:577-591` | same port; `getProviderAuthEnvVar` (`provider-registry.ts:737`) | **keep** — the guard is correct and its rationale (`:578-582`) becomes the rule for all providers after the hotfix generalises it | resolver precedence rules | `api-key.strategy.spec.ts` existing refusal case |
| oauth-proxy strategy configure | `auth-providers/.../strategies/oauth-proxy.strategy.ts:35-48`, `:59-75` | `IAuthStrategy.configure` | **keep** — verified: the whole 77-line file contains **zero** `process.env` references; both methods return refusals only | unchanged | existing `oauth-proxy.strategy.spec.ts`; **NEW TEST REQUIRED** for the teardown gap (see risks) |
| local-native (Ollama daemon, Anthropic-native) | `local-native.strategy.ts:141-144` (`authEnv` `:141-142`, globals `:143-144`) | `IAuthStrategy.configure`; token is `OLLAMA_AUTH_TOKEN_PLACEHOLDER` | **move** — drop `:143-144`; **not named in #1715** and not in the hotfix | resolver `resolveLocalNative` | `local-native.strategy.spec.ts:221,283` assert the globals — **rewritten** to the resolved env |
| local-native **cloud-direct** (ollama.com, real API key) | `local-native.strategy.ts:205-212`; `authEnv` `:209-210`; **globals `:211-212`, `:212` is the real key** | `IAuthStrategy.configure`; key via `getProviderKey('ollama-cloud')` | **move — `OWNED BY HOTFIX (#1719)`.** Both lines are already deleted there (the `authEnv` writes stay); found independently by #1719's own code-logic review. **Not our batch.** Ours is only the later re-routing of `resolveLocalNative`'s cloud-direct branch through the resolver | resolver `resolveLocalNative` cloud-direct branch | `local-native.strategy.spec.ts` updated by #1719 (it pinned the `ANTHROPIC_BASE_URL` write); our later change re-points it at the resolved env |
| local-proxy (LM Studio via translation proxy) | `local-proxy.strategy.ts:89-92` (`authEnv` `:89-90`, globals `:91-92`) | `IAuthStrategy.configure`; `ITranslationProxy` | **move** — drop `:91-92` | resolver `resolveProxyProvider` | `local-proxy.strategy.spec.ts:150,212` assert the global base URL is set then `undefined` after teardown — **rewritten** |
| cli strategy (Claude CLI health check) | `auth-providers/.../strategies/cli.strategy.ts` | `IAuthStrategy.configure` | **keep** — verified: no `process.env` access at all; sets no env var (`auth-strategy.types.ts:82`) | unchanged | existing `cli.strategy.spec.ts` |
| **B. The ambient-shell channel** | | | | | |
| `envSnapshot` — the 3 global auth vars captured **before** the clean slate and handed to every strategy. **Changed by #1719**: the source is now `AuthManager.captureAmbientAuthEnv()` (`ambientAuthEnv`, `??=` on first use, returns a copy, also invoked from the top of `clearAllAuthEnvVars()`), not a re-read of `process.env` at each configure | `auth-manager.ts:265-269` (capture, now via `captureAmbientAuthEnv()`), `:311` (hand-off); type `auth-strategy.types.ts:67-71` | `AuthConfigureContext.envSnapshot` | **move**, downgraded from `remove-proposed` — #1719 already converted this from a repeatedly-read global into a capture-once seed, which is O-1 option (a). Ours is to relocate it off the retiring `AuthManager` into an immutable `AmbientEnvSeed` resolver input (**O-1c**) and decide whether to widen it from 3 keys to 15 (**O-1b**). The third-party-attribution question is **O-1a** and is the live user decision | an explicit, startup-captured `AmbientEnvSeed` injected into `ProviderEnvResolver`; **must not be dropped** — B14 dismantles the class that currently holds it | `auth-manager.spec.ts:733-743,756-763,868-873,970-979,1118-1125` seed globals and assert the wipe — **rewritten** (the wipe target changes from `process.env` to nothing, since nothing is written) |
| **C. Tier / model remapping** | | | | | |
| `setModelTier` for the active provider, mainAgent scope | `provider-models.service.ts:855` (guard), `:858` (global), plus the `authEnv` write | `provider:setModelTier` RPC → `ProviderModelsService` | **move** — the `authEnv`/global pair becomes one write into the session-scoped resolved env | resolver tier layer | `provider-models-cross-provider-contamination.spec.ts:1-31` (TASK_2026_265 regression) — **keep and extend** |
| `clearModelTier` (fallback, delete, metadata delete) | `provider-models.service.ts:942`, `:946`, `:949` | same RPC surface | **move** | same | existing `provider-models.service.spec.ts` tier cases |
| `applyPersistedTiers` on provider activation — **writes globals with no scope parameter** | `provider-models.service.ts:1159` | `switchActiveProvider` | **move** — the missing scope parameter (flagged at `rpc-providers.types.ts:50-52`) is fixed by the resolved env having no process-wide target to write to | same | **NEW TEST REQUIRED**: activating provider B while a session on A is live leaves A's session env unchanged |
| `applyTierMetadata` — `_NAME` / `_DESCRIPTION` / `_SUPPORTED_CAPABILITIES` | `provider-models.service.ts:1366` (set), `:1369` (delete) | same | **move** | same | existing tier-metadata specs; `_SUPPORTED_CAPABILITIES` allowlist semantics pinned at `auth-env.types.ts:25-33` |
| `clearAllTierEnvVars` — deletes all 12 `ALL_TIER_ENV_KEYS` from both carriers | `provider-models.service.ts:1382-1391`; called `auth-manager.ts:272`, `:350` | — | **remove-proposed** — with no process-wide carrier there is nothing to clear; the per-session env is replaced wholesale | obsolete | `auth-manager.spec.ts` clean-slate cases — **deleted**, replaced by "a new session's resolved env contains no key from the previous provider" |
| `buildTierEnvDefaults` — tier guarantee for subagent spawning | `sdk-model-service.ts:229-242`; spread at `build-safe-env.ts:82`, `sdk-query-options-builder.ts:2015`, `sdk-query-runner.service.ts:785` | — | **move** — folded into the single composition function; the four duplicate call sites collapse to one (research E.5) | composition function | existing `sdk-model-service.spec.ts` tier-default cases; **NEW TEST REQUIRED**: one composition site, asserted by a grep-style structural test or a single shared helper spec |
| **D. RPC surface** | | | | | |
| `llm:setApiKey` — store key, mirror to global env, persist to auth secrets | `llm-rpc-app.handlers.ts:403-428`; global `:423`; `persistToAuthSecrets` `:457-470` | `llm:setApiKey` RPC | **move** — delete `:423` only. See correction 5: the secret store already carries the key, so auth is unaffected, and the deletion **fixes** the opencode/pi false sign-in | secret storage only (already written) | `llm-rpc-app.handlers.spec.ts:442,494,550` assert the global — **rewritten** to assert the secret-storage write and that `process.env` is untouched |
| `llm:removeApiKey` — delete key from store and global env | `llm-rpc-app.handlers.ts:479-500`; global `:493` | `llm:removeApiKey` RPC | **move** — delete `:493`; it becomes a no-op once nothing writes the global | secret storage only | `llm-rpc-app.handlers.spec.ts:550` — **rewritten** |
| `auth:*` handlers must not mutate `ANTHROPIC_API_KEY` | `auth-rpc.handlers.spec.ts:1264,1279` (the pin) | `auth:saveSettings` et al. | **keep** | unchanged | `auth-rpc.handlers.spec.ts:1264,1279` — **keep as-is**; it is already the invariant we are generalising |
| **E. AuthManager / port surface** | | | | | |
| `getAuthEnv()` — hands the mutable singleton out by reference | `auth-manager.ts:131-134`; port `agent-sdk/src/lib/auth-env.port.ts:29` | `IAuthEnvProvider.getAuthEnv` | **move** — the port method returns an immutable `ResolvedAuthEnv` for a stated scope instead of a shared mutable object. **Port-shape change: 44 non-spec files reference `AuthEnv`** | port method replaced | **NEW TEST REQUIRED**: two resolutions for different providers return two independent frozen objects; mutating one does not affect the other |
| `configureAuthentication` — serialized, single-slot configure | `auth-manager.ts:152-214` (flight chain `:187-188`, `:204-214`), `doConfigureAuthentication` `:249-341` | `IAuthEnvProvider.configureAuthentication` (`auth-env.port.ts:30-33`) | **move** — `configuredAuth` (`:87`) stops being "the process's provider" and becomes a cache keyed by auth identity. Serialization may stay; the single slot may not | resolver + cache | `auth-manager.spec.ts:390-391` asserts globals are undefined after configure — **keep**, it becomes trivially true |
| `clearAuthentication()` | `auth-manager.ts:347-366` | `IAuthEnvProvider.clearAuthentication` (`auth-env.port.ts:34`) | **keep** (observable: strategy teardown + "no configured auth") — but its env-clearing half (`:349-350`) becomes a cache invalidation | same port method | `auth-manager.spec.ts` clear cases — **rewritten** for the cache |
| `clearAllAuthEnvVars()` — deletes 3 names from both carriers | `auth-manager.ts:404-409`; list `:65-69` | private | **remove-proposed** — nothing writes the globals, so nothing needs clearing. See `## User impact` for the one case that is not purely internal | obsolete; replaced by "a resolved env is built, never cleaned" | `auth-manager.spec.ts:733-743` etc. — **deleted** |
| `getConfiguredAuth()` — which provider the shared env holds, or `null` | `auth-manager.ts:243-245` | `AuthManager` public method | **move** — the question "which provider is the process on" becomes "which provider is *this scope* on". Callers that meant the former must name a scope | scope-keyed query | **NEW TEST REQUIRED**: `getConfiguredAuth` for scope A is unaffected by a configure for scope B |
| `usesProvider(providerId)` — gate for "re-init everything vs. mark stale" | `sdk-agent-adapter.ts:407-416`, used `:374` | internal to `SdkAgentAdapter`; reads `authManager.resolveActiveAuth()` `:410` | **keep** — behaviour preserved; it already reasons about *a* provider rather than the global env | unchanged | existing `sdk-agent-adapter` config-change specs |
| `logEnvSummary()` — boolean presence of the 3 auth keys, no secrets | `auth-manager.ts:414-419` | private | **move** — must report the resolved env for a named scope, and must cover all 15 keys rather than 3 | diagnostics | **NEW TEST REQUIRED**: the summary never contains a credential substring (redaction, plan §Redaction) |
| Readers that must keep working: `hasAnthropicApiKey` probe | `active-provider-resolver.ts:45` | `createAuthCredentialProbe` | **move** — reads the ambient seed (O-1) or secret storage, not the live global | resolver input | `active-provider-resolver.spec.ts:185-207` — **rewritten** to inject the seed |
| Readers that must keep working: `resolveDirectApiKey` | `workspace-provider-profile-resolver.ts:101` | — | **move** — same | same | `workspace-provider-profile-resolver.spec.ts:740-746,1583-1649` — **rewritten** |
| Readers that must keep working: keyless-auth-method migration | `keyless-api-key-auth-migration.ts:33` | startup migration | **move** — same; this one reads the user's shell deliberately and is squarely an O-1 case | same | `migrations/keyless-api-key-auth-migration.spec.ts:33-79` — **rewritten** |
| Launch guard: refuse a retired `CODEX_PROXY_TOKEN_PLACEHOLDER` | `sdk-query-runner.service.ts:402` (`(options.env ?? process.env)`) | — | **keep** — already prefers `options.env`; the `process.env` arm becomes dead and is deleted | unchanged | `sdk-query-runner.service.spec.ts` placeholder-refusal case |
| **F. Spawn-path env policy (one row per path; full table in the plan)** | | | | | |
| Interactive chat child, ambient route (A1) | `sdk-query-options-builder.ts:2013-2032`, base `:2014` | SDK `options.env` | **move** — `{...process.env, ...}` → `allowlist(base) + resolved` | composition function | `sdk-query-options-builder.spec.ts:1238-1249,2640-2648,3241,3301-3307` (setup/teardown mutators) — **rewritten** to inject a base env |
| Interactive chat child, certified named-Claude route (A2) | `claude-certified-launch.ts:14-62` (47 names), `:332-339`, `:426-446`; digest `:407-417` | SDK `options.env`, `envLocked: true` (`sdk-query-runner.service.ts:591`) | **keep** — this is the one closed-by-default carrier (research F-12) and the pattern we generalise. Not modified | unchanged | `claude-certified-launch.process-env.spec.ts:48` — **keep**, it already asserts the host env is not mutated |
| `buildSafeEnv` lanes — Claude CLI / Ptah-CLI (A6, A8) | `build-safe-env.ts:46-87`, allowlist `:50-81` | `IProcessSpawner` via `claude-sdk-lane-options.ts:37-45` | **keep** semantics (allowlist), **move** implementation — becomes a caller of the shared allowlist so it stops disagreeing with the certified list (research F-6) | shared allowlist module | `ptah-cli-registry-anthropic-api.spec.ts:66,86` — **keep**, it already asserts ambient preservation |
| ACP lanes — antigravity, copilot, grok, kimi (A11–A16) | `lane-acp-spawn.ts:20-22` — `{...process.env, ...CLI_CLEAN_ENV}` | `buildAcpSpawnEnv` (`acp-spawn-env.ts:20-43`) → `IProcessSpawner` | **move** — base becomes the shared allowlist; the host's provider credentials stop reaching agy/copilot/grok/kimi | `laneAcpBaseEnv` rewritten | `provider-session/lane-acp-spawn.spec.ts`; **NEW TEST REQUIRED**: with `ANTHROPIC_AUTH_TOKEN` set in the host env, `laneAcpBaseEnv()` does not contain it |
| `spawnCli` lanes — opencode, pi, generic, version probes (A10, A17, A18) | `cli-adapter.utils.ts:328` — `{...process.env, ...CLI_CLEAN_ENV, ...options.env}` | `IProcessSpawner` / `crossSpawn` `:351` | **move** — same | `spawnCli` rewritten | **NEW TEST REQUIRED**: `spawnCli` passes no `ANTHROPIC_*` / `OPENROUTER_API_KEY` / `GEMINI_API_KEY` it was not given in `options.env` |
| `CLI_CLEAN_ENV` — the 3-key colour overlay whose name implies sanitisation | `cli-adapter.utils.ts:373-377` | — | **move** — renamed to say what it does (`CLI_NO_COLOR_ENV`); the sanitising job moves to the allowlist. Research E.2 | renamed export | **NEW TEST REQUIRED** on the new name; the old name must not survive as an alias |
| `AcpSpawnEnv.remove` / `mode: 'replace'` — declared, implemented, used by **zero** profiles | `acp-spawn-env.ts:13-14` (declared), `:36-41` (`remove`), `:28` (`replace`) | `buildAcpSpawnEnv` | **keep** — verified present and correct. Research recommends "give it a policy or delete it". **Reason corrected (R-A)**, decision unchanged: revision 1 said "with an allowlist base `remove` is genuinely unnecessary", but under the strip base a lane child retains the user's non-provider env. The surviving reason is that `providerEnvStripSet()` removes every provider name from every lane base unconditionally and globally, so a per-profile `remove` list could only restate that guarantee more weakly. The plan keeps the implemented hook and adds no profile use. See `## User impact` — this is the one place I diverge from research §6.5 | unchanged | existing `acp-spawn-env.spec.ts` |
| Codex app-server lane (A20) | `codex-app-server-process.ts:255-274`, filter `:267-271` (12 anchored names + `CODEX_HOME`) | `ProcessSpawnRequest`; auth over JSON-RPC `account/login/start` (`codex-provider.types.ts:37-41`) | **keep** — genuinely tight; no `ANTHROPIC_*` can pass. Not modified | unchanged | `codex-app-server-process.spec.ts:944,1012` — **keep** |
| Codex **usage probe** — same binary, opposite policy (A28) | `codex-account-usage.service.ts:647-660`, env `:659` = `{...process.env, CODEX_HOME}` | `IProcessSpawner`; entry `bootstrap.ts:599`, `codex-runtime-composition.ts:288,:422` | **move** — adopt A20's allowlist. Runs as a background probe without the user asking | shared allowlist + `CODEX_HOME` | **NEW TEST REQUIRED**: the probe's env has at most the 12 allowlisted names plus `CODEX_HOME`, asserted against the same regex A20 uses |
| MCP stdio gateway child (A21) | `stdio-server-host.ts:167-171` — `{...getDefaultEnvironment(), ...entryEnv}` | MCP SDK transport | **keep** — isolated twice over; no provider var is ever present | unchanged | `stdio-server-host.spec.ts:193,211` (seeds `sk-ant-sentinel`) — **keep**, it is the model assertion for the whole refactor |
| One-shot SDK query — every background caller funnels here (A3) | `sdk-query-runner.service.ts:783-798`, base `:784`, strip `:786-788` | SDK `options.env`; `OneShotAuthOverride` (`:173-178`) | **move** — base becomes the allowlist; the conditional 3-key strip disappears because there is nothing to strip | composition function | `sdk-query-runner.service.spec.ts:1182-1222,1338-1396` — **rewritten** |
| `clearLeakedProviderIdentity` — the 3-key conditional blanker | `sdk-query-runner.service.ts:140-171` (keys `:140-144`, fn `:160-171`) | private | **remove-proposed** — superseded by the **strip base** (R-A), which is an unconditional superset of its three conditional keys and therefore strictly stronger. Its own rationale (`:150-154`) names the global write as the reason it exists; remove the cause, remove the workaround. Note its comment is **stale**: it credits `OAuthProxyStrategy`, which has no `process.env` reference (research F-7) | obsolete | `sdk-query-runner.service.spec.ts:1178` (repeats the stale claim) — **deleted** |
| `buildLaneEnv` — present-`undefined` blanking of all 15 keys (A30, A31) | `provider-auth-resolver.ts:516-522`, keys `:68-73`, contract doc `:491-514` | `ProviderAuthResolver.resolve` → `OneShotAuthOverride` | **move** — the *values* survive; the fragile present-`undefined` representation is replaced by a base that **`delete`s** keys and returns a positive `Record<string, string>` (the allowlist where one exists, `providerEnvStripSet()` on the ambient paths — R-A). Either way the four break-modes the doc at `:504-514` enumerates are removed, because none of them can resurrect a deleted key | resolver returns a complete env, not a diff | `provider-auth-resolver.spec.ts` `hasOwnProperty` assertions — **deleted** (the invariant they protect ceases to exist); `lane-runner.env-immutability.spec.ts:169,172` — **keep** |
| `WorkspaceLlmResolver` isolated-snapshot paths — cron, commit message, setup/analysis (A32–A34) | `workspace-llm-resolver.ts:341-344`; snapshot `workspace-provider-profile-resolver.ts:186-192` | `IWorkspaceLlmResolver`; `OneShotAuthOverride` | **move** — routed through the one resolver instead of a second, differently-scoped snapshot mechanism (research E.6) | one resolver | `workspace-llm-resolver.spec.ts:423-567` — **rewritten** |
| Ambient degradation: "the query rides the process-wide auth" when no snapshot can be built | `workspace-llm-resolver.ts:329-339`; consumer `job-runner.ts:503` | same | **keep** — **REFUSED BY THE USER at Gate 2 (D-015, removal #3).** Revision 2 proposed `remove-proposed` ("with no process-wide auth to ride, this branch must either resolve or refuse"); the user declined. Background work whose own provider cannot be resolved **continues to run on the chat session's provider, exactly as today**. B13 is **UNSCHEDULED** and precedence rule 6 keeps today's fallback behaviour | **unchanged** | **no new test**; the existing behaviour stays covered by its current specs. A test asserting refusal must **not** be added — it would encode a reverted decision |
| Generic background fallback target — ambient **by design** (A35) | `background-target-resolver.ts:216`; `authSource:'fallback-active'`; gate `background-model-router.ts:106-107` | `BackgroundModelRouter.run` | **move** — "the active provider" must name a scope and resolve explicitly; the capability (use the active provider) survives | explicit resolve of the active scope | existing `background-model-router.spec.ts` gating cases + **NEW TEST REQUIRED** |
| `secureMcpServersDelivery` acquires a full host-env copy when `options.env` is absent | `mcp-servers-delivery.ts:155`, `:187`; `envLocked` guard `:151-153`; `envLocked:false` at `sdk-query-runner.service.ts:576`, `:818` | — | **move** — `options.env ?? process.env` becomes a required argument; the function stops being able to widen an env | required parameter | **NEW TEST REQUIRED**: calling without an env is a type error / throws, rather than silently inheriting |
| Electron utility processes — search, tree-sitter, integrity, embedder, voice, WAL, workspace-watch (A23) | `electron-utility-worker-process.ts:31` — `utilityProcess.fork` with no `env` | 7 factory call sites | **keep** — out of scope; see plan `## Out of scope`. These are Ptah's own code, and the exposure ends once the host env holds no credential | unchanged | n/a |
| Implicit-inherit utility spawns: review runner, CLI path resolver, **CLI provider login** (A24, A26, A27) | `review-command-runner.ts:130`; `claude-cli-path-resolver.ts:243`; `cli-platform-commands.ts:148` | — | **keep** — out of scope for this task; A27 (an interactive *login* running with another provider's credentials in env) stops being a hazard once nothing writes them | unchanged | n/a |
| `CURSOR_API_KEY` resolved from ambient env **before** the secret store | `cursor-cli.adapter.ts:247,253-268`; mirrored into the UI at `agent-rpc.handlers.ts:1862-1876` | `IAuthSecretsService.getProviderKey('cursor')` | **keep** — **REFUSED BY THE USER at Gate 2 (D-015, removal #4).** It remains the only provider where the ambient env wins over stored credentials (research F-9); the user chose to keep that precedence. B16 is **UNSCHEDULED**. Note `CURSOR_API_KEY` is a registry provider name, so it is stripped at step 1 and **restored from the ambient seed at step 2** (D-016/D-017) — which is precisely what preserves the shell-first behaviour | **unchanged** | **no rewrite**; `cursor-cli.adapter.spec.ts` (16 `CURSOR_API_KEY` occurrences) and `agent-rpc.handlers.set-config.spec.ts:979-1042` **stay as they are** |
| **G. Carriers that are already correct and must not regress** | | | | | |
| ~~`ProviderAuthResolver` is 100% global-free (669 lines, zero `process.env`)~~ **CORRECTED IN REVISION 2 (R-G / SC-4): FALSE.** The resolver is **write**-free, not reference-free. `provider-auth-resolver.ts:517` is a live read: `const base: Record<string, string \| undefined> = { ...process.env };` inside `buildLaneEnv` (`:516-522`). Re-verified: 6 `process.env` hits in the file — 5 in doc comments (`:374`, `:487`, `:497`, `:498`, `:501`) and **1 real read at `:517`**. What is true and still load-bearing: **no `process.env` write**, and the module already builds a complete per-lane env | `provider-auth-resolver.ts:517` (the read); contract doc `:491-514` | — | **move**, not `keep` — `:517` is retired, so this row is no longer "must not regress" but "must be changed". See the new row **I.16** | B5's write set; the base moves to the call site per plan `## Two env models` | ~~a structural assertion that the module contains no `process.env` **write**~~ **strengthened**: no `process.env` **reference at all**. The old criterion passed on today's source *precisely because* `:517` is a read, which is how the false claim survived into revision 1 |
| Named-Claude route refuses to widen its env | `claude-account-route-env.ts:13-14`; `mcp-servers-delivery.ts:151-153` throw under `envLocked:true` | — | **keep** | unchanged | `claude-account-route-env.spec.ts:167` |
| Ptah-CLI native-subscription providers get an **empty** `AuthEnv` on purpose, so ambient `~/.claude` wins | `ptah-cli-registry.ts:1570-1572` | `PtahCliRegistry.buildAuthEnv` `:1553-1589` | **keep** — a deliberate "no auth env" case the new resolver must be able to express | resolver must support an explicit empty result | `ptah-cli-registry-anthropic-api.spec.ts:78,116-121` — **keep** |
| agy / kimi usage-probe allowlists deliberately exclude their own provider keys | `antigravity-cli-usage.source.ts:97-112`; `kimi-cli-usage.source.ts:77-92` | quota readers | **keep** — correct already; candidates to fold into the shared allowlist later | unchanged | existing source specs |
| **H. UNCONFIRMED — carried forward, not assumed away** | | | | | |
| Whether the Codex binary **reads** any inherited `ANTHROPIC_*` at A28 | `codex-account-usage.service.ts:659` | — | **UNCONFIRMED** — the spread is confirmed; the consequence is not. The fix is justified by the asymmetry with A20 regardless | — | n/a — do not write a test that asserts a vendor behaviour we have not observed |
| Whether `freezeAuth` preserves present-`undefined` keys | `background-target-resolver.ts:37` | — | **UNCONFIRMED** — a spread, which does preserve them, but no spec pins it. Becomes moot once the allowlist replaces present-`undefined` | — | **NEW TEST REQUIRED** only if the allowlist migration is staged after this path |
| Whether any spawn path samples the reconfiguration window | `auth-manager.ts:271` → `:308` | — | **UNCONFIRMED** — the window is proven by construction; a sampling path is not | — | **NEW TEST REQUIRED**: a session resolved before a reconfigure keeps its env (this makes the window unreachable whether or not it was sampled) |
| Whether `ptah_task_close_out` has any LLM step | `task-close-out.service.ts:198-239` | — | **UNCONFIRMED** — `SpecHarvesterService` has no env/LLM surface | — | n/a |
| ~~`PTAH_LANE_ENV_SPEC: 'host'`, set by no source file~~ **RESOLVED IN REVISION 2 (R-L).** It is **only** that spec's fixture: set at `lane-acp-spawn.spec.ts:54`, asserted through `toMatchObject` at `:56`, deleted at `:58`, and set by **no source file** | `lane-acp-spawn.spec.ts:53-59` | — | **RESOLVED — no longer `UNCONFIRMED`.** The consequence is a test-list change, not an env-policy one: that spec asserts the host env **passes through**, so B9 must rewrite it, and revision 1 had it in **neither** the Rewrite list nor B9's write set | the spec is rewritten by B9 to narrow the assertion: a non-provider fixture key still passes through under the strip base; a seeded `ANTHROPIC_AUTH_TOKEN` does not | `lane-acp-spawn.spec.ts:53-59` — now in the plan's **Rewrite** list and in B9 Accept 4 |
| Env mutation in the SDK's `core-*.mjs` chunks beyond the two `sdk.mjs` sites | `sdk.mjs:164`, `:171` | — | **UNCONFIRMED** — the two sites prove `options.env` is authoritative; a mutation elsewhere in the bundle was not audited | — | n/a |

---

## I. Added in revision 2 — the cross-side review's parity gaps, and the capabilities the two-model policy touches

Every item in `implementation-plan-review.md` `## Parity gaps` (1-10) now has a row here, plus the
config-home variables from `review-fold-in-notes.md` SR-2 and the two capabilities the BD-2/BD-3
resolutions turn on.

**Read this first, because it changes most of the dispositions:** the review's parity gaps were
written against revision 1's design, in which **every** spawn path moved to a ~42-name platform
allowlist. Revision 2 replaces that for the ambient paths with a **STRIP (denylist)** base (plan
`## Two env models`, R-A). Under the strip model the user's own non-provider environment **keeps
flowing**, so most of these rows are **`keep`** — that is the point of the change, and it is why
BD-1 needs no user approval. The rows that are **not** `keep` are named as such and are the only
new user-reserved surface.

| # | capability | where today (file:line) | backing RPC / API / port | decision | new location | test that proves it |
| --- | --- | --- | --- | --- | --- | --- |
| I.1 | **The Claude agent's own tool subprocesses** — the CLI's Bash tool and everything it runs (`git`, `gh`, `aws`, `ssh`, `npm`) inherit the chat/one-shot child's env, so `GH_TOKEN`, `GITHUB_TOKEN`, `SSH_AUTH_SOCK`, `AWS_*`, `GIT_*`, `NPM_TOKEN` authenticate | inherited from `sdk-query-options-builder.ts:2013-2032` (spread `:2014`) and `sdk-query-runner.service.ts:783-798` (spread `:784`) | SDK `options.env` → the CLI → its own child spawns | **keep** — review gap 1. Under revision 1's allowlist this broke silently (BD-1); under the strip base none of these names is in `providerEnvStripSet()` and all keep flowing | unchanged behaviour; new carrier is `stripProviderEnv(process.env)` | **NEW TEST REQUIRED**: B2 Accept 5 asserts each of these names survives `stripProviderEnv` on a fake host env |
| I.2 | **User stdio MCP servers and `${VAR}` expansion** in `.mcp.json` / settings, resolved from the child's env | inherited from the same two sites; the Ptah **gateway** stdio child is separate and already closed (`stdio-server-host.ts:167-171`) | MCP stdio transport | **keep** — review gap 2. The existing MCP rows cover only the Ptah gateway child; a *user's* server is a different thing and had no row | as I.1 | **NEW TEST REQUIRED**: a `${MY_VAR}`-style host variable present in the computed chat child env |
| I.3 | **Ambient `CLAUDE_CONFIG_DIR` and the Bedrock/Vertex set** for the ambient Claude route — `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `ANTHROPIC_VERTEX_*`, `CLOUD_ML_REGION`, plus `AWS_*` | inherited from the same two sites; `CLAUDE_CONFIG_DIR` read host-side at `usage-source-registry.ts:12` | SDK `options.env` | **keep** — review gap 3. **`CLAUDE_CONFIG_DIR` must never enter `providerEnvStripSet()`**: stripping it would silently relocate an ambient-OAuth user's config to `~/.claude`, which was BD-1's first and worst bullet | as I.1 | **NEW TEST REQUIRED**: ambient Claude CLI login worked example (plan `### Worked examples`) — `vars = {}` and `CLAUDE_CONFIG_DIR` present in the child |
| I.4 | **opencode and pi ambient provider keys** — `OPENAI_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENROUTER_API_KEY` (8 of the 9 / 8 listed) | `opencode-cli.adapter.ts:121-131` (9 keys), `pi-cli.adapter.ts:122-131` (8 keys); delivered by the `cli-adapter.utils.ts:328` host spread | `spawnCli` → `IProcessSpawner` / `crossSpawn` | **keep** — review gap 4, which asked for `remove-proposed`. **Under revision 1's allowlist it would have been a removal; under the strip base it is not**: these are the *user's own* third-party keys, not Ptah-owned, and they are **[CORRECTED in PR-1]** in the registry-derived strip set, and restored at step 2 from the ambient seed (D-016/D-017) — the revision-1 wording "deliberately absent from the strip set" is superseded, because absence could not also remove a *Ptah-written* value of the same name | unchanged behaviour; carrier becomes `stripProviderEnv(process.env)` | **NEW TEST REQUIRED**: B9 Accept 3 — every key in `opencode-cli.adapter.ts:121-131` except `ANTHROPIC_API_KEY` is present in the computed child env |
| I.5 | **`ANTHROPIC_API_KEY` reaching an opencode or pi child from the user's shell** — the one Ptah-owned name on both detection lists | `opencode-cli.adapter.ts:122` and `pi-cli.adapter.ts:123` (first entry of each list); delivered by the `cli-adapter.utils.ts:328` spread; also written globally today by `llm-rpc-app.handlers.ts:423` via `PROVIDER_INFO.anthropic.envVar` (`:64`) | `spawnCli` | **keep** — **REFUSED BY THE USER at Gate 2 (D-015, removal #5; O-5 settled).** A shell `ANTHROPIC_API_KEY` **keeps reaching** the opencode and pi children. Mechanism: the name **is** in the registry-derived strip set, so a Ptah-written value dies at step 1, and the **user's own** value is restored at step 2 from the ambient seed (D-016/D-017). The detection lists need **no** edit | **unchanged for the user's own value**; a Ptah-written value of the same name no longer reaches the child | **NEW TEST REQUIRED**: B9 Accept 3 — every seeded key on the detection list reaches the child **with no exception**, while a host value *absent from the seed* reaches neither the child nor the sign-in report |
| I.6 | **opencode and pi sign-in detection agreeing with the child env** — both read the **host** `process.env` in-process to decide "signed in" | detection `opencode-cli.adapter.ts:690`, `pi-cli.adapter.ts:487` (note `:493` returns `true` unconditionally thereafter) | `CliAgentAdapter` auth-status surface | **keep** — review gap 5 / **BD-2's resolution**. Revision 1 would have made a user with `OPENAI_API_KEY` exported see "signed in" and then fail at runtime. The strip model keeps detection truthful because the keys it reads still reach the child | unchanged | **NEW TEST REQUIRED**: B9 Accept 3 — the agreement itself is the assertion |
| I.7 | **A Ptah-stored OpenRouter / Z.ai key reaching opencode and pi** | the global write at `llm-rpc-app.handlers.ts:423`, from `PROVIDER_INFO.openrouter.envVar` `:70` / `z-ai` `:76`; read as sign-in at `opencode-cli.adapter.ts:124`, `pi-cli.adapter.ts:130`. **Verified: no other delivery path exists** | `llm:setApiKey` RPC → host env → inherited | **move** — review gap 6 / **BD-3**. Was marked `move`, "behaviour-preserving" — **corrected**: see correction 5. It is `move` **only because B7 now threads the key through `options.env`** — and **O-6 is SETTLED BY THE USER (D-018): the threading ships in the SAME PR as the deletion of `:423`, so the conditional is discharged and this row is unconditionally `move`.** The two halves of B7 are inseparable; a PR deleting `:423` without the threading must not be opened | each adapter reads its own provider's stored key and passes it in `options.env` at its `spawnCli` call (`opencode-cli.adapter.ts:1048`, `pi-cli.adapter.ts:630`) | **NEW TEST REQUIRED**: B7 Accept 2 — after `llm:setApiKey('openrouter', …)` the opencode child has the key in `options.env` **and** `process.env['OPENROUTER_API_KEY']` is `undefined` |
| I.8 | **Custom `GROK_HOME`** — a non-default grok config home | read host-side at `provider-owner.resolver.ts:648` (quota) **and** `grok.source.ts:17` (usage source constructor default — **the reader the self-review missed**); reaches the grok lane child via the `lane-acp-spawn.ts:20-22` host spread | `IProcessSpawner`; quota / usage readers | **keep** — review gap 7 / SR-2. **Under revision 1's allowlist this was a silent regression** (the lane would read `~/.grok` and look signed out); the strip base keeps it, **and** B9 threads it explicitly per lane so the child and Ptah's quota capture provably agree | base keeps it; B9 also passes it in the lane's `options.env` | **NEW TEST REQUIRED**: with `GROK_HOME` set in a fake host env, the grok lane child receives the same value `provider-owner.resolver.ts:648` resolves |
| I.9 | **Custom `KIMI_CODE_HOME`** | read at `provider-owner.resolver.ts:650` (quota) and at `kimi-native-turn-usage.ts:85` — **from an `env` parameter, not `process.env`, so already threaded**; documented as CLI-verified at `kimi-cli-usage.source.ts:74-75` ("honoured (verified against the installed CLI) so a custom config home is read from the same account") | as I.8 | **keep** — same reasoning as I.8 | as I.8 | as I.8, for kimi |
| I.10 | **The antigravity config home** | **UNCONFIRMED.** `provider-owner.resolver.ts:652` falls through to `join(homedir(), '.gemini')` with **no env var at all**, unlike the grok (`:648`) and kimi (`:650`) branches. Revision 2 searched `libs/` for `ANTIGRAVITY_HOME`, `GEMINI_HOME`, `ANTIGRAVITY_CONFIG`, `GEMINI_CONFIG_DIR`, `ANTIGRAVITY_DATA`: **zero matches** | — | **UNCONFIRMED — a blocking precondition on B9**, not an assumption to carry | TBD: either there is no such variable (row closes, nothing to thread) or the CLI honours one this repo never reads (thread it, **and** `provider-owner.resolver.ts:652` is itself a latent bug) | **What would confirm it**: the installed antigravity CLI's docs or `--help`, the way `kimi-cli-usage.source.ts:74-75` records `KIMI_CODE_HOME` was verified. **Do not guess a name.** |
| I.11 | **`CLAUDE_CONFIG_DIR` for the Claude lane / usage registry** | `usage-source-registry.ts:12`; existing precedent test `claude-ambient-login-status.spec.ts:178` ("passes the allowlist plus `CLAUDE_CONFIG_DIR` and never an API key") | usage-source registry | **keep** — SR-2. The codebase **already has** the exact pattern SR-2 prescribes, here and at `codex-app-server-process.ts:273`; it is applied per call site, and revision 1's allowlist would have removed the blanket inheritance the other lanes silently relied on | base keeps it; B9 also threads it for the claude lane | `claude-ambient-login-status.spec.ts:178` — **keep as-is**, it is the model |
| I.12 | **Copilot / grok / kimi lane host tokens** (`GH_TOKEN`, `GITHUB_TOKEN` and similar) for a user authenticated through the environment rather than `/login` | inherited from `lane-acp-spawn.ts:20-22` | `IProcessSpawner` | **keep** — review gap 8. The plan says these vendors "use their own `/login`"; **whether they read env tokens at all is UNCONFIRMED** (the review could not verify it either). The strip model makes the question moot for parity: the names are not in the strip set, so whatever they read today they still read | unchanged | n/a — **do not write a test asserting a vendor behaviour that was never observed.** B2 Accept 5 covers the names' survival |
| I.13 | **Codex usage probe reaching the network through a corporate proxy** — `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS` | inherited today from `codex-account-usage.service.ts:659`'s `{...process.env, CODEX_HOME}` | `IProcessSpawner` | **keep** — review gap 9. **Revision 1 would have regressed this**: A20's list (`codex-app-server-process.ts:267-271`) is 12 names with **no** proxy or cert name, and B10 adopted it verbatim. B10 now adds the proxy/cert names (R-H), so the probe keeps working for corporate-proxy users and B2's "no consumer loses a key it has today" holds | B10's widened anchored allowlist + `CODEX_HOME` | **NEW TEST REQUIRED**: the probe's env contains `HTTPS_PROXY` and `NODE_EXTRA_CA_CERTS` when the host has them. **No cardinality assertion** (SR-3) |
| I.14 | **`CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` host value** — tunes the SDK first-byte wait below the watchdog window | read from the host env at `sdk-query-options-builder.ts:2022` (`firstByteTimeoutEnv({ ...process.env, ... })`) and `build-safe-env.ts:85`; key name at `build-safe-env.ts:90` | SDK `options.env` | **keep** — review gap 10. It is not in `providerEnvStripSet()`, so the host value still reaches `composeChildEnv`. Note it is read from `process.env` **inside** the builder, so B11 must keep passing the host env to `firstByteTimeoutEnv`, not the stripped base, or the user's tuning is lost even though the name survives | unchanged | **NEW TEST REQUIRED**: with the variable set in a fake host env, the computed chat child env carries the same value |
| I.15 | **The `AuthManager` singleton as a populated carrier** — `getAuthEnv()` returns values every existing consumer reads | `auth-manager.ts:131-134`; populated via `strategy.configure({ authEnv: this.authEnv, … })` at `:308-313`, whose result is consumed only for `result.configured` at `:314-317` | `IAuthEnvProvider.getAuthEnv` | **move** — new in revision 2 (R-D / SC-1). It becomes an **explicit, temporary compatibility carrier**: B6 writes it *and* returns the value; B8 and B11 rely on it; **B14b deletes it**. Revision 1 dropped `AuthConfigureContext.authEnv` in B6 without putting `auth-manager.ts` in B6's write set, which left B6/B8/B11 unable to be green | the resolver port, after B14b | **NEW TEST REQUIRED**: B6 Accept 3 — after a configure, `getAuthEnv()` returns what the return value carried |
| I.16 | **`buildLaneEnv`'s host-env read** — the one live `process.env` reference in the "global-free" resolver | `provider-auth-resolver.ts:517`, `const base: Record<string, string \| undefined> = { ...process.env };` inside `buildLaneEnv` (`:516-522`) | `ProviderAuthResolver.resolve` → `OneShotAuthOverride` | **move** — new in revision 2 (R-G / SC-4). §G's "669 lines, **zero** `process.env`" claim is **false** and is corrected there. The read is retired: the caller supplies the base per `## Two env models`, and the resolver returns only the provider's own `vars` | B5's write set; the base moves to the call site | **NEW TEST REQUIRED**: B5 Accept 2 — a structural assertion that the module contains **no `process.env` reference at all** (the old "no write" criterion passed *because* `:517` is a read) |
| I.17 | **A user's own `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` reaching a lane child** — e.g. a corporate Anthropic gateway exported shell-wide | inherited from `lane-acp-spawn.ts:20-22` and `cli-adapter.utils.ts:328` | `IProcessSpawner` | **keep** — **REFUSED BY THE USER at Gate 2 (D-015, removal #6; O-7 settled).** The user's own `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` **keep reaching lane children**. This is the decision that made the strip **provenance-based** (D-016): the names are in the strip set, but only a value **Ptah** put there is dropped — the user's own is restored from the ambient seed. Still distinct from **O-1a**, which governs configuring a provider *inside* Ptah and was settled as (ii) opt-in | **unchanged for the user's own value**; a Ptah-written or stale value of either name no longer reaches any lane | **NEW TEST REQUIRED**: B9 Accept 1 — a seed-sourced value survives, a host value absent from the seed does not, and a resolved value overrides the seed. Plus B15: the non-removing ambient diagnostic fires and the full value still reaches the child |

| I.18 | **Credential-removal invalidation of the ambient capture** — deleting a stored key must stop a host launched with `ANTHROPIC_API_KEY=K` from still authenticating from `K`. `forgetAmbientCredential(names)` blocks recapture and drops the name from the capture; it **never** deletes from the live `AuthEnv`, because several providers share `ANTHROPIC_AUTH_TOKEN` and the variable named for the removed provider can hold the stored key of a *different, currently configured* provider | merged by #1719: `auth-manager.ts:457-489` (`forgetAmbientCredential`), capture `:439-455`, port `auth-providers-tokens/src/lib/ambient-credential-invalidator.port.ts`, DI alias `register.ts:163-165` (`useToken` → `SDK_AUTH_MANAGER`), attribution `rpc-handlers/.../handlers/auth/ambient-credential-removal.ts` (`resolveRemovedAmbientVar`), callers `api-key-methods.ts:295` and `llm-rpc-app.handlers.ts:523` | `auth:deleteStoredKey`, `llm:removeApiKey` → `AMBIENT_CREDENTIAL_INVALIDATOR` | **keep now, move later.** PR-1 **keeps `AuthManager` as the live capture and the live binding** — no behaviour change. `AmbientEnvSeed` is added additively and `implements AmbientCredentialInvalidatorPort`, so the relocation is a **one-line DI change** (re-point the `useToken` alias) that the compiler checks. The routing variable stays unforgettable: #1719 enforced that with a narrow parameter type, and the seed's widened key space re-enforces it with a runtime guard | `agent-sdk/.../ambient-env-seed.ts` — `AmbientEnvSeed.forgetAmbientCredential`, owning both the capture and the `forgotten` set | **DONE (PR-1)**: `ambient-env-seed.spec.ts` — "stops handing out a forgotten credential", "blocks a credential captured only after the removal", "refuses to forget the routing variable", "leaves the host environment untouched". Parity counterparts: `auth-manager.spec.ts:907-1010` |
| I.19 | **`resolveRemovedAmbientVar`'s attribution rule** — forget a variable only if the removed provider could actually have been configured from it: direct Anthropic → `ANTHROPIC_API_KEY`; a registry provider keyed by `ANTHROPIC_AUTH_TOKEN` → that variable; a registry provider keyed by `ANTHROPIC_API_KEY` (e.g. `claude-cli`) → `null`; a non-registry secret slot (the Codex App Server key, the Antigravity Gemini key) → `null` | merged by #1719: `rpc-handlers/.../handlers/auth/ambient-credential-removal.ts` | shared by both removal RPCs so they cannot drift | **keep, untouched.** PR-1 does not edit this file. The seed's widened key space does **not** widen what may be forgotten: the caller still decides, and it still passes at most one attributable name | unchanged | existing #1719 tests (`auth-rpc.handlers.delete-stored-key.spec.ts:316-426`, `llm-rpc-app.handlers.spec.ts:565-648`); no new test required |
| I.20 | **`CURSOR_API_KEY` shell-first precedence** — a shell value wins over the stored key, and the UI tells the user so | `cursor-cli.adapter.ts:253-257` (in-process read), status `agent-rpc.handlers.ts:1873`, user-visible text `cursor-credential-popover.component.html:57` | `agent:getCursorApiKeyStatus`; the Cursor SDK runs **in-process**, so no composed child env reaches it | **keep — and held OUT of the strip set on purpose (new in PR-1).** Removal #4 (B16) was **refused** (D-015). Membership would be inert for the in-process path but would create a route for a resolved value to override the shell one — the exact reversal the user declined | unchanged | **DONE (PR-1)**: `provider-env-vars.spec.ts` — "excludes the credential names held out of the strip set on purpose", backed by `PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP` carrying the reason |
| I.21 | **Third-party provider key names have no single source** — they are duplicated across `OPENCODE_PROVIDER_ENV_KEYS`, `PI_PROVIDER_ENV_KEYS` and `PROVIDER_INFO[*].envVar`, and the provider registry **cannot** supply them (`authEnvVar` is a two-value union, `provider-registry.ts:390`) | `opencode-cli.adapter.ts:121-131`, `pi-cli.adapter.ts:122-131`, `llm-rpc-app.handlers.ts:63-81` | — | **move (partially done in PR-1).** The plan's B2 said the strip set is "derived from the provider registry"; **that is not sufficient** and is corrected here. PR-1 adds the canonical list in `libs/shared` (the only project all three can import) and derives the strip set from it. Re-pointing the three duplicates stays with the batches that own those files (B7/B9, B11) | `shared/.../providers/provider-env-vars.ts` — `THIRD_PARTY_PROVIDER_KEY_ENV_VARS`, `providerCredentialEnvVars()` | **DONE (PR-1)**: `provider-env-vars.spec.ts` — "is a superset of the names still duplicated in %s", one case per duplicate site, so a change to any original fails here |

---

## User impact of every remove-proposed row

**A reviewer may not approve any of these. They go to the user.** Rows 1–2 are already approved
*for the hotfix*; the rest are new with this plan.

> [!IMPORTANT]
> **GATE 2 OUTCOME (D-015) — read this before any note below.** The user has now ruled on all of
> them. The notes are kept **verbatim** as the basis on which the decision was taken, so the
> reasoning the user saw is auditable. The outcome:
>
> | Note | Capability | Outcome |
> | --- | --- | --- |
> | 4 | `clearAllAuthEnvVars` / `clearAllTierEnvVars` | **APPROVED** (with/after the sanitized base) |
> | 5 | `clearLeakedProviderIdentity` | **APPROVED** (strict ordering) |
> | 6 | `WorkspaceLlmResolver` ambient degradation | **REFUSED — stays as today.** B13 unscheduled |
> | 7 | `CURSOR_API_KEY` ambient-first precedence | **REFUSED — stays shell-first.** B16 unscheduled |
> | 8 | ambient `ANTHROPIC_API_KEY` → opencode/pi | **REFUSED — keeps flowing** |
> | 9 | the user's own ambient `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` → lane children | **REFUSED — keeps flowing** |
> | 10 | Ptah-stored OpenRouter/Z.ai key → opencode/pi | **not a removal** — O-6 settled, B7 threads it in the same PR |
>
> **Notes 6–9 therefore describe losses that will NOT happen.** They are no longer forward-looking
> statements. Refusing 8 and 9 is what forced the strip model to become provenance-based — see the
> plan's `## Two env models`.

1. **Cross-provider ambient key fallback** (`api-key.strategy.ts:596-597`) —
   **OWNED BY HOTFIX; the user has already approved this removal.**
   *What the user loses:* today, if you select a third-party provider (OpenRouter, Z.ai, Moonshot,
   Requesty, Sakana, opencode, a custom provider) and have **no** key stored for it, but your shell
   exports `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`, that value is silently adopted as the
   provider's bearer token and the provider appears to work. After the removal you must store a key
   for that provider, and configuration fails with "No API key configured for <provider>".
   *Why it is worth losing:* the value adopted is your Anthropic credential and it is sent to the
   third party's endpoint (`api-key.strategy.ts:605-608` points `ANTHROPIC_BASE_URL` at them). The
   code 20 lines earlier refuses exactly this for one provider with the rationale "taking it would
   send an Anthropic key to a third-party host" (`:578-582`).

2. **Global `process.env` writes at `api-key.strategy.ts:607-608` and `:652-653`** —
   **OWNED BY HOTFIX (#1719); approved and implemented.** *What the user loses:* nothing observable,
   provided the readers were verified first (the hotfix did verify them). Any external tool a user
   ran *inside* Ptah's process tree that relied on reading `ANTHROPIC_AUTH_TOKEN` from the inherited
   env would stop seeing it — which is the point of the fix.

2b. **The real ollama.com key write at `local-native.strategy.ts:211-212`** —
   **OWNED BY HOTFIX (#1719); already removed there.** Found by #1719's own code-logic review, not
   by this plan's scoping. *What the user loses:* nothing observable; the `authEnv` writes remain so
   cloud-direct still routes. The placeholder writes at `:143-144` and `local-proxy.strategy.ts:91-92`
   are **still ours** and are not credentials.

3. **`envSnapshot` / the ambient-shell channel** — **RESTATED; #1719 already settled part of it.**
   #1719 implemented capture-once (`ambientAuthEnv` + `captureAmbientAuthEnv()`), which is O-1
   option (a), so the "ignore the shell entirely" outcome is no longer the live default and this row
   is **no longer a removal**. What remains for the user:
   - **O-1a (the real decision)** — should a shell `ANTHROPIC_AUTH_TOKEN` be able to configure a
     *third-party* provider at all? *What the user loses if it is refused or gated:* the
     openclaw/headless flow that #1719 deliberately preserved stops working without a stored key or
     an explicit opt-in. *What they lose if it is kept:* a corporate gateway token exported for
     direct use can still be adopted as an unrelated provider's bearer token, because
     `ANTHROPIC_AUTH_TOKEN` is the registry default for nearly every provider
     (`provider-registry.ts:400`). This is #1719's own stated residual risk.
   - **O-1b / O-1c** — widen the capture from 3 keys to 15, and relocate it off the retiring
     `AuthManager`. Mechanical; no user-visible loss either way.
   - *Unchanged note for the record:* if the user ever chooses "ignore the shell entirely",
     `keyless-api-key-auth-migration.ts:33` stops keeping `authMethod: 'apiKey'` alive for
     shell-only users and they are prompted for a key. `api-key.strategy.ts:580` calls an exported
     `ANTHROPIC_API_KEY` the state "every developer shell already carries".

4. **`clearAllAuthEnvVars` / `clearAllTierEnvVars`** — *What the user loses:* if a user's own shell
   exported `ANTHROPIC_API_KEY` or `ANTHROPIC_BASE_URL`, Ptah currently **deletes it from its own
   process env** on every auth configure (`auth-manager.ts:407`,
   `api-key.strategy.ts:433`). After the change Ptah leaves the user's variable alone. For almost
   everyone this is an improvement — Ptah stops destroying a variable the user set — but any user
   who (perhaps unknowingly) depended on Ptah clearing it before spawning a child would see the
   variable survive. The sanitized base (strip on the ambient paths, allowlist where one already
   exists — R-A) is what makes that harmless, so these two must not be
   removed before the allowlist lands.

5. **`clearLeakedProviderIdentity`** — *What the user loses:* nothing, **provided** the allowlist
   base lands in the same release. On its own this removal would reopen the exact defect its
   rationale at `sdk-query-runner.service.ts:150-154` describes. It is a strict ordering
   constraint, not a judgement call.

6. **`WorkspaceLlmResolver`'s ambient degradation** (`workspace-llm-resolver.ts:329-339`) —
   *What the user loses:* today a cron job, commit-message generation or a setup/analysis run whose
   own provider cannot be resolved still **runs**, on whatever provider the chat session is using.
   After the change it **refuses** with a named reason. So some background work that silently
   succeeded today will visibly fail until the user configures its provider. That is the correct
   trade — the current behaviour bills the wrong account and can route a private repo's content to a
   provider the user did not choose for it — but it is a behaviour the user should expect to see.

7. **`CURSOR_API_KEY` ambient-first precedence** (`cursor-cli.adapter.ts:253-268`) —
   *What the user loses:* a user who has both a shell-exported `CURSOR_API_KEY` and a different key
   stored in Ptah currently gets the **shell** one. After the change they get the **stored** one,
   matching every other provider. Anyone deliberately using the export as an override would need to
   update the stored key instead.

8. **Ambient `ANTHROPIC_API_KEY` no longer reaching the opencode and pi lanes** (row **I.5**,
   decision **O-5**) — **NEW in revision 2.**
   *What the user loses:* if you export `ANTHROPIC_API_KEY` in your shell today, the opencode and pi
   binaries see it and use it for their own Anthropic provider — and opencode reports itself signed
   in on the strength of it (`opencode-cli.adapter.ts:122` is the first entry of its detection list,
   checked at `:690`; pi's equivalent is `:123` / `:487`). After the change those two lanes no
   longer receive it, and you would configure the key inside opencode or pi instead.
   *Why it is worth losing:* it is the **only Ptah-owned name** on either detection list — it is
   `PROVIDER_INFO.anthropic.envVar` (`llm-rpc-app.handlers.ts:64`) and `AUTH_ENV_KEYS[0]`. Leaving
   it in place means Ptah's own Anthropic credential keeps reaching two third-party CLIs, which is
   exactly what the code at `api-key.strategy.ts:491-495` already refuses for one provider, quoting
   issue #1582: "a global `process.env` write here would leak this key to every child process the
   host spawns, including unrelated CLI lanes". The other **eight** keys on those lists are the
   *user's own* third-party keys and **keep flowing** — see row I.4.

9. **A user's own ambient `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` no longer reaching any lane
   child** (row **I.17**, decision **O-7**) — **NEW in revision 2.**
   *What the user loses:* if you run a corporate Anthropic gateway by exporting
   `ANTHROPIC_BASE_URL` (and often `ANTHROPIC_AUTH_TOKEN`) shell-wide so every tool on the machine
   routes through it, the CLI lane children stop inheriting that routing. You would configure the
   gateway as a provider in Ptah instead, and the lanes would get it from there.
   *Why it is worth losing:* this **is** the task. "A lane cannot inherit another provider's
   endpoint or token" is failure scenario 3, and `ANTHROPIC_BASE_URL` is the single variable that
   points a child at a third party (`api-key.strategy.ts:431-433` is issue #1715's primary named
   site). Keeping it would leave the main defect open by design. It is listed here only because
   **every** capability removal goes to the user, not because the recommendation is in doubt.
   *Honest note:* revision 1 removed this silently as self-evidently in scope, and the cross-side
   review did not flag it either. It is surfaced now so the user sees it rather than discovering it.

10. **CONDITIONAL — a Ptah-stored OpenRouter / Z.ai key no longer reaching opencode and pi**
    (row **I.7**, decision **O-6**) — **NEW in revision 2.**
    *This is a removal ONLY if O-6 resolves to option (ii)* ("accept the loss"). Under the
    recommended option (i), batch B7 threads the stored key into each lane through `options.env`
    and **nothing is lost**.
    *What the user loses under (ii):* a key you typed into Ptah's own UI for OpenRouter or Z.AI
    stops being visible to the opencode and pi lanes. `llm:setApiKey` silently loses a side effect
    you were relying on, and you must export the key in your shell or configure it inside opencode.
    *Why this row exists at all:* verified in revision 2 that **nothing except the global write at
    `llm-rpc-app.handlers.ts:423` delivers that key into those children** — which is why correction
    5's unqualified "behaviour-preserving" was wrong, and why B7 cannot be a bare deletion.

**Divergence from the research, recorded deliberately:** research §6.5 recommends "give the ACP
`remove`/`replace` hook a real policy **or delete it**". I keep it (`acp-spawn-env.ts:13-14`,
`:36-41`) and add no profile use. **Reason corrected in revision 2 (R-A)**, decision unchanged:
revision 1 argued "with an allowlist base there is nothing left for a profile to remove", which
lapses under the strip model — an ACP lane child now retains the user's whole non-provider env. The
surviving argument is that `providerEnvStripSet()` removes every provider name from every lane base
**unconditionally and globally**, so a per-profile `remove` list could only restate that guarantee
more weakly; adding one would be the speculative abstraction the engineering rules
forbid; and deleting a correct, tested 6-line hook buys nothing. This is an architecture decision,
not a capability removal, so it does not need the user — but it is written down so the next agent
does not reopen it.

---

## Count

> **Recomputed mechanically in revision 2 by re-enumerating every row of the tables above. Not
> hand-edited.** The revision-1 figures below were wrong on every number, independently of SR-5's
> finding about the removal count — so SR-5 was one symptom of a tally that had drifted from the
> rows generally.
>
> ~~**47 capability rows**: 18 `keep`, 22 `move` (3 of them `OWNED BY HOTFIX`), 7
> `remove-proposed` (2 `OWNED BY HOTFIX` and already approved, 5 requiring the user's decision),
> plus 6 `UNCONFIRMED` items carried forward.~~

> [!IMPORTANT]
> **Recomputed again after the Gate 2 decision (D-015).** Four `remove-proposed` rows became
> `keep` because the user refused those removals: the `WorkspaceLlmResolver` ambient degradation,
> `CURSOR_API_KEY` ambient-first precedence, I.5 and I.17. **Rows are now identified by name, not
> by line number** — the earlier anchors drifted as the file was edited, which is the same class of
> defect as the count drift itself.

### Sections A–G (the original inventory) — 56 rows

| decision | count | changed at Gate 2 |
| --- | --- | --- |
| `keep` | **21** (was 19) | **+2**: the `WorkspaceLlmResolver` ambient-degradation row and the `CURSOR_API_KEY` ambient-first row, both **refused as removals** (D-015 #3, #4) |
| `move` | **31** (3 of them `OWNED BY HOTFIX`) | unchanged |
| `remove-proposed` | **4** (was 6) | the four remaining are: the hotfix-owned row (already approved), `clearAllTierEnvVars`, `clearAllAuthEnvVars`, `clearLeakedProviderIdentity` |
| **subtotal** | **56** | |

### Section H — 6 `UNCONFIRMED` rows

`:128`, `:129`, `:130`, `:131`, `:132`, `:133`. **One is now RESOLVED**: `:132`
(`PTAH_LANE_ENV_SPEC`) is confirmed to be the `lane-acp-spawn.spec.ts` fixture only — set at `:54`,
asserted at `:56`, deleted at `:58`, and set by no source file. **5 remain open.**

### Section I (added in revision 2) — 17 rows

| decision | count | changed at Gate 2 |
| --- | --- | --- |
| `keep` | **13** (was 11) | **+2**: I.5 and I.17, both **refused as removals** (D-015 #5, #6) |
| `move` | **3** | I.7 (now unconditional — O-6 settled), I.15, I.16 |
| `remove-proposed` | **0** (was 2) | I.5 → `keep`, I.17 → `keep` |
| `UNCONFIRMED` | **1** | I.10 (the antigravity config home — still a blocking precondition on B9) |
| **subtotal** | **17** | |

### Totals

- **73 capability rows** (56 original + 17 added) = **34 `keep`** + **34 `move`** + **4
  `remove-proposed`** + **1 `UNCONFIRMED`-as-decision (I.10)**. (34+34+4+1 = 73 ✓)
- **`UNCONFIRMED` items carried forward: 6** — 5 of section H's original 6 (one resolved) plus
  I.10.
- **`OWNED BY HOTFIX`: 4** — unchanged.

### Removals after Gate 2 — **NONE PENDING**

Of the **4** remaining `remove-proposed` rows, **1** is `OWNED BY HOTFIX` and was already approved.
The other **3** rows reduce to **2 user-facing decisions** (`clearAllTierEnvVars` and
`clearAllAuthEnvVars` share one impact note), and **the user APPROVED both** (D-015):

| # | rows | impact note | status | batch |
| --- | --- | --- | --- | --- |
| 1 | `clearAllAuthEnvVars` + `clearAllTierEnvVars` | `## User impact` 4 | **APPROVED** — only with or after the sanitized base | B14b + B8 |
| 2 | `clearLeakedProviderIdentity` | `## User impact` 5 | **APPROVED** — strict ordering, same constraint | B11 |

**REFUSED, now `keep` (the capability stays exactly as today):**

| was # | capability | impact note | consequence |
| --- | --- | --- | --- |
| 3 | `WorkspaceLlmResolver` ambient degradation | `## User impact` 6 | **B13 UNSCHEDULED**; precedence rule 6 keeps today's fallback |
| 4 | `CURSOR_API_KEY` ambient-first precedence | `## User impact` 7 | **B16 UNSCHEDULED** |
| 5 | ambient `ANTHROPIC_API_KEY` → opencode/pi (I.5) | `## User impact` 8 | preserved by step 2 of the provenance composition |
| 6 | the user's own ambient `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` → lane children (I.17) | `## User impact` 9 | preserved by step 2; made observable by B15's diagnostic |

**Conditional, now discharged**: I.7 (`## User impact` 10) — **O-6 settled (D-018)**, B7's threading
ships in the same PR as the deletion, so it is unconditionally `move` and nothing is lost.

**Zero removals await the user.** Two are approved and scheduled; four are refused and the
capabilities stay.

> **SR-5 reconciliation, recorded so it is not reopened.** SR-5 said the count should be **four**,
> not five, because D-011 downgraded `envSnapshot` from `remove-proposed` to `move`. That is
> correct and is applied: the `envSnapshot` row (`:77`) is `move`, its user-reserved remainder is
> carried as **O-1a**, and `## User impact` 3 already said "this row is **no longer a removal**".
> The four are numbers 1-4 in the table above. Revision 2 then **adds two** (I.5, I.17) and one
> conditional (I.7), so the live figure is **six**. Both the old "five" in the plan's §O-2 and the
> old "5 requiring the user's decision" here are corrected.
