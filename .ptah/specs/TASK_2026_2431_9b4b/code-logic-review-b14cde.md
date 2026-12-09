# Code Logic Review - TASK_2026_2431_9b4b, PR #1742 (B14c / B14d / B14e)

Scope: `git diff origin/main...HEAD`, 75 files. Read in full: `auth-manager.ts`, `active-auth-env-store.ts`, `ambient-auth-scrub.ts`, `ambient-env-seed.ts`, `composite-ambient-credential-invalidator.ts`, `di/register.ts`, `provider-models.service.ts` (tier carrier), `sdk-model-service.ts` (fingerprint, cache, persistence), the strategy diffs, the reader diffs. Tests read for what they cover, not run.

| Metric | Value |
| --- | --- |
| Assessment | NEEDS_REVISION |
| Blocking | 0 |
| Serious | 1 |
| Moderate | 3 |

## Serious

### S1. `rev=` in the catalog fingerprint defeats the A->B->A catalog cache
- File: `libs/backend/agent-sdk/src/lib/helpers/sdk-model-service.ts:764-768` (key), `:803-816` (lookup), `:1202-1210`, `:984-993`, and `persistedCatalogKey` (`:~400`).
- Evidence: `authFingerprint()` now embeds `rev=${activeAuthView.revision()}`. `ActiveAuthEnvStore.publish()` bumps the revision on every configure and on every tier republish (`active-auth-env-store.ts:publish/drop/dropAll`). A->B->A therefore reads `rev=1`, `rev=2`, `rev=3`. Key A@1 is never reachable again.
- Consequence 1: for a persistable provider the return to A misses `modelsCache`, hits `restorePersistedCatalog` (the persisted key drops `rev`), marks the entry `restoredKeys`, and schedules a revalidation spawn (`:955-976`). `liveMemoryCatalog` returns null for restored keys (`:925-936`), so `getLiveSupportedModels` also refetches.
- Consequence 2: for a non-persistable provider (loopback proxy base URL, `isPersistableCatalogKey` false: OpenRouter, Codex, custom OpenAI lane) there is no persisted fallback, so every switch back and every same-provider reconfigure is a full SDK-bridge spawn.
- This is exactly the regression `sdk-agent-adapter.ts:695-705` (TASK_2026_353) documents as fixed ("alternating A/B/A paid three spawns for two providers"), and `invalidateForAuthChange` (`sdk-model-service.ts:~1930-1945`) still claims per-identity catalogs survive a switch.
- Also: `modelsCache`, `restoredKeys`, `revalidatedKeys`, `liveFetchedAt` gain one entry per revision and are never pruned except by `clearCache()`. A tier edit on a non-active provider (`notifyTiersApplied` fires for every `setModelTier`, `provider-models.service.ts:905`) republishes and bumps `rev` too.
- The rev is redundant: the key already carries every AuthEnv key that changes the answer (secret keys hashed). In-flight discard (`:1210`, `:993`) also now fires on any unrelated republish.
- Tests hide it: `sdk-model-service.spec.ts` harness mutates `h.authEnv` in place and only bumps `revision` through an explicit `republish()`, so the existing switch-back test never sees the real store's rev increments.
- Fix: drop `rev` from the in-memory key (keep a separate generation only for same-identity republish if a test really needs it), or key the in-memory map by `persistedCatalogKey(key)`. Add a test that runs real publish/publish/publish for A,B,A and asserts one spawn.

## Moderate

### M1. Active-view `null` is read as `{}`, which classifies as direct Anthropic
- Files: `session-history-reader.service.ts:~1313-1316`, `sdk-model-service.ts:540` (`NO_PUBLISHED_AUTH_ENV`), `config-rpc.handlers.ts`, `provider-rpc.handlers.ts`, `register-shared-rpc-handlers.ts:~140`, `model-resolver.ts`.
- The port contract (`active-auth-env-view.port.ts`) says `null` means unknown, never direct Anthropic, and a cost reader must label it `unreported`. Every reader coalesces to `{}`. `isDirectAnthropic({})` is true (no base URL), so after a failed or cleared configure the cost label and pricing hydration treat the session as direct Anthropic. This preserves the old empty-carrier behaviour (U-1), so it is not a regression, but the port doc and the readers disagree and the doc is the one a future reader will trust.

### M2. Process-wide seed changes benchmark and multi-container semantics
- `register.ts:180-185`: `sharedAmbientEnvSeed()` captures once per process, and `scrubAmbientAuthFromProcessEnv` runs on every `registerAuthProvidersServices` call. `cli-engine/container.ts:740` builds a container per run. Before, each `AuthManager` captured `process.env` itself, so a harness that sets `ANTHROPIC_*` between runs got the new value. Now a value set after the first container is ignored by the seed and then deleted from `process.env` by the scrub on the next register (seed still reports the old value, so the delete branch fires). I found no in-repo caller that sets these between runs; flag for the benchmark owner.

### M3. Active view keeps a removed ambient credential until the next configure
- `auth-manager.ts` `configuredProviderEnv` and the published view entry hold the key that `ApiKeyStrategy` took from the seed (`api-key.strategy.ts` env-fallback branch). `forgetAmbientCredential` reaches only the seed and the resolver cache (`register.ts:192-203`). Child envs are safe (composed from seed plus resolver, and `ambient-deletion.e2e.spec.ts` covers chat, one-shot and lane). The view readers (`getActiveProviderId`, catalog fingerprint hash of `ANTHROPIC_API_KEY`) still see it until a reconfigure. Same as the retired carrier, so not a regression; D-036 is met for spawns.

## Verified clean

- Active view values: `configuredEnv()` = `tierEnv` (all 12 tier keys incl. `_NAME`/`_DESCRIPTION`/`_SUPPORTED_CAPABILITIES`) overlaid by the strategy `providerEnv` (`auth-manager.ts:208-214`). Matches the old carrier key set. Proxy placeholder token and proxy URL come from `providerEnv`. `publish` drops empty strings (the proxy `ANTHROPIC_API_KEY: ''` marker), but no reader distinguishes `''` from absent (`getActiveProviderId`, `isDirectAnthropic` read base URL and token only).
- Tier republish: every `tierEnv` writer (`setModelTier`, `clearModelTier`, `applyPersistedTiers`) calls `notifyTiersApplied`; `AuthManager` subscribes in its constructor, skips while `configuredAuth` is null, and a configure publishes the tiers current at that time.
- Seed ordering: scrub runs right after `sharedAmbientEnvSeed()` captured (`register.ts:180-185`); nothing reads `process.env.ANTHROPIC_*` afterwards (grep clean). `composeChildEnv` re-adds ambient values from the seed only, so a forgotten name cannot return from `process.env`.
- `ANTHROPIC_BASE_URL` stays unforgettable: `AmbientEnvSeed.forgetAmbientCredential` skips it at runtime, the port type excludes it, `ProviderEnvResolver.forgetAmbientCredential` takes no names.
- Readers moved to the seed (`createAuthCredentialProbe`, `resolveDirectApiKey`, `provider-owner.resolver`, keyless migration) now honour a removal, which `process.env` could not.
- DI: `registerAuthProvidersServices` is called by Electron (`phase-2-libraries.ts:314`) and cli-engine (`container.ts:740`); there is no VS Code host app in `apps/`. View and seed are registered there before any consumer. No `SDK_AUTH_ENV` or `getAuthEnv` reference remains. No direct `new` of the changed constructors outside specs.
- Module boundary: `output-styles` already imported `auth-providers-tokens` before this change; the port moved into that lib.

## Edge cases

| Case | Handled | Concern |
| --- | --- | --- |
| Same-provider reconfigure while a session registers | YES | entry kept until the configure resolves |
| clearAuthentication mid-configure | YES | generation bump, `dropAll` |
| Failed configure after `switchActiveProvider` wrote tiers | YES | `configuredEnv()` returns empty while unconfigured |
| A->B->A catalog | NO | S1 |
| Credential removed, then refresh | YES (spawns) | M3 for view readers |
