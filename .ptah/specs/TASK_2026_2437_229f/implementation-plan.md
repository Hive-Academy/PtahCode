# Implementation plan — one provider id per connection (flatten `anthropic`)

Inputs: `survey-A-auth-shared.md`, `survey-B-consumers.md`, `survey-C-stored-data.md`, `decisions.md` (D-1..D-8).
Closes #1758. Removes the #1757 helpers. No new sign-in flow.

## 1. Target model

| Connection | Auth method (stored `authMethod`) | Provider id | Env resolver result |
| --- | --- | --- | --- |
| Direct Anthropic API, stored key | `apiKey` | `anthropic` | inject stored `ANTHROPIC_API_KEY` |
| Claude CLI login | `claudeCli` | `claude-cli` | empty env (CLI own store) |
| Third-party | `thirdParty` | registry id | unchanged |

- The provider id is DERIVED from `authMethod` (not stored). So no stored-data rewrite is needed (survey C).
- `claudeCli` remains only the auth-METHOD value. It is no longer a provider id. Nothing may pass `claudeCli` as a provider id after this change.
- `claude-cli` already is a registry entry (`nativeAuth`), the `effective-route` driver id and the `SdkAgentAdapter` id. The change makes `ActiveAuth.providerId` agree.

## 2. Shared helpers (new, `libs/shared/src/lib/providers/claude-connection-ids.ts`, exported from the barrel)

```ts
export const CLAUDE_CLI_PROVIDER_ID = 'claude-cli' as const;          // single constant, replaces the raw literal
// connection id -> catalogue id. A table, so #1732 adds `codex-api`/`gemini-api` rows after merge.
export const CATALOGUE_PROVIDER_IDS: Readonly<Record<string, string>> = {
  [CLAUDE_CLI_PROVIDER_ID]: ANTHROPIC_DIRECT_PROVIDER_ID,
};
export function toCatalogueProviderId(id: string): string;            // table lookup, else id
export function isClaudeConnectionProviderId(id: string): boolean;    // 'anthropic' | 'claude-cli'
export function sameStoredProvider(stored: string, active: string): boolean; // equality, plus stored 'anthropic' vs active 'claude-cli' (one way)
export function claudeConnectionProviderId(authMethod: 'apiKey' | 'claudeCli'): string; // apiKey -> anthropic, claudeCli -> claude-cli
```

- `ANTHROPIC_DIRECT_PROVIDER_ID` keeps its doc comment, corrected: "direct Anthropic API with a stored API key".
- `toBackgroundMatrixProviderId` may reuse the table (it already maps both ids to `claude-cli`; legacy spellings `apiKey`/`claudeCli` stay accepted on the READ side).
- `sessionRuntimeIdentityMismatch` (`session-runtime.types.ts:53`) uses `sameStoredProvider` for the provider field.
- `plan-limit-owner-discovery.service.ts:201` local const is replaced by the shared constant.
- `planOwnerProviderId` maps `claude-cli` -> `anthropic` so the renderer matches `anthropic` quota owners (owner prefix `anthropic` is NOT changed).

## 3. Producers (one coordinated step; auth-providers)

| Site | Change |
| --- | --- |
| `ActiveProviderResolver.toActiveAuth` | `claudeCli` -> `claude-cli`; `apiKey` -> `anthropic` (via `claudeConnectionProviderId`). |
| `AuthManager.resolveProviderAndStrategy` | derive from the same helper (no second copy). |
| `WorkspaceProviderProfileResolver` | `buildNativeAnthropicProfile` + `buildSetupProfile` (claudeCli branch AND native-auth third-party branch) emit `claude-cli`. `buildProfile` gets a `nativeAuth` branch so a pinned `claude-cli` never gets an Ollama placeholder token (trap T4). The provider-mismatch guards (resume, `resolveProviderProfileForWorkspace`) use `sameStoredProvider`. |
| `WorkspaceLlmResolver` | `resolveSetSetup`: `claudeCli`/`claude-cli` -> `{claudeCli, claude-cli}`; `anthropic` -> `{apiKey, anthropic}`; the legacy `disambiguateDirectAnthropic` read branch stays (stored pre-flatten pins) and is documented as legacy. `catalogueProviderId` comparisons use `toCatalogueProviderId`. The profile-id check at `:204` must match the producer. |
| `BackgroundTargetResolver`, `stored-model-offer`, `provider-models.service` (tier set/clear/reapply) | compare through `toCatalogueProviderId`; tiers stay keyed by `anthropic` (trap T3). |
| `ProviderEnvResolver` | drop the `'claudeCli'` branch. `claude-cli` resolves to the empty env through its registry entry (already works). Keep `anthropic`/`apiKey` -> key. |
| `ProviderAuthResolver`, `effective-route`, `draft-verification`, `api-key.strategy` | `anthropic` stays API-key only; `claude-cli` takes the generic strategy path. Comment fixes. |
| `provider-owner.resolver.ts:65,600,653`, `plan-usage.service.ts:298` | owner prefix stays `anthropic`; the comparisons use `toCatalogueProviderId`. |

## 4. Consumers

- agent-sdk: delete `authScopeProviderId` and `explicitOneShotProviderId`. Chat scope uses `active.providerId`. One-shot scope uses `auth.providerId ?? active.providerId`. `authEnvProviderId` keeps only a minimal fallback for env-only callers that name no provider: `getActiveProviderId(env) ?? (hasApiCredential(env) ? anthropic : claude-cli)`, using the shared constants (no `claudeCli` spelling). The curator fallback (`sdk-internal-query.curator-llm.ts:262`) drops its manual `anthropic -> claude-cli` rewrite because the snapshot already carries the right id. Remove the `claudeCli` string from `fake-provider-env-resolver.ts`.
- rpc-handlers: `llm-rpc-app.handlers` drops the `isClaudeCli` rewrite of the `anthropic` status entry (`anthropic` is always `apiKey`; `claude-cli` shows the CLI mode). `config-rpc.handlers getTierOverrides` and `readWorkspaceModelScope` use `toCatalogueProviderId`. `background-eligibility-facts.adapter`, `connection-check`, `api-key-methods`, `connection-settings-methods`: only comment or id-set updates as the survey rows show.
- cron-scheduler: `assertProviderId` keeps rejecting `anthropic`; `claude-cli` stays valid.
- frontend: `AuthStateService.activeProviderId` / `effectiveProviderId` return `claude-cli` for `claudeCli`. `message-sender.sessionProviderDiffers` uses `sameStoredProvider` (old tabs carry `anthropic`). Plan-limit views already go through `planOwnerProviderId`.
- Specs: pass the REAL active-auth reader (an `ActiveProviderResolver` over a scope stub) to the builder and the runner in at least the session-env and one-shot specs, so no spec relies only on the heuristic fallback.

## 5. Data and compatibility (no migration)

- No stored-data rewrite. Read-side aliases only (survey C section 6).
- Old sessions stamped `anthropic` resume under active `claude-cli` (one-way alias). The existing `updateProvider` self-heal restamps.
- Persisted pins `anthropic` / `claudeCli` / `apiKey` / `claude-cli` keep resolving (`resolveSetSetup`).
- UNCHANGED on purpose: quota owner prefix `anthropic`, `USAGE_PROVIDER_ALIASES`, `resolveAuthProviderKey`, `FILE_BASED_SETTINGS_KEYS`, `pricingProvider: 'anthropic'`.
- No capability is removed. (`isClaudeCli` status rewrite and the two #1757 helpers are internal workarounds, not user capabilities.)

## 6. Batches (file-disjoint)

| Batch | Write set | Depends on |
| --- | --- | --- |
| B1 shared | `libs/shared/**` (helpers, barrel, session-runtime, background matrix, specs) | none |
| B2a auth producers | `auth-providers`: active-provider-resolver, auth-manager, workspace-provider-profile-resolver, provider-env-resolver, provider-auth-resolver, effective-route, provider-models.service, + their specs | B1 |
| B2b auth consumers | `auth-providers`: workspace-llm-resolver, background-target-resolver, stored-model-offer, draft-verification, api-key.strategy, quota/*, + their specs | B1 |
| B3 agent-sdk | `libs/backend/agent-sdk/**` | B1 |
| B4 hosts | `rpc-handlers`, `cron-scheduler`, `cli-agent-runtime` | B1 |
| B5 renderer | `libs/frontend/**`, `apps/**` if any | B1 |

B1 runs first and alone. B2a, B2b, B3, B4, B5 run in parallel (disjoint files). Cross-batch contract = the signatures in section 2.

## 7. Verify

- Lanes: focused jest/tsc/eslint only. Orchestrator: `npm run verify -- --related -p <projects>` then `-t lint,typecheck`; `typecheck-templates` if renderer templates change.
- Before push: `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`.
- Different-family code-logic review of `git diff main...HEAD` before first push.

## 8. Revision 1 (resolves `review-plan-codex.md`, findings 1-9)

Where this section conflicts with sections 1-7, this section wins.

1. **Ambiguous `anthropic` pins (review 1).** Behavior is PRESERVED, not tightened. Today the Setup/curator/enhancement readers already treat the tokens as: `apiKey` = explicit API; `claude-cli` / `claudeCli` = explicit CLI; bare `anthropic` = "prefer the workspace's active direct method, else the other" (`disambiguateDirectAnthropic`). The flatten keeps all three. The only change: every `ActiveAuth` that the resolver returns derives `providerId` from the WINNING method with `claudeConnectionProviderId(method)` (so a CLI winner returns `claude-cli`, never `anthropic`). Explicit `apiKey` never falls back to CLI (unchanged). Making bare `anthropic` strictly API-only for pins is a behavior change and is recorded as a follow-up, not done here (D-9). Tests: Setup, curator and enhancement reads with (API only, CLI only, both) x (pin `anthropic`, `apiKey`, `claude-cli`).
2. **Session alias (review 2).** The one-way alias `stored anthropic -> active claude-cli` preserves TODAY's behavior exactly (today both methods are `anthropic`, so an API-stamped session already resumes under a CLI active auth). No new capability is lost or added. Provenance versioning of session rows is out of scope (D-10). The reverse (`stored claude-cli`, `active anthropic`) is strict; such rows only exist after this change. Test: both directions, plus a failed `updateProvider` write.
3. **Alias order (review 3).** `sameStoredProvider(stored, active)` has named parameters and is called only where the persisted side is known. Instead of changing the generic `sessionRuntimeIdentityMismatch(a, b)`, add `reconcileStoredProviderId(stored, active)` (returns `active` when the alias applies, else `stored`) and apply it to the PERSISTED identity at the binding boundary BEFORE the strict comparison. Callers (`codex-app-server/session-runtime-identity.ts`, `provider-session-execution.ts`, resume guards) keep their argument order. Tests: both directions.
4. **Carry-over (review 4).** `chat-carry-over.service.ts` (evaluate, check and execution at ~:387-412) uses `sameStoredProvider` for the tab/stored-vs-active test. Live pin checks (`:276-281`, `chat-session.service.ts:1170-1183`) stay strict. B5/B4 owner = whichever lib holds each file (assigned below).
5. **Catalogue scope (review 5).** `toCatalogueProviderId` is used ONLY for (a) tier-settings keys and tier reapply/set/clear, (b) Claude model-name rules (`isClaudeModel`, tier alias), (c) quota/owner prefix comparisons. It is NOT used for live model-list cache keys, fetcher registration, `getCachedModelIds`, sign-in gates or context-window keys: those stay connection-specific (`claude-cli` keeps its own catalogue id, as `resolveSetSetup` does today at `:923`). Test: `workspace-llm-resolver.spec.ts` with conflicting populated catalogues; a CLI-only model stays selectable.
6. **Plan-limit selection (review 6).** B4: `plan-limit-owner-discovery.service.ts:814-836` compares the selected provider with the EXACT active connection id; fold to the `anthropic` owner prefix only when matching owner refs. Test: select API while CLI login is active, both credentials set.
7. **Status and eligibility (review 7).** `buildStatusProviderList` maps `nativeAuth` entries to authType `cli` (so `claude-cli` shows the CLI mode after the `isClaudeCli` rewrite is deleted). `background-eligibility-facts.adapter` resolves credential evidence PER connection (`anthropic` -> stored key only; `claude-cli` -> CLI check only) before mapping to the shared matrix. Tests: CLI-only, key-only, signed-out.
8. **Renderer labels (review 8).** B5 also owns `session-list-row.component.ts` (default-account label: Claude-family check for `anthropic` and `claude-cli`), `command-center-start.component.ts`, `command-center-projection.source.ts` (subagent branding from the parent connection when known; `claude-cli` otherwise). Tests for both row formats.
9. **File assignment (review 9).**
   - B2a also owns `auth/ambient-deletion.e2e.spec.ts`, `di/register.spec.ts` (tier republish) and scope/DI fixtures that supply `claudeCli`.
   - B2b also owns `auth/strategies/cli.strategy.spec.ts`.
   - Read-only (no change expected; the lane greps and reports instead of editing): `libs/backend/cli-engine`, `usage-analytics`, `persistence-sqlite`, `lane-routing`, `USAGE_PROVIDER_ALIASES`, quota owner prefix. Reason: they key on the vendor slug `anthropic` or on lane/provider-account ids, not on `ActiveAuth.providerId` (survey C). If a lane finds a real dependency, it reports under "Needs from others".
   - After B2a..B5 converge, the coordinator runs the producer-to-consumer regression set: `workspace-llm-resolver.spec`, `workspace-provider-profile-resolver.spec`, `sdk-query-options-builder.session-env.spec`, `sdk-query-runner.service.spec`.
   - `chat-carry-over.service.ts` and `chat-session.service.ts`: B5 if under `libs/frontend`, B4 if under `libs/backend/rpc-handlers`.

## 9. Revision 2 (resolves `review-plan-codex-r2.md`; where it conflicts with sections 1-8, this section wins)

- **Session alias is SYMMETRIC (review r2 finding 2).** `sameStoredProvider(stored, active)` returns true when `stored === active`, or when BOTH ids are direct Claude connection ids (`isClaudeConnectionProviderId`: `anthropic` and `claude-cli`). This keeps TODAY's behavior in both directions (both methods shared `anthropic`), so API -> CLI -> API session resume keeps working, with a successful or a failed `updateProvider` write. `reconcileStoredProviderId(stored, active)` follows the same rule (returns `active` when both are direct Claude ids). The alias applies ONLY to Claude SDK resume, persisted identity reconciliation and the tab/carry-over stored-vs-active comparisons. Live pins, other providers and all non-provider identity fields stay strict. Replace "one way" in sections 2, 5 and 8.2 with "symmetric between the two direct Claude ids".
- **Missing metadata fallback (r2 new finding).** A session with no stored provider gets a SYNTHESIZED `claude-cli` identity (`session-runtime-identity.ts:30-42`, `chat-runtime-profile.service.ts:90-99`). Today it fails the guard for both direct methods. With the symmetric alias it now matches both. This is accepted and documented: a legacy session without a stamp is a Claude session. It is a refusal turned into an acceptance, so no capability is removed. Tests: missing metadata under `apiKey` and under `claudeCli`; an actual stamp vs a synthesized fallback.
- D-10 is amended accordingly (decisions.md).
