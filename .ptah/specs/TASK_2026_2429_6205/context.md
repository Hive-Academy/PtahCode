# TASK_2026_2429_6205 — context

Security hotfix for GitHub issue **#1715**, section "Update: severity is higher than
stated above". Tightly scoped: a sibling session owns the full provider-auth-env
redesign on `refactor/provider-auth-env-scoping`. This PR must not attempt that.

All changes are confined to
`libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts`
(method `configureProviderApiKey`) and its spec.

## Leak 1 — a developer's Anthropic key was sent to third-party providers

The env fallback used when no key is stored for a provider was:

```ts
envSnapshot?.[authEnvVar] ??
  envSnapshot?.ANTHROPIC_AUTH_TOKEN ??
  envSnapshot?.ANTHROPIC_API_KEY;
```

`envSnapshot` is built from `process.env` in `AuthManager.doConfigureAuthentication`
(`auth-manager.ts:265-269`), i.e. it is the developer's shell. `authEnvVar` comes from
`getProviderAuthEnvVar()` and is one of exactly two values
(`provider-registry.ts:390`): `ANTHROPIC_AUTH_TOKEN` (the schema default and almost
every provider) or `ANTHROPIC_API_KEY`.

The guard above the chain fires only for `authEnvVar === 'ANTHROPIC_API_KEY'`. So for
every provider keyed by `ANTHROPIC_AUTH_TOKEN` (z-ai, requesty, opencode, custom
entries, ...) a shell exporting `ANTHROPIC_API_KEY` for direct Anthropic made that key
the provider's bearer token, which Ptah then sent to the third-party base URL and
logged as a success.

### Fix and why it is this narrow

```ts
const envProviderKey = envSnapshot?.[authEnvVar];
```

Branch analysis of the old chain:

| `authEnvVar` | clause 1 | clause 2 (`ANTHROPIC_AUTH_TOKEN`) | clause 3 (`ANTHROPIC_API_KEY`) |
| --- | --- | --- | --- |
| `ANTHROPIC_AUTH_TOKEN` | the lookup | **dead** — identical to clause 1 | **the leak** |
| `ANTHROPIC_API_KEY` | unreachable — the guard already returned `configured: false` | unreachable | unreachable |

So dropping clauses 2 and 3 removes one dead term and the entire leak, and nothing
else. Only the variable the registry names for that provider may configure it.

### What was deliberately NOT removed

The `envSnapshot?.[authEnvVar]` term itself stays. For an `ANTHROPIC_AUTH_TOKEN`-keyed
provider that *is* reading `ANTHROPIC_AUTH_TOKEN` from the shell, and it is a
documented capability: `auth-strategy.types.ts:60-66` records that headless
third-party flows (the openclaw bridge) pre-set `ANTHROPIC_AUTH_TOKEN` +
`ANTHROPIC_BASE_URL` instead of populating SecretStorage, and
`api-key.strategy.spec.ts` has a live test for it. Removing a documented capability
needs the maintainer's approval, so it was reported to the parent session and left
alone.

Docs check for a user-facing version of that flow: `ANTHROPIC_` appears **nowhere** in
`apps/ptah-docs`, `apps/ptah-landing-page` or `README.md`. The only documentation is
the two code comments above.

## Leak 2 — real provider keys were written to the global env

`configureProviderApiKey` mirrored the resolved credential into the global env on both
branches:

```ts
process.env['ANTHROPIC_BASE_URL'] = baseUrl;
process.env[authEnvVar] = <the real key>;
```

Every child process the host spawns inherits the full host env, so this exported the
user's real stored provider key to unrelated CLI lanes and sibling sessions. Removed
from both branches; the `authEnv` writes stay, because `authEnv` is the per-call
carrier the SDK query path actually reads (`SdkQueryOptionsBuilder`,
`SdkQueryRunner`, ...). Same treatment PR #1582 gave `configureDirectApiKey`, whose
comment at `api-key.strategy.ts:491-495` states the rationale.

### Reader audit (the precondition from #1715)

No production (non-spec) code reads `process.env['ANTHROPIC_BASE_URL']` or
`process.env['ANTHROPIC_AUTH_TOKEN']` for a credential. The only non-spec hits are the
debug log at `auth-manager.ts:266-268` and the strategies' own writes.

The three production readers of `process.env['ANTHROPIC_API_KEY']` — which matters
only for the one provider family whose `authEnvVar` is `ANTHROPIC_API_KEY` — are all
*direct-Anthropic* credential probes that check secret storage first:

| Reader | Verdict |
| --- | --- |
| `active-provider-resolver.ts:45` (`hasAnthropicApiKey`) | Probes for a direct-Anthropic key. A custom gateway key landing there was a false positive; removing the write is more correct. |
| `workspace-provider-profile-resolver.ts:101` (`resolveDirectApiKey`) | Same. |
| `keyless-api-key-auth-migration.ts:33` | Same — decides whether the `apiKey` auth method is keyless. |

## Out of scope (left to the redesign)

- `configureProxyProvider` (~L431-433) — writes a proxy-local **placeholder** token, not
  a real user secret. This is the original, lower-severity body of #1715.
- `local-native.strategy.ts` (~143-144, ~211-212) and `local-proxy.strategy.ts`
  (~91-92). The Ollama cloud-direct path at ~211-212 **does** write a real API key
  globally, but it is a distinct strategy with its own specs, so it is not the 1-2 line
  inclusion the brief allowed.
- The `llm:setApiKey` RPC handler also mutates `process.env['ANTHROPIC_API_KEY']`
  directly (pinned by `llm-rpc-app.handlers.spec.ts:442`) — another global real-key
  write outside this file.

## Fix 3 — ambient env captured once, so reconfiguring still works

`AuthManager.doConfigureAuthentication` snapshotted the three variables from
`process.env` and then called `clearAllAuthEnvVars()`, which **deletes** them from
`process.env`. The removed global write was what put them back, so without further
work a *second* `configure()` of an env-fallback provider would see an empty snapshot
and fail — regressing the very openclaw headless capability fix 1 preserves. First
configure succeeds, every provider switch or refresh afterwards fails.

Fixed inside `auth-manager.ts`, writing no globals:

- `ambientAuthEnv: AmbientAuthEnv | null` holds the values the host process was
  launched with.
- `captureAmbientAuthEnv()` fills it with `??=` on first use and returns a **copy**, so
  a strategy that mutates the `envSnapshot` it is handed cannot corrupt the capture for
  later configurations.
- `doConfigureAuthentication` takes its snapshot from that method.
- `clearAllAuthEnvVars()` also invokes the capture first. `clearAuthentication()` can
  run *before* any configuration and deletes the same three variables, so capturing
  only in `doConfigureAuthentication` would still lose the ambient values in that
  order.

Capturing once is sound **only because** fixes 1, 2 and 4 (plus #1582) mean Ptah no
longer writes these variables globally: whatever `process.env` holds before the first
wipe is purely shell-provided and cannot be a value Ptah round-tripped from an earlier
configuration.

### Direct-Anthropic path

This also repairs the same second-configure failure on the direct-Anthropic path. That
is a deliberate behavioural change: `auth-manager.spec.ts:754-770` pins only
single-configure behaviour and still passes untouched, and nothing in the suite pinned
the second-configure failure. The snapshot is built once in
`doConfigureAuthentication` for whichever strategy runs, so excluding the direct path
would mean adding branching to preserve a bug.

## Fix 4 — the Ollama Cloud key was written to the global env

Found by the independent code-logic review. `local-native.strategy.ts:211-212`
(`configureCloudDirect`) wrote the user's **real ollama.com API key** into
`process.env['ANTHROPIC_AUTH_TOKEN']`. Two consequences: it exported that key to every
spawned child process, and it left it in the environment where a later configuration of
a third-party provider with no stored key would read it from the snapshot as that
provider's bearer token — this PR's leak reached by another route.

Included because the brief allows a strategy outside `api-key.strategy.ts` when it
writes a real user key globally and the fix is 1-2 lines. Both lines deleted; the
`authEnv` writes stay. `local-native.strategy.spec.ts` pinned the `ANTHROPIC_BASE_URL`
write and was updated.

The daemon branch's placeholder write (~143-144) and `local-proxy.strategy.ts` stay with
the redesign — those are not real credentials.

## Fix 5 — a removed credential must not be resurrected from the capture

Raised by CodeRabbit on PR #1719 (thread `PRRT_kwDOPngTds7A3sCZ`, `auth-manager.ts:429`)
and confirmed valid. Fix 3's capture outlives the clean-slate wipe by design, but it
also outlived a *removal*: with a host launched as `ANTHROPIC_API_KEY=K`,
`llm:removeApiKey` deletes both credential slots and the live variable, yet cannot
touch the capture — so the next configuration authenticated from `K` after the user
removed the key. Before fix 3 the next snapshot was simply empty, so this is a
regression fix 3 introduced.

- `AuthManager.forgetAmbientCredential(names: readonly ProviderAuthEnvVar[])` drops the
  named credentials. It was first exposed through a local `IAmbientCredentialForgetter`
  interface; **superseded by fix 6**, which moved the contract into a port in the tokens
  library because a locally-declared interface still forced the handler to inject
  `SDK_AUTH_MANAGER`.
- A separate `forgottenAmbient` set — not just a delete on `ambientAuthEnv` — so a
  removal works whether it arrives **before** or **after** the first capture.
  `auth:deleteStoredKey` never touches `process.env`, so without the set a removal
  before any configuration would be re-captured later from the still-live variable.
- The parameter type is `ProviderAuthEnvVar` (`ANTHROPIC_AUTH_TOKEN |
  ANTHROPIC_API_KEY`), so `ANTHROPIC_BASE_URL` cannot be passed: it is routing, not a
  credential.
- `authEnv[name]` was cleared too, so the live session would stop using it immediately.
  **Reverted by fix 7** — that turned out to strip an unrelated active provider's
  credential.

Wired into both removal paths found by search: `llm:removeApiKey`
(`llm-rpc-app.handlers.ts`) and `auth:deleteStoredKey`
(`auth/api-key-methods.ts`). Each forgot `ANTHROPIC_API_KEY` for the direct provider and
`getProviderAuthEnvVar(providerId)` otherwise; **the `otherwise` branch is corrected by
fix 8**, because that default also swallowed ids that are not providers at all. An
invalid-params rejection forgets nothing.

`AuthManager` is a DI singleton (`register.ts:156-160`, `Lifecycle.Singleton`), so the
capture and its invalidation are process-wide — which is what makes the whole design
work.

### Known over-breadth, for the redesign

`ANTHROPIC_AUTH_TOKEN` is one shared variable across every bearer-keyed provider, so
removing the stored key for z-ai forgets the ambient token for requesty too. That is
the same single-shared-variable attribution problem as the residual risk below, and
scoping ambient credentials per provider belongs to the redesign. The alternative —
leaving the ambient token in place — would mean "authentication continues after a
successful removal", which is the defect being fixed.

## Fix 6 — the invalidation reaches the handlers through a port

Fix 5 made `SDK_AUTH_MANAGER` a **required** constructor dependency of `LlmRpcHandlers`
and `AuthRpcHandlers`, which live in the shared `rpc-handlers` library. CI caught it:
`test (shard 4/4)` on `063293eb17` failed in
`apps/ptah-electron/src/di/container.smoke.spec.ts` with *"Cannot inject the dependency
`ambientCredentials` at position #8 of `LlmRpcHandlers` constructor … Attempted to
resolve unregistered dependency token: `Symbol(SdkAuthManager)`"*.

The first attempt at a fix registered a stub for the token inside the smoke spec
(`2849f74f7d`). That was wrong and is reverted: it silenced the symptom and left a
shared handler library depending on the auth implementation.

Composition order was checked before choosing a design, and real boot was in fact safe
— `registerAuthProvidersServices` runs before the handlers in both hosts that register
them (ptah-electron `phase-2-libraries.ts:299` before `phase-4-handlers.ts:136`;
`cli-engine/container.ts:740` before `:1036`), and there is no VS Code host app. The
required injection was still wrong, because that is a property of the two hosts that
happen to exist today rather than of the library's contract.

- `auth-providers-tokens` owns `AmbientCredentialInvalidatorPort`
  (`ambient-credential-invalidator.port.ts`) and the
  `AMBIENT_CREDENTIAL_INVALIDATOR` token. That library is already the tokens-and-ports
  home (`provider-account-admission.port.ts`, `usage-profile-roots.port.ts`) and
  `rpc-handlers` already imported from it, so the dependency direction is unchanged.
- `registerAuthProvidersServices` binds the token with
  `{ useToken: AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER }` — an **alias**, not a second
  registration, so there is still exactly one capture. `register.spec.ts` asserts the
  token resolves to the *same* `AuthManager` instance, which is the property that would
  silently break if someone changed it to `useClass`.
- Both handlers inject it with `isOptional: true` and call it with `?.`. A host that has
  not bound it resolves the handler and loses only the invalidation, which is the
  pre-fix-5 behaviour. Each removal path has a test proving it still succeeds unbound.

A peer session proposed keeping the spec stub instead, on the grounds that
`AuthRpcHandlers` already injected `SDK_AUTH_MANAGER`. That premise did not hold:
`origin/main` contains no such injection in either handler, and
`git log -S"SDK_AUTH_MANAGER"` attributes it to `063293eb17` — this branch's own commit.
Recorded here because the argument is likely to recur.

## Fix 7 — forgetting a credential must not disturb the live AuthEnv

Raised by CodeRabbit on PR #1719 (thread `PRRT_kwDOPngTds7A5_Zo`) and confirmed valid.
`forgetAmbientCredential` also deleted the named variable from the shared live
`authEnv` (the singleton behind `getAuthEnv()`). Several providers are keyed by
`ANTHROPIC_AUTH_TOKEN`, and the method receives variable *names*, not provider ids — so
deleting the OpenRouter key while Z.AI was configured from its stored key named the same
variable and stripped Z.AI's live credential, leaving its `ANTHROPIC_BASE_URL` in place
and `configuredAuth` still pointing at it, with nothing on that path to reconfigure.

The method now touches the capture only. Blocking recapture is sufficient on its own:
the next configuration wipes `authEnv` wholesale in `clearAllAuthEnvVars()` and rebuilds
it from the snapshot the removal has already been applied to, so the removed credential
still cannot return. Narrowing the delete by comparing against `configuredAuth` was
rejected — it would have meant widening the signature to carry a provider id during a
security hotfix.

Note that this leaves a removed credential live in `authEnv` until the next
configuration. That is the pre-fix-5 behaviour, not a new gap, and whether a removal
should force a reconfigure belongs to the redesign.

## Fix 8 — forget only a credential attributable to a variable

Raised by CodeRabbit on PR #1719 (thread `PRRT_kwDOPngTds7A7jqD`) and confirmed valid;
another regression introduced by fix 5.

`getProviderAuthEnvVar` is `getAnthropicProvider(id)?.authEnvVar ??
'ANTHROPIC_AUTH_TOKEN'` (`provider-registry.ts:735-738`). That default is correct when
*configuring* a provider and wrong when *forgetting* one, because both removal methods
accept ids that are secret-storage slots rather than registry providers:
`AuthDeleteStoredKeySchema` (`auth-rpc.schema.ts:86-90`) admits `'anthropic'`,
`CODEX_API_KEY_PROVIDER_ID` and `ANTIGRAVITY_API_KEY_PROVIDER_ID`, and that file's own
comment (`:28-36`) states that the Codex App Server key and the Antigravity (agy) Gemini
key have no `AnthropicProvider` entry. `llm:removeApiKey` is looser still — its
`provider` parameter has no schema check, so any unknown string reached the default.

Deleting either key therefore called `forgetAmbientCredential(['ANTHROPIC_AUTH_TOKEN'])`
and, because `forgottenAmbient` is permanent for the process, stripped a shell bearer
token belonging to an unrelated provider — the very headless flow leak 1 preserved.

`resolveRemovedAmbientVar` (`handlers/auth/ambient-credential-removal.ts`) is shared by
both call sites rather than inlined twice, since the two handlers drifting is what
produced this:

- direct Anthropic -> `ANTHROPIC_API_KEY`
- a registry id keyed by `ANTHROPIC_AUTH_TOKEN` -> that variable, resolved through
  `getProviderAuthEnvVar` so an entry declaring no `authEnvVar` of its own resolves the
  way the configure path resolved it
- a registry id keyed by `ANTHROPIC_API_KEY` -> `null` (see below)
- anything else -> `null`, and the caller forgets nothing

Presence in the registry is the test; the default is unsafe only for ids that were never
providers.

### Fix 8b — a provider that cannot consume the variable must not forget it

Raised by CodeRabbit on the same PR (thread `PRRT_kwDOPngTds7A8u01`) against fix 8's own
new file, and confirmed valid.

A third-party provider may declare `authEnvVar: 'ANTHROPIC_API_KEY'` — the built-in
`claude-cli` entry does (`claude-cli-provider-entry.ts:29`), and a user-defined custom
entry can be keyed that way (`custom-provider-store`, settings fixtures). But leak 1's
guard (`api-key.strategy.ts:577-591`) refuses the ambient fallback for precisely that
case, so such a provider can **never** be configured from the ambient value. Returning
`ANTHROPIC_API_KEY` for it meant deleting its stored key permanently forgot direct
Anthropic's shell key — a credential the user never removed.

So a non-direct provider's variable is forgotten only when it is `ANTHROPIC_AUTH_TOKEN`.
The unifying rule across fixes 8 and 8b: **forget a variable only if this provider could
actually have been configured from it** — the same attribution principle as leak 1,
applied to removal instead of configuration.

One note for anyone extending this: `anthropic-api` looks like a counter-example but is
not reachable here. `ANTHROPIC_API_LANE_ENTRY` is deliberately absent from
`ANTHROPIC_PROVIDERS` and resolves only through `getPtahCliLaneProvider`, so
`getAnthropicProvider` returns undefined for it and `AuthDeleteStoredKeySchema` rejects
it. A first draft of the fix-8b test used that id and failed for this reason; it uses
`claude-cli` instead.

## Residual risk for the redesign

A shell `ANTHROPIC_AUTH_TOKEN` (e.g. a corporate gateway token) can still be picked up
by a third-party provider keyed to that variable. That is the preserved openclaw
capability and the generic-variable attribution problem at the same time; the
redesign's ambient-env policy (O-1/O-2) decides it. Noted in the PR body.

## Specs that pinned the old behaviour

From fixes 5-8, outside `api-key.strategy.spec.ts`:

- `container.smoke.spec.ts` — the `SDK_AUTH_MANAGER` stub added by `2849f74f7d` is
  reverted. The suite passes 101/101 with nothing registered for the port, which is what
  demonstrates fix 6 rather than masking it.
- Six `rpc-handlers` harnesses gained an `ambientCredentials` double
  (`auth-rpc.handlers.spec.ts`, `.check-connection`, `.key-hint`,
  `.delete-stored-key`, `llm-rpc-app.handlers.spec.ts`,
  `auth/api-key-methods.spec.ts`). Two also gained a `withoutAmbientCredentials`
  option, used by the port-unbound tests.
- `auth-manager.spec.ts` — nothing pinned the old behaviour, but the
  capture-across-reconfigure tests record `envSnapshot` values **at mock entry** rather
  than asserting on `mock.calls[n][0]` afterwards. A strategy double that mutates its
  snapshot otherwise makes the assertion read the mutated object; that produced a real
  false failure while writing these.

All the rest in `api-key.strategy.spec.ts`:

- `falls back to envSnapshot.ANTHROPIC_API_KEY as a last-resort source` — inverted to
  `refuses envSnapshot.ANTHROPIC_API_KEY for a bearer-token provider`, plus a second
  case for a custom bearer entry.
- Four global-write assertions (z-ai stored-key happy path, env-fallback path, custom
  Requesty passthrough, `ANTHROPIC_API_KEY`-keyed gateway) now assert the opposite via
  a shared `expectNoGlobalAuthEnvWrites()` helper.
- New `describe('global process.env is never written')` block seeds *foreign* sentinel
  values into `process.env` and asserts they survive, which catches a write that a
  `toBeUndefined` assertion would miss.
- The suite's `afterEach` blind-deleted the three variables, wiping a developer's real
  shell values for the rest of the worker. Now snapshot-and-restore, with an explicit
  clean slate in `beforeEach` so the assertions are deterministic on any machine.
