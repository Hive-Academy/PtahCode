# Implementation Plan - TASK_2026_2431_9b4b

Retire the mutable process-wide `AuthEnv` singleton (`AUTH_PROVIDERS_TOKENS.SDK_AUTH_ENV`).
Closes #1715 (PR-3b of TASK_2026_2428_322d).

## Inputs and constraints

- Requirements used: `task.md` (this folder; no `context.md` exists yet);
  `TASK_2026_2428_322d/implementation-plan.md:2132-2260` (B14a-e, B15);
  `TASK_2026_2428_322d/decisions.md` D-016, D-017, D-036, D-071, D-073, D-074;
  `TASK_2026_2428_322d/code-logic-review.md:53-83` (two Moderate follow-ups).
- Corrections applied: (1) D-073 counted **12** live injection sites. Source shows **17**
  production readers: the 12 plus four `isOptional` injections and one container lookup it missed
  (table below). (2) The B14a-e split in the parent plan was by library; this plan splits it by
  **reader class** instead, because the sync-read decision is per reader class, not per library.
  (3) D-036's precondition is **already partly discharged**: `AMBIENT_CREDENTIAL_INVALIDATOR` is
  a composite of AuthManager, seed and resolver (`auth-providers/src/lib/di/register.ts:179-200`),
  not an alias. The remaining step is to drop AuthManager from it when AuthManager's own capture
  is retired (B14d).
- Constraints: ACP / official provider surfaces only. Never read another tool's token files or
  keyring. Never store or log a key. Electron first. Hexagonal: `agent-sdk` declares ports only.
- Missing decision-critical input: `ptah_get_dependents` (parent plan's hard precondition) was not
  run. It never finished in four earlier attempts. It is replaced by an exhaustive grep for the
  token identifier (`SDK_AUTH_ENV`, 33 hits / 27 files) and for `this.authEnv` in each hit. A
  graph is not needed: the token is the only way to obtain the singleton. A function that takes an
  `AuthEnv` parameter is not a consumer of the singleton.

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| Singleton bound as one mutable instance | `auth-providers/src/lib/di/register.ts:79-82` | Every injector shares one object |
| AuthManager wipes then merges strategy output into it | `auth-manager.ts:339-341`, `:410`, `:303-314` | Single slot: configuring B destroys A |
| `clearAllAuthEnvVars` also `delete process.env[...]` | `auth-manager.ts:310-313` | A process.env write that must be kept as a once-only scrub (D-1) |
| Strategies mirror into `context.authEnv` | `api-key.strategy.ts:443,510,536,637,685`; `local-native.strategy.ts:150` | Return channel `result.providerEnv` already exists (`auth-manager.ts:398-410`) |
| `api-key.strategy.ts` constructor injection is dead | `api-key.strategy.ts:87-88`; 0 uses of `this.authEnv` | Delete with no behaviour change |
| ProviderModelsService is a 2nd writer (tier keys) | `provider-models.service.ts:874,960-965,1186,1399-1427` | Resolver already computes tiers independently (`provider-env-resolver.ts:478-485`) |
| Tier-change observer exists | `register.ts:257-268`, `provider-models.service.ts:290` | Reuse for the active-view store |
| Resolver is async, scope-keyed, cached | `provider-env-resolver.port.ts:62`, `provider-env-resolver.ts:108-170` | Usable on async paths only |
| `AuthScope` carries `providerId` on every kind | `shared/.../resolved-provider-env.types.ts:46-56` | Scope is built by the caller |
| Per-session route is **already snapshotted once** onto the session record | `session-query-executor.service.ts:1588-1610`; `session-registry.service.ts:392` | The scope-keyed synchronous store for sessions already exists. Only its **source** is wrong (it copies the singleton) |
| Cost authority and capacity are pure functions of an `AuthEnv` | `session-query-executor.service.ts:189-215`; `shared/.../auth-env.utils.ts:3-6` | Unchanged; only their input changes |
| Chat builder resolves the scope env but makes its decisions from the singleton | `sdk-query-options-builder.ts:1455-1457`, `:1478-1509`, `:1512-1555`, `:1884`, `:2215` | Model, base-URL validation, settingSources and betas can disagree with the child env |
| Composition: strip, then seed, then resolved | `compose-child-env.ts:187-216` | A direct-Anthropic resolution has no BASE_URL, and the user's gateway arrives from the seed (O-7). Any auth view must include the seed or `isDirectAnthropic` misprices |
| `isOptional` resolver fallback re-admits the old heuristic | `sdk-query-options-builder.ts:1493-1509`; `sdk-query-runner.service.ts:716-735` | Moderate #2 |
| Provenance uses `getActiveProviderId(authEnv)` | `sdk-query-runner.service.ts:666-696`, `:871` | Moderate #1 |
| `authFingerprint` reads the singleton synchronously per call | `sdk-model-service.ts:722-735`; also `:1121,1178,1207,1293,1386,1633` | Needs a synchronous read of the **active** provider's env |
| `StreamTransformer` uses the singleton only to log a **10-char key prefix** | `stream-transformer.ts:605`, `:1318-1319` | Secret leak. Delete; no consumer |
| `SdkMessageTransformer` only forwards it to its own clone | `sdk-message-transformer.ts:186`, `:226` | Dead injection |
| Electron never binds the token directly | no non-spec hit under `apps/ptah-electron/src/di/` | B14e touches only the smoke spec there |

### Consumer inventory (every live reader and writer)

| # | File:line | Reads / writes | Sync? | Hot path? | Correct scope |
| --- | --- | --- | --- | --- | --- |
| 1 | `auth-manager.ts:163,206,391,410,311,321` | **W** wipe and merge; R logEnvSummary | async configure | no | provider (configure target) |
| 2 | strategies via `context.authEnv` (api-key, local-native, +oauth/local-proxy/cli by contract) | **W** mirror | async | no | provider |
| 3 | `api-key.strategy.ts:87` | dead injection | - | - | delete |
| 4 | `provider-models.service.ts:297` (+ lines above) | **W** tier keys | sync | no | provider |
| 5 | `model-resolver.ts:33-38,147,173,195` | R tiers / base URL as default `envOverride` | **sync** | yes (per-message pricing default) | caller-supplied, else active provider |
| 6 | `sdk-model-service.ts:489` | R `authFingerprint`, native check, tier map, `/v1/models` | **sync** key; async fetch | yes (catalog cache key) | active provider |
| 7 | `sdk-query-options-builder.ts:1309,1457,2373,2419,2465,2546,2594` | R model, validation, betas, settingSources | async `build()`; sync helpers | session start | **chat-session** |
| 8 | `sdk-query-runner.service.ts:279,716,749,878` | R one-shot env fallback, provenance, system prompt | async; sync helpers | per one-shot | **one-shot** |
| 9 | `session-lifecycle-manager.ts:428,494` | forwards to executor | - | - | - |
| 10 | `session-query-executor.service.ts:1463,1594` | R snapshot, then `classifyUsageCostSource` / `resolveCapacityRoute` | **sync** | per session start; record read per result | **chat-session** |
| 11 | `stream-transformer.ts:528,605,1318` | R key-prefix debug log only | sync | per stream | delete |
| 12 | `sdk-message-transformer.ts:185,226` | forward only | - | - | delete |
| 13 | `session-history-reader.service.ts:309,482,586` | R `isDirectAnthropic` gate for pricing hydration | sync | history load | active provider (parity; see D-4) |
| 14 | `provider-rpc.handlers.ts:156,490,519-557` | R status flags | sync | RPC | active provider |
| 15 | `config-rpc.handlers.ts:134,786` (`isOptional`) | R `snapshotAuthEnv` | sync | RPC | active provider |
| 16 | `output-style-rpc.handlers.ts:156,616`; `output-style-session-activation.service.ts:156,269` (`isOptional`) | R base URL predicts settingSources | sync | session start | **chat-session** when known, else active |
| 17 | `agent-rpc.handlers.ts:705-711`; `register-shared-rpc-handlers.ts:140` | R `resolveClaudeConfigDir([authEnv, process.env])` | sync | RPC | none: `AuthEnv` has no `CLAUDE_CONFIG_DIR` (`auth-env.types.ts:6-37`), so the term is inert. **Assumption**: check what `register-shared-rpc-handlers.ts:140`'s factory feeds, then drop it |

## Architecture decision

**The key decision: sync hot paths.** Readers of three kinds, with three kinds of source:

1. **Session-scoped env (#7, #8, #16)** is used only where the singleton was not the source of
   the flip: the launch decisions and the child env (model, base-URL validation, settingSources,
   betas, one-shot env, provenance). That value is resolved once, where an `await` already
   exists, as `authViewOf(seed, resolve(scope))`.
2. **Cost and capacity (#10) stay on the ACTIVE provider (user decision U-1, keep today's
   behaviour).** The executor computes `classifyUsageCostSource`, `resolveCapacityRoute` and
   `accountingAuthEnv` synchronously from `ActiveAuthEnvView.get(resolveActiveAuth().providerId)`.
   It does so at the same point as today (`session-query-executor.service.ts:1593-1609`). They
   are not taken from the session's resolved env. See U-1 for the snapshot-timing note.
3. **Active-provider readers (#5, #6, #13, #14, #15)** read synchronously from a new immutable,
   **provider-keyed** `ActiveAuthEnvView`. AuthManager publishes to it at configure time, and the
   existing tier observer publishes to it on a tier change. Each reader picks the key with
   `authProvider.resolveActiveAuth().providerId` / `resolveActiveAuthForPath(path)`, which is
   already synchronous (`sdk-model-service.ts:723`).
4. **Dead readers (#3, #11, #12, #17)** are deleted.

- **Rationale (pricing and billing):** U-1 keeps cost and capacity following the active provider,
  so they read the published active entry. That entry is the same value the singleton would hold
  for that provider (`result.providerEnv` + tiers, Component 2). This is parity with today, minus
  the mutation. The child env and the launch decisions come from the session's own resolution,
  so the endpoint the child calls is always the session's own. **Accepted residual risk (U-1):**
  when the active provider differs from a session's launch provider, the cost label can describe
  a route the child is not on. Today has the same property. The pricing guard still holds: no
  active entry means `unreported`.
- **Rejected: async conversion of the sync readers.** (a) `authFingerprint` is called twice
  around an `await` precisely to detect identity drift (`sdk-model-service.ts:1156-1169`). An
  async key opens a second interleaving window. (b) Re-resolving at result time reads the
  **current** configuration, not the configuration the session launched with. Async conversion
  is therefore *less* correct for billing, not merely slower. (c) The ripple through
  `ModelResolver` (`IModelResolver` sync contract, `auth-env.port.ts:57-87`) reaches every
  pricing caller.
- **Rejected: one process-wide immutable snapshot** (replace instead of mutate). It removes the
  mutation but keeps the single slot, so session A still reads B's route.
- **Rejected: resolver-populated sync cache keyed by `authScopeCacheKey`.** Resolver entries are
  promises (`provider-env-resolver.ts:89`), proxy-backed entries are never cached (`:118-129`),
  and resolver entries exclude the seed overlay. A synchronous read would need a third,
  partially populated copy.
- **Assumptions:** see each component. The largest: moving the resolve before
  `registry.register` in the executor adds an `await` before registration. Check: read
  `session-query-executor.service.ts:1560-1610` and confirm that nothing between entry and
  `register` must happen in the caller's tick. If something must, use the variant in Component 3.
- **Effect on existing code:** `AuthEnv` (type) and `AUTH_ENV_KEYS` stay (the JSDoc is
  load-bearing). Pure helpers (`isDirectAnthropic`, `classifyUsageCostSource`,
  `resolveCapacityRoute`, `getActiveProviderId`) stay; only their arguments change.
  `authEnvProviderId` loses its two production fallback call sites.

## Component specifications

### 1. `authViewOf` - the auth projection of a composed child env (agent-sdk)

- Purpose: one pure function that gives the `AuthEnv` view a scope's child actually runs with.
- Responsibilities: `authViewOf(seed, resolved): Readonly<AuthEnv>`. It is
  `pick(composeChildEnv({}, seed, resolved), AUTH_ENV_KEYS)`, frozen. It reuses step 2/3 and
  `ambientNamesWithheld`, so the user's gateway on direct Anthropic is visible to
  `isDirectAnthropic`, and a withheld ambient key is not.
- Verified contracts: `composeChildEnv` (`compose-child-env.ts:187-216`); `AUTH_ENV_KEYS`
  (`auth-env.types.ts:53-69`).
- Dependencies: agent-sdk internal only.
- Failure behaviour: total. `resolved` is already validated (`createResolvedProviderEnv`).
- Verification seam: unit spec covering four cases: direct key with ambient gateway (view has the
  gateway); third-party route (ambient credential withheld); empty resolution (ambient kept);
  win32 case fold.
- Files: CREATE `libs/backend/agent-sdk/src/lib/helpers/auth-view.ts` + `.spec.ts`; MODIFY
  agent-sdk `index.ts` only if an auth-providers caller needs it. **Assumption**: none does.

### 2. `ActiveAuthEnvView` port + `ActiveAuthEnvStore` (agent-sdk port, auth-providers impl)

- Purpose: synchronous, provider-keyed, immutable read of what a configure produced.
- Port (agent-sdk, next to `auth-env.port.ts`): `get(providerId: string): Readonly<AuthEnv> | null`
  and `revision(): number`. The revision is monotonic and goes into `authFingerprint` so a
  republish is visible.
- Impl (auth-providers): `Map<providerId, frozen AuthEnv>`. Three writes:
  - `publish(providerId, env)` replaces the entry with a new frozen object.
  - `drop(providerId)` removes one entry.
  - `dropAll()` removes every entry.

  Every write increments the revision. Readers get frozen objects, so a later publish never
  mutates a value a reader holds.
- Writers (and only these): AuthManager on successful configure,
  `publish(providerId, {...result.providerEnv, ...tierValues(providerId)})`. On failed or cleared
  configure, AuthManager calls `drop(providerId)`. On teardown of the previous strategy it drops
  that provider, because its proxy URL is dead. The tier observer republishes the provider's
  tiers: one extra line in `wireTierChangeInvalidation` (`register.ts:257-268`).
- Token: `AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW` in
  `auth-providers-tokens/src/lib/tokens.ts`, next to `SDK_PROVIDER_ENV_RESOLVER` (`:33`).
- Failure behaviour: `get` of an unconfigured provider returns `null`. **Readers must not treat
  `null` as direct Anthropic.** The contract: `null` means unknown. Cost readers then yield
  `unreported` (the conservative label, which prices from the rate card). Catalog readers yield
  the "no configuration" path that `getConfiguredAuth() === null` already drives
  (`auth-manager.ts:317`).
- Verification seam: store spec (frozen, revision, drop on teardown); AuthManager spec: configure
  A, then configure B. `get(A)` is either dropped or unchanged, never B's values.
- Files: CREATE `libs/backend/agent-sdk/src/lib/auth/active-auth-env-view.port.ts`;
  `libs/backend/auth-providers/src/lib/auth/active-auth-env-store.ts` + spec. MODIFY tokens.ts,
  `register.ts`, `auth-manager.ts` (publish next to the existing merge; additive in B14a).

### 3. Session-scoped readers (executor, builder, runner, output-styles)

- Purpose: every chat / one-shot launch decision and child env come from the scope's own
  resolution. The session record's cost and capacity fields come from the active store (U-1).
- Responsibilities:
  - `SessionQueryExecutor` (cost and capacity, U-1): replace `{ ...(authEnvOverride ??
    this.authEnv) }` (`:1593-1595`) with
    `authEnvOverride ?? activeView.get(authProvider.resolveActiveAuth().providerId)`. The read
    is synchronous, so registration stays in the caller's tick: **no new `await` before
    `registry.register`.** That removes the earlier ordering assumption. A `null` entry means
    unknown: `usageCostSource: 'unreported'`, capacity `{ kind: 'proxy', providerId: null }`,
    which is the registry default (`session-registry.service.ts:208`, `:386`), and
    `accountingAuthEnv: {}`. The executor gains `ActiveAuthEnvView` and drops `SDK_AUTH_ENV`.
    It does **not** call the resolver.
  - The builder still resolves its own `chatScope` (`:1481-1492`) for the launch and child env.
    That is unchanged from B11, so there is no second resolve to coordinate.
  - `SdkQueryOptionsBuilder.build`: `effectiveAuthEnv = named ? certifiedNamedEnv(...) :
    authEnvOverride ?? authViewOf(seed, resolved)`. The sync helpers (`:2373,2419,2465,2546,
    2594`) take the env as a **required** parameter; the `= this.authEnv` defaults go.
  - `SdkQueryRunner` one-shot: same rule (`:716,749,878`). Provenance takes
    `resolvedProviderEnv.providerId`, which fixes Moderate #1 (`:666-696`, `:871`).
  - Resolver injection becomes **required** in the builder and the runner, and the fallback
    branches (`:1493-1509`, runner `:721-735`) are deleted. This fixes Moderate #2. Test doubles
    register a fake resolver instead.
  - Output styles (#16): `OutputStyleSessionActivationService` takes the session's base URL from
    its caller (the session-start input) and drops the injection. **Assumption**: the activation
    call site has the projected env or the session config in hand. Check
    `output-style-session-activation.service.ts:160-270` and its caller. If it does not, read
    `ActiveAuthEnvView` for `resolveActiveAuthForPath(cwd)`, which is today's behaviour.
- Failure behaviour: resolver errors keep failing inside `build()`, as since B11 (`:1490`).
  Registration and its failure timing are unchanged.
- Verification seam: the headline concurrency specs (see Testability).
- Files: MODIFY `session-lifecycle/session-query-executor.service.ts`,
  `session-lifecycle-manager.ts`, `sdk-query-options-builder.ts`, `sdk-query-runner.service.ts`,
  `stream-transformer.ts` (delete injection + `:1318` log), `sdk-message-transformer.ts`
  (delete injection), the two output-style files, and their specs plus
  `session-lifecycle-manager.idle.spec.ts`.

### 4. Active-provider readers

- `SdkModelService` (#6): `const { authMethod, providerId } = resolveActiveAuth()`;
  `env = view.get(providerId) ?? EMPTY_UNKNOWN`. The fingerprint adds
  `rev=${view.revision()}`. The `isDirectAnthropic(this.authEnv)` checks (`:1121,1178`) read the
  same `env`. A `null` entry falls into the existing "not configured" behaviour, **not** the
  native branch.
- `ModelResolver` (#5): `envOverride ?? view.get(activeProviderId) ?? {}`. **Behaviour note**:
  `{}` equals today's empty singleton before the first configure. That is parity, not a new
  fallback. The `IModelResolver` port is unchanged.
- `SessionHistoryReaderService` (#13), `ProviderRpcHandlers` (#14), `ConfigRpcHandlers` (#15):
  `view.get(activeProviderId)`. `ConfigRpc`'s `isOptional` injection becomes required.
- `AgentRpcHandlers` / `register-shared-rpc-handlers` (#17): drop the inert `authEnv` term.
- Failure behaviour: no throw paths are added. `null` handling is as in Component 2.
- Verification seam: `sdk-model-service` spec: publish(A), read the catalog, publish(B) for a
  different provider with an identical env and a different `providerId`. The fingerprints
  differ. A republish of A's tiers changes the fingerprint.
- Files: MODIFY `sdk-model-service.ts`, `model-resolver.ts`, `session-history-reader.service.ts`,
  `provider-rpc.handlers.ts`, `config-rpc.handlers.ts`, `agent-rpc.handlers.ts`,
  `register-shared-rpc-handlers.ts`, and each one's spec.

### 5. Writer retirement and ambient relocation (AuthManager, strategies, ProviderModelsService)

- Delete the mirror writes in every strategy (Evidence row 4) and `AuthConfigureContext.authEnv`
  (`auth-strategy.types.ts:59`, per parent plan B14b). `result.providerEnv` is the only channel.
- ProviderModelsService: remove the carrier writes and `clearAllTierEnvVars`. Expose
  `tierValues(providerId)` through the existing `buildProviderTierValues`, which the resolver
  already uses (`provider-env-resolver.ts:478-485`).
- AuthManager: delete `AUTH_ENV_VARS`, `clearAllAuthEnvVars` and the `authEnv` field (D-015,
  approved). `envSnapshot` comes from `AmbientEnvSeed.values()`, picked to the three auth names.
  The seed already honours `forgotten` (`ambient-env-seed.ts:111-150`). Delete
  `captureAmbientAuthEnv`, `ambientAuthEnv`, `forgottenAmbient` and `forgetAmbientCredential`.
  AuthManager stops implementing `AmbientCredentialInvalidatorPort`, and the composite fan-out
  drops it (`register.ts:194-200`). **This is the sub-batch that makes the seed load-bearing for
  the chat strategies (D-036).** Its three obligations, in the same commit:
  1. The fan-out has seed + resolver only. The compiler checks this
     (`AmbientEnvSeed implements AmbientCredentialInvalidatorPort`, `ambient-env-seed.ts:73`).
  2. **E2E spec**: the host is launched with ambient `ANTHROPIC_API_KEY=K`. After
     `auth:deleteStoredKey` and after `llm:removeApiKey`, `K` appears in none of the chat
     `options.env`, the one-shot env, an opencode/pi lane `composeChildEnv`, or the
     `ActiveAuthEnvView` entry.
  3. `ANTHROPIC_BASE_URL` stays unforgettable. The seed's runtime guard is asserted.
- `process.env` scrub (decision D-1): the three-name `delete process.env[...]` moves out of every
  configure into one `scrubAmbientAuthFromProcessEnv()`. It runs once, right after the seed
  captures at startup, in `registerAuthProvidersServices`, and only for names the seed holds.
  Configure stops writing process-global state. Any spawn that still inherits raw `process.env`
  keeps today's protection.
- Failure behaviour: unchanged configure serialisation (`auth-manager.ts:187-214` stays). A
  strategy that returns `configured` with no `providerEnv` publishes `{...tiers}` only.
- Files: MODIFY `auth-manager.ts`, `auth-strategy.types.ts`, `strategies/*.ts` (5),
  `provider-models.service.ts`, `register.ts`, `composite-ambient-credential-invalidator.ts`
  (only if it types AuthManager), and their specs. CREATE the E2E spec
  `libs/backend/auth-providers/src/lib/auth/ambient-deletion.e2e.spec.ts`. **Assumption**: the
  name and location match the existing integration-spec convention in that folder. Check a
  sibling `*.spec.ts` that composes `registerAuthProvidersServices`.

### 6. Token and port removal

- Delete `SDK_AUTH_ENV` (`auth-providers-tokens/src/lib/tokens.ts:3`), its binding
  (`register.ts:79-82`), `createEmptyAuthEnv` if it becomes unused, and
  `IAuthEnvProvider.getAuthEnv` (`auth-env.port.ts:29`) with its impl (`auth-manager.ts:205-208`).
- Update the test-only registrations: `container.smoke.spec.ts:846,1768,1809`; the agent-sdk,
  cli-agent-runtime and rpc-handlers smoke and activation specs; `agent-rpc.handlers.spec.ts:57,
  286,297`. Check `expected-resolvable.ts` for the new token.
- Benchmark: `cli-engine/src/lib/container.ts` calls `registerAuthProvidersServices`, so it
  inherits the store. Typecheck only; it has 0 direct references.
- Accept: `rg SDK_AUTH_ENV|SdkAuthEnv|getAuthEnv` returns nothing outside `.ptah/specs`.

### 7. B15 - Redaction and diagnostics

- Scope as parent plan B15 (`implementation-plan.md:2248-2260`): `logEnvSummary` reads the
  published entry, presence only; `permission-description.ts:145-170`;
  `apps/ptah-electron/src/services/diagnostics/log-redaction.ts:7-34`, using the `PlanSecret`
  pattern (`plan-credential.source.ts:38-65`).
- Already removed in Component 3: `stream-transformer.ts:1318` key-prefix log. B15 adds a
  regression spec that no logger call in agent-sdk or auth-providers receives a value of a
  credential name. **Assumption**: implement as a spec over a spy logger in the two E2E specs,
  not a source scan.

## Integration architecture

- Data flow (chat): renderer -> session start -> executor reads
  `activeView.get(activeProviderId)` synchronously -> session record (cost, capacity,
  `accountingAuthEnv`; U-1) -> `build()` resolves `chatScope{sessionId, workspacePath,
  providerId}` -> `authViewOf` for the launch decisions -> `composeChildEnv(process.env, seed,
  resolved)` -> child. Pricing reads `rec.accountingAuthEnv` (`session-registry.service.ts:392`).
- State: the resolved env is a local of `build()`. The cost and capacity fields are owned by the
  session record and sourced from the active store.
  `ActiveAuthEnvStore`: process singleton, immutable values, single writer (AuthManager) plus
  the tier observer. The seed is captured once at startup. The resolver cache is unchanged.
- External boundaries: no new input. Keys reach memory only inside resolved vars or store
  entries, the same exposure as today. Neither is logged (B15).
- Failure and rollback: each commit is revertible on its own up to B14d. B14d and B14e are the
  first irreversible ones (deleted APIs), and they come only after every reader moved.
- Observability: `authFingerprint` includes the revision. The executor logs the scope key and
  `resolved.providerId` at debug, never the vars.

## Architecture-level quality requirements

- Functional: two concurrent sessions on two providers keep their own child env, launch
  decisions and provenance through any later configure. Cost source and capacity follow the
  active provider's published entry (U-1), and `unreported` applies when there is none. A deleted
  ambient credential is absent from every composed env.
- Performance: `resolve` calls per session start are unchanged (the builder's, since B11).
  Active reads are an O(1) map lookup.
- Security: no key in any log. No new process-global write. The once-only scrub is narrower than
  today's per-configure delete.
- Maintainability: `agent-sdk` imports only the two ports. `eslint` depConstraints are unchanged.
  No `isOptional` on the resolver or the view in production code.
- Testability: behaviour specs listed below. Every commit is green under `--related`.

### The concurrency tests (headline acceptance)

1. **Executor cost follows active (U-1)** (`session-query-executor.service.spec.ts`): publish
   anthropic (no base URL) as active and start s1. Its record is `reported`, capacity native.
   Then publish openrouter, switch the active provider, and start s2. s2's record is
   `unreported`, capacity `openrouter`. A third case: with no entry for the active provider, the
   record is `unreported` with a null-provider proxy route (pricing guard). The executor never
   calls the resolver (spy).
2. **Builder** (`sdk-query-options-builder.spec.ts`): run two `build()` calls concurrently with
   `Promise.all`. Each `options.env` has its own base URL and credential, none of the other's,
   and `settingSources` / `betas` follow each session's own base URL.
3. **Isolation from configure (child env) and active view**: two builds are in flight when
   `AuthManager.configureAuthentication` runs for a third provider. Each `options.env` still
   carries its own scope's resolution. A value already returned by `ActiveAuthEnvView.get(old)`
   is frozen and unchanged, and an active-provider reader sees the new provider after the switch.
   Records registered earlier are not rewritten, which is today's register-time freeze; see U-1.
4. **Runner**: the one-shot provenance `resolvedProviderId` for a Sakana-style proxy binding is
   `sakana`, not `anthropic` (Moderate #1 regression).
5. **No fallback**: constructing builder or runner without the resolver fails DI resolution
   (Moderate #2 regression).

## Decisions

| ID | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D-1 | Keep the `process.env` auth-name scrub, once at startup after seed capture | keep per-configure / once at startup / drop | `auth-manager.ts:310-313`. A spawn that bypasses compose would inherit the user's key if the scrub were dropped. D-015 approved removing the wipe *function*, not the protection | yes |
| D-2 | Session-scoped env for launch and child env only; provider-keyed active view for cost, capacity and catalog reads; no async conversion | see Architecture decision | `session-query-executor.service.ts:1588-1610`, `sdk-model-service.ts:1156-1169` | yes, up to B14d |
| D-3 | `null` active entry means unknown, which prices `unreported` | treat as direct / unknown | `classifyUsageCostSource` treats an empty env as `reported` (`:189-190`). A missing entry must not claim provider-reported dollars | yes |
| D-4 | History pricing gate keeps reading the active provider | active / per-session recorded | No recorded per-session route in history today. Changing it is a feature, not this refactor | yes |
| D-5 | Split by reader class, not library | library / reader class | The sync-read decision differs per class. Each commit then has one behaviour to review | yes |

### Decisions needing the user (user-visible)

- **U-1: DECIDED BY USER - keep today's behaviour.** Cost label and capacity route follow the
  ACTIVE provider and are never taken from the session's resolved env. Applied in Component 3.
  **Correction to the first draft, for the coordinator to reconfirm:** today's executor does not
  re-read them per result. It freezes a copy of the active singleton **at registration**
  (`session-query-executor.service.ts:1593-1610`; the record fields are `readonly` and frozen,
  `session-registry.service.ts:178-186`, `:391-393`). The first draft's "today they flip" was
  wrong for running sessions. The plan therefore reads the active store **at registration**,
  which is exact parity.
  - If the user instead wants a running session's label to change live on a switch ("do not
    snapshot"), that is a **new** behaviour. It changes `usageCostSource`, `accountingAuthEnv`
    and `capacityRoute` into accessors that read `activeView` per access. It needs its own spec
    and touches every reader of those fields.
  - Recommendation: parity, as written.
- No other change is user-visible.

## Team-leader handoff

- Recommended executors: backend-developer for every component; senior-tester for the five
  concurrency specs and the E2E deletion spec; code-logic-reviewer on B14b and B14d.
- Complexity: HIGH. Pricing semantics, DI graph across 6 libs, an ambient-credential security
  invariant.
- Ordered commits, each individually green:
  - **B14a** Components 1 + 2: `authViewOf`, port, store, token, AuthManager dual-publish. No
    reader moves. Projects: agent-sdk, auth-providers, auth-providers-tokens.
  - **B14b** Component 3: session-scoped readers, resolver made required, provenance fix,
    dead transformer injections and the key-prefix log removed. Tests 1, 2, 4, 5. Projects:
    agent-sdk, output-styles, rpc-handlers (output-style handler).
  - **B14c** Component 4: active-provider readers. Projects: agent-sdk, auth-providers,
    rpc-handlers.
  - **B14d** Component 5: writers retired, seed load-bearing, invalidator re-pointed, scrub
    moved, E2E deletion spec, test 3. Projects: auth-providers.
  - **B14e** Component 6: token and port deletion, smoke specs. Projects: auth-providers-tokens,
    auth-providers, agent-sdk, rpc-handlers, cli-agent-runtime, ptah-electron; typecheck
    cli-engine and platform-cli.
  - **B15** Component 7.
- PR split if too large: **PR-3b-1 = B14a + B14b** (the headline correctness change, reviewable
  alone, with the singleton still bound). **PR-3b-2 = B14c + B14d + B14e** (retirement).
  **PR-3b-3 = B15**, which can run in parallel with PR-3b-2 only if it does not touch
  `auth-manager.ts`. Otherwise serialise it after PR-3b-2.
- Parallel-safe: none inside PR-3b-1, because B14b depends on B14a's port. B14c and B14d share
  `auth-manager.ts`/`register.ts`, so serialise them.
- Files affected: CREATE `agent-sdk/.../helpers/auth-view.ts(+spec)`,
  `agent-sdk/.../auth/active-auth-env-view.port.ts`,
  `auth-providers/.../auth/active-auth-env-store.ts(+spec)`,
  `auth-providers/.../auth/ambient-deletion.e2e.spec.ts`. MODIFY every file in the consumer
  inventory plus `auth-strategy.types.ts`, `strategies/*`, `register.ts`, both token files,
  `auth-env.port.ts`, the B15 files, and the specs listed in Component 6.
- Verification points: use the `--related` inner loop per commit for the commit's projects,
  then `-t lint,typecheck` on the same projects plus `ptah-electron`. **Assumption**: that is
  the Nx project name. Check `apps/ptah-electron/project.json` before running. CI is the full
  gate. Lanes run focused `npx jest/tsc/eslint` only.
