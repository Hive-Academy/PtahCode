# Survey A: libs/shared + libs/backend/auth-providers (flatten provider ids)

Read-only. Paths are relative to the worktree root. Line numbers come from the worktree HEAD.

Classification key:

- (a) must change to emit or accept the new id (`claude-cli` for the CLI login)
- (b) stays `anthropic` = API key only
- (c) treat both ids the same (catalogue / model / tier / quota use)
- (d) auth-METHOD use of `'claudeCli'` (no change)
- (v) vendor/billing "Claude" id. A different concept, leave alone, but check it.

Registry facts that decide most rows:

- `anthropic` is NOT in `ANTHROPIC_PROVIDERS`. `getAnthropicProvider('anthropic')` is `undefined`.
- `claude-cli` IS in the registry (`provider-registry.ts:244`): `nativeAuth: true`, `authType: 'none'`, `baseUrl: ''`, `defaultTiers` = concrete Claude ids.
- `resolveStrategy('thirdParty', claude-cli entry)` returns `'cli'`.
- `ProviderEnvResolver` and `ProviderAuthResolver` already handle `claude-cli` generically through that strategy (empty env), with no special-casing.

---

## 1. libs/shared (non-spec)

| file:line | what the code does | class | notes / risk |
|---|---|---|---|
| `providers/provider-registry.ts:294` | `export const ANTHROPIC_DIRECT_PROVIDER_ID = 'anthropic'`. The doc comment says "OAuth/API key". | (b) | Update the comment: API key only. Also the natural home for a new `isClaudeCatalogueProviderId()` / `toCatalogueProviderId()` helper. |
| `providers/provider-registry.ts:331` | `isBuiltInProviderId`: `id === ANTHROPIC_DIRECT_PROVIDER_ID \|\| id === ANTHROPIC_API_LANE_ENTRY.id`, then a registry scan. | (b) | `claude-cli` is already reserved through the registry scan. No change needed. |
| `providers/provider-registry.ts:265` | `AnthropicProviderId` union already includes `'claude-cli'` and excludes `'anthropic'`. | (b) | Nothing to do. Do NOT add `'anthropic'` to the union: it feeds `SdkProviderId` in the matrix. |
| `providers/provider-registry.ts:681` | `providerRuntimeFor(id)` returns `'claude-sdk'` for both ids. | (c) | Already fine for both. |
| `providers/provider-registry.ts:715` | `getProviderBaseUrl(id)` falls back to the OpenRouter URL for an unknown id such as `'anthropic'`. For `claude-cli` it returns `''`. | (b)/(c) | Existing quirk: callers must not ask for the base URL of `anthropic`. `''` is correct for `claude-cli`. |
| `providers/provider-registry.ts:730` (`getProviderAuthEnvVar`) | Falls back to `ANTHROPIC_AUTH_TOKEN` for an unknown id. | (b) | `anthropic` would get `ANTHROPIC_AUTH_TOKEN` through this fallback. Direct-API-key code paths must keep using the explicit `ANTHROPIC_API_KEY`. |
| `providers/background-role-matrix.ts:64` | `SDK_CELLS['claude-cli'] = SDK_CELL`. The matrix is keyed by `claude-cli`. | (c) | Matrix keyed by `claude-cli` is the target shape. |
| `providers/background-role-matrix.ts:212-216` | `toBackgroundMatrixProviderId`: `anthropic \|\| apiKey \|\| claudeCli` maps to `'claude-cli'`, anything else is unchanged. | (c) | Keep. It must keep mapping `anthropic` too, because `getBackgroundRoleCell(role, 'anthropic')` is `undefined`. Add the helper here or reuse it. The `claude-cli` input already passes through unchanged. Callers that skip this mapping are a trap (see section 6). |
| `providers/background-admission.ts:219` | `TEST_BACKGROUND_ADMISSION_AGREEMENT.providers.sdk = 'claude-cli'` (spec fixture exported from prod code). | (c) | Already `claude-cli`. |
| `providers/cli-setup-catalog.ts:16,117,441` | The CLI setup catalogue is keyed by `claude-cli`, for installer and start commands. | (b)/(c) | Not an auth id. The `claude-cli` tile keeps this. No change. |
| `providers/entries/claude-cli-provider-entry.ts:26` | The registry entry `id: 'claude-cli'`, with `defaultTiers` opus/sonnet/haiku = concrete ids (`claude-opus-5-5` etc). | (c) | Today direct-Anthropic (`anthropic`) has NO `defaultTiers` and uses bare aliases. Once `claude-cli` is the active id, `resolveEffectiveTiers('claude-cli')` yields concrete dated ids. See trap T3. |
| `providers/entries/anthropic-api-lane-entry.ts:2,12` | `anthropic-api` (a lane entry) reuses `CLAUDE_CLI_PROVIDER_ENTRY.defaultTiers`. | (b)/(c) | Separate id (`anthropic-api`). Not part of the flatten. |
| `providers/usage-attribution.ts:22-25` | `USAGE_PROVIDER_ALIASES`: `claude`, `claude-cli`, `claude-code`, `claude-subscription` all map to `'anthropic'` (canonical vendor id for usage rows). | (v) | A vendor id, NOT the auth provider id. It must stay: it is what lets `claude-cli` rows and `anthropic` rows land in one usage row. After the flatten, API-key and subscription usage still merge here. Do NOT "flatten" this map. |
| `providers/usage-attribution.ts:36` | `vendorFromModel` returns `'anthropic'`. | (v) | Same as above. |
| `types/auth-strategy.types.ts:27,69` | `LegacyAuthMethod = 'apiKey' \| 'claudeCli' \| 'thirdParty'`; `resolveStrategy`: `claudeCli` gives `'cli'`. | (d) | No change. |
| `types/auth-strategy.types.ts:93-117` | `normalizeAuthMethod`: raw `'claudeCli'` or `'claude-cli'` gives `'claudeCli'`. | (d) | The method spelling `claude-cli` is accepted as an auth METHOD, not a provider id. Keep. |
| `types/rpc/rpc-auth.types.ts:13` | `AuthMethod = 'apiKey' \| 'claudeCli' \| 'thirdParty'`. | (d) | No change. |
| `types/rpc/rpc-auth.types.ts:211,266` | Comment about `claude-cli` ("Claude (Subscription)") and the `claudeCliInstalled` flag. | (d) | Docs only. |
| `types/rpc/rpc-auth.types.ts:370` | `AuthCheckConnectionParams.providerId` comment: "a registry id, a custom entry id, or `'anthropic'`". | (b) | The RPC contract treats `'anthropic'` as the API key. This matches the target. Verify the handler (outside this survey) does not pass `claude-cli` into the API-key check. |
| `types/rpc/rpc-providers.types.ts:378,419` | `LlmProviderName` includes `'anthropic'`; a comment gives it as an example. | (b) | API-key provider name for `llm:` key RPCs. Fine. |
| `types/ai-provider.types.ts:43,527,539` | `ProviderId` union `'claude-cli' \| 'vscode-lm' \| 'ptah-cli' \| 'codex-app-server' \| 'provider-session'`. | (NA) | This is a chat-ADAPTER id (runtime kind), a separate namespace. Do not conflate it. No change. |
| `utils/pricing.utils.ts:457,515` | `pricingProvider?: 'anthropic'` selects the Anthropic rate card. | (v) | Billing vendor, not the auth id. |
| `utils/pricing.utils.ts:600-694` | `ContextCapacityRoute.providerId` / `getDiscoveredContextWindow(model, providerId)`: context windows are keyed per provider id. | (c) | Trap T6: windows are registered under whichever id `ProviderModelsService.recordContextWindows` uses. If the route's `providerId` is `claude-cli` while the catalogue registered under `anthropic` (or the reverse), capacity becomes `unknown`. |
| `utils/pricing-model-inventory.ts:40`, `anthropic-rate-card.ts:49`, `cache-creation-pricing.utils.ts:10`, `pricing.utils.ts:276` | `'anthropic'` as the pricing vendor key. | (v) | Not a provider id for auth. |
| `providers/provider-registry.ts:80,84,308` and `entries/anthropic-api-lane-entry.ts:18` | `modelsAuthScheme: 'anthropic'` and `CUSTOM_PROVIDER_LANES = ['anthropic','openai']`. | (NA) | Unrelated string namespaces (wire scheme / lane type). Do not touch. |

### libs/shared spec files

- `providers/anthropic-api-lane-entry.spec.ts:3,40,50`: asserts `getAnthropicProvider(ANTHROPIC_DIRECT_PROVIDER_ID)` is `undefined` and that it is a built-in id. Still true, keep as is (b).
- `providers/background-role-matrix.spec.ts:99-108`: loops aliases `['anthropic','apiKey','claudeCli','claude-cli']` and expects `'claude-cli'`. Keep. It documents the helper contract that all four map the same.
- `providers/background-admission.spec.ts:86`: matrix `['claude-cli']` cell. Unchanged.
- `providers/cli-setup-catalog.spec.ts:85,143,157`: `claude-cli` catalogue entry. Unchanged.
- `providers/provider-session-registry.spec.ts:47,56`: `planOwnerProviderId('anthropic')` stays `'anthropic'`; `claude-cli` unknown to session. Unchanged.
- `types/auth-strategy.types.spec.ts:5,11,47-62,194-199,235-239,258,272-288`: `resolveStrategy('claudeCli', ...)` gives `'cli'`; `normalizeAuthMethod` gives `'claudeCli'`. This is the (d) category; it also asserts that the "persisted claude-cli tile state (`thirdParty` + `claude-cli`) resolves to `cli`" (line 286). Unchanged, and it is the template for the new flat state.
- `types/ai-provider.types.spec.ts:29,63,125,126`: `ProviderId` adapter namespace. Unchanged.
- `types/provider-account.schemas.spec.ts:126`: `claude-cli` listed as an invalid account provider (`it.each(['openai','','claude-cli'])`). Check intent: account bindings reject `claude-cli`. Review if account binding schemas should accept it (see T9).
- `utils/plan-limits/owner-display.spec.ts`, many lines: owner keys of the form `claude-cli#account:...` (a plan-limit owner key namespace). Unchanged.
- `types/provider-account-binding.spec.ts:24`, `types/provider-profile.types.spec.ts:7,43`, `types/session-runtime*.spec.ts`, `types/rpc/rpc-analytics.types.spec.ts:74,86`, `types/rpc/rpc-setup-generation.contract.spec.ts` (7 places), `utils/plan-limits/evidence-precedence.spec.ts:189`, `utils/plan-limits/lane-state.spec.ts:94`, `utils/pricing*.spec.ts`: use `'anthropic'` as a fixture provider id or a pricing vendor. Unchanged, but see T8 for `rpc-setup-generation.contract.spec.ts` (`effectiveProvider: 'anthropic'`).

---

## 2. libs/backend/auth-providers (non-spec)

### auth/active-provider-resolver.ts

| line | what | class | notes |
|---|---|---|---|
| 8 | imports the const | | |
| 61,65,111 | `unconfiguredAuthMethod = 'claudeCli'`, doc | (d) | |
| 126 | `claudeCliConnected` probe key | (d) | |
| 160-168 `toActiveAuth` (165-166) | `if (apiKey or claudeCli) return { authMethod, providerId: ANTHROPIC_DIRECT_PROVIDER_ID }` | (a) | **Core change.** `apiKey` keeps `anthropic`; `claudeCli` returns `providerId: 'claude-cli'` (use a constant, e.g. `CLAUDE_CLI_PROVIDER_ID`). |

### auth/auth-manager.ts

| line | what | class | notes |
|---|---|---|---|
| 54 | import | | |
| 73 | `method: 'apiKey' \| 'claudeCli' \| 'thirdParty'` type | (d) | |
| 593-598 `resolveProviderAndStrategy` | `claudeCli` returns `{ providerId: ANTHROPIC_DIRECT_PROVIDER_ID, strategyType: 'cli' }` | (a) | Change to `'claude-cli'`. It must stay in lockstep with `ActiveProviderResolver.toActiveAuth`. `configuredAuth` is compared against it (see T1). |
| 600-605 | `apiKey` returns `anthropic` | (b) | |
| 250-264 | `operationContext?.providerId ?? resolved.providerId`; `providerId !== resolved.providerId` then `resolveStrategy('thirdParty', getAnthropicProvider(providerId))` | (c) | With `claude-cli` as the resolved id the lookup finds the registry entry, so the strategy is `cli`. Check `isNativeRuntimeAuthIntent(providerId, ...)`. |
| 461,469-471 | `this.configuredAuth = { authMethod, providerId }`, `activeAuthEnvView.publish/drop(providerId)` | (a) | The env view is keyed by providerId. Existing consumers that read `activeView.get('anthropic')` for CLI auth would now read `claude-cli`. |
| 416-417 | `activeAuthEnvView.drop(previousProviderId)` on switch | (a) | Switching `anthropic` -> `claude-cli` now drops the old entry (before, both methods shared one key, so no drop happened). Verify no stale `anthropic` view remains after switching to the CLI. |

### auth/workspace-provider-profile-resolver.ts

| line | what | class | notes |
|---|---|---|---|
| 57 | import | | |
| 137-152 `isSetupModelIdForAuth` | `authMethod === 'claudeCli' \|\| 'apiKey'` accepts tier alias | (d)/(c) | Keyed on auth method, so no change. |
| 508-575 `resolveProviderProfileForWorkspace` | `expectedProviderId` vs `active.providerId` then `rejectStoredProviderMismatch`; `shared.providerId === active.providerId` | (a) | See T1 and T2. |
| 421-425 `resolveExecutionProfile` | `existingIdentity.providerId` vs `active.providerId` | (a) | **Resume trap T2**: persisted sessions stored with `anthropic` for CLI login. |
| 577-584 `buildProfileForPath` | `buildProfile(await resolveAuthForPath(path), ...)` | (a) | Inherits the id from `ActiveProviderResolver`. |
| 601-609 `buildProfileForProvider` | `buildProfile({ authMethod: 'thirdParty', providerId }, ...)` | (c)/(a) | Pinned job `providerId`. A pinned `claude-cli` today falls through `buildProfile` to `buildDirectThirdPartyProfile` (`authType: 'none'` branch: it sets `ANTHROPIC_AUTH_TOKEN=OLLAMA placeholder`, which would break the ambient login). Needs a `nativeAuth` branch, see T4. |
| 634-710 `buildSetupProfile` | `claudeCli` returns `{ providerId: ANTHROPIC_DIRECT_PROVIDER_ID }` at 669 | (a) | Emit `claude-cli`. |
| 683 | `apiKey` returns `anthropic` | (b) | |
| 693-708 (native-auth third-party branch) | `provider.nativeAuth === true` yields `providerId: ANTHROPIC_DIRECT_PROVIDER_ID` (703), for the persisted `thirdParty`+`claude-cli` tile | (a) | Emit `claude-cli` here too (`providerId` is the registry id). Today this branch RENAMES the CLI tile to `anthropic`. After the flatten it should keep `providerId` as it is. |
| 893-898 `providerDisplayName` | `authMethod === 'claudeCli'` gives "the Claude CLI login" | (d) | Could use the registry name for `claude-cli`. Optional. |
| 900-925 `buildProfile` | `claudeCli` calls `buildNativeAnthropicProfile`; `apiKey` calls `buildDirectApiKeyProfile`; else registry lookup. | (a)/(d) | No `nativeAuth` branch for a `thirdParty`+`claude-cli` state (T4). |
| 981-993 `buildNativeAnthropicProfile` | `providerId: ANTHROPIC_DIRECT_PROVIDER_ID` (988) | (a) | **Emit `claude-cli`.** |
| 1006-1018 `buildDirectApiKeyProfile` | `providerId: ANTHROPIC_DIRECT_PROVIDER_ID` (1011) | (b) | |
| 1020 | doc: `lane: 'anthropic'` | (NA) | custom lane type, unrelated. |

### auth/workspace-llm-resolver.ts

| line | what | class | notes |
|---|---|---|---|
| 37 | import | | |
| 204 `resolveBackgroundForPath` | `profile.providerId !== providerId` throws `BackgroundRunError('auth')` | (a) | **Critical.** The profile id comes from `buildNativeAnthropicProfile`; `providerId` from `ActiveProviderResolver`. They must both be `claude-cli`, or every CLI background run fails with `auth` (T1). |
| 222-229 `selectBackgroundModel` | default `authMethod`: `apiKey` gives `apiKey`; `claudeCli` or `claude-cli` gives `claudeCli`; else `thirdParty` | (d)/(c) | Already accepts `claude-cli` as a providerId and maps to the auth method. Keep. |
| 233 | `tierProviderId = authMethod === 'thirdParty' ? providerId : ANTHROPIC_DIRECT_PROVIDER_ID` | (c) | This IS the "catalogue provider" mapping. With authMethod `claudeCli` it gives `anthropic` tiers (no `defaultTiers`, bare alias). Keep it keyed on authMethod, or replace with the catalogue helper (both ids give the `anthropic` catalogue). |
| 241 | `if (tierProviderId === ANTHROPIC_DIRECT_PROVIDER_ID) return alias` | (c) | Same as above. |
| 278 | `isBackgroundModelOffered`: `['apiKey','claudeCli','claude-cli', ANTHROPIC_DIRECT_PROVIDER_ID].includes(providerId)` gives `isClaudeModel(model)` | (c) | Already treats all four the same. Replace with the catalogue helper. |
| 601-603 `resolveUnsetSetup` | `catalogueProviderId = authMethod === 'thirdParty' ? providerId : ANTHROPIC_DIRECT_PROVIDER_ID` | (c) | Keyed on authMethod. A `thirdParty`+`claude-cli` state would get catalogue `claude-cli` (registry defaultTiers) instead of the `anthropic` one. |
| 633-636 | `catalogueProviderId === ANTHROPIC_DIRECT_PROVIDER_ID && isSetupModelIdForAuth(...)` keeps the alias | (c) | Compares the catalogue id to `anthropic`. If the catalogue id can become `claude-cli`, this misses the alias path (T3). |
| 745-747 `resolveSetupFollowWithModel` | same `catalogueProviderId`; `isDirectAnthropic = catalogueProviderId === ANTHROPIC_DIRECT_PROVIDER_ID` | (c) | Same. |
| 898-935 `resolveSetSetup` mapping | `provider === 'claudeCli'` maps to `{claudeCli, anthropic}` catalogue `anthropic` (902-910); `provider === 'claude-cli'` maps to `{ authMethod: 'claudeCli', providerId: ANTHROPIC_DIRECT_PROVIDER_ID }`, catalogue `'claude-cli'` (911-925); `apiKey` to `{apiKey, anthropic}`; `provider === ANTHROPIC_DIRECT_PROVIDER_ID` gives `direct-disambiguate` (934-938) | (a)/(c) | Change `activeAuth.providerId` for both claudeCli rows to `claude-cli`. **Decide `provider === 'anthropic'` semantics.** It is API-key-only now, so the `direct-disambiguate` branch (which falls back to the CLI login) conflicts (T5). |
| 961-967 | `directAnthropic = claudeCli \|\| claude-cli \|\| apiKey \|\| anthropic` gives tier-alias admission | (c) | Replace with the catalogue helper; all four are treated the same. |
| 1040-1080 `disambiguateDirectAnthropic` | prefers the workspace's direct method; returns `{ authMethod, providerId: ANTHROPIC_DIRECT_PROVIDER_ID }` (1071) for BOTH methods | (a) | Return `claude-cli` when the method is `claudeCli`. |
| 1045 | doc about stored `anthropic` | | Update. |
| 333-350 `resolveForPath` | `providerId` from `resolveActiveAuthForPath`; `thirdParty = authMethod === 'thirdParty'`; `catalog = thirdParty ? getCachedModelIds(providerId) : null`; settings key via `resolveAuthProviderKey(authMethod, providerId)` | (d)/(c) | Settings keys use the auth METHOD (`provider.claudeCli.selectedModel`), not the provider id. So the flatten changes nothing there. Still `thirdParty`-only catalogue use: fine. |
| `cooldownFor(profile.providerId)` / `assertBackgroundQuota(providerId)` (296-307, ~1085) | Quota store keyed by provider id | (c) | If quota 429s are recorded under `anthropic` (by the SDK query runner or similar, outside this survey) while the checks read `claude-cli`, cooldowns never trigger (T7). |

### auth/background-target-resolver.ts

| line | what | class | notes |
|---|---|---|---|
| 17 | import | | |
| 43-47 `isKnownProvider` | `anthropic \|\| apiKey \|\| claudeCli \|\| getAnthropicProvider(id)` | (a)/(c) | `claude-cli` is known via the registry. Keep `apiKey`/`claudeCli` only if legacy pins are still accepted. |
| 146-148 `resolveSetupTarget` | `quotaProvider = ['claudeCli','claude-cli','apiKey'].includes(providerId) ? ANTHROPIC_DIRECT_PROVIDER_ID : providerId` | (c) | **Folds the CLI id to `anthropic` for the quota check.** Must be one quota key. Decide the canonical quota id and use the same one in `cooldownFor` and in the recorder (T7). |
| 149-151 | `toBackgroundMatrixProviderId(providerId)` | (c) | Already handles all of them. |
| ~160-170 | `providerRuntimeFor(providerId)`; `isBackgroundModelOffered(providerId, ...)` | (c) | Fine. |

### auth/provider-auth-resolver.ts (one-shot isolated auth)

| line | what | class | notes |
|---|---|---|---|
| 13 | import | | |
| 176-178 `resolveIsolatedAuth` | `anthropic \|\| apiKey` calls `resolveDirectAnthropic` | (b) | Stays: API key. |
| 179-181 | `providerId === 'claudeCli'` calls `resolveCli` | (a)/(d) | This `claudeCli` is a provider-id-shaped spelling of the method. Add/keep acceptance of `claude-cli` (it already works via the generic strategy path at 184-187: `resolveStrategy('thirdParty', claude-cli) = 'cli'`). Decide whether to keep `'claudeCli'` as a legacy pinned id. |
| 254-266 `assertKnownProvider` | skips `anthropic`, `apiKey`, `claudeCli`; others must be in the registry | (a)/(c) | `claude-cli` passes via the registry. OK. |
| 274-283 `resolveDirectAnthropic` | throws `ProviderAuthError(ANTHROPIC_DIRECT_PROVIDER_ID, 'Anthropic API key is not configured.')` | (b) | |
| 606-620 `buildDraftOverride` (`case 'apiKey'`) | `anthropic \|\| apiKey` is the direct key draft | (b) | API key draft verification stays. |
| 140-172 `resolve()` and `requested === activeProviderId` | active provider id equal to the requested one returns `null` (ride the active) | (c) | Active id for the CLI becomes `claude-cli`, so `resolve('claudeCli')` no longer equals the active id and falls to `resolveCli()`. The result is the same empty env, no behavior change. |

### auth/provider-env-resolver.ts

| line | what | class | notes |
|---|---|---|---|
| 48 | import | | |
| 193 `isProxyBacked` | `providerId === ANTHROPIC_DIRECT_PROVIDER_ID` returns `false` | (b)/(c) | `claude-cli` is `getAnthropicProvider` then `cli` strategy then `false`. Already works. |
| 253-257 `resolveUncached` | `anthropic \|\| apiKey` calls `resolveDirectAnthropic` | (b) | |
| 258-264 | `providerId === 'claudeCli'` returns empty env | (a)/(d) | `claude-cli` already reaches the empty env via the strategy branch at 275-282. Keep `'claudeCli'` only for legacy callers. |
| 330-350 `resolveDirectAnthropic` | throws/frozen with `ANTHROPIC_DIRECT_PROVIDER_ID` | (b) | |
| env cache | `frozen(providerId, scope, env)`; cache keyed by scope+provider | (a) | A scope with `providerId: 'claude-cli'` now caches separately from `anthropic`. `invalidate` callers that pass `'anthropic'` (e.g. when the CLI login changes: `forgetAmbientCredential`) must still clear the CLI entry. It clears everything, so OK. |

### auth/effective-route.ts

| line | what | class | notes |
|---|---|---|---|
| 22 | import | | |
| 51-69 | accepts raw `claude-cli`/`claudecli` as a METHOD, maps to `claudeCli` | (d) | |
| 94-96 | `legacy === 'claudeCli'` gives `driverProviderId = 'claude-cli'` | (c) | **Already emits `claude-cli`** (`doctor` view). After the flatten the runtime agrees with it. Remove any "disagreement" notes. |
| 97-101 | `apiKey` gives `driverProviderId = ANTHROPIC_DIRECT_PROVIDER_ID` | (b) | |
| 111-125 | `registryEntry = getAnthropicProvider(driverProviderId)`; passes `nativeAuth` into `resolveStrategy` | (c) | Works the same. |

### auth/stored-model-offer.ts

| line | what | class | notes |
|---|---|---|---|
| 11 | import | | |
| 65 `isStoredModelOffered` | `servingProviderId !== ANTHROPIC_DIRECT_PROVIDER_ID && isOfferedBy(servingProviderId, model, cached)` | (c) | For `anthropic`, the serving provider's own catalogue is not consulted ("direct Anthropic: not a Claude id"). For `claude-cli` the cached catalogue IS consulted (`cached('claude-cli')`), and the "any other provider's catalogue lists it" scan uses `provider.id !== servingProviderId`. Both end up accepting any Claude id (`isClaudeModel` first). Behaviorally close, but unify with the catalogue helper. |

### auth/draft-verification.service.ts

| line | what | class | notes |
|---|---|---|---|
| 58 | import | | |
| 515-521 `bindStoredDraft` | `isDirectAnthropic = providerId === ANTHROPIC_DIRECT_PROVIDER_ID`; only `authMode === 'apiKey'` and no base URL | (b) | API key only: matches the target. A draft for `claude-cli` goes to the registry branch (`getAnthropicProvider`), where `authType: 'none'` applies. |
| 538-541 `readStoredKey` | `anthropic` reads `getCredential('apiKey')`, others `getProviderKey(providerId)` | (b) | `claude-cli` has no key; the call would return `undefined`. |

### auth/strategies/api-key.strategy.ts

| line | what | class | notes |
|---|---|---|---|
| 46 | import | | |
| 104-106 `configure` | `anthropic \|\| apiKey` calls `configureDirectApiKey` | (b) | |

### auth/strategies/cli.strategy.ts

`configure(_context)` ignores `providerId` (no uses). Already fine for `claude-cli`.

### provider-models.service.ts

| line | what | class | notes |
|---|---|---|---|
| 1499-1504 `resolveActiveProviderId` | `activeProviderResolver.resolveActiveAuth().providerId`. Doc: "apiKey / claudeCli to ANTHROPIC_DIRECT_PROVIDER_ID". | (a)/(c) | Returns `claude-cli` for the CLI login after the change. Update the doc. |
| 885 `setModelTier`, 966 `clearModelTier`, 1358 `reapplyTiersForWarmedCatalog` | `providerId === this.resolveActiveProviderId()` gates writes to the tier env carrier | (c) | **Trap T3**: the UI saves tiers under the catalogue id `anthropic`; with active id `claude-cli` they would not be applied to the runtime carrier. Compare through the catalogue helper. |
| 462,484-492,616,657,1029 `recordContextWindows` | context windows registered by the fetched provider id | (c) | See T6. |
| 311-326 (spec) `fetchModels('anthropic', null)` | | (b) | |
| 775-824 `modelsAuthScheme === 'anthropic'` | wire scheme | (NA) | Unrelated. |

### quota/ (vendor id, not the auth provider id)

| file:line | what | class | notes |
|---|---|---|---|
| `quota/plan-usage.service.ts:298` | `target.providerId === 'anthropic' && cached.reading.source === 'provider-cli'` skips the cache | (v) | Compares the target's provider id, which comes from the route. With the CLI route as `claude-cli` this guard silently stops applying (T8). |
| `quota/provider-owner.resolver.ts:65,92,127,136,439,600,653` | `CLAUDE_PROVIDER_ID = 'anthropic'`; display name; `route?.providerId === CLAUDE_PROVIDER_ID` (600) | (v)/(c) | Line 600 and 653 compare the route/slot to `anthropic`. A `claude-cli` route is not matched: owner resolution for the CLI login would change. Use the helper or canonical alias. |
| `quota/readers/claude-plan-usage.reader.ts:38,385,389` | `PROVIDER_ID = 'anthropic'` in parse errors and reading | (v) | Vendor id, fine. |
| `quota/readers/claude-cli-plan-usage.reader.ts` | file name only | (d) | |

### Other 'anthropic' literals (non-provider-id, listed for completeness)

`auth/provider-proxy-pool.ts:34,224`, `auth/strategies/api-key.strategy.ts:11`, `providers/custom/index.ts:6`, `auth/workspace-provider-profile-resolver.ts:1020` are the custom `lane: 'anthropic'` namespace. `translation/translation-proxy-base.ts:477` has `owned_by: 'anthropic'` (wire field). None of them needs a change.

---

## 3. Places where a providerId is derived from authMethod (with the proposed new behavior)

| # | function (file:line) | today | proposed |
|---|---|---|---|
| 1 | `ActiveProviderResolver.toActiveAuth` (`auth/active-provider-resolver.ts:160`) | `apiKey` and `claudeCli` both give `anthropic` | `apiKey` gives `anthropic`; `claudeCli` gives `claude-cli` (single constant, shared). |
| 2 | `AuthManager.resolveProviderAndStrategy` (`auth/auth-manager.ts:588`) | both give `anthropic` | `claudeCli` gives `claude-cli`. Better: derive from `activeProviderResolver` so the two cannot diverge. |
| 3 | `WorkspaceProviderProfileResolver.buildProfileForPath` / `buildProfile` (`auth/workspace-provider-profile-resolver.ts:577,900`) then `buildNativeAnthropicProfile` (981) | profile id `anthropic` for `claudeCli` | `claude-cli`. Must equal #1 (checked at `workspace-llm-resolver.ts:204`). |
| 3b | `buildSetupProfile` native-auth third-party branch (693-708) and the `claudeCli` branch (659-672) | both build `providerId: anthropic` | both emit `claude-cli`; the third-party branch should emit `providerId` from the registry entry. |
| 4 | `WorkspaceLlmResolver.resolveSetSetup` (`auth/workspace-llm-resolver.ts:898`), `disambiguateDirectAnthropic` (1055), `selectBackgroundModel` default authMethod (222) | emits `{claudeCli, anthropic}` for `claudeCli`/`claude-cli`; `anthropic` input disambiguates | `claudeCli` and `claude-cli` both give `{claudeCli, claude-cli}`; `anthropic` gives `{apiKey, anthropic}` only (see T5 for stored pairs). |
| 5 | `BackgroundTargetResolver.resolveSetupTarget` (`auth/background-target-resolver.ts:146`) | folds `claudeCli`/`claude-cli`/`apiKey` to `anthropic` for quota | keep ONE quota key; make it match the recorder. Use the catalogue helper (both to `anthropic`) or key by the real id. |
| 6 | `ProviderEnvResolver.resolveUncached` (`auth/provider-env-resolver.ts:253`) | `anthropic`/`apiKey`: key; `claudeCli`: empty | `anthropic`/`apiKey`: key; `claude-cli`: empty (already works via the strategy path); drop or keep `claudeCli` as a legacy alias. |
| 7 | `effective-route.ts` `resolveEffectiveAuthRoute` (94-101) | `claudeCli` gives `claude-cli`; `apiKey` gives `anthropic` | already the target. Update only the comments. |
| 8 | `ProviderAuthResolver.resolveIsolatedAuth` (`auth/provider-auth-resolver.ts:174`) | `anthropic`/`apiKey` direct key; `claudeCli` CLI | same; `claude-cli` falls to the generic strategy path (works). |
| 9 | `ProviderModelsService.resolveActiveProviderId` (`provider-models.service.ts:1502`) | `anthropic` for both | `claude-cli` for the CLI login; compare through the catalogue helper where tiers are concerned. |

## 4. Proposed catalogue helper (shared)

Put it next to `ANTHROPIC_DIRECT_PROVIDER_ID` in `libs/shared/src/lib/providers/provider-registry.ts`:

- `CLAUDE_CLI_PROVIDER_ID = 'claude-cli'` (constant to replace the raw string).
- `isClaudeCatalogueProviderId(id)`: true for `anthropic` and `claude-cli` (plus legacy `apiKey` / `claudeCli` spellings only if those must keep working as pinned ids).
- `toCatalogueProviderId(id)`: returns `anthropic` for both.
- `toBackgroundMatrixProviderId` (`background-role-matrix.ts:212`) is already a variant and can reuse it.

Call sites that would use it: `workspace-llm-resolver.ts:233,241,278,601,633,745,747,961-967`, `stored-model-offer.ts:65`, `provider-models.service.ts:885,966,1358`, `background-target-resolver.ts:146`, `provider-owner.resolver.ts:600,653`, `plan-usage.service.ts:298`.

---

## 5. Spec files (auth-providers)

Specs that assert the old merged behavior and WILL need updating:

- `auth/active-provider-resolver.spec.ts:51-56,96,214`: "short-circuits claudeCli to the anthropic-direct provider id" expects `{claudeCli, anthropic}`. Change to `claude-cli` (lines 55-56 and 95-96, 213-214 where authMethod is `claudeCli`). Lines 22,98,112-145,162-178 are method-level (d).
- `auth/auth-manager.spec.ts:300,333,342-353,660,671`: "routes `claudeCli` to the cli strategy with anthropic provider id" (333 `ctx.providerId` is `anthropic`, 353 `'anthropic'`) must change to `claude-cli`. 660/671 (`providerId: 'anthropic'` next to `authMethod: 'claudeCli'`) too. Lines 1117-1255 (`activeView.get('anthropic')`) must be checked per scenario (apiKey keeps `anthropic`; any CLI scenario must read `claude-cli`). The `thirdParty`+`claude-cli` tests at 405-456 stay.
- `auth/workspace-provider-profile-resolver.spec.ts:537,694-709,733,776-844,851-855,898-909,1420-1431,1481-1512,1576,1646-1652,1659-1750`: any expectation `profile.providerId === 'anthropic'` where authMethod is `claudeCli` changes (notably 851-855 "claudeCli builds a deliberately empty snapshot" and 1727,1746 `{ authMethod: 'claudeCli', providerId: 'anthropic' }` fixtures). Those with `apiKey` stay.
- `auth/workspace-llm-resolver.spec.ts:593,611,620-705,827-861,998-1015,1248-1303`: 593/611/689 (`snapshot.providerId` is `anthropic`) depend on the auth method; 662-704 (`setup.provider: 'anthropic'`, "disambiguation") must be rewritten for the new `anthropic` = API-key-only meaning; 1254-1255 (`['anthropic','opus','opus']`, `['claude-cli','opus','opus']`) keep both. 1273-1298 ("accepts Set direct-Anthropic ('claude-cli') ... own catalogue") needs review.
- `auth/background-target-resolver.spec.ts:178-188,289,292,317`: lines 289/317 already cover `claude-cli`; 178-188 (`provider: 'anthropic'`, model foreign) keep for API key.
- `auth/effective-route.spec.ts:33-80,136-198`: already `claude-cli`; line 150's comment ("active-provider-resolver.ts returns ANTHROPIC_DIRECT_PROVIDER_ID for apiKey") stays true; line 73 ("agrees with the legacy claudeCli auth method") now agrees with the runtime too.
- `auth/provider-auth-resolver.spec.ts:176-1284` (many `activeProviderId: 'anthropic'`) mostly API-key lanes: stay. 342 (`resolver.resolve('claudeCli')`) and 358-360 (`claude-cli`) stay; add a case that active=`claude-cli` and `resolve('claude-cli')` returns `null`.
- `auth/provider-env-resolver.spec.ts:104-520`: all `laneScope('anthropic')` = API key. Stay. Add `claude-cli` empty-env case.
- `auth/ambient-deletion.e2e.spec.ts:19,43,70-74,210`: uses `claudeCli` as a provider id in a one-shot scope (70-72) and `view.get(ANTHROPIC_DIRECT_PROVIDER_ID)` (210). Check what a CLI-login scenario expects after the change.
- `auth/stored-model-offer.spec.ts:1,53`: uses `ANTHROPIC_DIRECT_PROVIDER_ID` as the serving provider. Stay; add a `claude-cli` serving case.
- `auth/strategies/cli.strategy.spec.ts:77,228`: `makeContext('anthropic')` default and one `claude-cli` call. Switch the default to `claude-cli` for realism.
- `auth/strategies/api-key.strategy.spec.ts:5,460-531`: direct Anthropic stays.
- `auth/draft-verification.service.spec.ts:579,693,744,752`: API key drafts. Stay.
- `auth/auth-method.utils.spec.ts` (method level, (d)): unchanged.
- `provider-models.service.spec.ts:311-326,954-957,1111-1135,1842`: `resolveActiveProviderId()` returns `anthropic` (1111,1118,1135). These must be checked for the CLI scenario (changes to `claude-cli`) vs the API key one (stays).
- `di/register.spec.ts:267,277,311`: `applyPersistedTiers('anthropic', 'mainAgent')`. Stays for API key; add a CLI equivalent for the tier-gate trap (T3).
- `quota/*.spec.ts` (plan-limit-ledger, plan-usage, provider-owner, accounts): `anthropic` is the vendor id (v). Unchanged unless the owner resolution is changed.

---

## 6. Risks / traps

**T1. Producer mismatch breaks background runs.** `workspace-llm-resolver.ts:204` throws `BackgroundRunError('auth')` if `profile.providerId !== providerId`. Likewise `workspace-provider-profile-resolver.ts:529-530` compares `shared.providerId === active.providerId` (`AuthManager.getConfiguredAuth()` vs `ActiveProviderResolver`). The ids are produced in different places (#1, #2, #3, #3b). If one is missed, the CLI login either throws `auth` in the background or refuses sessions with "shared auth env serves a different provider". Prefer one shared constant or a single function for the mapping.

**T2. Persisted session identity.** `resolveExecutionProfile` (421-425) and `resolveProviderProfileForWorkspace` (515) reject a resumed session whose stored `providerId` differs from the active one (`rejectStoredProviderMismatch`). Sessions created with the CLI login before the change stored `anthropic`, so they would be refused with "provider differs". Needs a compatibility rule (treat stored `anthropic` as matching a `claudeCli` active auth, or a migration).

**T3. Tier and catalogue gating by exact id.** `ProviderModelsService.setModelTier` (885), `clearModelTier` (966), `reapplyTiersForWarmedCatalog` (1358) apply tiers only when `providerId === resolveActiveProviderId()`. The UI saves tiers under the catalogue id `anthropic`; with active `claude-cli` they would silently not reach the runtime carrier. Also `claude-cli` carries registry `defaultTiers` (concrete ids) while `anthropic` has none: `resolveEffectiveTiers('claude-cli')` would change the runtime model mapping (alias `sonnet` becomes a dated id). Keep tiers/catalogue keyed by the helper (`anthropic`). The `catalogueProviderId === ANTHROPIC_DIRECT_PROVIDER_ID` checks (`workspace-llm-resolver.ts:633,747`) silently flip to false if a `claude-cli` catalogue id leaks in (today only `resolveSetSetup` 923 does that deliberately).

**T4. `thirdParty` + `claude-cli` is a live persisted state.** `buildProfile` (900) has no `nativeAuth` branch, so `buildProfileForProvider('claude-cli', ...)` (a pinned job provider) falls into `buildDirectThirdPartyProfile` (`authType: 'none'` branch): it writes an Ollama placeholder `ANTHROPIC_AUTH_TOKEN` and `provider.claude-cli.baseUrl`, which destroys the ambient login. `buildSetupProfile` has the branch (693) but `buildProfile` does not. If `claudeCli` stops being served by the `authMethod === 'claudeCli'` branch (or pinned `claude-cli` becomes common), add a `nativeAuth` branch to `buildProfile`.

**T5. Stored `anthropic` meaning changes.** Persisted Setup pins (`setup.provider: 'anthropic'`), scheduled-job `providerId: 'anthropic'`, and background pins may have been saved for the CLI login (they were disambiguated by `disambiguateDirectAnthropic`, 1055-1080, which falls back to the CLI). With `anthropic` = API key only, those pins either lose the CLI fallback (resolve `not-signed-in` when there is no key) or need a migration. `workspace-llm-resolver.spec.ts:620-705` encodes the current disambiguation.

**T6. Per-provider context window registry.** `getDiscoveredContextWindow(model, providerId)` (`shared/utils/pricing.utils.ts:660-694`) is keyed by the route's provider id; `ProviderModelsService.recordContextWindows` registers under the fetched id. A native route with `providerId: 'claude-cli'` against windows registered under `anthropic` (or the reverse) yields `source: 'unknown'` capacity.

**T7. Quota/cooldown key split.** `BackgroundTargetResolver.resolveSetupTarget` (146) folds `claudeCli`/`claude-cli`/`apiKey` to `anthropic` for `assertBackgroundQuota`, but `cooldownFor(profile.providerId)` (workspace-llm-resolver) and `ProviderAuthResolver.assertNotCoolingDown(providerId)` read the real id. If the quota recorder writes under `claude-cli` (the new id) and these read `anthropic`, cooldowns stop matching (and vice versa). Pick one key and use it for read and write.

**T8. Silent string comparisons that stop matching.**
- `quota/plan-usage.service.ts:298` (`target.providerId === 'anthropic'`)
- `quota/provider-owner.resolver.ts:600,653` (`route?.providerId === CLAUDE_PROVIDER_ID`, `slot === CLAUDE_PROVIDER_ID`)
- `stored-model-offer.ts:65` (`!== ANTHROPIC_DIRECT_PROVIDER_ID`)
- `provider-env-resolver.ts:193` (`isProxyBacked`; harmless)
- `usage-attribution.ts` maps `claude-cli` to `anthropic`, so usage rows still merge (good), but any code that reads the route id directly instead of the canonical id differs.
- `shared/types/rpc/rpc-setup-generation.contract.spec.ts` uses `effectiveProvider: 'anthropic'`; check the real producer of `effectiveProvider` (outside this survey) emits the new id for the CLI.

**T9. Registry side effects of the CLI becoming an active provider id.** `getAnthropicProvider(activeId)` is now defined for the CLI login (before, `undefined` for `anthropic`). Code of the form `if (!getAnthropicProvider(providerId)) -> treat as direct Anthropic` or `if (provider) -> treat as third-party` flips behavior for the CLI. Also `isSubscriptionCoveredProvider`, `planOwnerProviderId`, account binding schemas (`provider-account.schemas.spec.ts:126` rejects `claude-cli`), `getProviderBaseUrl('claude-cli')` (`''`) and `getProviderAuthEnvVar('claude-cli')` (`ANTHROPIC_API_KEY`, not `AUTH_TOKEN`) now answer for it. Audit every `getAnthropicProvider(activeProviderId)` consumer outside these two libs.

**T10. AuthManager env view keying.** `activeAuthEnvView.publish/drop(providerId)` (`auth-manager.ts:416-471`). Before, apiKey and CLI shared the `anthropic` key. Now switching API key to CLI publishes under `claude-cli` and drops `anthropic`; consumers that read `view.get('anthropic')` for CLI sessions (`ambient-deletion.e2e.spec.ts:210`, `auth-manager.spec.ts:1117-1255`) now see `null`.

**T11. Raw strings are everywhere.** `'claude-cli'` / `'claudeCli'` appear as raw literals in `workspace-llm-resolver.ts` (228, 278, 902-965), `background-target-resolver.ts` (45, 146), `provider-auth-resolver.ts` (179, 263), `provider-env-resolver.ts` (258), `effective-route.ts` (95), `background-role-matrix.ts` (213). A typo or a missed site would not be caught by the compiler. Introduce `CLAUDE_CLI_PROVIDER_ID` and the catalogue helper first, then switch each site.

**T12. Legacy spelling `'claudeCli'` used as a PROVIDER id** (`provider-auth-resolver.ts:179,263`, `provider-env-resolver.ts:258`, `background-target-resolver.ts:45,146`, `workspace-llm-resolver.ts:228,278,902,964`, `background-role-matrix.ts:213`). These are provider-id-shaped legacy pins (job/setup/scope). They are NOT the auth METHOD; decide whether to keep them as accepted aliases that normalize to `claude-cli` (recommended for stored pins) or remove them.
