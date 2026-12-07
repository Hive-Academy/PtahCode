# Orchestrator research notes — the provider-switch lifecycle

Verified by the orchestrator directly (not delegated), because the failure scenarios in
`research-report.md` must be provable from code rather than taken from a summary.
Every line reference read in this worktree at commit `2b876f45ca`.

## N-1 — `AuthEnv` is a process-wide mutable singleton, not a per-session carrier

This is the architectural root cause, and it is bigger than the `process.env` writes the
issue names.

- `AuthEnv` is a plain mutable interface of 18 optional string keys:
  `libs/shared/src/lib/types/auth-env.types.ts:6-37`. Its own doc comment states the intent —
  "Instead of mutating process.env, auth configuration produces this object. Consumers merge
  it with process.env when needed: `{ ...process.env, ...authEnv }`"
  (`auth-env.types.ts:1-5`).
- `AuthManager` holds **one** injected instance and hands the same object out by reference:
  `getAuthEnv(): AuthEnv { return this.authEnv; }`
  (`libs/backend/auth-providers/src/lib/auth/auth-manager.ts:131-134`). The comment there
  calls it "the AuthEnv singleton".
- Strategies receive that same reference and mutate it in place:
  `strategy.configure({ providerId, authEnv: this.authEnv, envSnapshot, ... })`
  (`auth-manager.ts:308-313`).
- So the object every consumer reads is shared, mutable and overwritten on each provider
  configuration. **Moving a value out of `process.env` and into `authEnv` does not scope it**
  — it renames the global. Any fix that only deletes the `process.env` writes leaves the
  unpredictability the user reported in place.

## N-2 — Only one provider can be configured per process, by construction

- `configuredAuth: ActiveAuth | null` is a single slot
  (`auth-manager.ts:87`, doc `:82-86`), set on success at `:316`.
- `activeStrategy: IAuthStrategy | null` is likewise single (`auth-manager.ts:80`), and a new
  configuration tears the previous one down (`:273-284`).
- `configureAuthentication` serializes every configuration through one in-flight chain
  (`authFlights` map + `configInProgress`, `:187-188`, `:204-214`).

Consequence: **two concurrent sessions on different providers cannot both be correct.** The
second configuration tears down the first provider's strategy and overwrites the shared
`AuthEnv` under the first session's feet. This matches the user's "switching or combining
providers behaves unpredictably" directly, and it is a design property, not a stray bug.

## N-3 — The "clean slate" clears 3 of the 18 `AuthEnv` keys

- `AUTH_ENV_VARS` is declared "All auth-related environment variable names (single source of
  truth)" but lists only `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`
  (`auth-manager.ts:64-69`).
- `clearAllAuthEnvVars()` iterates exactly that list and deletes from **both** the singleton
  and the global env: `delete this.authEnv[...]; delete process.env[varName];`
  (`auth-manager.ts:404-409`).
- The remaining 15 tier keys (`ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL` plus their
  `_NAME`, `_DESCRIPTION`, `_SUPPORTED_CAPABILITIES` variants) are cleared by a *separate*
  call, `providerModels.clearAllTierEnvVars()` (`auth-manager.ts:272`, `:350`), which iterates
  `ALL_TIER_ENV_KEYS` and again deletes from both the singleton and `process.env`
  (`libs/backend/auth-providers/src/lib/provider-models.service.ts:1382-1391`).

So the cleanup is correct only because two lists are called in sequence at both call sites.
The "single source of truth" claim at `auth-manager.ts:64` is **false** — nothing ties the two
lists together, and a new `AuthEnv` key added to `auth-env.types.ts` is cleared by neither
unless the author remembers to edit one of the two lists. `ANTHROPIC_CUSTOM_HEADERS` and
`ANTHROPIC_MODEL`, if ever added, would leak silently. Flag as a structural defect, not a
current leak. `UNCONFIRMED` whether any `AuthEnv` key is currently absent from both lists —
verify against `ALL_TIER_ENV_KEYS` during the architecture phase.

## N-4 — The global writes the issue names, plus the ones it does not

Production writes of provider auth/routing to global `process.env`, from my own
`ptah_grep` sweep (spec files excluded):

| file:line | writes | note |
| --- | --- | --- |
| `auth/strategies/api-key.strategy.ts:431-433` | `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `delete ANTHROPIC_API_KEY` | the leak named in #1715 |
| `auth/strategies/api-key.strategy.ts:607` | `ANTHROPIC_BASE_URL` | named in #1715 |
| `auth/strategies/api-key.strategy.ts:652` | `ANTHROPIC_BASE_URL` | named in #1715 |
| `auth/strategies/local-native.strategy.ts:143-144` | `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` | **not** named in #1715 |
| `auth/strategies/local-native.strategy.ts:211-212` | `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN = apiKey` | **not** in #1715; the Ollama cloud-direct path puts a **real API key** in the global env, so this one is a credential leak, not just a routing hint |
| `auth/strategies/local-proxy.strategy.ts:91-92` | `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` | **not** named in #1715 |
| `provider-models.service.ts` tier writes (see `:831`, `:1373-1375`) | `ANTHROPIC_DEFAULT_*` family | mutates `authEnv` **and** `process.env` only when `scope === 'mainAgent'` (`:831`) |
| `auth-manager.ts:407` | deletes the 3 auth keys | the cleanup side of the same pattern |

Deletes also count: `delete process.env['ANTHROPIC_API_KEY']` at `api-key.strategy.ts:433`
removes a variable the user may have set in their own shell, for the lifetime of the process,
on behalf of one provider configuration.

Readers of global env that remain in production code: `active-provider-resolver.ts:45`
(`createAuthCredentialProbe` consults `process.env['ANTHROPIC_API_KEY']`),
`workspace-provider-profile-resolver.ts:101` (`resolveDirectApiKey` reads the same),
`auth-manager.ts:266-268` (the pre-clear `envSnapshot`, diagnostics/seed).

## N-5 — `envSnapshot` is the ambient user-shell seeding path

`doConfigureAuthentication` snapshots the three global auth vars **before** clearing them and
passes the snapshot into every strategy (`auth-manager.ts:265-269`, handed over at `:311`).
That is the mechanism by which a value exported in the user's own shell can still influence a
provider configuration. Whatever the redesign does about startup scrubbing has to decide this
variable's fate explicitly — it is open decision **O-1** in `decisions.md`, and it is
user-visible, so it is user-reserved.

## N-6 — A reconfiguration window exists with no credentials at all

In `doConfigureAuthentication` the order is: snapshot (`:265`), `configuredAuth = null`
(`:270`), clear both lists (`:271-272`), await the previous strategy's `teardown()`
(`:275`), then `await strategy.configure(...)` (`:308`).

Between `:271` and the completion of `:308` the shared `AuthEnv` and the global `process.env`
hold **no** provider credentials, and `teardown()`/`configure()` are both `await`ed, so the
window spans real I/O (OAuth refresh, proxy start). Anything that spawns in that window — a
CLI lane, an MCP child, a background model call — reads a half-configured global. Whether any
spawn path actually samples the env in that window is for `research-spawn-paths.md` to
confirm; mark the scenario `UNCONFIRMED` until it does.

## N-7 — Provider switching is driven by workspace change, and running sessions are not re-pointed

- `configureAuthentication` has exactly three production callers, all in `SdkAgentAdapter`:
  `reconfigureAuthIfChanged()` at `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:693`,
  and `doInitialize()` at `:746` and `:747`.
- `reconfigureAuthIfChanged` (`:663-702`) compares `lastConfiguredAuth` against
  `resolveActiveAuthWithDefault()` and reconfigures when the pair differs (`:668-674`).
- It is invoked from the workspace-change handler (`:596`).

The adapter's own comment at `:576-588` documents the consequence and that a full teardown was
deliberately **rejected**: a reconfigure "leaves the adapter unauthenticated while sessions
started under the closed folder are still resumable", and the `OAuthProxyStrategy` singleton's
proxy socket leaks because the `IAuthEnvProvider` port exposes no teardown
(`:584-588`). The comment ends "The fix is to never start one here, not to chase it
afterwards" — i.e. the correct fix is architectural, which is what this task is for.

Combined with N-1, this is the scenario the user describes: a session that began under
provider A keeps running while a workspace switch reconfigures the shared singleton to
provider B, and the session's next spawn reads B's routing.

## N-8 — A sibling contamination defect of this exact class is already documented in a regression spec

`libs/backend/auth-providers/src/lib/provider-models-cross-provider-contamination.spec.ts:1-31`
(TASK_2026_265) records that `setModelTier`'s `mainAgent` branch "writes GLOBAL
`process.env[ANTHROPIC_DEFAULT_*_MODEL]` and the shared `AuthEnv`", and that
`provider:listModels` took `providerId` from client-supplied RPC params without comparing it to
the active provider, so **merely opening a non-active provider's model picker repointed the
active session's tier resolution at the browsed provider's ids**.

That specific hole has since been guarded — `setModelTier` now requires
`scope === 'mainAgent' && providerId === this.resolveActiveProviderId()`
(`provider-models.service.ts:855`). The value of this note is as precedent: the same
shared-mutable-state class has already produced a user-visible cross-provider defect in this
codebase, it was closed with a point guard rather than by removing the shared mutable state,
and the user is now reporting the symptom class again.

## N-9 — Issue #1715 understates its own severity: `:608`/`:653` leak the provider's REAL key

The issue says the remaining writes are lower severity because `placeholder` is "a proxy-local
bearer token, not the user's real provider secret, and `ANTHROPIC_BASE_URL` is a routing hint
rather than a credential". That is true of `configureProxyProvider` (`api-key.strategy.ts:431-433`)
but **not** of the two sites the issue points at by line number. The issue names `~607` and
`~652` as `ANTHROPIC_BASE_URL` writes and misses the line directly after each:

- `api-key.strategy.ts:607-608` — `process.env['ANTHROPIC_BASE_URL'] = baseUrl;` **and**
  `process.env[authEnvVar] = trimmed;`
- `api-key.strategy.ts:652-653` — `process.env['ANTHROPIC_BASE_URL'] = baseUrl;` **and**
  `process.env[authEnvVar] = providerKey.trim();` where `providerKey` came from
  `this.authSecrets.getProviderKey(providerId)` at `:575`

`authEnvVar` is not a free-form name: `ProviderAuthEnvVar` is
`z.enum(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'])`
(`libs/shared/src/lib/providers/provider-registry.ts:390`, field `:63`, default
`'ANTHROPIC_AUTH_TOKEN'` at `:400`). So these two lines write the user's **real third-party
provider key**, out of SecretStorage, into the global `ANTHROPIC_AUTH_TOKEN` (or
`ANTHROPIC_API_KEY`) — the exact variable the Anthropic-compatible protocol authenticates
with, exported to every child process the host spawns.

This is the same leak class #1582 fixed for direct Anthropic, left in place for third-party
providers, and `api-key.strategy.ts:491-496` / `:518-520` in the *same file* deliberately avoid
it for the direct case while citing #1582's rationale verbatim. **Severity of #1715 should be
raised**: it is a real credential leak, not only a routing-hint leak.

## N-10 — Reachable: a developer's Anthropic key is sent to a third-party provider

`ApiKeyStrategy.configureProviderApiKey` refuses an environment fallback when the provider's
own variable *is* `ANTHROPIC_API_KEY`, with an explicit rationale at `:577-591`:

> "That variable is the direct-Anthropic credential every developer shell already carries, so
> a value found there cannot be attributed to this provider, and taking it would send an
> Anthropic key to a third-party host. Only a stored key configures it."

But the fallback chain 4 lines later does exactly that for every *other* provider
(`:594-597`):

```ts
const envProviderKey =
  envSnapshot?.[authEnvVar] ??
  envSnapshot?.ANTHROPIC_AUTH_TOKEN ??
  envSnapshot?.ANTHROPIC_API_KEY;
```

The guard at `:577` only triggers when `authEnvVar === 'ANTHROPIC_API_KEY'`. Every registry
entry other than `anthropic-api-lane-entry.ts:10` and `claude-cli-provider-entry.ts:29` uses
`authEnvVar: 'ANTHROPIC_AUTH_TOKEN'` — z-ai, moonshot, requesty, sakana, opencode, local,
codex and the custom-provider default (`provider-registry.ts:400`). For all of those the
chain's third link is reached.

**Reachable preconditions**, all ordinary: (1) the selected provider is any Anthropic-compatible
third party, (2) no key is stored for it in SecretStorage (`:593`), (3) the user's shell exports
`ANTHROPIC_API_KEY` but not `ANTHROPIC_AUTH_TOKEN` — which `:580` itself calls the state "every
developer shell already carries". Result: the user's direct-Anthropic key is adopted as that
provider's bearer token (`:606`, `:608`), `ANTHROPIC_BASE_URL` is pointed at the third party
(`:605`, `:607`), and the request is sent there with the Anthropic credential —
`:614` even logs it as success ("via environment fallback").

The researcher marked this `UNCONFIRMED`; I verified the registry and it is **confirmed
reachable for ~all providers**. This is a credential-disclosure-to-third-party defect, strictly
worse than the env leak #1715 is about. It is caused by the same `envSnapshot` ambient-seeding
mechanism as N-5, so it belongs to open decision **O-1**, and it needs the user's attention
regardless of what happens to the rest of the plan.

## N-11 — Globally written provider keys that nothing ever clears

`llm-rpc-app.handlers.ts:423` writes `process.env[providerInfo.envVar] = <raw user key>` with
**no** `AuthEnv` mirror, so for this path the global variable is load-bearing state rather than
a redundant copy (researcher's F-2). `llm-rpc-app.handlers.ts:70,76` make `OPENROUTER_API_KEY`
and `Z_AI_API_KEY` reachable names there, and neither is in `AUTH_ENV_VARS`
(`auth-manager.ts:65-69`), so no auth reconfigure or provider switch clears them — only an
explicit `llm:removeApiKey` (`:493`) does. The researcher reports that `opencode` and `pi`
lanes treat the mere presence of such a variable as "credentials are configured"
(`opencode-cli.adapter.ts:690`, `pi-cli.adapter.ts:487`), which would make this a lane
misrouting path. `UNCONFIRMED` by me — to be cross-checked against `research-spawn-paths.md`.

## N-12 — CONFIRMED by direct reading: every CLI lane inherits the full global env

I verified this myself rather than taking the sub-agent's summary, because it is the keystone
of the lane-misrouting scenario.

- **ACP lanes** (antigravity, copilot, grok, kimi):
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/lane-acp-spawn.ts:20-22`
  ```ts
  export function laneAcpBaseEnv(): Record<string, string | undefined> {
    return { ...process.env, ...CLI_CLEAN_ENV };
  }
  ```
- **`spawnCli` lanes** (opencode, pi, and the generic path):
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:328`
  ```ts
  const env = { ...process.env, ...CLI_CLEAN_ENV, ...options.env };
  ```
- A strip mechanism **exists and is unused**. `buildAcpSpawnEnv` supports a per-profile
  `remove` list, matched case-insensitively on Windows
  (`libs/backend/acp-runtime/src/lib/acp-spawn-env.ts:13-14` declaration, `:36-41`
  implementation). A `ptah_grep` for `remove:` across `libs/` excluding specs returns 30 hits
  in 21 files, **none** of which is an ACP spawn-env profile — every hit is an unrelated
  `toRemove` array, a filesystem `rm` helper, a TestBed `remove:` override or a UI callback.
  So the `remove` channel is declared, implemented, tested and used by zero profiles.

Consequence: any provider auth/routing value sitting in the host `process.env` is handed to
every CLI lane child, and a lane only escapes it for a key its own `options.env` happens to
overwrite. Combined with N-9 (the real third-party key is written to global
`ANTHROPIC_AUTH_TOKEN`) this is the issue's "stray `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN`
pair leaking into an unrelated lane could silently misroute that lane's Anthropic traffic" —
**confirmed, not hypothetical**, and it carries a real credential rather than a placeholder.

The two exceptions reported by the sub-agent are the Claude certified/safe-env path
(`claude-certified-launch.ts`, `build-safe-env.ts`) and the Codex allowlist; both are
allowlist-based and therefore closed by default. They are the pattern the redesign should
generalise. `UNCONFIRMED` by me pending `research-spawn-paths.md`:
`codex-account-usage.service.ts:659`, reported to spread every ambient `ANTHROPIC_*` into the
Codex native binary.

## Implications for the architecture phase

1. Removing the `process.env` writes is **necessary but not sufficient**. Without making the
   auth env per-session and immutable, the singleton `AuthEnv` reproduces every scenario.
2. The target shape should be: resolve an immutable `ResolvedAuthEnv` from the stored provider
   profile *per session / per lane*, captured at session start, and compose each child env as
   `strip(baseEnv) + resolved`. `AuthManager`'s single `configuredAuth` slot becomes a cache
   keyed by auth identity rather than a process-wide mode.
3. The two clear-lists (N-3) should collapse into one key set derived from the `AuthEnv` type
   so the set cannot drift.
4. `envSnapshot` / ambient shell vars need a stated policy (O-1, user-reserved).
5. The `OAuthProxyStrategy` socket leak (N-7) is in scope to the extent the port needs a
   teardown capability; flag it rather than silently widening the task.
