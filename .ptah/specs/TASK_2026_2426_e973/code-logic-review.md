# Code Logic Review — `TASK_2026_2426_e973`

## Summary

| Metric              | Value                                |
| -------------------- | ------------------------------------ |
| Overall score         | 8/10                                  |
| Assessment            | APPROVED                              |
| Blocking issues        | 0                                     |
| Serious issues         | 0                                     |
| Moderate issues        | 2                                     |
| Failure modes found    | 5 (all with existing, correct handling) |

This is a same-family (Claude-reviewing-Claude) fallback review — no cross-family CLI lane was
available (`antigravity` not signed in, `opencode` stuck queued). I read every tracked diff hunk
(32 tracked files) plus the two untracked new files the tracked diff omits
(`libs/backend/platform-core/src/composite-session-usage-sink.ts` and
`libs/backend/vscode-core/src/di/register-lane-spend.ts`, with their specs), the lane-spend gate
(`libs/backend/vscode-core/src/services/lane-spend-ledger.service.ts`, out of diff, read for
context), and the `isDirectAnthropic`/`isSubscriptionCoveredProvider`/`ApiLaneSpend` helpers the
diff depends on. I did not re-run the full suite; batches.md's reported verification runs
(`npm run verify -- --related -p <projects>` per batch, all passing) are consistent with what the
diff implies, and the logic traced below matches the tests that exist for it.

## Five logic questions

### 1. How does this fail silently?

- `SdkAgentAdapter.resolveRunOwnerKey` (`sdk-agent-adapter.ts:454-477`) and
  `PlanLimitOwnerDiscoveryService.codexBillingMode`/`apiKeyEntry`
  (`plan-limit-owner-discovery.service.ts:1151-1202`) both swallow a failed owner/spend lookup and
  fall back to "unattributed"/"no apiKeyUsage". This is the intended degrade path (confirmed by
  tests at `sdk-agent-adapter.spec.ts:298-305` and
  `plan-limit-owner-discovery.service.spec.ts:943-957`), not a hidden defect — a failure here
  costs the user a dashboard card, not correctness of the ledger. Logged via `logger.warn`/`debug`
  in every case, so it is observable, just not loud.
- `CompositeSessionUsageSink.fanOut` (`composite-session-usage-sink.ts:71-96`) deliberately
  swallows a secondary sink's (the ledger's) throw/rejection and reports it via
  `logger.warn` (:100-105) so the primary (SQLite) path is never affected. This means a ledger
  write can silently fail while the turn otherwise succeeds — by design (the card will just be
  stale/missing), but worth naming: there is no user-facing signal distinguishing "no spend
  because none occurred" from "no spend because the ledger write keeps failing." Moderate, not
  blocking, since `apiKeyUsage.availability === 'unavailable'` is the one surfaced distinction and
  it only covers a failed *read*, not a history of failed *writes*.

### 2. What user action produces unexpected behaviour?

- None found that misattributes subscription spend as API-key spend (the highest-stakes risk
  named in the brief) — see the Billing-mode correctness section below.
- A user who runs a Codex home against a *non-default* Codex installation path will not see
  API-key spend for that home: `ownerForCodexHome()` in `codexHomeEntry`
  (`plan-limit-owner-discovery.service.ts:1142`) is called with no `home` argument, i.e. it always
  resolves the *default* home. This is a documented, accepted limitation
  (`batches.md:73-74`), not a new regression — `resolveCodexHomeOwner` already had the same
  default-home scope before this diff.

### 3. What input data produces a wrong answer?

- None identified in the pricing/cost math: `spendRow` (`provider-limit-card.view-model.ts:1635-
  1659`) and the lane-spend-ledger `rowCost`/accumulation (not in diff, read for context) only add
  to `knownCostMicroUsd` for priced events, so a mix of priced/unpriced events can never render a
  precise-looking dollar figure that quietly excludes the unpriced ones — it is always tagged
  `lowerBound: true` by the `period.unpricedEvents > 0` branch. Verified against the full test
  matrix (`provider-limit-card.view-model.spec.ts:1491-1528`) including the "zero events of any
  kind" and "all events unpriced" edge cases.

### 4. What happens when a dependency fails?

- `IStateStorage` (ledger persistence) failing at construction or on write: handled by
  `LaneSpendLedgerService`'s `available`/`enqueue`/`readForRepair` machinery (out of this diff,
  read for context) — a write failure propagates as a rejection that `CompositeSessionUsageSink`
  isolates per the fan-out contract above.
- `ICodexAuthService.getBillingMode()` throwing: caught in `codexBillingMode()`
  (`plan-limit-owner-discovery.service.ts:1155-1166`), logged at debug, falls back to the old
  plan-read path — correct, matches the "undetermined/failed check" regression test
  (`plan-limit-owner-discovery.service.spec.ts:1009-1025`).
- `ProviderOwnerResolver.ownerForSession`/`ownerForCodexHome` throwing or being slow: Claude side
  is bounded by a 2s race (`RUN_OWNER_RESOLVE_TIMEOUT_MS`, `sdk-agent-adapter.ts:131,454-477`) and
  never blocks session start; Codex side (`resolveApiKeyOwnerKey`,
  `codex-chat-host-ports.ts:242-261`) is synchronous and try/caught, so a thrown resolver cannot
  stall a chat open. Both paths correctly leave `ownerKey` undefined on failure rather than
  defaulting to a fabricated or ambient key.

### 5. What is missing that the requirements never mentioned?

- No distinction in the UI between "the ledger has never seen this key's usage" and "the ledger
  write previously failed" (see Q1) — the card's "No spend recorded" copy
  (`provider-limit-card.view-model.ts:1686-1690`) reads identically for both, which is probably
  the right trade-off (a write-failure counter was never asked for) but is worth naming as a gap.
- A session that changes its API key mid-run (rotates the key, same session) keeps the
  `ownerKey` resolved at `beginRun`/session-open time for the life of that run — correct per the
  plan's "resolved once per run" design, but it does mean usage after a mid-run key rotation is
  attributed to the *old* key's owner. Not a realistic concern for Claude CLI sessions (the auth
  env is fixed per run); flagged only because the requirements never discuss key rotation.

## Failure modes

### Secondary ledger sink throws or rejects

- Trigger: `LaneSpendLedgerService.recordUsage` throws synchronously (e.g. a corrupt in-memory
  state after a bad `SpendEventSchema.parse`) or its persistence promise rejects.
- Symptom: the chat turn completes normally; the dashboard card for that owner simply never
  updates for that event; a `warn` log line is emitted.
- Evidence: `composite-session-usage-sink.ts:71-96` (`fanOut`), confirmed by
  `composite-session-usage-sink.spec.ts:38-58`.
- Current handling: isolated from the primary (SQLite) sink and from the caller; reported via
  `CompositeSessionUsageSinkLogger.warn`.
- Recommendation: acceptable as-is (matches the "best-effort, never throws" rule this codebase
  already applies to the hot path); no change required.

### Owner resolution races past its timeout (Claude)

- Trigger: `ownerForSession` takes longer than `RUN_OWNER_RESOLVE_TIMEOUT_MS` (2s) — e.g. a slow
  secret-store read.
- Symptom: the run still starts; `billingMode: 'api-key'` is set but `ownerKey` is omitted, so the
  ledger gate (`event.ownerKey` falsy ⇒ ignored, `lane-spend-ledger.service.ts:67-71`) drops the
  event — that turn's spend is lost (not misattributed, just missing from the card).
  the `setTimeout` created inside `Promise.race` keeps the event loop alive for up to 2s after
  the slower resolution if the fast path (the timeout) wins; the `finally` clears it, so no leak.
- Evidence: `sdk-agent-adapter.ts:454-477`.
- Current handling: logged, run unaffected, no retry.
- Recommendation: acceptable; a dropped spend row for one turn is a low-cost failure mode and a
  retry would reintroduce the "resolve before the turn ends" risk the plan explicitly avoided.

### Codex API-key home with no resolvable account owner

- Trigger: an API-key Codex home where `account/read` returns nothing (expected for `apiKey`
  accounts per `ICodexAuthService`).
- Symptom: `ownerForCodexHome(home)` falls back to a stable home-path-derived key
  (`openai-codex#unknown:…`); usage from different API keys used against the *same* Codex home
  directory collapses into one ledger row.
- Evidence: `batches.md:69-74` (documented, accepted); confirmed in code by the unconditional
  `ownerForCodexHome()`/`ownerForCodexHome(home)` calls in `codexHomeEntry`
  (`plan-limit-owner-discovery.service.ts:1142`) and `resolveApiKeyOwnerKey`
  (`codex-chat-host-ports.ts:242-261`).
- Current handling: accepted, documented limitation; rows stay findable because discovery reads
  under the exact same derived key.
- Recommendation: no change needed for this PR; worth a follow-up issue if users report shared
  Codex-home multi-key setups.

### Zod schema silently dropping billing fields (pre-existing-bug-class, fixed here)

- Trigger: before this diff, `sessionUsageContributionSchema` (agent-sdk) and
  `liveContributionSchema` (SQLite sink) were `.strict()` without `ownerKey`/`billingMode` —
  any event carrying those fields would have been rejected/stripped to `null` by `.strict()`
  parsing, silently losing every API-key event.
- Symptom (counterfactual, now fixed): every API-key spend row would have vanished before
  reaching the ledger, with no visible error (strict-schema parse failures on an otherwise valid
  shape are easy to miss).
- Evidence: `session-usage-sink.ts:124-131` (agent-sdk), `sqlite-session-usage-sink.ts:62-68`
  (SQLite) — both now list `ownerKey`/`billingMode` as optional fields; regression test at
  `session-usage-sink.spec.ts:759-763` explicitly checks a bad enum value (`billingMode: 'free'`)
  is still rejected (`toBeNull()`), i.e. the fix is additive, not a validation hole.
- Current handling: fixed in this diff (batches.md names it as a correctness fix found during
  implementation, not part of the original plan).
- Recommendation: none — correctly fixed and tested.

### CompositeSessionUsageSink.flush `Promise.allSettled` destructuring

- Trigger: none in practice — noted only because the pattern looks fragile on a quick read.
- Symptom: `fanOut(..., waitForAll = true)` does `Promise.allSettled([primary, ...secondaries])
  .then(([outcome]) => { if (outcome.status === 'rejected') throw outcome.reason; })` — this only
  inspects index 0 (`primary`'s settled result), which is correct because every secondary's
  promise was already wrapped in its own `.catch` before entering the array (line 78-80), so no
  secondary can ever appear as `'rejected'` in that array. The `allSettled` call's only real job is
  to block until every sink (including secondaries) has settled before resolving/rejecting.
- Evidence: `composite-session-usage-sink.ts:86-96`.
- Current handling: correct, but the single-element destructure obscures the actual invariant
  (that secondaries can't reject) to a reader who doesn't trace back to line 78-80.
- Recommendation: Minor — not a logic bug, just an opportunity for a comment explaining why only
  index 0 is checked. Not re-flagging in Moderate/Minor section below to avoid double-counting;
  recorded here since it's adjacent to a correctness question this review was asked to settle.

## Blocking issues

None found.

## Serious issues

None found.

## Moderate and minor issues

- Moderate: No way to distinguish "no API-key usage because none occurred" from "no API-key usage
  because a ledger write failed" in the dashboard card copy (see Q1/Q5) —
  `provider-limit-card.view-model.ts:1680-1690`.
- Moderate: `sdk-agent-adapter.spec.ts:3183` changes an unrelated existing test's
  `ANTHROPIC_BASE_URL` fixture from `'https://api.z.ai/api/anthropic'` to
  `'http://127.0.0.1:4000'` (`executeSlashCommand` relaunch test, around line 3174-3209). The test
  asserts nothing about billing mode or owner resolution, and with either URL
  `isDirectAnthropic()` returns `false` (neither matches the direct-Anthropic regex) so the
  change has no effect on this test's outcome or on the new billing logic. It looks like an
  incidental/cosmetic edit (possibly to align fixtures with the new API-key tests nearby) rather
  than a required one. Harmless, but unexplained diff noise in a test the reviewer brief asked to
  check for "a test that passes but doesn't test what it claims" — this one still tests what it
  claims; the edit is simply unmotivated. Worth a one-line comment or reverting it.
- Minor: `CompositeSessionUsageSink.fanOut`'s `Promise.allSettled([outcome]) => ...` single-index
  check (see Failure modes, last entry) would benefit from a comment.
- Minor: `codexHomeEntry`'s unconditional default-home resolution
  (`plan-limit-owner-discovery.service.ts:1142`) is a known, accepted limitation but has no
  `// TODO`/follow-up issue reference in code; only `batches.md` documents it. A future reader of
  just the source won't know this is deliberate.

## Data flow

1. **Claude run start** (`sdk-agent-adapter.ts:1267-1283`, `:1789-1806`, `:2412-2427`) — OK.
   `runBillingMetadata` reads the run's own captured `accountingAuthEnv` (never ambient login),
   requires both a non-blank `ANTHROPIC_API_KEY` and `isDirectAnthropic(authEnv)` before calling
   the owner resolver; a subscription-covered provider gets `billingMode: 'subscription'` with no
   owner lookup; anything else gets neither field. Resolved once, passed into `beginRun`'s
   metadata.
2. **Claude hot path** (`session-stats-owner.service.ts:566-581` `beginRun`, `:1335-1406`
   `ownerTurnContribution`) — OK. `RunState.billingMode`/`ownerKey` are plain fields set once;
   `ownerTurnContribution` only copies them onto each turn's `SessionUsageContribution`. Zero new
   async/I-O/throw risk confirmed by direct read — no `await`, no fallible call, in either
   function along this path.
3. **Contribution validation** (`session-usage-sink.ts:124-131`) — OK. `.strict()` schema now
   declares `ownerKey`/`billingMode` as optional, so a run-level billing event survives parsing;
   an invalid enum value is still rejected (tested).
4. **Fan-out** (`composite-session-usage-sink.ts`, registered in
   `apps/ptah-electron/src/di/phase-1-infra.ts:165-172` and
   `libs/backend/cli-engine/src/lib/container.ts:533-539` via
   `libs/backend/vscode-core/src/di/register-lane-spend.ts`) — OK. The composite wraps the
   SQLite sink (captured by reference from `registerSessionStoreServices`'s return value, not
   re-resolved from the container) as primary and the ledger as the sole secondary; registered
   over the same `PLATFORM_TOKENS.SESSION_USAGE_SINK` token immediately after the plain
   registration, with nothing resolving the token in between (verified by reading
   `register-session-store.ts`: it only calls `.register`, never `.resolve`, for that token).
5. **SQLite sink** (`sqlite-session-usage-sink.ts:62-68`) — OK. Schema accepts
   `ownerKey`/`billingMode` but the diff adds no DB-column wiring for them; they are validated and
   discarded, as documented.
6. **Ledger gate** (`lane-spend-ledger.service.ts:65-78`, out of diff) — OK (read for context).
   Requires `billingMode === 'api-key'` AND a truthy `ownerKey`; a subscription-tagged or
   unattributed event is a no-op `Promise.resolve()`.
7. **Codex session open** (`codex-chat-host-ports.ts:220-261`, called from
   `codex-chat-adapter.ts`'s open/resume path) — OK. `resolveBillingMode` (pre-existing) calls
   `ICodexAuthService.getBillingMode()` once per open/resume; `resolveApiKeyOwnerKey` (new) gates
   strictly on `billingMode === 'api-key'` before calling `ownerForCodexHome`, and both results
   are cached on the `CodexChatSession` object (`codex-chat-turn-stream.ts:52-54`) for the life of
   the session.
8. **Codex checkpoint capture** (`session-metadata-store.ts:347-361,407-420,1958-1966,2047-2061`)
   — OK. `attribution` flows from the cached session fields through
   `codex-chat-metadata-port.ts` into `updateCodexUsageCheckpoint`/`captureCheckpointUsage`/
   `checkpointTurnContribution`, read synchronously at contribution-build time; an `'unknown'`
   billing mode is stripped before it reaches the contribution object, matching the Claude path's
   treatment of unset billing.
9. **Plan-limit discovery** (`plan-limit-owner-discovery.service.ts:464-470,631-702`) — OK. A
   direct-Anthropic-key owner and an API-key Codex home both route to `apiKeyEntry`/
   `codexHomeEntry`, which read `LANE_SPEND_READER` instead of calling `rateLimits/read`; a
   subscription/undetermined/failed-check Codex home takes the unchanged `entryFor`/
   `resolveCodexHomeOwner` path (regression-tested).
10. **Dashboard card** (`provider-limit-card.view-model.ts:317-410,443-449,459-468,495-530`) — OK.
    `isUsageOnlyOwner` only fires `apiKeyUsage`'s branch when `owner.windows.length === 0`
    (API-key owners never have windows per the Batch 2 contract, so no real owner can have both);
    `apiKeyUsageOnly` distinguishes unavailable/no-data/priced states without ever fabricating a
    `$0.00`; `spendRow` marks every period containing an unpriced event as a lower bound.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Claude API-key session shows real card with cost | COMPLETE | — |
| Codex `getBillingMode()==='api-key'` session shows real card | COMPLETE | Default Codex home only (documented limitation) |
| Subscription sessions keep plan-limit meters, write no ledger rows | COMPLETE | Regression-tested on both Claude and Codex sides |
| Unknown Codex/OpenAI model stays unpriced, never $0 | COMPLETE | `pricing.utils.spec.ts:1981-1992` |
| Plan-limit discovery skips `rateLimits/read` only for confirmed API-key homes | COMPLETE | Undetermined/failed-check correctly falls back to old path |
| Honest lower-bound/unpriced labeling in the card | COMPLETE | Verified against the zero-priced-and-zero-unpriced and all-unpriced edge cases |
| Composite sink reaches both SQLite and ledger | COMPLETE | DI-tested end to end |
| Regression: existing `lane-spend-ledger.service.spec.ts` untouched | COMPLETE (per batches.md; not independently re-run) | — |

Implicit requirements not addressed: distinguishing a ledger *write* failure from "no usage yet"
in the card copy (see Moderate finding above); no follow-up-issue trail for the documented
default-Codex-home-only limitation.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Claude subscription session (OAuth, empty base URL) | YES | `isDirectAnthropic` true but `ANTHROPIC_API_KEY` absent ⇒ no `api-key` mode; falls to `isSubscriptionCoveredProvider` check | None |
| Claude session on a local proxy with an API key (e.g. z.ai via localhost) | YES | `isDirectAnthropic` false (base URL doesn't match `api.anthropic.com`) ⇒ no billing fields at all, same as before | None |
| Owner resolution fails/times out | YES | `billingMode` still set, `ownerKey` omitted, ledger gate drops the event | Spend for that turn lost, not misattributed — acceptable |
| Owner resolves with `identityKind: 'unknown'` | YES | Treated as no owner (`ownerKey` omitted) on both Claude and Codex sides | None |
| Codex home undetermined/probe failure | YES | Falls back to old plan-read path, no spend read attempted | None |
| Zero priced and zero unpriced events in a period | YES | Renders `—`, not `$0.00` | None |
| All events in a period unpriced | YES | Renders `Not priced`, not a fabricated dollar figure | None |
| Mixed priced/unpriced events in a period | YES | Renders the known cost tagged `≥` | None |
| Ledger secondary sink throws | YES | Isolated by `CompositeSessionUsageSink`, primary (SQLite) unaffected | No write-failure signal surfaces to the card (see Moderate) |
| Multiple API keys against the same Codex home | PARTIAL | Collapsed into one home-derived owner key | Documented, accepted limitation |
| Non-default Codex home | NO | `ownerForCodexHome()` always resolves the default home | Documented, accepted limitation (pre-existing scope, not a regression) |

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: none rises to blocking or serious; the residual risk is the already-documented
  default-Codex-home-only / multi-API-key-collapse scope limitation, which the implementers
  correctly chose not to solve in this PR.
- What a robust implementation would add: (1) a card-visible distinction between "no usage
  recorded yet" and "the last ledger write failed," (2) a `// TODO`/issue reference at the
  default-home call sites in `plan-limit-owner-discovery.service.ts` and
  `codex-chat-host-ports.ts` so the limitation is discoverable from the code itself, (3) revert or
  explain the unrelated `ANTHROPIC_BASE_URL` fixture change in
  `sdk-agent-adapter.spec.ts:3183` to avoid diff noise a later reader might mistake for
  significant.
