# Implementation plan — issue #1583

Grounded in direct reads of the current code (file:line citations below), not assumption.

## Design decisions resolved by research

- **Claude hot-path (`ownerTurnContribution`) stays synchronous.** `RunState` already carries
  `providerId` set once at `beginRun(...)` time
  (`libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts:555-568`,
  `createRun`:1190-1204). Add `billingMode`/`ownerKey` as two more optional `RunState` fields,
  set the same way via `beginRun`'s `metadata` param. `ownerTurnContribution` (1308-1406) reads
  them off `run` (already passed into `captureAcceptedTurn`, 739-780) and copies them onto the
  returned `SessionUsageContribution` — no new async call enters the per-turn path.
- **Where to resolve them, once per run, not per turn:** `SdkAgentAdapter.startChatSession`
  (`sdk-agent-adapter.ts:1250-1261`) and `.resumeSession` (`:1767-1778`) already compute
  `usageProviderId` before calling `beginRun`, and already inject
  `authManager: IAuthEnvProvider` (`AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER`), whose
  `getAuthEnv(): AuthEnv` is synchronous (`auth-env.port.ts:28-29`). So:
  `billingMode = isDirectAnthropic(authManager.getAuthEnv()) ? 'api-key' : isSubscriptionCoveredProvider(usageProviderId) ? 'subscription' : 'unknown'`
  (`libs/shared/.../auth-env.utils.ts:3-6`, `.../provider-registry.ts:748-753`) — fully
  synchronous, no new dependency.
  For `ownerKey`: inject `AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER` (already a registered
  singleton, `auth-providers/src/lib/di/register.ts:380-383`) and call
  `ownerResolver.ownerForSession(sessionId)` — this exact one-argument call is the same one
  `PlanLimitOwnerDiscoveryService` already uses in production
  (`cli-agent-runtime/.../plan-limit-owner-discovery.service.ts:442,552`), so it needs no extra
  route plumbing. It is async (secret read) but `startChatSession`/`resumeSession` are already
  async — wrap in try/catch, `.catch(() => undefined)`, never block or fail the chat turn on an
  owner-resolution failure (mirrors the "best-effort, never throws" rule already documented on
  this hot path).
- **Codex producers** (`codex-checkpoint`, `provider-session`) do not currently inject anything
  Codex-auth-related. `checkpointTurnContribution` is called synchronously from
  `captureCheckpointUsage` (`session-metadata-store.ts:2032-2061`), itself documented as a
  synchronous best-effort backstop — so Codex billing mode must be resolved ONCE (async, at
  session/thread start, where `current.codexExecution` is first populated) and cached on the
  session's own metadata, not looked up per checkpoint. `ICodexAuthService.getBillingMode()`
  (`codex-home-auth.service.ts:102-108`, returns `'api-key' | 'subscription' | undefined`) is
  the source of truth; `ProviderOwnerResolver.ownerForCodexHome()` (`provider-owner.resolver.ts`
  — used today by `plan-limit-owner-discovery.service.ts:457-459` via `resolveCodexHomeOwner`)
  gives the owner key. The Batch 2 executor confirms the exact cache point by reading
  `current.codexExecution`'s shape and where it is first set, and does the same for
  `ProviderSessionUsageTurn` (`provider-session-usage-capture.ts:39-50`, built by its caller —
  find that call site first).
- **Pricing (`findModelPricing` / `CODEX_RATE_CARD`)**: `libs/shared/src/lib/utils/codex-rate-card.ts`
  prices 8 `gpt-6.x`/`gpt-5.6.x` ids today (`openai` provider). `ownerTurnContribution`'s own
  "unpriced, never zero" rule (`knownCostMicroUsd === null` ⇒ `costAuthority: 'unpriced'`,
  :1345-1346/1368-1373) already generalizes to any model id once the Codex producers call the
  same pricing path the Claude path uses — confirm this during Batch 2 and only widen
  `CODEX_RATE_CARD` if a currently-live Codex/OpenAI model id is missing (do not invent prices).

## Batches (sequential — all touch `libs/backend/agent-sdk`, so run in order, not in parallel)

### Batch 1 — DI wiring, sink fan-out, Claude (`sdk-owner`) hot path
Files:
- `apps/ptah-electron/src/di/phase-1-infra.ts` (~line 161-167): after
  `registerSessionStoreServices`, construct `LaneSpendLedgerService` (needs an `IStateStorage`
  — reuse the same `workspaceAwareStorage` already registered there) and a new
  `CompositeSessionUsageSink` (new class, platform-core, implementing `SessionUsageSink` by
  fanning `recordUsage`/`flush`/etc. out to a list of sinks) wrapping `[sqliteUsageSink,
  laneSpendLedger]`; register that composite under `PLATFORM_TOKENS.SESSION_USAGE_SINK` (replacing
  the plain sqlite registration), and register `laneSpendLedger` itself under
  `LANE_SPEND_LEDGER`/`LANE_SPEND_READER` (`vscode-core/src/di/tokens.ts:35-36`). Verify tsyringe's
  `container.register` override semantics for the same token before relying on "last registration
  wins" — if it stacks instead, change `registerSessionStoreServices`'s caller to capture the
  sqlite sink from its return value and register the composite directly rather than re-registering
  the same token twice.
- `libs/backend/cli-engine/src/lib/container.ts` (~line 535): same pattern for the CLI host.
- New `CompositeSessionUsageSink` — pick `libs/backend/platform-core` (owns the interface) so
  neither persistence-sqlite nor vscode-core needs to import the other's concrete sink.
- `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts`: inject
  `AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER`; in `startChatSession` (~1250-1261),
  `resumeSession` (~1767-1778) and `executeSlashCommand` (~2388-2396) compute `billingMode`
  synchronously and `ownerKey` via the best-effort async resolve described above, add both to
  the `beginRun(...)` metadata object.
- `libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts`: extend
  `RunState` (366-393) and `beginRun`'s `metadata` param type (555-561) with
  `billingMode?: 'subscription' | 'api-key' | 'unknown'` and `ownerKey?: string | null`; extend
  `ownerTurnContribution`'s params and returned object (1308-1406) to copy them from `run`.
- Tests: DI registration (Electron + CLI resolve `LANE_SPEND_LEDGER`/`LANE_SPEND_READER` and a
  composite `SESSION_USAGE_SINK` that still reaches the sqlite sink); `sdk-agent-adapter.spec.ts`
  (`beginRun` called with `billingMode`/`ownerKey` for a direct-Anthropic vs subscription auth
  env, and a failed owner resolve still starts the session); `session-stats-owner.service.spec.ts`
  (`ownerTurnContribution` copies the fields; a turn with no `billingMode` set behaves exactly as
  today — regression for subscription sessions).

### Batch 2 — Codex producers, pricing, plan-limit discovery
Files:
- `libs/backend/agent-sdk/src/lib/session-metadata-store.ts` (`codex-checkpoint`) and
  `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts`
  (`provider-session`): thread `billingMode`/`ownerKey` once-per-session from `getBillingMode()`
  + `ownerForCodexHome()`/`ownerForSession()`, cached on the session metadata the producer already
  has, read synchronously at contribution-build time. No `getBillingMode()` call inside the
  synchronous capture function itself.
- `libs/shared/src/lib/utils/codex-rate-card.ts`: add any currently-unpriced but live
  Codex/OpenAI model id found missing during this batch; otherwise confirm (with a test) that an
  unknown id stays `unpriced`, never `0`.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
  (~439-459): for the direct-Anthropic branch and a new API-key-Codex-home branch, call
  `LaneSpendReader.readSpend(owner.key)` and attach the result to a new typed optional field on
  `PlanLimitOwnerSnapshot`; skip the existing ChatGPT `account/rateLimits/read` path
  (`codex-account-usage.service.ts`/`codex-account-probe.ts`) when the Codex home's
  `getBillingMode()` is `'api-key'`.
- `libs/shared/src/lib/types/plan-limit.types.ts` (`PlanLimitOwnerSnapshot`, ~246-279+): add
  `apiKeyUsage?: ApiLaneSpend`.
- Tests: Codex API-key session writes a ledger row and the snapshot carries `apiKeyUsage`;
  Codex ChatGPT-subscription session still calls `rateLimits/read` and writes no ledger row
  (regression); `lane-spend-ledger.service.spec.ts` untouched and still green.

### Batch 3 — Dashboard card (frontend)
Files:
- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
  (359-456 pattern): new branch — when `owner.apiKeyUsage` is present, build a spend-card VM
  (title "API key · pay-as-you-go", `periods.today/7d/30d`, label cost as a lower bound when
  `unpricedEvents > 0`), mirroring the existing `usageOnly`/`buildProviderLimitCard` branches
  (315-456) rather than inventing a new pattern; "empty" state ("recorded since …") when
  `availability === 'unavailable'` or `coverage === 'none'`.
- `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts` (239-261) or a new sibling
  component in the same directory if the VM shape doesn't fit the existing card's template.
- Tests: view-model spec (data/empty/unavailable branches, lower-bound labeling) + component spec.
- Not a new UI surface (same card grid, existing precedent) — no `design` phase; before/after
  screenshots of the dashboard (Electron, light + dark) captured at completion instead.

## Regression safety (step 7/10 of the issue)
- Existing `lane-spend-ledger.service.spec.ts` suite must stay green untouched.
- A subscription-billed session (Claude plan or Codex ChatGPT plan) must still show plan-limit
  meters, set no `billingMode`/`ownerKey` that would make `LaneSpendLedgerService.recordUsage`
  accept it (it already gates on `billingMode === 'api-key'` — `lane-spend-ledger.service.ts:66`),
  and must not call Codex's `rateLimits/read` suppressed.
