# Phase C implementation plan for TASK_2026_2500_a379

Start with configured models (§4) and quota evidence (§3), then cost (§1) and bounded exploration (§2).
Defer the Ollama repair (§5) pending a reproducible run. The current tree already penalizes burn and explores model/effort pairs.
The December 14 observations in TASK_2026_2484_b68b/context.md:52–66 predate or omit those paths.

## Reading the examples

- L = `libs/backend/lane-routing/src/lib`, S = `libs/shared/src/lib`, C = `libs/backend/cli-agent-runtime/src/lib/cli-agents`.
- A = `libs/backend/auth-providers/src/lib/quota`, R = `libs/backend/rpc-handlers/src/lib/services`.
- V = `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders`, O = `libs/backend/lane-outcomes/src/lib`.
- P = `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers`. Examples use illustrative blended totals, equal preferences and no pin or rule.
  They predict rank before the decision model. A lead of 5 or less permits rotation (L/ranking/spread.ts:89–103,175–188).
- Keep constraints, reviewer family, accepted pins, rule exclusions and preferences, effort floors and decision-model authority.
  L/pipeline/phase-plan.ts:205–259,307–361 applies these around scoring. Most recorded spawns were pinned, limiting potential savings.
- Use pure typed helpers, immutable evidence and the supplied clock. No new dependencies, live pricing calls, random draws or score-time I/O.

## 1. Cost and headroom

**Cause.** L/ranking/score.ts:528–559 adds prior, learned, exploration, preference, limit and optional override.
Lines 577–596 already include subscription pressure in limit. There is no model cost term.
L/routing-constants.ts:24–52 sets the legacy learned cap at ±15, preference boosts at 12/8/4/2 and burn at 0/−5/−12.
The evidence path uses blended local scores (L/ranking/score.ts:279–292,535–544). Use §3 for headroom exactly once.

**Available data.** S/utils/pricing.utils.ts:49–100,112–136,415–428 exposes catalog rates and an exact lookup over mutable runtime pricing.
S/utils/codex-rate-card.ts:45–52,66–73 lists gpt-6.2-sol at $2/$10 and gpt-6-astra at $10/$50 per million input/output tokens.
For 100k input and 10k output that is $0.30 vs $1.50. Do not assign that Astra row to gpt-6.3-astra.
These rates cannot establish subscription quota consumption. V/route-namespace.builder.ts:146–153 reports seven-day owner spend.
C/lane-completion-outcome.ts:154,223–228 stores nullable reported cost on the outcome and separately estimates usage cost.
L/matrix/choice-evidence.ts:159–162,173–199,256–265 aggregates finite costs by family, model, effort and task, including failed runs.
A zero count means missing. No measured coverage for these particular models is established by the task evidence.

**Smallest fix.** In L/ranking/score.ts at pair resolution, use the existing exact choice key and its cost aggregate.
For concrete API-key pairs with ≥3 measured runs, all spawned runs measured and delivered, apply a proposed −3 at mean ≥$0.50,
−6 at ≥$1, otherwise 0. Skip absent, invalid, pooled family/default, user-scored and legacy evidence. Never reward missing cost.
Use the existing billing classification (S/utils/lane-billing.ts:8–25). Defer price-based estimates and subscription dollar weights
until token mix, provider identity and quota conversion are known. Check coverage on a replay before enabling thresholds.
If coverage is zero, ship the headroom change independently and defer this term until telemetry is populated.

**Example.** With complete API-key samples averaging $1.50 and $0.30, a configured pair at 82 falls to 76.
Its challenger at 81 now leads by 5, still inside the promotion band. A challenger tied at 82 before cost now leads by 6 and replaces the baseline
(L/ranking/score.ts:302–320). Across lanes 82 vs 81 becomes 76 vs 81, eligible for rotation. These are hypothetical means.

**Files and tests.** Add optional nonzero `cost` in L/contracts/route-decide-result.schema.ts:125–145, weights in L/routing-constants.ts,
and include it in L/ranking/score.ts, L/ranking/spread.ts:131–169 and L/reasons/compile-reasons.ts:409–423.
Keep the explored pair's cost and reconcile exploration to the exploit total at score.ts:360–370.
Extend L/ranking/score-choice.spec.ts, L/ranking/spread.spec.ts and L/reasons/compile-reasons.spec.ts for boundaries, null,
partial and failed samples, cross-effort isolation, pins, override arithmetic and trace sums. Risk is bias against well-instrumented
or difficult workloads. Compare delivery and cost per delivered task by kind before widening coverage.

## 2. Cold lanes rarely enter the offer order

**Cause.** L/ranking/score.ts:539–541 gives +5 below three local samples. Its separate fifth-run trial requires an established
baseline on that same lane and preserves the exploit total (340–370,439–469). L/brief/evidence-health.ts:29–62 suggests
only alternatives already within 5. The brief comes too late to admit a distant lane and its suggestion need not have n < 3.

**Smallest fix.** Add one pure pre-spread adjustment in L/pipeline/phase-plan.ts:307–326 after eligibility and pool resolution.
Start with tests phases only, rotation enabled, no pin, rule, preference, override, user score or simultaneous pair trial.
Require choice evidence. Sum `routedRuns(id, taskKind)` once per distinct eligible lane (L/matrix/choice-evidence.ts:268–271).
On count mod 5 = 4, choose one healthy, confirmed-room lane with no pressure, no recent failure, n < 3 and fewer than
three exact model spawns across efforts. Break ties by least spawned then ordinal id. Require a mature leader.
Add only enough to reach leader minus 5, capped at +25 extra. Skip if already in band or the gap exceeds 30.
Update both total and exploration, leaving normal spread and automatic selection intact. Never execute the brief as a command.

**Example.** Unknown cold 50 + 5 − 5 = 50 stays ineligible for a trial. A confirmed cold 55 vs 80 at count 14
gets +20 to 75. With the leader last picked and only these two lanes, rotation offers the cold lane first.
Against 95 it remains 55. The mature seven-failure example in §5 gains nothing.

**Files and tests.** Add L/ranking/lane-exploration.ts and L/ranking/lane-exploration.spec.ts, use L/routing-constants.ts,
L/pipeline/phase-plan.ts and L/pipeline/phase-plan.spec.ts. Exercise counts 13/14/15, exact gap bounds, ties, three spawns,
blocked or unhealthy pools, review, preferences, pins, rules and rotation off. Preserve L/pipeline/route-off-golden.spec.ts.
Risk is repeated trials while outcomes lag or the inventory changes. This cadence counts observed runs, never guarantees dispatch.
Defer forced cross-lane selection and broader phases until trial delivery rates support them.

## 3. Timeout inversion and selecting the right window

**Cause.** V/route-namespace.builder.ts:124–143,189–222 forwards the highest used percentage, nullable reset, kind and optional
duration, plus owner snapshots for alternative pools. S/types/plan-limit.types.ts:56–59,82–110,263–267 makes fields optional.
S/utils/plan-limits/lane-state.ts:387–400 returns the worst pool's windows. L/pipeline/phase-pool.ts:42–50,73–83 changes
state and recalculates limit but retains the original burn. A sibling can inherit another pool's pressure.
L/ranking/candidate.types.ts:155–183 builds facts. L/pipeline/gather.ts:295–310 drops burn when disabled.
S/utils/lane-burn.ts:4–14,37–61 requires usage, future reset and duration or a supported kind. It floors elapsed fraction at 5%.

**Cache reality.** A/plan-usage.service.ts:88,111–117,356–375,638–671 has a 30s scoped cache and serves stale readings
on settled transient failures. A/readers/antigravity-cli-usage.source.ts:75,542–546 caches successful windows for 60s.
A/plan-limit-ledger.service.ts:410 and A/plan-usage.service.ts:735–743 supply owner evidence. It cannot prove fresh room.
C/limits/lane-limit-lookup.service.ts:190–232,260–293,355–365 races and aborts the read, losing its snapshot on timeout.
L/pipeline/gather.ts:410–444 reserves 25ms for settlement but its outer deadline also emits bare unknown.
The observed timeout alone cannot distinguish the two races or prove any cached reading survived.

**Smallest fix.** First make V/route-namespace.builder.ts select the highest pressure among applicable active windows, then
highest usage on ties, using shared burn derivation at the supplied time. Carry the selected window per pool in
L/route-candidate-source.port.ts. In L/pipeline/phase-pool.ts replace the lane window and recompute only burn for the
resolved pool, preserving global constraints, health, billing and recent limits. Clear unmatched pool burn.
Pass the enabled flag through L/pipeline/gather.ts and L/ranking/candidate.types.ts so a disabled penalty stays disabled.

For a routing timeout after resolving a verified Antigravity owner, expose a synchronous scoped cache peek in A/plan-usage.service.ts.
In C/limits/lane-limit-lookup.service.ts retain the resolved target for the inner timer. Keep the timeout result and attach
the peeked snapshot as stale for routing only. Reuse only an available same-scope reading
aged 0–120s by original read time with a future reset, preserving invalidation and ledger blocks.
No retry or extended deadline. Skip refresh, caller cancellation, changed identity, missing scope, passed reset and outer deadline.
In V/route-namespace.builder.ts carry a soft hint only for a matching known pool with all applicable windows below 30%,
valid percentages and no adverse evidence. In L/ranking/score.ts soften unknown from −5 to −2 only for that hint.
Keep state unknown, never grant confirmed room or exploration, and never weaken near/at-limit or recent failure.
Defer a persistent cache and fallback before owner resolution because account and pool identity would be ambiguous.

**Example.** Weekly Codex 74% with four days left gives 0.74 / (3/7) = 1.73, high, so 85 − 12 = 73 already
when that subscription window reaches scoring. A timed-out Gemini at 79 − 5 = 74 is within rotation distance.
A safe cached 13% gives 79 − 2 = 77, still rotatable. A fresh confirmed 13% gives 79, outside the band.
If a higher-usage slow window masked Codex pressure, fixing window selection changes 85 vs 74 to 73 vs 77.
Missing reset or unsupported duration gives no burn. Near-limit starts at 90% (S/utils/plan-limits/evidence-precedence.ts:11).

**Tests and risks.** Extend A/plan-usage.service.spec.ts, C/limits/lane-limit-lookup.service.spec.ts, V/route-namespace.builder.spec.ts,
L/pipeline/gather.spec.ts, L/pipeline/phase-plan.spec.ts and L/ranking/score.spec.ts. Use fake timers for both deadlines,
expired and invalidated cache, owner switch, stale high usage, local blocks, two pools, unknown models, burn off and sibling rescue.
Stale low usage can hide a recent burst. Limit relief to 3 points and retain timeout, original timestamp and stale diagnostics.

## 4. System CLI configured fallback

**Cause.** R/lane-model-listing.adapter.ts:117–162 emits reported/fallback only, while line 233 marks Ptah CLI selectedModel.
L/pipeline/gather.ts:707–721 takes the first configured entry. C/agent-spawn-environment.service.ts:72–81,239–257 already reads
the mapped workspace settings. C/lane-spawn-policy.ts:287–299 orders request, concrete route, setting, CLI default.

**Smallest fix.** Extract the existing key map and trimmed setting lookup into a shared static helper on the already exported
AgentSpawnEnvironment (libs/backend/cli-agent-runtime/src/index.ts:7). Reuse it in C/agent-spawn-environment.service.ts
and inject the host workspace into R/lane-model-listing.adapter.ts. Mark only an exact concrete listed match configured,
retaining deduplication and efforts. Ignore blank, automatic, sentinel and unlisted values. Leave Ptah CLI unchanged.
Defer reading native CLI files or guessing from list order. The existing workspace setting is authoritative for this fallback.

**Example.** No bonus. With no configured fallback the system path can take a concrete 71 over lane-default 75
(L/ranking/score.ts:174–183,324–326). A listed configured 75 against 71 restores 75 and overtakes a peer at 73 by total.
An eligible 82 still clears the 5-point band. This changes baseline selection, never pins the model.

**Tests and risks.** Extend R/lane-model-listing.adapter.spec.ts, C/agent-spawn-environment.settings-routing.spec.ts,
L/pipeline/gather.spec.ts and L/ranking/score-choice.spec.ts for duplicates, missing settings, tier/auto aliases, promotion,
explicit request and route priority. Catalog refresh can lag setting edits (L/catalog/lane-catalog.store.ts:41–56).
Test refresh after a setting change and avoid caching settings separately.

## 5. Ollama review failures and missing usage

**Defer provider edits.** TASK_2026_2500_a379/context.md:18–19 records 7/7 failures, score 29 and 667 requests with zero tokens.
O/write/report-effect.ts:86–99 checks file existence, bytes and freshness. C/limits/lane-failure-class.ts:25–34 maps a completed
missing deliverable to bad-output. L/matrix/local-derivation.ts:202–213 counts qualifying misses against delivery.
P/ptah-cli-stream-loop.service.ts:758–764 gates telemetry on both token fields. This explains a possible
gap, without establishing which adapter ran, what the provider emitted or why the review artifact was missing.

**Smallest follow-up.** Identify the saved lane, provider, model and protocol from a failed run. Reproduce one isolated review
with a known writable output path. Compare redacted final response, tool writes, check results, terminal usage event and
C/lane-completion-outcome.ts:154. Fix the first proven loss only. Preserve unknown usage as null. No global blacklist.
If the Ptah stream drops counts, target the stream file above and adjacent ptah-cli-stream-loop.service.spec.ts.
For a check mismatch use O/write/report-effect.ts and O/write/report-effect.spec.ts. Test empty, stale and valid files,
absent versus actual zero usage, and final usage counted once. Keep C/limits/lane-failure-class.spec.ts as a regression guard.

**Example and risk.** Proposed delta 0. With equal limit parts, 29 vs 74 stays 29 vs 74. Seven samples exceed the cold cutoff
and reviews skip trials. A guessed cheap-lane bonus or weakened checks could reward failed work. Re-evaluate after verified deliveries.

## Verification for implementation

Run focused Jest specs listed above one project at a time, then affected TypeScript and ESLint checks per CLAUDE.md:63–70.
Replay identical frozen inputs before and after each change. Compare per-part sums, ranked order, actual offers, pinned choices,
delivery, measured cost coverage and timeout frequency. Validate Electron and shared-host adapters with the same fixtures.
