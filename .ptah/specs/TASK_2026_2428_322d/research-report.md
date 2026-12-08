# Research report — provider auth env scoping (issue #1715)

**Task**: TASK_2026_2428_322d · **Type**: REFACTORING with a BUGFIX core · **Depth**: Full
**Worktree**: `C:\projects\PtahCode\.claude-worktrees\refactor-provider-auth-env-scoping-44b61cc3d077`
**Base commit**: `2b876f45ca` · **Date**: 2026-12-07

Read-only phase. No source file was changed. Companion documents, which hold the full
inventories this report draws on:

| Document | Contents |
| --- | --- |
| `research-env-inventory.md` | Tables A–D: every production read/write of provider auth/routing env, the carriers, the allowlists/sanitizers, the spec files pinning global behavior, and 13 observations |
| `research-spawn-paths.md` | ~40 spawn/query paths with their env builders, the `authEnv` contract, per-path inheritance risk, the Codex allowlist, and 12 observations |
| `research-orchestrator-notes.md` | The 12 findings the orchestrator verified first-hand (lifecycle, severity corrections, lane inheritance) |

> [!IMPORTANT]
> **Corrections applied 2026-12-07 after the architecture phase re-verified three claims.**
> All three were checked against source by the orchestrator before being accepted.
>
> 1. **`AuthEnv` has 15 keys, not 18.** 3 credential + 12 tier/metadata
>    (`auth-env.types.ts:6-37`: 3 credential, 3 `_MODEL`, 3 `_NAME`, 3 `_DESCRIPTION`,
>    3 `_SUPPORTED_CAPABILITIES`). Earlier drafts said "18 keys" and separately "15 tier
>    keys"; both were wrong and they contradicted each other. Every "18" below now reads 15,
>    and the tier subset is 12. `CHAT_AUTH_KEYS` is also 15, not 18
>    (`provider-auth-resolver.ts:68-73` = 3 literals + `...ALL_TIER_ENV_KEYS`).
> 2. **There is no current cleanup gap.** `AUTH_ENV_VARS` (3) ∪ `ALL_TIER_ENV_KEYS` (12)
>    covers all 15 keys, so §3.7's first bullet is a *structural* risk, not a live leak.
>    It is not hypothetical, though: `provider-auth-resolver.ts:50-66` documents that this
>    exact drift already happened once and left nine keys behind.
> 3. **`llm:setApiKey`'s global write is NOT load-bearing** — §3.4 originally said it was.
>    `llm-rpc-app.handlers.ts:420` stores to secret storage and `:426` awaits
>    `persistToAuthSecrets` (`:457-470`), which calls `setCredential('apiKey', …)` or
>    `setProviderKey(provider, …)` — exactly the carriers `api-key.strategy.ts:471`/`:575`
>    read. So deleting `:423` is behaviour-preserving for auth *and* fixes the opencode/pi
>    false sign-in. This is a correction in the user's favour.

**Confidence labels used below**: `CONFIRMED` = I read the code that proves it.
`CONFIRMED (delegated)` = a researcher read it and cited `file:line`; I did not re-read.
`BY CONSTRUCTION` = follows necessarily from code I read, but I did not observe it at runtime.
`UNCONFIRMED` = plausible from the code shape, not proven.

---

## 1. Executive summary

Issue #1715 asks for three global `process.env` writes to be removed from one strategy. The
research says the issue is **right about the pattern and wrong about its scope and severity in
three ways**:

1. **The leak carries real credentials, not a placeholder.** The two sites the issue identifies
   only as `ANTHROPIC_BASE_URL` writes (`~607`, `~652`) each have a credential write on the
   next line that the issue does not mention. `CONFIRMED` — §3.1.
2. **The leak is in three strategies and one RPC handler, not one method.** `CONFIRMED` — §3.2.
3. **Removing the writes is necessary but not sufficient.** The `AuthEnv` the fix would move
   values *into* is itself a process-wide mutable singleton, and only one provider can be
   configured per process by construction. `CONFIRMED` — §2.

The research also surfaced a **credential-disclosure path that is not in the issue at all**: a
developer's direct-Anthropic key, taken from their shell, is adopted as a third-party
provider's bearer token and sent to that provider's endpoint. `CONFIRMED reachable` — §3.3.

The user's report that "configuring different providers is completely messed up" is explained
by a single underlying property: **provider auth and routing live in mutable state shared by the
whole process, and 36 of ~40 spawn paths copy that state wholesale into their children.** Four
paths are properly scoped, all four by allowlist — so the codebase already contains the right
pattern; it is just not the default.

One thing the research did **not** confirm, despite expecting to: a provider switch made through
the connection-settings UI *does* trigger a reconfigure (`connection-settings-methods.ts:129` →
`SdkAgentAdapter.applyWorkspaceAuthChange`). The "switch silently does nothing" hypothesis is
therefore **rejected** for that route — see §4 for what is left unexplained.

---

## 2. How provider auth reaches consumers today

Three carriers hold the same values, and all three are consulted somewhere.

### 2.1 Carrier 1 — the global `process.env` (mutable, process-wide)

Written by exactly four clusters (`CONFIRMED (delegated)`, env-inventory F-1/F-2):

| Cluster | `file:line` | Writes |
| --- | --- | --- |
| `ApiKeyStrategy` | `api-key.strategy.ts:431-433`, `:607-608`, `:652-653` | base URL + auth token/key, deletes `ANTHROPIC_API_KEY` |
| `LocalNativeStrategy` | `local-native.strategy.ts:143-144`, `:211-212` | base URL + auth token (`:212` writes a **real** API key) |
| `LocalProxyStrategy` | `local-proxy.strategy.ts:91-92` | base URL + token placeholder |
| `ProviderModelsService` | `provider-models.service.ts:858,942,946,949,1159,1366,1369,1385` | the 12 tier keys |
| `llm:setApiKey` / `llm:removeApiKey` RPC | `llm-rpc-app.handlers.ts:423`, `:493` | `process.env[providerInfo.envVar]` = raw user key, **no `AuthEnv` mirror** |

Cleared by `AuthManager.clearAllAuthEnvVars()` (`auth-manager.ts:404-409`) for 3 names, and
`ProviderModelsService.clearAllTierEnvVars()` (`provider-models.service.ts:1382-1391`) for the
12 tier names. `OPENROUTER_API_KEY` and `Z_AI_API_KEY`, which `llm-rpc-app.handlers.ts:70,76`
makes reachable at `:423`, are in **neither** list. `CONFIRMED (delegated)` — F-4.

### 2.2 Carrier 2 — the `AuthEnv` singleton (mutable, process-wide)

`CONFIRMED`. `AuthEnv` is a 15-key mutable interface
(`libs/shared/src/lib/types/auth-env.types.ts:6-37`) whose own doc comment states the intent:
"Instead of mutating process.env, auth configuration produces this object."

But there is **one instance for the process**. `AuthManager.getAuthEnv()` returns it by
reference (`auth-manager.ts:131-134`, whose comment calls it "the AuthEnv singleton"), and
strategies mutate that same object in place (`auth-manager.ts:308-313`). Supporting properties,
all `CONFIRMED`:

- `configuredAuth` is a single slot (`auth-manager.ts:87`), `activeStrategy` likewise (`:80`),
  and a new configuration tears the previous strategy down (`:273-284`).
- Every configuration is serialized through one in-flight chain (`:187-188`, `:204-214`).
- `AUTH_ENV_VARS` is labelled "single source of truth" (`:64`) but lists 3 of the 15 keys
  (`:65-69`); correctness depends on two unlinked lists being called in sequence at both call
  sites (`:271-272`, `:349-350`).

**Therefore: moving a value from `process.env` into `authEnv` does not scope it.** It renames
the global. This is the finding that makes #1715's stated fix insufficient on its own.

### 2.3 Carrier 3 — per-call resolved env (immutable, correct)

`CONFIRMED (delegated)`. `ProviderAuthResolver` / `buildLaneEnv`
(`provider-auth-resolver.ts:518-520`, key set `CHAT_AUTH_KEYS` at `:68-73`) resolves auth per
lane and neutralises **all 15** `AuthEnv` names using present-`undefined` blanking. The
env-inventory calls it "already fully global-free" (F-13).

**This is the pattern the redesign should generalise** — it exists, it is documented, and it
covers the full key set. Its weaknesses are that it is one of five disagreeing mechanisms
(§2.4), that `WorkspaceLlmResolver` paths bypass it entirely (cron, commit messages,
setup/analysis — spawn-paths E.6), and that it relies on a representation
(`present-undefined`) which `provider-auth-resolver.ts:491-514` itself documents as destroyable
by four routine operations.

### 2.4 Five env-scoping mechanisms that do not agree

`CONFIRMED (delegated)` — spawn-paths E.1:

| Mechanism | Neutralises | `file:line` |
| --- | --- | --- |
| Claude certified allowlist (46 names) | everything else | `claude-certified-launch.ts:14-62` |
| `buildSafeEnv` allowlist (32 names) | everything else | `build-safe-env.ts:50-81` |
| Codex allowlist (12 names) | everything else | `codex-app-server-process.ts:267-271` |
| MCP SDK allowlist (12 win32 / 6 posix) | everything else | `stdio-server-host.ts:170` |
| `buildLaneEnv` blanking | the 15 `AuthEnv` names | `provider-auth-resolver.ts:518-520` |
| `clearLeakedProviderIdentity` | 3 identity keys | `sdk-query-runner.service.ts:160-171` |
| `CLI_CLEAN_ENV` | **nothing** — sets 3 colour keys | `cli-adapter.utils.ts:373-377` |

Two answers coexist to "which keys are the provider's identity": 3 keys
(`PROVIDER_IDENTITY_ENV_KEYS`, `sdk-query-runner.service.ts:140-144`) and 15
(`CHAT_AUTH_KEYS`). The four allowlists overlap but differ: `PATHEXT`, `SYSTEMDRIVE` and `TZ`
are certified-only; `NODE_OPTIONS`, `NODE_PATH` and `npm_config_*` are `buildSafeEnv`-only.

`CLI_CLEAN_ENV` deserves separate mention: it is applied immediately after a full
`{...process.env}` spread in both shared lane helpers, so a reader looking for the sanitiser
finds it and stops — but it deletes nothing. `CONFIRMED` (I read `:373-377`).

### 2.5 Whether the SDK child inherits `process.env` — settled

`CONFIRMED (delegated)`, and it is good news. In `@anthropic-ai/claude-agent-sdk` 0.3.329,
`sdk.mjs:171` is `let Pt = M ? {...M} : {...process.env};` where `M` is `options.env`. So **a
supplied `options.env` becomes the child's complete env with no `process.env` merge**, and an
omitted one inherits everything. Scoping works wherever it is applied; the problem is purely
that most paths do not apply it. Present-`undefined` keys are resolved to "absent" at the last
hop by `stripUndefinedEnv` (`off-thread-process-spawner.ts:252-259`, applied `:964`).

---

## 3. Confirmed defects

### 3.1 The two sites #1715 names also write the user's real provider key — `CONFIRMED`

The issue argues lower severity because `placeholder` is "a proxy-local bearer token, not the
user's real provider secret". That holds for `configureProxyProvider`
(`api-key.strategy.ts:431-433`) but not for the other two, where the issue cites the base-URL
line and misses the credential line directly after it:

```ts
// api-key.strategy.ts:650-653  (stored-key path)
authEnv.ANTHROPIC_BASE_URL = baseUrl;
authEnv[authEnvVar as keyof AuthEnv] = providerKey.trim();
process.env['ANTHROPIC_BASE_URL'] = baseUrl;
process.env[authEnvVar] = providerKey.trim();   // ← the real key, from SecretStorage (:575)
```

The same shape at `:607-608` for the env-fallback path. `authEnvVar` is not a provider-specific
name: `ProviderAuthEnvVar` is `z.enum(['ANTHROPIC_AUTH_TOKEN','ANTHROPIC_API_KEY'])`
(`libs/shared/src/lib/providers/provider-registry.ts:390`, field `:63`, default at `:400`), so
the destination is the exact variable the Anthropic-compatible protocol authenticates with.

This is the leak class #1582 fixed for direct Anthropic, still present for third-party
providers — and `api-key.strategy.ts:491-496`/`:518-520` in the same file avoid it for the
direct case while quoting #1582's rationale. **Recommend raising #1715's severity.**

### 3.2 Every CLI lane inherits the full host env, and the strip hook is unused — `CONFIRMED`

I verified both spreads and the unused hook myself:

- ACP lanes (antigravity, copilot, grok, kimi):
  `laneAcpBaseEnv()` returns `{ ...process.env, ...CLI_CLEAN_ENV }`
  (`cli-adapters/provider-session/lane-acp-spawn.ts:20-22`).
- `spawnCli` lanes (opencode, pi, generic):
  `const env = { ...process.env, ...CLI_CLEAN_ENV, ...options.env };`
  (`cli-adapters/cli-adapter.utils.ts:328`).
- `buildAcpSpawnEnv` supports a per-profile `remove` list for exactly this purpose
  (`libs/backend/acp-runtime/src/lib/acp-spawn-env.ts:13-14` declared, `:36-41` implemented).
  A sweep for `remove:` across `libs/` excluding specs returns 30 hits in 21 files, **none** an
  ACP spawn-env profile — all are unrelated `toRemove` arrays, `rm` helpers, TestBed overrides
  and UI callbacks. No profile sets `mode: 'replace'` either (`CONFIRMED (delegated)`).

The ACP contract document states the consequence rather than preventing it: "host variables
(secrets included) reach the agent as they reach a lane"
(`provider-session-open-request.ts:44-48`).

Combined with §3.1 this makes the issue's hypothetical concrete: the stray
`ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` pair does reach unrelated lanes, and it carries a
real credential.

### 3.3 A developer's Anthropic key is sent to third-party providers — `CONFIRMED reachable`

Not in the issue. `ApiKeyStrategy.configureProviderApiKey` refuses an env fallback when the
provider's own variable *is* `ANTHROPIC_API_KEY`, and explains why at `:577-591`:

> That variable is the direct-Anthropic credential every developer shell already carries, so a
> value found there cannot be attributed to this provider, and **taking it would send an
> Anthropic key to a third-party host**. Only a stored key configures it.

Four lines later the fallback chain does exactly that for every other provider (`:594-597`):

```ts
const envProviderKey =
  envSnapshot?.[authEnvVar] ??
  envSnapshot?.ANTHROPIC_AUTH_TOKEN ??
  envSnapshot?.ANTHROPIC_API_KEY;   // ← the direct-Anthropic key
```

The guard at `:577` only fires when `authEnvVar === 'ANTHROPIC_API_KEY'`. Every registry entry
except `anthropic-api-lane-entry.ts:10` and `claude-cli-provider-entry.ts:29` uses
`'ANTHROPIC_AUTH_TOKEN'` — z-ai, moonshot, requesty, sakana, opencode, local, codex, and the
custom-provider default (`provider-registry.ts:400`). For all of them the third link is reached.

**Preconditions, all ordinary**: the provider is selected; no key is stored for it (`:593`); the
shell exports `ANTHROPIC_API_KEY` but not `ANTHROPIC_AUTH_TOKEN` — the state `:580` itself calls
universal among developers. **Effect**: the Anthropic key becomes that provider's bearer token
(`:606`, `:608`), `ANTHROPIC_BASE_URL` points at the third party (`:605`, `:607`), the request
is sent there, and `:614` logs it as a success ("via environment fallback").

`envSnapshot` is the ambient-shell channel: `doConfigureAuthentication` snapshots the three
global auth vars **before** clearing them (`auth-manager.ts:265-269`) and passes the snapshot to
every strategy (`:311`). This is why the startup/ambient policy (decision **O-1**) is
security-relevant and not cosmetic.

### 3.4 Provider keys that nothing ever clears make lanes believe they are signed in — `CONFIRMED (delegated)`

`llm-rpc-app.handlers.ts:423` writes `process.env[providerInfo.envVar] = <raw user key>` with no
`AuthEnv` mirror.

**Corrected**: env-inventory F-2 concluded the global variable is therefore *load-bearing state*
on this path. It is **not**. `:420` stores the key to secret storage and `:426` awaits
`persistToAuthSecrets` (`:457-470`), which calls `authSecrets.setCredential('apiKey', key)` for
direct Anthropic (`:463`) or `authSecrets.setProviderKey(provider, key)` for a third party
(`:467`) — exactly the carriers `ApiKeyStrategy` reads at `api-key.strategy.ts:471` and `:575`.
So **deleting `:423` is behaviour-preserving for auth**, and it removes the false sign-in signal
below at the same time. Verified by the orchestrator against source.

`OPENROUTER_API_KEY` and `Z_AI_API_KEY` are reachable names there and
are in neither cleanup list (F-4), so they persist for the process lifetime unless
`llm:removeApiKey` is called.

Both `opencode` and `pi` lanes *read* provider keys as a sign-in signal
(`opencode-cli.adapter.ts:121-131`, `:690`; `pi-cli.adapter.ts:122-131`, `:487`), and both
inherit the full host env (§3.2). So a key set for a provider the user has since switched away
from can make a lane believe it is signed in to a provider the user did not choose
(spawn-paths C/A10, A17, A18).

### 3.5 Stale tier keys reach the interactive chat child — `CONFIRMED (delegated)`

The interactive chat child's env is `{ ...process.env, ...effectiveAuthEnv }`
(`sdk-query-options-builder.ts:2014`). Any of the 15 `AuthEnv` names that `effectiveAuthEnv`
does **not** set passes through verbatim, including all 12 tier/metadata keys. A stale
`ANTHROPIC_DEFAULT_*_SUPPORTED_CAPABILITIES` is an **allowlist**, not a hint: once set, any
capability absent from it is reported unsupported, overriding the SDK's own detection
(`auth-env.types.ts:25-32`). So a leftover value silently disables working features for a
provider that never declared it.

### 3.6 Two opposite env policies for the same vendor binary — `CONFIRMED (delegated)`

The Codex app-server allowlist is genuinely tight: 12 anchored host names plus `CODEX_HOME`, at
most 13 entries, and no `ANTHROPIC_*` can pass (`codex-app-server-process.ts:255-274`, filter
`:267-271`; the regex is `^(...)$` and runs on the upper-cased key on win32). Codex auth travels
over JSON-RPC `account/login/start`, never in env
(`codex-provider.types.ts:37-41`).

But `codex-account-usage.service.ts:659` spawns the **same binary** with
`{ ...process.env, CODEX_HOME }` — the full host env — and it runs as a background usage probe
without the user asking (`apps/ptah-electron/src/activation/bootstrap.ts:599`,
`di/codex-runtime-composition.ts:288`, `:422`). Whether the Codex binary reads any inherited
`ANTHROPIC_*` is `UNCONFIRMED`.

### 3.7 Structural defects (no current leak, but they are how the next one arrives)

- `AUTH_ENV_VARS` (3 of 15) labelled "single source of truth" — `CONFIRMED`, §2.2. **There is
  no current cleanup gap**: `AUTH_ENV_VARS` (3) ∪ `ALL_TIER_ENV_KEYS` (12) covers all 15 keys,
  and both are called in sequence at `auth-manager.ts:271-272` and `:349-350`. The defect is
  that correctness depends on two unlinked hand-maintained lists, so a new `AuthEnv` key is
  cleared by neither unless someone remembers. That is not hypothetical —
  `provider-auth-resolver.ts:50-66` documents that this exact drift already happened once and
  left nine `_NAME`/`_DESCRIPTION`/`_SUPPORTED_CAPABILITIES` keys behind, with the consequence
  that a background run inherited the chat provider's tier mapping. Lower urgency than a live
  leak; still the mechanism by which the next leak arrives.
- `secureMcpServersDelivery` does `const baseEnv = options.env ?? process.env;` and then
  assigns `options.env = { ...baseEnv, ...moved }` (`mcp-servers-delivery.ts:155`, `:187`), so a
  caller that arrives without `options.env` acquires a full host-env copy as a side effect. The
  certified path is protected by `envLocked: true` which throws (`:151-153`), but the
  interactive (`sdk-query-runner.service.ts:576`) and one-shot (`:818`) paths pass
  `envLocked: false`. `CONFIRMED (delegated)`.
- Stale comments: `sdk-query-runner.service.ts:151-153` attributes the
  `ANTHROPIC_AUTH_TOKEN` write to `OAuthProxyStrategy`, which contains no `process.env`
  reference at all; the behavior lives in `ApiKeyStrategy`. Reasoning about the cleanup
  contract from these comments will be wrong. `CONFIRMED (delegated)`.
- `buildTierEnvDefaults` is spread in four separate env builders (`build-safe-env.ts:82`,
  `sdk-query-options-builder.ts:2015`, `sdk-query-runner.service.ts:785`, and
  `sdk-model-service.ts` itself) — the duplication `provider-auth-resolver.ts:50-66` records as
  having already caused a nine-key drift. `CONFIRMED (delegated)`.

---

## 4. Failure scenarios, against the brief's list

| # | Scenario from the brief | Verdict |
| --- | --- | --- |
| 1 | Switch proxy provider → Claude OAuth, stale `ANTHROPIC_BASE_URL` keeps routing traffic | **Partly rejected.** A switch through connection settings *does* reconfigure (`connection-settings-methods.ts:129` → `applyWorkspaceAuthChange` → `refreshInitialization`), and `clearAllAuthEnvVars` + `clearAllTierEnvVars` do clear all 15 keys from `process.env` on that path (`auth-manager.ts:271-272`). The stale-routing risk is real only for keys in neither list (`OPENROUTER_API_KEY`, `Z_AI_API_KEY` — §3.4) and for children spawned during the reconfigure window (§4.1). `CONFIRMED` for the reconfigure route. |
| 2 | Two sessions on different providers at once | **CONFIRMED by construction.** One `AuthEnv` singleton, one `configuredAuth` slot, one `activeStrategy`, all configurations serialized (§2.2). The second provider's configuration tears down the first and overwrites the shared object. Two sessions on different providers cannot both be correct. |
| 3 | A lane inheriting another provider's routing | **CONFIRMED.** §3.2 + §3.1: every ACP and `spawnCli` lane copies the host env wholesale, and the host env holds the live provider's real credential. §3.4 adds the behavioural variant where the lane believes it is signed in. |

### 4.1 Additional scenario found: the reconfiguration window

`BY CONSTRUCTION`, spawn sampling `UNCONFIRMED`. In `doConfigureAuthentication` the order is:
snapshot (`:265`) → `configuredAuth = null` (`:270`) → clear both lists (`:271-272`) → `await`
previous `teardown()` (`:275`) → `await strategy.configure(...)` (`:308`). Between the clear and
the completion of `configure` the shared `AuthEnv` and `process.env` hold **no** provider
credentials, and both awaits span real I/O (OAuth refresh, proxy start). Anything that spawns in
that window reads a half-configured global. I did not prove any path actually samples it there.

### 4.2 Additional scenario found: an in-flight session re-pointed mid-run

`BY CONSTRUCTION`. A reconfigure mutates the singleton in place, and consumers read it at query
time rather than at session start. `SdkAgentAdapter`'s own comment documents the resulting
tension and records that a full teardown was deliberately **rejected**: a reconfigure "leaves
the adapter unauthenticated while sessions started under the closed folder are still resumable",
and the `OAuthProxyStrategy` proxy socket leaks because the port exposes no teardown
(`sdk-agent-adapter.ts:576-588`). The comment's own conclusion — "The fix is to never start one
here, not to chase it afterwards" — is an argument for the architectural change this task
proposes.

### 4.3 What remains unexplained about the user's report

The settings route reconfigures correctly, so "switching does nothing" is not explained by a
missing trigger. The residual candidates, in the order I would test them, are: the
never-cleared keys of §3.4; the shared-singleton races of scenarios 2, 4.1 and 4.2 (which would
present as *intermittent* rather than deterministic failure, matching "unpredictable"); the
`WorkspaceLlmResolver` paths that bypass `buildLaneEnv` and document an explicit fallback to
"ride the process-wide auth" (spawn-paths E.6); and the ambient-shell adoption of §3.3, which
would present as a provider appearing to work while using the wrong credential. **This is the
one area where I would not claim the research is complete** — a reproduction from the user
(which providers, switched in which order, what went wrong) would sharpen it considerably.

---

## 5. Open decisions for the user

| ID | Decision | Why it is the user's |
| --- | --- | --- |
| **O-1** | Policy for provider env inherited from the user's shell: honour / ignore / seed-once-then-own. Today it is honoured via `envSnapshot` (`auth-manager.ts:265-269`) and is the mechanism of §3.3. | Changes observable behavior for anyone relying on shell exports; security-relevant. |
| **O-2** | Whether §3.3's env fallback is **removed** (no ambient credential may ever become a third-party provider's key) or narrowed. Removal drops a working capability for users with no stored key. | A removal of user-visible capability. |
| **O-3** | One PR or a staged series, given the blast radius across `backend-auth-providers`, `backend-agent-sdk`, `backend-cli-agent-runtime`, `backend-codex-runtime` and `backend-rpc-handlers`. | Delivery risk/sequencing. |
| **O-4** | Whether §3.3 is fixed **immediately as a standalone PR**, ahead of the redesign. | It is a live credential-disclosure path; the user may not want it waiting on a large refactor. |

---

## 6. Direction the evidence supports

Stated here as input to `implementation-plan.md`, not as an approved design.

1. **Stop writing provider auth/routing to global `process.env`** — removes the source that
   makes every full-spread path dangerous (spawn-paths E.9 makes this explicit: "if
   `process.env` held no provider credential, a full spread would be harmless").
2. **Make the resolved auth env immutable and per-session/per-lane**, replacing the mutable
   `AuthEnv` singleton. Without this, step 1 only renames the global (§2.2).
3. **One key set, derived from the `AuthEnv` type**, replacing `AUTH_ENV_VARS` (3),
   `PROVIDER_IDENTITY_ENV_KEYS` (3), `CHAT_AUTH_KEYS` (15) and the four allowlists' implicit
   answers.
4. **Compose every child env as `allowlist(base) + resolved`**, generalising the four paths that
   already do this rather than inventing a mechanism. Prefer allowlist over
   spread-then-strip: the SDK's behavior (§2.5) makes a supplied env authoritative, and
   `provider-auth-resolver.ts:491-514` already documents how fragile the strip representation is.
5. **Give the ACP `remove`/`replace` hook a real policy** or delete it — it exists unused
   (§3.2).
6. **Decide the ambient-shell policy explicitly** (O-1) and fix §3.3.
7. **Rename `CLI_CLEAN_ENV`** or make it do what its name says.

Items the plan must flag rather than silently include: the `OAuthProxyStrategy` teardown gap
(`sdk-agent-adapter.ts:584-588`), which requires a port change in `agent-sdk`'s hexagonal
boundary, and `codex-account-usage.service.ts:659` (§3.6).

---

## 7. Known gaps in this research

Carried forward honestly rather than smoothed over:

- A **purely computed env key** (`` process.env[`${vendor}_API_KEY`] ``) could have been missed;
  the all-writes sweep found no such site, but the broadest pattern was truncated
  (env-inventory GAP 1).
- `tools/` and `scripts/` were outside scope; they repeat the full-spread pattern
  (spawn-paths E.11) but ship to no user.
- `ptah_grep` returned spurious zero-match results for some directory+glob combinations
  (env-inventory GAP 5); affected claims were re-verified or marked.
- Whether the Codex binary reads inherited `ANTHROPIC_*` (§3.6) is `UNCONFIRMED`.
- Whether any spawn path actually samples the reconfiguration window (§4.1) is `UNCONFIRMED`.
- The full `UNTRACED`/`UNCONFIRMED` lists are in `research-spawn-paths.md` §Scope and E.12 and
  `research-env-inventory.md` GAP 1–5.
