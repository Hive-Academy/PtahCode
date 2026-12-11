# Code Logic Review — `TASK_2026_2428_322d` (commit `466a4c8196`, PR-3/B11)

## Summary

| Metric              | Value                                |
| ------------------- | ------------------------------------- |
| Overall score       | 7/10                                  |
| Assessment          | APPROVED                              |
| Blocking issues     | 0                                     |
| Serious issues      | 1                                     |
| Moderate issues     | 2                                     |
| Failure modes found | 3                                     |

## Five logic questions

### 1. How does this fail silently?

- `compose-child-env.ts:84-116` (`ambientNamesWithheld`) and `host-env-allowlist.ts` strip/restore correctly by evidence gathered below; no silent-success path found there.
- `ProviderEnvResolver.resolve()` (`provider-env-resolver.ts:108-156`) caches a **successful** resolution per `scope:providerId` key indefinitely (no TTL) until `invalidate()` is called. A tier-mapping change made by the user mid-session (`ProviderModelsService.applyPersistedTiers`, `provider-models.service.ts:1155`) does not call `ProviderEnvResolver.invalidate()` anywhere (confirmed by grep — no caller outside the explicit D-071 note). The chat child keeps receiving the env resolved at the start of the cached window; the user's save in settings reports success and nothing tells them the running session did not pick it up. See Failure mode 1.

### 2. What user action produces unexpected behaviour?

- A user who edits a provider's model-tier mapping (Settings → model tiers) while a chat session against that same provider is still open will see no effect until the session's cache entry is invalidated by something else (switching provider, reconfiguring credentials, or starting a new chat — `authScopeCacheKey` for `chat-session` is `sessionId:workspacePath`, so a new session gets a fresh key). Before this commit the chat env was rebuilt from `effectiveAuthEnv`/`buildTierEnvDefaults` on every query with no cache, so this is a new staleness window introduced by B11, not present in the one-shot/chat paths pre-PR.
- A user with no `AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER` registered (not a production path — verified `registerAuthProvidersServices` always registers it; the fallback is for minimal test containers) gets a warning log and the pre-B11 behaviour; this is intentionally conservative and not a defect.

### 3. What input data produces a wrong answer?

- None found that produces a *wrong* answer; the two D-057 spec cases (`compose-child-env.spec.ts`) and the manual trace of `ambientNamesWithheld` both check out: `fold()` is applied consistently to the resolved-name set and to each name tested, so no case-folding bug (verified by reading `ambientNamesWithheld` and `applyOver` together — both compute `fold` the same way, keyed off `platform === 'win32'`).
- `providerEnvStripSet()` (`host-env-allowlist.ts:162`) is asserted by its own spec to be a superset of the deleted `PROVIDER_IDENTITY_ENV_KEYS`/`CHAT_AUTH_KEYS` triple plus `ALL_TIER_ENV_KEYS` (doc comment at `host-env-allowlist.ts:147-153`, enforced in `host-env-allowlist.spec.ts`), so the "strictly stronger than `clearLeakedProviderIdentity`" claim in the one-shot comment (`sdk-query-runner.service.ts:818-825`) is backed by a real assertion, not just a comment.

### 4. What happens when a dependency fails?

- `resolveApiKeyProxyProvider` (`provider-env-resolver.ts:180-198`) throws a `ProviderAuthError` naming the provider when the Sakana-style proxy binding is missing or not running, and `resolveUncached`'s dispatch (`:287-294`) checks `apiKeyProxyBindingFor(providerId)` **before** falling through to `resolveThirdPartyApiKey`, so a stopped proxy cannot silently fall back to a direct (and wrong) connection for the same provider — confirmed by reading the full `if/return` chain, there is no later branch that re-reaches `resolveThirdPartyApiKey` for a provider that matched a binding.
- `providerEnvResolver.resolve()` failures are never cached (`provider-env-resolver.ts:142-154`, the `.catch` deletes only the resolver's own pending entry), so a user fixing a missing credential and retrying is not permanently blocked by a cached rejection.

### 5. What is missing that the requirements never mentioned?

- No metric/log fires when a cached `ProviderEnvResolver` entry silently serves a stale tier mapping (see Failure mode 1) — there is no way to observe this in production telemetry; it would present as "the model tier change didn't take" with no correlated log line.
- `scheduleProvenance` (`sdk-query-runner.service.ts:866`) still reports the provenance snapshot's `resolvedProviderId` from `getActiveProviderId(authEnv)` (the raw/legacy `AuthEnv`), not from `resolvedProviderEnv.vars`. For the normal paths these should agree, but for the Sakana-misidentification case this PR exists to fix, the provenance tap could still report "anthropic" for a Sakana-routed one-shot because it reads the old `authEnv`-derived heuristic rather than the corrected resolution — worth a follow-up, not blocking since it is telemetry, not auth routing.

## Failure modes

### 1. Stale tier env after mid-session tier-mapping change

- Trigger: user changes a provider's model-tier mapping in Settings while a chat session (or an in-flight one-shot scope, less likely given one-shot's short life) against that provider is open.
- Symptom: the running session's child process keeps using the previously-resolved `ANTHROPIC_DEFAULT_*_MODEL` values; the Settings save reports success with no indication the live session is unaffected.
- Evidence: `provider-env-resolver.ts:108-171` (cache keyed `scope:providerId`, invalidated only by `invalidate()`/`forgetAmbientCredential()`); `provider-models.service.ts:1155-1176` (`applyPersistedTiers` has no call to the resolver); `register.ts:194-205` (fan-out invalidator wires `AuthManager` + `AmbientEnvSeed` + `ProviderEnvResolver`, but `ProviderModelsService` is not one of the three fan-out sources, and the commit message / D-071 explicitly confirms this gap is deliberate).
- Current handling: deliberately left unwired, documented as D-071, reasoned as a constructor-injection cycle risk. I verified this reasoning is real: `ProviderEnvResolver`'s own constructor injects `ProviderModelsService` directly (`provider-env-resolver.ts:96`), so wiring the reverse edge (`ProviderModelsService` calling `ProviderEnvResolver.invalidate()`) would be a genuine DI cycle, not an assumed one.
- Recommendation: the deferral is defensible given the cycle, but it should be tracked as a known-gap item (e.g., resolve the cycle via a thin invalidation-only port that `ProviderModelsService` can depend on without pulling in the rest of `ProviderEnvResolver`, mirroring how `AmbientCredentialInvalidatorPort` already decouples the credential-removal case). This is a real, user-visible regression surface introduced by adding caching where none existed before; it should not be left as a silent permanent gap.

### 2. Provenance tap can misreport provider identity for the same bug class this PR fixes

- Trigger: a one-shot/chat run against a loopback-proxy-backed provider (Sakana) that this PR's resolver now correctly routes and labels.
- Symptom: `ModelDispatchProvenance.resolvedProviderId` (consumed by telemetry/debugging) can still read "anthropic" because `scheduleProvenance` derives it from `getActiveProviderId(authEnv)` rather than the corrected `resolvedProviderEnv.vars`/`providerId`.
- Evidence: `sdk-query-runner.service.ts:666-696` (`scheduleProvenance`) and its call site at `:866`, which passes `authEnv` (the pre-fix carrier), not `resolvedProviderEnv`.
- Current handling: unchanged by this commit (not part of the diff), so it predates B11, but B11's whole point is correcting this exact misidentification for the *auth env*; the provenance/telemetry path was not brought along.
- Recommendation: low priority — flag as follow-up so telemetry does not contradict the now-correct auth routing.

### 3. One-shot/chat fallback branch (no `IProviderEnvResolver` registered) treats the entire `effectiveAuthEnv`/`authEnv` as "resolved", which also re-admits the old misidentification heuristic

- Trigger: a container that does not register `SDK_PROVIDER_ENV_RESOLVER` (by code comment, never a real host, but is exercised by minimal test doubles and, if a future DI wiring regresses, silently by production too since the inject is `isOptional: true`).
- Symptom: falls back to `authEnvProviderId(authEnv)` for provider identification — the exact heuristic this PR fixes for Sakana — with only a warning log, no hard failure.
- Evidence: `sdk-query-options-builder.ts` fallback branch (`resolvedProviderEnv = { providerId: authEnvProviderId(effectiveAuthEnv), ... }`) and the mirrored one-shot fallback at `sdk-query-runner.service.ts:721-735`.
- Current handling: logged warning only; by design this is meant to be unreachable in production.
- Recommendation: acceptable as designed (test-double compatibility), but because it is silent beyond a log line, a di-lint or startup assertion that `SDK_PROVIDER_ENV_RESOLVER` is registered in any real host composition root would remove the "if it ever regresses" risk entirely. Not blocking.

## Blocking issues

None found.

## Serious issues

### Mid-session tier-mapping changes go stale under the new per-scope cache

- File: `libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts:108-171`, `libs/backend/auth-providers/src/lib/provider-models.service.ts:1155`
- Scenario: see Failure mode 1.
- Impact: a user-facing settings change silently stops applying to a running session; indistinguishable from "it didn't save" without reading logs.
- Fix: track as an explicit follow-up (not this PR's scope per D-071, but it is new behavior this PR introduces by adding caching where there was none, so it should not be closed as "by design" without a tracked ticket).

## Moderate and minor issues

- `sdk-query-runner.service.ts:866` — provenance's `resolvedProviderId` is derived from the pre-fix `authEnv` heuristic, not the corrected resolution (Failure mode 2). Moderate.
- The `isOptional: true` fallback branches in both `sdk-query-options-builder.ts` and `sdk-query-runner.service.ts` silently reintroduce the exact misidentification bug being fixed if the resolver registration ever regresses, with only a `logger.warn` (Failure mode 3). Moderate.

## Data flow

1. `runOneShot`/chat query entry → `resolveOneShotProviderEnv()` / inline chat-scope resolution computes `providerId` preferring `input.auth?.providerId` / `IAuthEnvProvider.resolveActiveAuth[ForPath]()` over `authEnvProviderId()` — OK, verified order of preference matches the stated fix.
2. `IProviderEnvResolver.resolve(scope)` → cooldown check (always live) → cache lookup by `scope:providerId` → `resolveUncached` dispatch: proxy-backed (never cached) → api-key-proxy-binding (Sakana) → local-native → third-party api-key — OK, verified no fallthrough from the proxy-binding branch to the direct third-party branch.
3. `composeChildEnv(hostEnv, ambientSeed, resolved)` → step 1 strip (verified superset by spec) → step 2 restore from `AmbientEnvSeed` only, never live `process.env` (verified: the only `process.env` reads near this call are for the unrelated `SDK_FIRST_BYTE_TIMEOUT_ENV` key, which `firstByteTimeoutEnv` extracts and nothing else) → step 3 apply `resolved.vars` last — OK, matches the documented precedence and R-G1 holds.
4. Cached resolution persists for the scope's lifetime — gap: no invalidation on tier-mapping change (Failure mode 1).
5. `AuthManager.doConfigureAuthentication` successful branch invalidates the resolver (`auth-manager.ts:411-414`) and the `CompositeAmbientCredentialInvalidator` fans out to `AuthManager` + `AmbientEnvSeed` + `ProviderEnvResolver` on credential removal (`register.ts:194-205`) — OK, verified wiring is real, not just commented.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| R-G1: step 2 never reads live `process.env` | COMPLETE | None found |
| Sakana/proxy routing never falls through to direct connection | COMPLETE | None found |
| Chat/one-shot providerId fallback ordering is safe in production | COMPLETE | `authEnvProviderId()` fallback is reachable only in non-production test doubles per code comments; verified no production registration path skips `SDK_PROVIDER_ENV_RESOLVER` |
| One-shot synchronous-ordering (`scheduleProvenance` vs `queryFn`) preserved | COMPLETE | Verified `buildOneShotOptions` and `launch()` contain no `await` between the `queueMicrotask` call and `queryFn()` |
| D-057 tier-withholding narrowing correct for both branches | COMPLETE | Both spec cases pass by inspection of `ambientNamesWithheld`; fold applied consistently |
| Circular-DI claim for D-071 | COMPLETE (claim verified true) | The deferred wiring is a real logic gap (Failure mode 1), not just a DI constraint; recommend tracking it |

Implicit requirements not addressed: an invalidation path for tier-mapping changes against an open chat/one-shot scope (new gap introduced by caching); provenance-tap alignment with the corrected provider identity.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Proxy down for Sakana-style provider | YES | Throws `ProviderAuthError`, never falls back to direct | None |
| Concurrent resolve() calls for same scope | YES | Caches the pending promise, not the value | None |
| Failed resolution retried | YES | Only the failing entry is dropped from cache | None |
| Tier mapping changed mid-session | NO | No invalidation path | Stale env for the rest of the session (Failure mode 1) |
| Credential reconfigured for same provider id | YES | `AuthManager.doConfigureAuthentication` invalidates on every successful configure | None |
| Windows case-variant env names (`Path`/`PATH`) | YES | `fold()`/`applyOver` dedupe by uppercased name on win32 | None |
| Resolver not registered (test double) | YES | Falls back to pre-B11 behaviour with a warning | Silent if it ever regressed in production (Moderate) |

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: the newly introduced per-scope cache in `ProviderEnvResolver` has no invalidation hook for model-tier changes, so a user's tier-mapping edit can silently stop applying to an already-open chat/one-shot session until something else (provider switch, credential reconfigure, new session) happens to clear that cache entry.
- What a robust implementation would add: (1) a narrow invalidation port `ProviderModelsService` can depend on without creating the DI cycle, so tier changes propagate to open sessions; (2) a provenance-tap fix so telemetry reports the corrected provider identity rather than the pre-fix heuristic; (3) a startup/DI-lint assertion that `SDK_PROVIDER_ENV_RESOLVER` is always registered in a real host, converting the "should never happen" fallback into a hard failure rather than a silent downgrade.
