# PR #1767 · FIX2

Both review threads addressed. No migration, capability removal, new dependency from agent-sdk, or host-specific code.

## Changed files

- `libs/backend/auth-providers/src/index.ts` exports the existing `resolveDirectApiKey`.
- `libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.ts` uses that resolver for Anthropic. It trims the stored key, then consults the startup seed. CLI verification remains isolated.
- `background-eligibility-facts.adapter.spec.ts` in the same directory isolates the seed, asserts connection and auth for all stored-key/CLI combinations, and exercises ambient-only dispatch after clearing the live variable.
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts` resolves saved bare Anthropic pins in D-9 order for Setup, curator and enhancement. The role's inherited identity takes precedence over the route fallback. API goes first for an active API identity, otherwise CLI goes first as in `disambiguateDirectAnthropic`. Probes use ordinary picker selectability because shared admission keeps even disconnected or stale saved pins selectable for display. If neither works, the first connection's saved decision retains its cause and display behavior. Inheritance, retired-provider suggestions, explicit methods and picker choices remain exact.
- `provider-consumer-assignments.component.ts` forwards the Setup row identity for saved Setup issue diagnostics. Model-only edits already pass the row identity to readiness.
- `provider-consumer-rows.eligibility.spec.ts` covers both orders, either connection alone, neither available, the preferred failure, checked-on-open disclosure, exact aliases, picker and inherited rows across all three roles.

## Verification

Focused commands ran serially. Logs are in `.ptah/tmp/FIX2-*.log`.

| Check | Result |
| --- | --- |
| rpc-jest | 1 suite, 14/14 passed |
| chat-jest | Both row suites and assignments component, 3 suites, 3561/3561 passed |
| auth-providers-lib, auth-providers-spec, rpc-handlers-lib, rpc-handlers-spec, chat-lib | 5/5 TypeScript projects passed |
| chat-spec | Failed with 395 diagnostics, zero on changed lines. The only hit in an edited file is TS2345 at provider-consumer-rows.eligibility.spec.ts:115, previously line 114. The unchanged ready(data) helper permits a different error literal from ProvidersBackgroundEligibilitySection. |
| eslint | All six files, zero errors including module boundaries, one existing max-lines warning in the assignments component |

## Reader audit

Searched production code in rpc-handlers, auth-providers, agent-sdk, libs/frontend and apps for `hasAnthropicApiKey`, `getCredential('apiKey')`, `resolveDirectApiKey`, `ANTHROPIC_API_KEY`, `eligibility.facts`, `decideConsumerAdmission` and `providerReadiness`. Also checked indirect renderer facts access and key-presence flags. No additional clear instance of either regression. Names below omit the .ts suffix.

### rpc-handlers

- background-eligibility-facts.adapter — fixed the missing startup seed fallback.
- auth-status-probes — stored presence and masked hint only. ambient-credential-removal — seed invalidation. keyless-api-key-auth-migration — already checks the seed.
- child-model-admission and provider-rpc.handlers — consume resolved profile or active auth environment. custom-provider-probe — chooses headers for custom providers.
- ptah-cli-rpc.handlers and lane-model-listing.adapter — separate anthropic-api lane with an explicit stored shared credential contract.
- background-pin-save-guard — keeps the pin spelling and permits Claude SDK saves on auth/unreachable failures. No equivalent model-edit block.

### auth-providers

- active-provider-resolver, auth-manager and strategies/api-key.strategy — stored and ambient paths through the injected seed or snapshot. quota/provider-owner.resolver also falls back to the seed.
- workspace-provider-profile-resolver — Setup probe and isolated Setup profile share resolveDirectApiKey. Its separate buildDirectApiKeyProfile explicitly requires storage. workspace-llm-resolver — resolveSetSetup and resolveBackgroundPin already disambiguate legacy pins and keep explicit methods exact.
- provider-auth-resolver, provider-env-resolver and draft-verification.service — storage or draft-specific lookups. No evidence of a removed ambient fallback there. Expanding those credential sources would change separate behavior.
- auth-strategy.types, custom-provider.types and composite-ambient-credential-invalidator — types, documentation or invalidation only. index — barrel export added.

### agent-sdk

- claude-route-summary, session-quota-probe.service, sdk-model-service, session-query-executor.service and sdk-agent-adapter — classify or consume resolved environment snapshots. No independent pin lookup.
- ambient-env-seed, build-safe-env, compose-child-env, host-env-allowlist and sdk-query-options-builder — seed management, forwarding, scrubbing or documentation. fake-provider-env-resolver — test double only.

### Renderer

- provider-consumer-rows — sole production reader of these eligibility facts. Updated saved candidate decisions, providerReadiness and Setup issue diagnostics. Inherited decisions and retired successor suggestions are exact choices.
- provider-consumer-assignments.component — delegates readiness with saved equality and inherited identity. No other renderer admission reader found.
- auth-state.service, providers-settings-state.service, providers-connection-setup.service, providers-orchestration-schema and providers-settings.component — stored settings, status, hints and deletion checks. cli-matrix-rows — Ptah CLI key status. Other hasApiKey hits concern different providers, bots or fixtures. settings.fixtures is harness data. No requested production hits under apps.

## Open issues and needs from others

The existing chat spec type errors and component length warning remain. No unresolved implementation decisions. No visual changes or live host checks. CI remains with the coordinator.
