# Batch status

## Batch 1 — DI wiring, sink fan-out, Claude hot path — COMPLETE
Files: `apps/ptah-electron/src/di/{expected-resolvable,phase-1-infra}.ts`,
`libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts`,
`libs/backend/agent-sdk/src/lib/session-stats/{session-stats-owner.service,session-usage-sink}.ts`,
`libs/backend/cli-engine/src/lib/container.ts`,
`libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts`,
`libs/backend/platform-core/src/{index,composite-session-usage-sink}.ts`,
`libs/backend/vscode-core/src/{index,di/register-lane-spend}.ts` (+specs for all new files).

- `registerLaneSpendServices` (new, `vscode-core/src/di/register-lane-spend.ts`) takes the sqlite
  sink `registerSessionStoreServices` returns, wraps it + the ledger in `CompositeSessionUsageSink`,
  re-registers `PLATFORM_TOKENS.SESSION_USAGE_SINK` with the composite (tsyringe resolves the
  LAST registration for a token, confirmed), and registers the ledger under
  `LANE_SPEND_LEDGER`/`LANE_SPEND_READER`. Called right after `registerSessionStoreServices` in
  both `apps/ptah-electron/src/di/phase-1-infra.ts:168-173` and
  `libs/backend/cli-engine/src/lib/container.ts:536-539`.
- Deviation from plan (kept, reasoning sound): the ledger uses app-wide state storage, not
  workspace-scoped storage — it's keyed by account/owner and loads its table once; workspace
  storage switches folders at runtime.
- Hot path confirmed clean: `captureAcceptedTurn`/`ownerTurnContribution` only read
  `run.billingMode`/`run.ownerKey` (set once by `beginRun`) — zero new async/I/O/throw risk.
  Owner-key resolution (`SdkAgentAdapter.resolveRunOwnerKey`) runs once per run before `beginRun`
  in `startChatSession`, `resumeSession` AND `executeSlashCommand` (plan only required the first
  two), 2s timeout, failures logged not rethrown, API-key-direct-Anthropic runs only.
- Three correctness fixes beyond the original plan, all confirmed sound:
  1. **Billing-mode formula corrected.** `isDirectAnthropic(authEnv)` alone is also true for a
     normal Claude subscription (OAuth) session (empty base URL), so the plan's formula would
     have mislabeled subscription sessions as `'api-key'`. Fixed to require a direct-Anthropic
     route AND a present `ANTHROPIC_API_KEY`, matching the existing check pattern in
     `SessionQuotaProbeService.sessionRoute`/`SdkModelService`. A plain subscription session now
     gets no billing fields at all (unchanged behavior).
  2. **Zod schema gap fixed.** `sessionUsageContributionSchema` (agent-sdk) and the SQLite sink's
     `liveContributionSchema` are `.strict()` and did not list `ownerKey`/`billingMode` — every
     API-key event would have been silently parsed to `null` and dropped. Added both fields as
     optional to each schema; SQLite accepts but does not persist them (only the ledger does).
  3. **Billing mode reads `accountingAuthEnv` (captured at run start), not ambient
     `authManager.getAuthEnv()`** — matches the owner contract ("never infer an owner from
     current ambient login") and is what `ownerForSession` itself uses.
  - Owner lookup also skips an `identityKind: 'unknown'` owner (per-session keys would scatter
    unreadable rows) and leaves `billingMode: 'unknown'` unset rather than written (ledger treats
    both the same).
- Known pre-existing gap, out of scope: SQLite sink's model rows have no `cacheCreation1hTokens`
  field despite the interface declaring it; not caused by this diff.
- Verification: `npm run verify -- --related -p agent-sdk,platform-core,vscode-core,persistence-sqlite,cli-engine,ptah-electron`
  — pass (1549+291+77+3 tests). `npm run verify -- -t lint,typecheck -p <same>` — 11/12 pass;
  `ptah-electron:typecheck` OOM'd at default ~2GB heap (not a type error), passed with
  `NODE_OPTIONS=--max-old-space-size=4096`. **Flag for CI**: watch `ptah-electron:typecheck` on
  the PR; if CI also OOMs this needs a separate fix (unrelated to this diff, or exacerbated by it
  — not established either way).

## Batch 2 — Codex producers, pricing, plan-limit discovery — COMPLETE
Files: `libs/shared/src/lib/types/plan-limit.types.ts`,
`libs/backend/cli-agent-runtime/.../plan-limit-owner-discovery.service.ts`,
`libs/backend/agent-sdk/src/lib/codex-app-server/{codex-session-usage-owner,codex-chat-adapter,codex-chat-turn-stream}.ts`,
`libs/backend/agent-sdk/src/lib/wiring/codex-chat-metadata-port.ts`,
`libs/backend/agent-sdk/src/lib/session-metadata-store.ts`,
`libs/backend/rpc-handlers/.../codex-host/codex-chat-host-ports.ts` (new `resolveApiKeyOwnerKey`),
`apps/ptah-electron/src/di/codex-runtime-composition.ts` (+specs for all).

- Deviation from plan (sound, documented): did NOT inject the owner resolver into
  `SessionMetadataStore` (risk of a circular DI dependency back into agent-sdk). Instead
  billing mode/owner key are resolved once, async, where a Codex chat opens
  (`resolveBillingMode`/`resolveApiKeyOwnerKey` in `codex-chat-host-ports.ts`, Electron's
  `codex-runtime-composition.ts` resolves the owner resolver lazily next to the existing
  `billingAuth` dep) and cached on the tracked session; `checkpointTurnContribution` only reads
  the cached `{billingMode, ownerKey}` — no new call in the capture function itself.
- An API-key Codex home never gets an account owner key (`account/read` returns none for
  `apiKey`); `ownerForCodexHome(home)` falls back to a stable home-path-derived key
  (`openai-codex#unknown:…`). Unlike Batch 1 (which drops unknown-identityKind owners for
  Claude), this is kept here because discovery reads spend under the exact same key, so rows
  stay findable. Known limitation: different API keys used in the same Codex home share one
  total; a non-default Codex home isn't surfaced by discovery.
- `provider-session` producer: NO CHANGE. Confirmed it's Antigravity/Grok/OpenCode only — Codex
  live usage goes through `CodexSessionUsageOwner` → `updateCodexUsageCheckpoint`
  (`codex-checkpoint`), never through `provider-session`.
- Pricing (Step B): no rate-card gap found, no prices added. Unknown model + `billingMode:
  'api-key'` already returns `null`/`'rate-missing'`/`'unpriced'`, never 0 — added regression
  tests (`pricing.utils.spec.ts`) confirming this through the real path.
- Plan-limit discovery (Step C): new optional injections `LANE_SPEND_READER` and
  `AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH`. New `apiKeyEntry`/`codexHomeEntry` helpers: Anthropic
  direct-key and Codex-API-key owners get `apiKeyUsage` attached (status `'available'` when the
  ledger read succeeds, `'unsupported-auth'` with no spend when the ledger throws/is unbound).
  Codex subscription/undetermined/failed-check homes take the unchanged old path
  (`rateLimits/read`, no `apiKeyUsage`) — confirmed via regression test.
- **IMPORTANT for Batch 3**: an API-key owner with readable spend gets snapshot `status:
  'available'` but `windows: []` (no plan windows — there are none to show). **The card must
  render from `owner.apiKeyUsage` directly, not infer presence/absence from `status`.**
- Known gaps, out of scope for this PR (documented, not blocking): a direct-key Anthropic owner
  discovered only via session/ledger/owner-key lookup (not as the selected provider) still gets
  `unsupported-auth` with no spend; Codex checkpoint rows have no per-model cost breakdown, only
  a row total (priced only when the checkpoint's own catalog pricing is complete).
- Verification: `npm run verify -- --related -p agent-sdk,shared,cli-agent-runtime,rpc-handlers`
  pass (agent-sdk needed one existing adapter-test arg-count fix + a new API-key variant,
  otherwise clean); `npm run verify -- -t lint,typecheck -p <same + ptah-electron>` with
  `NODE_OPTIONS=--max-old-space-size=4096` — 10/10 pass.

## Batch 3 — Dashboard card — COMPLETE
Files: `libs/frontend/ui/src/lib/plan-limits/{plan-limit-card.types,plan-limit-card.component}.ts`,
`libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
(+specs for all three; no new files).

- Design decision: extended the existing usage-only card (`PlanLimitUsageOnlyVm` + new optional
  `spendRows`/`spendNote` fields) rather than a new component — an API-key owner has no plan
  limits, which is exactly what "usage only" already models; gets the "Usage only" badge, rank 5.
- `isUsageOnlyOwner` now also returns true when `apiKeyUsage` is set (otherwise an unselected
  API-key owner only showed a compact one-line entry in `withoutReadings`). `apiKeyUsage` is
  checked before `localUsage` in `buildProviderLimitCard`, decided only on `apiKeyUsage` itself
  (never `status`/window count), matching Batch 2's note.
- Cost labeling: "≥ $X.XX" (lower bound, with an "at least" a11y label + tooltip) when a period's
  `unpricedEvents > 0` OR coverage isn't complete with cache-write tokens present (ledger marks
  partial coverage when it can't tell the exact cache-write rate — conservative, may show ≥ on an
  actually-exact period). "—" for zero activity; "Not priced" (not "$0.00") for activity with
  nothing priced.
- Empty/unavailable: "empty" is decided from all-time zero events (not `coverage === 'none'`,
  since the ledger also reports `'none'` when events exist but none are priced — would've hidden
  real usage); "No spend recorded since <date>" only after a reset, else "No spend recorded yet".
  "Unavailable": clear notice, no rows, no fabricated zeros.
- Out of scope, noted not touched: `budget`/`creditEvidence` fields not shown on the card yet;
  an owner whose spend read fails gets no `apiKeyUsage` and still shows the pre-existing compact
  line (per Batch 2).
- Verification: `npm run verify -- --related -p dashboard,ui` 20/20 ui + 54/54 dashboard;
  `npm run verify -- -t lint,typecheck -p dashboard,ui` 4/4; `npm run verify -- -t
  typecheck-templates -p ptah-extension-webview` pass (real run, not cached). Not yet checked:
  real rendering/narrow-card layout — needs Electron screenshots (next step).

## Final code-logic review — APPROVED (8/10, 0 blocking, 0 serious)
Full report: `code-logic-review.md`. Same-family (Claude) fallback — both cross-family CLI lanes
tried first were unavailable (antigravity not signed in; opencode stuck queued on memory, no
confirmed room) — see decisions.md. Confirmed clean: hot-path safety, billing-mode correctness
(the one check requiring BOTH direct-Anthropic AND a present `ANTHROPIC_API_KEY`, not just an
empty base URL — a subscription session also has an empty base URL), DI fan-out reaching both
sinks, Codex subscription/undetermined regression path, frontend lower-bound/unpriced honesty.
Fixed in this round (both trivial, local, no contract change):
- Added a code comment explaining `CompositeSessionUsageSink.fanOut`'s `Promise.allSettled`
  single-index check (`composite-session-usage-sink.ts`) — was correct but unexplained.
- Added a code comment on `codexHomeEntry`'s default-Codex-home-only limitation
  (`plan-limit-owner-discovery.service.ts`) — was previously only documented in `batches.md`.
Named later task (not fixed — doesn't lose data or break a lane config, per the one-fix-round
rule): the dashboard card can't currently distinguish "no API-key usage because none occurred"
from "no API-key usage because a ledger write failed" — both read as "No spend recorded". Not
required by issue #1583; worth a follow-up if it causes user confusion in practice.
Not changed: the `sdk-agent-adapter.spec.ts:3183` `ANTHROPIC_BASE_URL` fixture tweak the reviewer
flagged as "unmotivated" — on inspection it also adds a realistic `ANTHROPIC_API_KEY` to a
third-party (`z-ai`) provider fixture, which is a reasonable tidy-up alongside the new API-key
tests, not a defect; left as-is.

## Remaining before PR
- Electron visual check: before/after screenshots (light + dark) of the affected dashboard card.
- Commit, push, open PR, watch CI.
