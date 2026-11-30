# Fix provider/pricing dashboard bugs before v2.0.0 release

## Scope delivered

1. **Unpriced/unknown models**
   - Added confirmed-official Anthropic legacy IDs to `anthropic-rate-card.ts`
     (opus-4-5/4-6/4-7/4-1/4, sonnet-4-5/4), verified against
     `platform.claude.com/docs/en/about-claude/pricing`.
   - Fixed `claude-haiku-5-5` always-unpriced on the dashboard: `findModelPricing`
     now accepts an optional `contextTokens` and `UsagePricingService` passes
     `inputUncachedTokens + cacheReadTokens + cacheWriteTokens`.
   - Fixed literal `"unknown"`/`"unknown/unknown"` model ids from
     `codex.source.ts` and `opencode.source.ts`: they now emit `''` until the
     real model id is known, and the dashboard shows "Model not recorded".
   - Investigated the `[1m]` variant-tag claim (pricing.utils.ts
     `calculateExactMessageCost`): NOT a bug. `pricing-review-regressions.spec.ts`
     ("keeps native variant distinct from the base rate") deliberately asserts
     that a `[1m]`-tagged id must NOT silently fall back to the base rate for
     the native Anthropic billing path, because 1M-context pricing can differ
     from standard pricing and there is no confirmed `[1m]`-specific native
     rate in the card. Stripping the tag would make this test fail and would
     risk under-pricing real 1M-context usage. Left unchanged.
   - Investigated GPT rows / `pricesCacheTokens` / `hasUnknownCacheCreationTtl`
     / `billingMode: 'unknown'`: all working as designed (the Codex rate card
     already prices cache read/write for its 7 known ids; unlisted GPT ids are
     intentionally left unpriced; `billingMode: 'unknown'` is the live-session
     exact-cost path, unrelated to the dashboard's historical pricing path).
     No change.

2. **Plan-limit card grid** — `plan-limits-panel.component.ts`: replaced the
   `flex flex-wrap` + container-query flex-basis hack with
   `grid-template-columns: repeat(auto-fill, minmax(min(15rem, 100%), 1fr))`,
   so a short last row never stretches. Checked other dashboard card grids
   (kpi-strip, chart rows) — they already use fixed-column CSS grid, no fix
   needed there.

3. **Claude API-key provider card** — `subtitleFor` (`plan-owner.model.ts`)
   hard-coded "Subscription quota" for every known owner, including one whose
   `identityKind` is `'credential'` (API key). Fixed to show
   "API key · pay-as-you-go" for a credential-identified owner.
   Scope decision: did NOT implement the full new token/cost-breakdown card
   (today/7d/30d, reusing `UsageAnalyticsService`) — see "Deferred" below.

## Independent code-logic review (addressed)

- **Blocking, fixed:** `findConditionalAnthropicRate` (pricing.utils.ts) stripped
  variant tags via `normalizeModelKey` before comparing to `claude-haiku-5-5`,
  so a `[1m]`-tagged Haiku 5.5 id silently resolved to the standard-context
  tariff instead of staying unpriced. Fixed to compare against a
  tag-preserving normalization (provider-prefix and date-snapshot stripped,
  variant tags kept), mirroring how the native Anthropic path already keeps
  tagged ids distinct from their base. Added regression tests
  (`pricing.utils.spec.ts`).
- **Moderate, fixed:** `subtitleFor`'s new `identityKind === 'credential'`
  branch dropped the "and account activity" signal for a credential owner
  that also has `owner.activity`. Fixed to append it, matching the
  subscription branch's existing behavior. Added a regression test
  (`plan-tile-view.model.spec.ts`).
- Reviewer also independently confirmed items 1 and 2 (the ~15 existing
  `findModelPricing` call sites, the context-token sum, the `'unknown'`
  literal removal, the view-model ternaries, and the grid CSS) have no
  defects.

## Deferred to v2.0.1 (separate PR; decision: coordinator + user, 2026-11-30)

The "API key · pay-as-you-go" usage card (today/7d/30d token and cost
figures for a direct-Anthropic-API-key owner) is explicitly OUT of this PR.
Ship v2.0.0 without it; build it in v2.0.1 against the issue the coordinator
files. This PR's own `plan-owner.model.ts` fix (the `subtitleFor` auth-kind
text) stays in, since it needed no hot-path change.

### Why it is deferred: full trace for the follow-up

**What already exists (confirmed by reading the code, not assumed):**
- `SessionUsageContribution` (`libs/backend/platform-core/src/interfaces/session-usage-sink.interface.ts`)
  already carries `ownerKey?: string | null` and
  `billingMode?: 'subscription' | 'api-key' | 'unknown'` per event, plus a
  full per-model token/cost breakdown (`SessionUsageModelDelta`).
- `LaneSpendLedgerService` (`libs/backend/vscode-core/src/services/lane-spend-ledger.service.ts`)
  already implements both `SessionUsageSink.recordUsage` (gated: accepts an
  event only when `billingMode === 'api-key'` AND `ownerKey` is set — see
  lines ~65-72) and `LaneSpendReader.readSpend(ownerKey, nowMs): Promise<ApiLaneSpend>`
  (`libs/backend/platform-core/src/interfaces/lane-spend-reader.interface.ts`).
- `ApiLaneSpend.periods.{today,"7d","30d"}`
  (`libs/shared/src/lib/types/rpc-lane-spend.types.ts`, `LaneSpendPeriod`)
  already has exactly the shape the card needs: `inputTokens`,
  `outputTokens`, `cacheReadTokens`, `cacheCreationTokens`,
  `knownCostMicroUsd`, `pricedEvents`, `unpricedEvents`. No new type is
  needed for the data itself once events reach the ledger.

**The actual blocker — traced through every current producer:**
1. `LaneSpendLedgerService` is registered nowhere in the Electron (or CLI) DI
   composition root. Only its own file, its spec, and the `vscode-core`
   barrel export reference it — zero `@inject` sites exist anywhere else.
   Task `TASK_2026_2280_d807` built this ledger in batches 2A-2D and its own
   review (`code-logic-rereview-2.md`, row B1) explicitly recorded: "Tokens
   `LANE_SPEND_READER/LEDGER` (`di/tokens.ts:34-36`) are still not registered
   in Electron or CLI; deferred to 2I/2J." That follow-up never shipped —
   this is a known, tracked, half-finished feature, not a working path that
   was simply never read from.
2. None of the four current usage producers that call `recordUsage` ever set
   `billingMode` or `ownerKey` on the contribution they build. Checked all
   four construction sites directly:
   - `'sdk-owner'` — `libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts`,
     function `ownerTurnContribution` (~line 1307). This is the MAIN Claude
     Agent SDK chat-turn path — the one that matters for this card.
   - `'codex-checkpoint'` — `libs/backend/agent-sdk/src/lib/session-metadata-store.ts`,
     function `checkpointTurnContribution` (~line 341).
   - `'provider-session'` — `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts`,
     function `providerSessionUsageContribution` (~line 52). Antigravity/Grok/OpenCode, not Claude.
   - `'cli-lane'` — `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts`,
     function `recordLaneUsageOutcome` (~line 154). Background CLI agent
     lanes, not the interactive chat session this card is about.
   So even after registering the DI tokens, the ledger would still receive
   zero events — `recordUsage`'s own gate drops every one of them today.
3. To make a native Claude chat session (direct API key) populate the
   ledger, `session-stats-owner.service.ts`'s `ownerTurnContribution()` needs:
   - `billingMode`: computable via `ModelResolverService.isSubscriptionCovered()`
     / `isDirectAnthropic()` in `libs/backend/auth-providers/src/lib/auth/model-resolver.ts`
     (~line 172) — already a live chokepoint, derived from the auth env on
     every call.
   - `ownerKey`: the session's resolved `QuotaOwnerRef.key`, via the same
     owner resolver `PlanLimitOwnerDiscoveryService` already uses
     (`ownerForProviderKey`/`ownerForSession` in auth-providers).
   `session-stats-owner.service.ts` is explicitly documented (its own doc
   comments) as a deliberately careful, best-effort, "never throws, never
   breaks the stream" hot path for every live chat turn in the app — the
   busiest, most correctness-sensitive telemetry path there is. It also has
   no sink fan-out today: `SESSION_USAGE_SINK` is a single optional DI token
   bound only to the SQLite persistence sink
   (`persistence-sqlite`'s `registerSessionStoreServices`); adding lane-spend
   needs either a second injection point or a composite/fan-out sink.

**Full scope for the v2.0.1 follow-up, in order:**
 a. Register the two deferred DI tokens (`LANE_SPEND_READER`, presumably a
    `LANE_SPEND_LEDGER` write-side token) in `apps/ptah-electron`.
 b. Design the sink fan-out so `session-stats-owner.service.ts` can write to
    both the SQLite sink and the lane-spend ledger without changing the
    existing `SESSION_USAGE_SINK` contract for every other producer.
 c. Thread `billingMode` + `ownerKey` into the `'sdk-owner'` producer's
    contribution builder, with new tests for that threading (this is the
    hot-path change — budget real review time for it).
 d. Wire `PlanLimitOwnerDiscoveryService`'s Anthropic-direct branch
    (`plan-limit-owner-discovery.service.ts` ~line 447-453, currently hard-coded
    `'unsupported-auth'`) to call `LaneSpendReader.readSpend(ownerKey)` and
    add a typed optional field to `PlanLimitOwnerSnapshot` (e.g.
    `apiKeyUsage?: ApiLaneSpend`) rather than a parallel contract.
 e. Build/extend the dashboard card UI: title "API key · pay-as-you-go",
    render `periods.today/7d/30d`, label any `unpricedEvents > 0` cost as a
    lower bound.
 f. Full test coverage, backend and frontend.
 g. Regression-check: subscription-billed sessions unaffected, existing
    `lane-spend-ledger.service.spec.ts` suite unaffected.

Steps (d)-(e) are cheap once (a)-(c) land, since the data shape already
exists end-to-end. Steps (a)-(c) are the real work, and (c) specifically
touches a hot path — that is why this PR does not attempt it.
