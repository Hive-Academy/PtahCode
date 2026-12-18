# Implementation Plan - TASK_2026_2517_aee2

## Inputs and constraints

Read `research-synthesis.md:7–62`, `decisions.md:12–23` (binding 5–7), `research-r1-scoring.md:12–92`, `research-r2-seed.md:9–145`, `research-r3-adoption.md:17–227`, `task.md:2–12` and `context.md:5–23,51–73`. FEATURE, Full. No design handoff yet. The only planned UI is the decision matrix source section. Gate 1.7 precedes that work. Gate 2 reviews the source recommendation and redistribution evidence below.

Ship four cumulative PRs in the specified order. Each must support routing without preferences, user imports, pins or a working decision model. Electron first, same backend behavior for shared hosts. Preserve installed/disabled checks, capabilities, quota pools, review independence, native model and effort support, deadlines and resume identity.

## Codebase evidence

Paths use the absolute root `W=<worktree>`. Project prefixes resolve as in the handoff. Line ranges refer to the starting worktree.

| Finding | Evidence | Consequence |
| --- | --- | --- |
| The trace predates a seed change (E1). | Synthesis:61–62, R2:47–49 | Record actual installed revision, packaged snapshot date, active override and cold/warm setting state before replay. Compare the same catalog and frozen clock across revisions. |
| Exit zero already has structured quota/auth filters and Antigravity handling. | C/agent-process-manager.service.ts:4353–4390 | D3 needs a missing wording and transport path. Scanning arbitrary successful text would introduce false positives. |
| Empty effort lists differ from absent lists. Catalog diagnostics and scoring are separate. | C/cli-adapters/antigravity-cli.adapter.ts:479–485, R/matrix/seed-catalog-match.ts:19–38,67–71, capability-matrix.store.ts:529–565 | Test actual score and sent arguments alongside diagnostics. |
| Blended local becomes prior. Exact pair profiles already bypass one skip. | R/ranking/score.ts:279–292,313–320,535–558 | Fix model-wide seeds too. Count each local contribution once. |
| History counts pins in routedRuns. A 5-point band limits model offers. | R/matrix/choice-evidence.ts:240–272, R/pipeline/phase-plan.ts:414–435 | Separate cross-lane opportunities from the per-lane model counter. |
| Approved plans already yield phases. Reminder refresh recreates six defaults. | H/chat/host-routing/host-routing.coordinator.ts:393–416,797–807, R/route-decide.service.ts:290–312 | Retain approved phases across refresh. |
| Active registry lookup searches all sessions. Missing facts throw, route overrides bypass the later pin check. | R/route/route-record.registry.ts:93–131, M/spawn-route-resolver.ts:259–330 | Bind context to caller and check actual selector overrides. |
| Only two rows had route IDs, but 104 were ranking and seven model. | R3:146–166 | Measure attribution and route identity separately. |

## Architecture decision

Keep one scoring pipeline in lane-routing. Inputs are host-validated phase constraints, a versioned offline prior, current availability and recent workspace outcomes. Apply constraints first, score eligible pairs, then make a bounded exploration choice or use normal ranking and optional model refinement. Only the host stamps execution facts. No vendor ordering, background downloads or second router in prompts.

## Decisions

| Decision | Alternatives and evidence | Reversibility |
| --- | --- | --- |
| Bound learning and reserve one low-risk challenger opportunity per ten automatic decisions. | Widening every band exposes reviews and still lets a model always choose first. R1:53–72 shows why the current bonus alone fails. | Internal constants, additive clock key, no schema fork. |
| Import a selected local JSON snapshot, store validated data with source settings. | A path breaks portability and grants ongoing read access. URLs enable automatic refresh but expose IP and timing, add SSRF, redirects, licensing drift, timeouts and availability failures. R2:43–49 shows the offline precedent. | Replace/remove an import, keep document version independent of settings. |
| Encode a chat request as a short reason such as `user: explicitly requested this lane`. | M/agent-spawn-args.schema.ts:169 already accepts bounded reasons. A caller-controlled authority flag cannot authenticate a user. | Existing clients and audit shape still work. |
| Preserve explicit off/advise and change the missing-value default to enforce. | R/scope/spawn-routing-policy-setting.ts:4–21 and P/file-settings-keys.ts:400 both supply defaults. | Existing key restores earlier behavior. |

**USER-RESERVED at Gate 2 — import transport.** Recommend local snapshot import for this epic. Imported data stays in local settings, with no live file link, sync/export inclusion or fetch. Users must reimport to refresh. Show provenance and a rights notice before import. URL trade-offs are in the table above.

**USER-RESERVED at Gate 2 — packaged content only.** The existing asset:4–15 says NOASSERTION. See `.ptah/specs/TASK_2026_2354_d7a8/research-seed-evidence.md:9–10,27–36` for the seven screened boards. Public access and missing SPDX terms establish no clearance. Decide separately for each board. No raw leaderboard tables ship in this epic. Raw redistribution would require separate permission review.

| Option | Package and routing quality |
| --- | --- |
| A (recommended where cleared) | Ship small derived factual 0–100 priors with attribution and links after documenting the metric, collection method, applicable ToS, anti-scraping restrictions and database-rights review. Use only where permitted. Broader task and family coverage improves cold starts. |
| B | If continued distribution is approved, re-key only the existing Terminal-Bench rows through the registry, preserve scores and dates, and supply empty import templates. Implementation benefits from lineage, other tasks rely on neutral priors, imports and local history. |
| C (automatic fallback pending approval) | Hold curated observations until written permission. Package the Ptah identity with zero rows and templates. Unconfigured routing uses neutral priors, local evidence and bounded exploration. No strength tags without qualifying evidence. |

Use C for any unresolved content, including legacy rows. Neither Gate 2 content clearance nor a board count blocks PR3 code or PR4. A later content refresh can fill gaps without a router release change to the schema.

## Component specifications

### PR1 — Failure feedback and native effort matching (D1–D3, C5)

**Goal.** Preserve lane quality when infrastructure or quota prevents delivery. Correct the current Antigravity seed without changing its adapter.

```ts
// shared/types/lane-outcome.types.ts:45–60, retain const tuple plus derived union
const LANE_FAILURE_CLASSES = [
  'usage-limit', 'auth', 'crash', 'timeout', 'bad-output', 'infrastructure'
] as const
type StoredFailure = typeof LANE_FAILURE_CLASSES[number] | 'user-stop'
// optional transient field on completion context and classifier input
type TransportEvidence = { infrastructureMatched?: boolean }
```

* C/limits/lane-limit-classifier.ts:77–90,120–140,195–201,315–330,402–412 — add Grok-only weekly wording matching the observed “Grok is rate limited: Weekly usage limit reached” with bounded punctuation/whitespace, pattern `grok-weekly`, `windowKey: 'weekly'`. Keep generic 429, balance and capacity semantics. Use only confidently parsed resets within the existing eight-day bound, otherwise leave reset absent. Feed the existing owner ledger and recent-limit path even when usage reads are unavailable.
* C/agent-process-manager.service.ts:241–242,3623,4353–4390,4486,4588–4653,4902 — extend STRUCTURED_EXIT_ZERO_LIMIT_ERROR at the :4355 filter for anchored Grok weekly provider errors only, gated by adapter. Reuse bounded current-turn error segments on zero exit for this exact provider signal. Keep existing nonzero and provider-specific paths. Recognize explicit provider transport errors (initially API connection refusal/ECONNREFUSED) in error segments or an anchored terminal provider error line when the adapter emits only text and made no calls. Never classify quoted instructions, arbitrary tool stderr or normal prose. Carry a boolean through C/tracked-agent.ts:149 and lane-completion-notifier.service.ts:390,626–634. Clear on continuation. Do not retain error bodies.
* C/lane-completion-outcome.ts:57–89 and limits/lane-failure-class.ts:8–35 — successful delivered/unverified evidence and caller stops retain precedence. Preserve quota/rate, timeout and auth ahead of infrastructure, then crash/bad-output. Infrastructure alone sets no quota or cooldown window. R/failure-class/decision-model-failure-classifier.ts:303–343 derives choices from the tuple. Give the new class a transport criterion and preserve deterministic evidence over inference.
* R/matrix/local-derivation.ts:46–57,202–245 — include infrastructure in CAPACITY_FAILURE_CLASSES so choice-evidence.ts:197–200,246–255 excludes it from quality, including later reviews. Preserve raw counts. R/matrix/outcome-figures.ts:55–64 must skip excluded classes for both failed and no-deliverable verdicts even at lane level. Test exit-zero infrastructure alone and mixed with delivered rows in both lane and byModelEffort pastOutcomes, unchanged denominators and failure counts. R/pipeline/recent-limit.ts:34–78 handles usage separately.
* S/utils/lane-health.ts:36–46,59–75 — map infrastructure to the existing crash breaker cause before the non-null early return. Preserve the stored infrastructure class and S/types/lane-facts.types.ts union. Test repeated refusals including no-deliverable trip the configured threshold, prevent challenger selection, recover on successful delivery or cooldown and leave quota failures skipped. No quality penalty.
* R/matrix/seed-catalog-match.ts:19–38,67–71 — for Antigravity only, exact live ID with known empty list and recognized terminal effort suffix matches that one effort. Keep missing-list semantics, reject contradictory suffixes and respect nonempty lists. Use the same effective effort for R/ranking/score.ts:260–285 pair lookup and floor checks. Keep native ID unchanged, never send an extra effort flag. Do not infer suffixes for provider IDs.

**Migration and risk.** Persistence migration 0054:39–60 uses nullable TEXT failure_class, no enum CHECK. Extend shared readers and validators in lockstep, round-trip through O/store/sqlite-lane-outcome.store.ts:226–231,297–312. Retain verdict, limit_window_kind and existing timestamps. No DDL, settings or v1 seed edits. Never relabel old crashes without evidence. They age out of the 90-day window. Older strict readers may reject the new value, so retain tuple support on rollback.

**Acceptance.** Reproduce both context.md:53–58 cases with zero and failed exits. Assert weekly usage-limit and persisted weekly window, recent-limit handling without a quota reader, and infrastructure for the zero-call provider failure. Neither reduces delivery/review rates or adds local quality samples. Normal delivery discussing ECONNREFUSED, unrelated provider, stopped, auth, timeout, ordinary crash and genuine bad output remain distinct. The seeded hydrogen-high/high case gets its strong prior and no unmatched warning. Wrong suffix and other-family empty arrays still fail. Capture native invocation without duplicate effort.

### PR2 — Scoring and exploration (B1–B6)

**Goal.** Local success matters without permanently excluding an eligible new lane. Keep actual totals observable even when exploring.

```ts
// Internal additions to choice evidence and phase planning
type ExplorationHistory = { automatic: number, byLane: ReadonlyMap<string, number> }
type ChallengeClock = { version: 1, sinceLastChallenge: Partial<Record<OutcomeTaskKind, number>> }
type Challenge = { laneId: string, sampleCount: number, reason: 'cold-lane' | 'low-share' | 'unreviewed' }
type ChoiceControl = { lowRisk: boolean, challenge?: Challenge }
```

* B1/B2 — R/matrix/blend.ts:43–82 and local-derivation.ts:298–365. Keep existing prior weight, checked arithmetic and union-by-run. For both signals present use one final rounding of ¼ smoothed delivery + ¾ smoothed approval. With one signal use its smoothed rate. Keep raw local score and sample count for display. In R/ranking/score.ts:535–570 use `prior = user ?? seed ?? 50`. Compute one signed local delta from its own smoothing anchor. Cap at ±8 for delivery alone, ±15 with review, ±4 for model-wide fallback across efforts. Apply the tightest cap. A user cell has zero learned and exploration terms. Carry anchor and review count in internal evidence, never infer review from total n. Preserve the non-choice path and performance-off golden.
* B5/B6 — score.ts:279–336,392–429. Resolve user first. Use exact-pair then model evidence. Family local may contribute only without a concrete seed or closer evidence, capped at ±4. A family cell anchored at 50 cannot replace an 80 seed. Let an own-model seed through line 317 even without pairProfile. Preserve the baseline improvement threshold and legality checks for exploitation. Neutral wildcard-only alternates stay out. Test both pair-specific and wildcard model seeds with an evidenced incumbent.
* B4 — ranking/candidate.types.ts:153–171 carries lookup status. In score.ts:574–595 charge 0 for unknown with explicit `no-usage-source`, −5 for stale, missing, timeout or other unknown, −10 near limit. Keep unknown visible, burn additive, active blocks and model-pool exclusions authoritative. No usage source implies no headroom guarantee.
* B3/B4 — R/matrix/choice-evidence.ts:232–275,306. From the deduplicated 90-day workspace slice count completed CLI/provider ranking or model outcomes by task kind and lane, excluding stops and pins. Count once before model expansion. Divide by all automatic outcomes of the kind, including competitors. Treat zero history as zero share and a failed history read as exploration unavailable. Keep lane/task quality n and reviewed n distinct from automatic counts and from model-specific scores. Count each run once per lane and task even for aliases.
* Classify before R/pipeline/phase-plan.ts:648–672 collapses phase kinds. At **any depth including Full**, allow docs (docs shape), research (read-only docs shape) and tests (test shape) with compatible scope and no review dependency. Also allow explicitly mechanical implement only at Partial or Minimal. Retain +5 for cold evidence on these low-risk phases. Exclude contract, logic, review, unknown scope, dependencies, Full implement, plan, architecture, batch, design, completion and all reviews. Suppress cold bonus and periodic experiments there. Preserve ordinary close-band rotation/refinement, hard constraints and reviewer independence. Pins, fixed choices, matched rules, manual preferences and explicit user cells never enter forced exploration. Require performance and rotation enabled.
* **Due counter.** Count committed automatic CLI/provider ranking and model decisions per outcome task kind in the same host scope as rotation. This clock measures decisions, while workspace share measures completions. Start at 0, saturate at 9 after each ordinary decision. At 9 stay due across any number of high-risk runs, blocked candidates or empty pools. Reset only on a committed challenger pick. No modulo, catch-up burst or reset on ordinary non-leader picks. Nine ordinary decisions must intervene between challenges.
* R/ranking/rotation.store.ts:152–201 and pipeline/gather.ts:127–130 expose optional clock read/update alongside rotation via a separate versioned state key `laneRouting.challengeClock.v1` with six bounded counters. R/route-decide.service.ts:341–348,385–412,536–559,623–647 takes one snapshot, projects in plan order, allows at most one challenge per gate, then folds final choices once at gate commit or successful unpinned rankForSpawn. Skip previews, retries of the same decision, reminders without a new decision, pin alternatives, failed plans and replans superseded before commit. Keep an in-process pending update visible while queued writes serialize. A stale reservation must revert to ordinary ranking before publication. Never count subsequent reuse of that route again.
* R/pipeline/phase-plan.ts:208–233,326–375,410–435,503–537. When due, consider one primary per healthy different lane outside or inside the band. Require room or no-usage-source, no recent block, supported pair, prior ≥50 and existing floors, caps and pool constraints. Group provider instances by ptahCliId. Try cold lane/task n<3 first, ordered by ascending n. If none, allow n≥3 with automatic share <10% **or** zero reviews. Within equal cold n or the warm pool order by fewest automatic runs, highest adjusted score, stable lane ID. A recovered unreviewed lane remains reachable after n=3. Never combine with a within-lane experiment (score.ts:340–385).
* Keep `rankedByTotal` unchanged. Put that primary first for the reserved decision, mark it in trace and make it the ranking pick in pipeline/phase-resolve.ts:30–58. Skip optional refinement for this phase so an unavailable or incumbent-biased model cannot erase exploration. Leave other questions and five-point alternates unchanged. Never label the selected challenger pruned or rotated. Recheck final eligibility on replans. Drop the challenge on conflict. Reuse existing reason text channels in pipeline/assemble-gate.ts:221–235, with lane, sample count and cause only.

**Migration and risk.** No SQLite, settings or override changes. Keep rotation v1 intact. A missing clock key initializes at zero. Absent port, malformed data or failed storage disables forced exploration with a diagnostic until recovery. Serialize within the host, test restart and stale concurrent plans. Independent hosts can race, so measure realized share separately. A committed roster may go unused. The bound applies to forced picks in a sequential decision stream, not total non-leader wins.

**Worked simulation and acceptance — trace a0837255.** These are predicted test results, not production measurements. Run each row independently for 50 sequential single-phase automatic decisions starting at counter 0. Freeze catalog, time basis and preferences (none), enable performance and rotation. For the scheduler unit simulation inject a fixed ordinary winner (Codex where named) and fixed eligible scores, advance n and share with one delivery per pick, no reviews. This isolates the forced share from natural changes of leader. Also test ranking alone with a stable lead of more than five points and unrestricted rotation separately. Tags and PR3 data are unnecessary.

| Phase and trace inputs before PR2 | Expected forced picks | Ordinary picks |
| --- | --- | --- |
| Partial mechanical implement, Codex 96 n=57 prior 80 → 88, Antigravity seed 80 n=0, Unsloth 60 n=13, llama code 42–47 n=2, Grok 31–45 weekly blocked | 5/50 (10%). Antigravity at 10,20,40, llama code at 30, Unsloth at 50 | 45 |
| Full tests, Codex 72 n=8 vs 50–58. Delivery-only leader at 58, neutral cold at 55 with bonus | 5/50 (10%) | 45 |
| Full research, synthetic neutral cold pool and established leader | 5/50 (10%) | 45 |
| Full docs, same synthetic control | 5/50 (10%) | 45 |
| Full contract implement, same trace mix, no bonus | 0/50 | strongest 50/50 |
| Review with independent best eligible reviewer | 0/50 | strongest eligible 50/50 |
| Architecture (plan bucket) with a clear strongest eligible lane | 0/50 | strongest 50/50 |

Use a matching Antigravity ID for 80, repeat with unmatched Neon at 50. Historical scores are inputs to replay, not new priors. Start challengers with zero automatic runs (old samples pinned), neutral or better priors and healthy status except blocked Grok. At 30 llama code and Antigravity both have n=2, llama code has fewer automatic runs. At 50 both are warm and Unsloth has the fewest runs. After quota recovery test Grok eligibility, warm low-share reviewed and high-share unreviewed lanes separately. For tests, research and docs supply enough eligible cold lanes in the simulation. Natural rotation wins are recorded separately.

Retain a ranking-only regression with Codex 96 n=57, prior 80, and two cold CLI/provider lanes at 65 and 50 including no-usage-source. Recompute live scores from deliveries after every turn with and without an incumbent-preferring model stub. Assert four cold picks in 40 mechanical decisions, both lanes sampled, 36 incumbent wins. At counter 9 insert 12 Full implement decisions and an empty-pool turn, assert the next eligible mechanical turn challenges once. Exercise near-limit, disabled, unsupported, unhealthy, same-author review, fixed rules, missing history and repeated inputs. Verify negative reviews move scores more than delivery, a seeded alternate beats baseline by six, family shadowing is absent and score parts sum to total.

### PR3 — Base knowledge and decision settings (C1–C4, C6)

**Goal.** Supply offline, reproducible task and effort priors across CLI families, with explicit uncertainty and a user-controlled source list. Keep the v1 file reader independent.

```ts
// JSON wire contract in shared. Effort mirrors R/contracts/route-decide-result.schema.ts:121–122.
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
type StrengthTag = 'frontend' | 'backend' | 'reasoning' | 'review' |
  'testing' | 'research' | 'writing' | 'speed' | 'cost'
type Observation = {
  board: string, revision: string, reference: string, row: string,
  licenseId: string, asOf: string, fetchedAt: string,
  modelId: string, effort: Effort | 'unspecified', taskKind: OutcomeTaskKind,
  rank: number, population: number, tags: StrengthTag[]
}
type SourceDocument = { schemaVersion: 1, name: string, rows: Observation[] }
type SourceEntry = { enabled: boolean, weight: number } & (
  { id: 'ptah', kind: 'packaged' } |
  { id: string, kind: 'local', document: SourceDocument }
)
type SourceRegistry = { version: 1, sources: SourceEntry[] }
type RoutingSettings = {
  'agentOrchestration.benchmarkSources': SourceRegistry
  'agentOrchestration.spawnRoutingPolicy': 'off' | 'advise' | 'enforce'
}
// Internal to lane-routing
type ModelRecord = {
  id: string, lineage: string, series: string,
  aliases: { family: string, nativeId: string, fixedEffort?: Effort }[],
  predecessorId?: string
}
type StrengthProfile = {
  modelId: string, taskKind: OutcomeTaskKind, effort: Effort | 'unspecified',
  score: number, tags: StrengthTag[], confidence: number,
  match: 'exact' | 'lineage' | 'series', estimatedEffort: boolean,
  contributions: { sourceId: string, board: string, row: string, asOf: string }[]
}
// Packaged artifact carries derived facts only, separate from local rank inputs.
type PackagedPrior = Omit<Observation, 'rank' | 'population'> & { score: number }
```

**Curated pipeline.** Create `W/scripts/refresh-capability-seed.mjs`, `W/scripts/capability-seed/manifest.json` and `W/scripts/capability-seed/README.md`. For approved boards take pinned local leaderboard snapshots with SHA-256, board revision, metric direction, cohort definition, date, license evidence and explicit task mapping. Try Terminal-Bench, SWE-bench Verified and LiveCodeBench or a cleared review/reasoning board as candidates. Recheck R2 exclusions, coverage, licenses and identity at refresh. No automatic scraping. Accept only comparable cohorts with auditable model/effort metadata. Reject mirrors, unsupported mappings and unverifiable data. Supply acquisition instructions and hashes when raw snapshots cannot be checked in. Support an empty manifest, a legacy mapping mode and derived-prior mode. Include an empty local JSON template in the README. Never include raw inputs or restricted row text in the generated package. Use stable opaque row IDs.

* Convert each board metric to descending performance rank, reversing lower-is-better metrics and using mean occupied rank for ties. Require population ≥2. Produce `p = (population - rank)/(population - 1)` and comparable score `20 + 60p`. Never combine raw percentages and ranks. Keep one metric per board/cohort/pair/task, one task per original row. No copied implementation results for review. Categories need board/task or documented model evidence. Never infer cost/speed from quality rank.
* Generate sorted TS literal in R/matrix/seed/capability-seed.asset.ts:1–365 in place. Use manifest dates, no wall clock. Validate the entire candidate before atomic replacement. Test generated bytes against fixtures, invalid input leaves previous artifact untouched. Emit PackagedPrior rows and attribution under Gate 2. B maps existing labels through the current label scale without inventing ranks. C emits an empty array. Replace the eleven-row count lock in its spec:12–98 with manifest parity, explicit gap and provenance checks (including zero boards). Keep a machine-readable list of gaps alongside the package. Refresh at least quarterly and when upstream model IDs change. Warn before day 180, flag stale at the existing threshold (R/routing-constants.ts:239–240). Retain true asOf. Keep the legacy export type-compatible during the cutover (empty compatible v1 view when held), alongside the new generated export. Matrix switches all runtime reads to the new export.
* Document the JSON schema above with valid and rejected examples, rank conventions, canonical IDs and reimport instructions in the README. Local JSON contains observations only. It cannot define aliases, executors, weights or prompts. A source whose model IDs are unknown reports unmatched counts and never creates a lane.

**Registry and resolution.** S/types/phase-contract.types.ts:5–20 and lane-outcome.types.ts:28–34 define separate phase and score domains. Keep R/pipeline/phase-plan.ts:648–672 mapping. Use a static reviewed registry keyed by exact (family, nativeId), including provider-specific aliases and PR1 fixed effort. No case folding, global suffix stripping or vendor-wide name matching. Reject duplicate aliases, cycles, ambiguous ancestry or a cross-series predecessor. Link GPT-6.3 Astra and Gemini 4 Neon High only to evidenced relatives. Unsupported ancestry stays neutral. Preserve native IDs in requests, outcomes, limits and reviewer-family checks.

1. Read one immutable registry per settings generation via R/di/register.ts:205–218 and platform workspace configuration. Index enabled sources by model/task/effort once. Keep bounded per-generation caches, invalidate on source changes and stale-day rollover. Reuse one snapshot for both merged dashboard and choice evidence.
2. For each legal pair use exact ID first, then nearest explicitly linked predecessor in the lineage, then same-series median for that task. Within each tier use measured effort, then nearest measured supported effort (ties toward lower), then unspecified. Use confidence factors 1, 0.65, 0.4 by identity multiplied by 1, 0.5, 0.35 by effort and 0.25 if stale per observation. Reduce estimates toward neutral via `50 + confidence × (score − 50)`. A max-only row never becomes a full-strength wildcard. A generic model query returns a labeled summary, never an exact pair. Unknowns resolve to 50 without tags.
3. Deduplicate mirrored evidence across sources using board/revision/row identity, reject conflicting duplicates. Average distinct board contributions within each source, then apply normalized positive source weights across contributing sources only. Round once to integer 0–100. Keep confidence and provenance with the result. Zero enabled contributors means neutral. Expose at most three supported tags from fresh evidence with adjusted score ≥65. Compare legal effort pairs using PR2 scoring, preserving R/pipeline/tier-effort-policy.ts:22–36 floors, fixed efforts and the policy tie preference. Use the same prior for local smoothing and score decomposition.
4. Integrate at R/matrix/capability-matrix.store.ts:232–246,525–565,604–625 and seed-layer.ts:5–54. Continue to parse `~/.ptah/routing/capability-seed.json` through seed-document.ts:12–24 and seed-source.ts:141–231. A valid v1 override replaces the packaged layer as today. Preserve its aliases, wildcard semantics, stale rules and last-valid fallback on a bad edit. While the override is active, imports may only fill gaps. Without it, combine enabled sources normally. Removing the override restores the configured registry. Update direct asset consumers in matrix/seed-catalog-match.spec.ts:1–48, pipeline/gather.spec.ts:286, scoring/lane-routing.metrics.spec.ts:12–43 and matrix/capability-matrix.store.spec.ts:981 to use the new packaged compiler. Keep explicit user matrix cells highest and suppress incompatible tags. Never rewrite user files or bump serialized matrix version 1 (matrix.types.ts:21–36).
5. Carry optional typed tags and confidence on resolved pair metadata through ranking/score.ts:279–293 and pipeline/phase-plan.ts:414–435,534,699–709 for both primary and alternate. R/decision-model/decision-payload.ts:37–46,96–105,122–155 serializes allowlisted compact tags and uncertainty only. Budget fitting belongs in R/pipeline/model-refine.ts:208,359–390. For each fitLane width and pass measure the entire serialized request including prompt, schema and keepAlive against maxRequestBytes. On overflow retry identical options without tags or uncertainty before switching to primaries or shrinking width. Test exact byte boundary, metadata-only overflow (same options and labels, no false payload-fit prune) and genuine overflow (existing fallback). No imported text, paths, URLs or duplicate score adjustment. Without refinement the same strength prior still determines ranking.

**Settings and UI.** P/file-settings-keys.ts:141–151,340,400–404 and file-settings-manager.ts:50–57 register the new key and invalidate routing. Add `agentOrchestration.benchmarkSources` to FILE_BASED_OBJECT_SETTINGS_KEYS so file-settings-manager.ts:901–921 keeps the registry whole. Extend file-settings-keys.spec.ts:414–418 and save/reload through a fresh manager in file-settings-manager.spec.ts. Assert deep equality including imported rows, enabled flags and weights, with no separate `.version` or `.sources` keys. Default `{version:1,sources:[{id:'ptah',kind:'packaged',enabled:true,weight:1}]}`. Keep user imports out of A/types/settings-export.types.ts:90–92. H/handlers/settings-rpc.handlers.ts:168–181,206–243 must validate this key before setConfiguration. Use the same strict schema on backend reads and import preview. Validate external edits independently. Keep last valid snapshot on malformed edit, else packaged default plus diagnostic. A refused import changes nothing.

* Require exactly one immutable packaged identity first, ≤8 local entries with unique nonreserved IDs, finite weights 0.1–10, ≤256 KiB UTF-8 per file and ≤1 MiB total registry, ≤1000 rows per import. Enforce bounds before parsing where possible. Strict keys, bounded nonblank identifiers, ISO dates `asOf ≤ fetchedAt ≤ today`, HTTPS references as inert metadata, allowlisted enums, finite rank in [1,population], positive integer cohort size ≥2, deduplicated tags. Reject entire invalid submissions with field and row number and no raw values. Do not log or export payloads.
* **design → Gate 1.7 → Angular implementation.** Use `ui-ux-designer` and `angular-frontend-patterns` for design work, then `angular-developer` for implementation. Match existing settings tokens and interactions in a clickable prototype for approval. Use signal state and computed preview data in an OnPush section. Add the source section to F/decision-matrix-page.component.ts:21–45,106 and its template after the toolbar (:1–18). Follow F/host-routing-setting.component.ts:55–60,265–328 for read-back, failure feedback and Undo. Use the existing settings RPC and browser file input, no Node renderer access. Keep controls usable offline and without a decision model. Show Ptah first, enabled state, relative weight, board dates, coverage, stale/unmatched and override state. Extend H/handlers/capability-matrix-rpc.handlers.ts:31–38 response with optional safe source summaries from the same snapshot. Missing summaries on older hosts show unavailable status.
* Preview import, add, reimport, enable/disable, edit weight and remove local entries. Read back after saving, refresh matrix only on confirmed change, preserve previous display on refusal and distinguish unconfirmed saves. Label controls and errors for keyboard/screen reader use. Show both themes, narrow width, large text and error/empty states in Electron visual review. No watchers per source.

**Acceptance and migration.** Ship registry, lineage and series matching, effort curves, local import, Ptah-first settings, tags and build script even with zero approved boards. Report actual coverage across all six kinds and known families. Test A/B/C with synthetic fixtures, including three independent boards, two tasks and three families, legacy mapping and zero-row offline startup with successful user import. No minimum shipped board count or SPDX threshold. Rebuild fixed inputs twice byte-identically. Prove opposite metric directions, ties, weighting (80 and 20 at 3:1 → 65), effort differences, stale shrinkage, explicit lineage, unrelated neutral, disabled sources, override replacement/recovery and unchanged provider invocation. Prove ranking changes without pins when a measured stronger pair is enabled. Verify malicious imports, oversized files, compact payload and read-back failures. No application network calls or new SQL columns. Roll back by ignoring the additive key and restoring the previous packaged reader.

### PR4 — Adoption and real phase context (A1–A4)

**Goal.** The unpinned path uses host facts by default. Deliberate pins remain possible and attributable. No new session database.

```ts
type PinIntent = { pinReason?: string } // trimmed 1–500, existing string form
type PhaseHints = {
  taskType?: TaskType, depth?: 'Full' | 'Partial' | 'Minimal',
  phaseId?: string, shape?: 'mechanical' | 'logic' | 'contract' | 'test' | 'docs' | 'review'
}
type HostPhase = {
  id: string, kind: PhaseKind, shape?: PhaseHints['shape'], reviews?: string[]
} // carry remaining validated PhaseSchema constraints verbatim
type ReminderContext = {
  phases: readonly HostPhase[], taskType: TaskType,
  depth: NonNullable<PhaseHints['depth']>, revision: number
}
type RouteFallbackWarning = { code: 'route-reranked', lane: string, alternative: null }
```

* A1 — use `agentOrchestration.spawnRoutingPolicy`. P/file-settings-keys.ts:141,400, R/scope/spawn-routing-policy-setting.ts:4–21 and M/spawn-route-resolver.ts:128–136 must agree on enforce for missing, unreadable or invalid. Continue accepting explicit advise and off. Do not rewrite stored choices or guess whether a persisted advise was implicit. Keep policy read once per call. No hidden exception for a caller identifying itself as a benchmark or user.
* M/agent-spawn-args.schema.ts:144–169 and tool-description.builder.ts:831,930–956 retain trimmed pinReason. Chat example `{cli:"codex",pinReason:"user: explicitly requested this lane"}` passes without copying chat content. Same for ptahCliId. A reason authorizes intent only. Preserve hard availability, account and permission checks. Never persist reason text, keep existing response redaction and has_pin_reason audit. Ignore forged routingSource and reject caller-supplied facts.
* M/spawn-route-resolver.ts:219–354 — verified resume and unchanged live selector keep existing behavior. A different named lane with a route is a pin, even before the existing no-route check. Require reason under enforce for either. Refuse unjustified pins via `policy-unjustified-pin` with safe alternative before launch, including unavailable ranking. Preserve matching automatic route, non-lane guidance, explicit off transport semantics, and provider-model limit checks. Prevent laundering an unreasoned pin through `ptah_route_decide`. Add optional pinReason to R/contracts/route-decide-args.schema.ts:33–39. M/route-tool-handlers.ts:46–128 parses and forwards. Enforce every gate pin at the shared M/../namespace-builders/route-namespace.builder.ts:324–328 decide boundary for HTTP, stdio and direct execute_code calls. Validate strict args, read policy once, reject any unjustified enforce pin before service invocation and strip all reasons before storage/model calls. Discard caller proof fields, construct private proof only for validated phase/selector pairs. Never attest unreasoned off/advise pins. Context R owns the optional internal proof input and registry binding, Dispatch M alone mints it for tools. M/route-tools.ts:119–129 generates the schema. Trusted host rules remain distinct. Mark validated gate pins in private host context when storing a decision. A pre-enforcement route with source pin and no host proof requires a reason on reuse.
* A2 — A/prompt-harness/ptah-core-prompt.ts:80 should say “For availability, call `ptah_agent_list` and never rank the results yourself. Use the matching current phase route or call `ptah_route_decide` with real phases. For one-off work omit lane selectors and pass phase context. Supply pinReason for an intentional pin, including an explicit user request.” Preserve both literal checks in M/../vendor-roster-drift.spec.ts:126–127, extend drift coverage at :323–346 and refresh A/helpers/__fixtures__/sdk-query-options-builder.golden.json:517–520.
* Under **both** W/plugins/ptah-core/skills and W/.claude/skills update agent-lanes/SKILL.md:15–16,57–63,206–209, orchestration/SKILL.md:37–44 and orchestration/references/lane-assignment.md:28–30,167–189. Test all six for aligned route reuse, real phases, ad hoc auto-ranking and intentional reasons. Remove optional/manual live-row selection advice. Keep list-first discovery and no fixed vendors.
* A3 — H/chat/host-routing/gate01-plan.ts:4,7,14–21,93–121 and host-routing.coordinator.ts:331–337,393–416,628–656,797–807. Replace REMINDER_PHASES-derived PhaseKind with shared PHASE_KINDS and PhaseKind (S/types/phase-contract.types.ts:5–20). Match architecture/architect, design, batch, document-review and visual-review before generic plan and review patterns. Test each heading. Reuse the approved plan parser, stable IDs, dedupe and 100-phase limit. Preserve actual architecture, batch, design and review kinds including review links when known. Use actual approved phase metadata or current host phase before fallback. With no plan or known phase show labels and request real phases via the route tool, never an executable synthetic p1–p6 roster. A plan-free one-off uses the supplied phase. Refresh settled reminders from the same revision, invalidate on new scope, plan hash, reset or close. Reject late results after invalidation.
* R/route-spawn.types.ts:10–24,44–70 and route-decide.service.ts:284–312 take validated phases for both ranking and rendering. Remove fixed REMINDER_PHASES consumers, including parser fallback. Keep the deprecated export for source compatibility until downstream imports migrate. H/chat/host-routing/routing-reminder.format.ts:79–97 iterates actual RouteRef.phases, caps whole entries with omitted count and reroute guidance. No fabricated IDs or truncation inside a selector.
* R/route/route-record.registry.ts:54–131 retain latest validated phase context per caller and current revision separately from expiring picks. Store no task text. Scope lookups to the caller where available, release with session records. Keep the existing active-route lifetime. A refresh TTL alone does not prove expiry. On an unavailable route lookup, discard unverified routing fields. Against the live phase context re-rank once inside the remaining deadline, returning new facts and a typed warning (S/types/agent-process.types.ts:571–580). A stale selector alone conveys no authority. Any accompanying explicit lane still goes through pin policy. For a wholly unknown ID never read another session’s context. Refuse mismatched live phase, known foreign session, non-lane executor or missing required author context. Never resume on a different lane. If ranking is unavailable preserve existing transport fallback only where no required constraints could be bypassed, otherwise give actionable reroute guidance.
* A4 — add optional `routingContext?: PhaseHints` to strict spawn input. Use existing `phase.kind` and `taskKind`, no competing kind field. Validate hints using R/contracts/route-decide-args.schema.ts:7–31,88–101 and S/types/phase-contract.types.ts:5–18. Strip hints before process creation. M/spawn-route-resolver.ts:180–196,287–290,344 passes callerSessionId and available phase fields through M/../namespace-builders/route-namespace.builder.ts:325–372. R/route-decide.service.ts:320–344 resolves verified session phase and earlier authors first, then host calibration, validated hints and existing taskKind. Use FEATURE/Partial/implement only for truly context-free legacy callers, disabling exploration in that case. Never trust client-provided reviewer identities. If multiple phase matches exist require ID to inherit authors. Ensure host-backed gate and one-off paths share capability, shape, policy and effort resolution.
* Keep `platform-cli` and `cli-engine` runtime untouched. Their tests deliberately override a stored Claude lane with Codex (B/spawn-routing-compat.spec.ts:18–37 and E/harness-boot.spec.ts:308–332). Supply a benchmark reason on intentional overrides. Add negative enforce cases and retain positive off/advise, named, auto, provider and matching-route cases.

**Migration and risk.** New optional inputs and warning, unchanged policy enum and SQLite columns. Enforce intentionally changes unjustified calls. Update descriptions, stdio/HTTP parity, generated schema and examples in one release. Existing bypass kind/policy/has_pin_reason suffice. Preserve idempotent response replay. No backfill of route_id or phase_id. Explicit advise restores prior policy while clients adapt.

**Acceptance.** On both transports cover missing/invalid policy, explicit settings, whitespace and 500/501 boundaries, reasoned agent/user pins, route-plus-pin, gate pins, matching route, provider selectors, force, resume, unavailable ranking and retry. Call RouteNamespace.decide directly as Code Mode with absent, blank, forged, mixed-validity and valid gate reasons. Assert invalid enforce calls create zero stored routes and valid ones retain only verified bindings. Unjustified enforce requests launch zero processes. A chat-requested eligible lane with reason launches once. A custom plan with architecture, tests and review IDs survives refresh, revision replacement and session isolation. Expired unpinned reference ranks exactly once, returns fresh selector/model/effort and warning, and preserves review constraints. Spy on gate input for non-FEATURE Full and Minimal contexts and actual kind/shape. Verify exact prompt fixture and both benchmark suites' compatibility contracts.

## Integration architecture

Host labels and approved plan → lane-routing phase input → discovery and hard constraints → indexed strength and workspace evidence → ranking, optional challenger or model → host route record → MCP selector resolution → cli-agent-runtime → lane-outcomes → next evidence snapshot. The settings renderer depends only on shared wire types and RPC. rpc-handlers validates and delegates. lane-routing depends on shared, platform ports and injected readers, never cli-agent-runtime or renderer imports. The refresh script has no runtime dependency. Preserve providerId family partitioning and ptahCliId instance identity. Keep subscription and native request handling outside benchmark data.

## Architecture-level quality requirements

One bounded evidence pass per snapshot, no extra provider probes, per-row timers or retry loops. Retain existing gate deadlines and model payload limits. Unit-test arithmetic and strict parsing, integrate at native adapter, persisted outcome, host reminder and dispatcher boundaries. Keep typed unions, no arbitrary text in decisions or telemetry. Validate changed files in isolation. Compare deterministic decisions with model unavailable and enabled. Treat new model knowledge, exploration and pin adoption as independently measurable changes.

## Measurement

Use a read-only SQLite connection to `~/.ptah/state/ptah.sqlite`. Bind `:cut` to deployment epoch milliseconds and `:span` to an equal observation duration on each side (e.g. 604800000). Bind `:root` to an exact normalized workspace root or NULL for all. Collect full windows for each PR with installed revision and source digest. Compare like task mixes and available catalogs. Group provider instances by lane_id. This counts completed runs including failures, excluding subagents.

```sql
WITH runs AS (
  SELECT CASE WHEN ended_at < :cut THEN 'before' ELSE 'after' END AS period,
         lane_id, routing_source IN ('ranking','model') AS routed,
         routing_source = 'pin' AS pinned,
         failure_class, final_review
  FROM lane_outcome_records
  WHERE ended_at >= :cut - :span AND ended_at < :cut + :span
    AND executor_kind IN ('cli','ptah-cli')
    AND (:root IS NULL OR workspace_root = :root)
), lanes AS (
  SELECT period, lane_id, COUNT(*) AS n, SUM(routed) AS r, SUM(pinned) AS pins,
         COUNT(final_review) AS reviewed,
         SUM(CASE WHEN failure_class IN ('usage-limit','infrastructure')
                  THEN 1 ELSE 0 END) AS blocked
  FROM runs GROUP BY period, lane_id
)
SELECT period, lane_id, n, r, pins, reviewed, blocked,
       ROUND(100.0 * SUM(r) OVER w / SUM(n) OVER w, 2) AS overall_routed_pct,
       ROUND(100.0 * n / SUM(n) OVER w, 2) AS lane_pct,
       ROUND(100.0 * r / NULLIF(SUM(r) OVER w, 0), 2) AS lane_of_routed_pct
FROM lanes WINDOW w AS (PARTITION BY period)
ORDER BY period, n DESC;

SELECT CASE WHEN occurred_at < :cut THEN 'before' ELSE 'after' END AS period,
       policy, kind, has_pin_reason, COUNT(*) AS events
FROM routing_bypass_events
WHERE occurred_at >= :cut - :span AND occurred_at < :cut + :span
  AND kind <> 'subagent' AND (:root IS NULL OR workspace_root = :root)
GROUP BY period, policy, kind, has_pin_reason
ORDER BY period, policy, kind;
```

Bypass events include refusals and have a different denominator (persistence-sqlite/src/lib/migrations/0086_routing_bypass_events.ts:2–10). Do not join by session or use route_id as routed share. C/lane-completion-outcome.ts:75–78,121–122,155 records those IDs for pin overrides and O/store/lane-outcome.store.ts:100 preserves that attribution. Report missing windows as insufficient data. Look for rising automatic share and broader low-risk use alongside reviewed quality and failure mix. Use traces for actual challenger picks and matched phase context. Aggregate SQL alone cannot identify forced exploration or prove quality.

## Team-leader handoff

Complexity is high because shared contracts, native adapters, persistent evidence and both MCP transports must agree. The following is a component ownership map for the team leader. Each row has exclusive writes within its PR. Dependencies refer to completed interfaces within that PR, in addition to the preceding PR. Independent components can proceed in parallel. Use backend TypeScript implementers for runtime, routing, platform and host components, a data tooling implementer for the reproducible asset, and an Angular implementer after design approval. Keep review independent of authors.

### Path and check key

Each project directory is relative to W. The component prefix maps to the directory plus the source suffix below. Each project uses `<project>/tsconfig.lib.json`. All paths in a row use its project prefix unless explicitly qualified. Extensions omitted in the tables mean .ts. Modify existing files, create those marked +, replace generated asset in place. Spec stems in Verify expand to `<prefix>/<stem>.spec.ts` and belong to that row's write set for regression updates unless marked read-only (RO). Read sets include the cited contracts in the relevant PR and dependency outputs.

| Prefix | Nx project | Project directory | Source suffix |
| --- | --- | --- | --- |
| S | @ptah-extension/shared | libs/shared | src/lib |
| C | @ptah-extension/cli-agent-runtime | libs/backend/cli-agent-runtime | src/lib/cli-agents |
| O | @ptah-extension/lane-outcomes | libs/backend/lane-outcomes | src/lib |
| R | @ptah-extension/lane-routing | libs/backend/lane-routing | src/lib |
| P | @ptah-extension/platform-core | libs/backend/platform-core | src |
| H | @ptah-extension/rpc-handlers | libs/backend/rpc-handlers | src/lib |
| F | @ptah-extension/chat | libs/frontend/chat | src/lib/settings/ptah-ai |
| M | @ptah-extension/vscode-lm-tools | libs/backend/vscode-lm-tools | src/lib/code-execution/mcp-core |
| A | @ptah-extension/agent-sdk | libs/backend/agent-sdk | src/lib |
| B | @ptah-extension/platform-cli | libs/backend/platform-cli | src/implementations |
| E | @ptah-extension/cli-engine | libs/backend/cli-engine | src/lib/bootstrap |

Every Verify cell invokes the corresponding focused commands below from W. Expand project and full spec paths using the table. Run Jest once per row with only the named specs, type-check the named project once after concurrent edits there finish, lint only changed lint-supported files. One heavy check at a time. No workspace wrappers, project targets or live endpoints. E has only jest.config.cjs. Under the allowed command list run T and L there and confirm its Jest suite in CI. No substitute config. The script is exercised via its R fixture spec.

```sh
# J
npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>
# T
npx tsc --noEmit --project <project>/tsconfig.lib.json
# L
npx eslint <files>
```

For example, the PR2 learning component expands to these commands.

```sh
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/choice-evidence.spec.ts
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
npx eslint libs/backend/lane-routing/src/lib/matrix/{blend,local-derivation,choice-evidence,local-derivation.spec,choice-evidence.spec}.ts
```

### PR1 ownership

| Component | Write set | Read set | Depends on | Verify |
| --- | --- | --- | --- | --- |
| Failure enum S | types/lane-outcome.types, utils/lane-health | types/agent-process.types, types/lane-facts.types | none | J types/lane-outcome.types utils/lane-health + T L |
| Detection C | limits/lane-limit-classifier, limits/lane-failure-class | limits/lane-rate-limit-classifier:23–30 | Failure enum | J limits/lane-limit-classifier limits/lane-failure-class + T L |
| Completion C | agent-process-manager.service, tracked-agent, lane-completion-notifier.service, lane-completion-outcome | cli-adapters/antigravity-cli.adapter, S/types/lane-outcome.types | Detection | J agent-process-manager.service lane-completion-notifier.service lane-completion-outcome + T L |
| Record O | store/sqlite-lane-outcome.store.spec.ts only | store/lane-outcome.store, store/sqlite-lane-outcome.store | Failure enum | J store/sqlite-lane-outcome.store + T L |
| Quality exclusions R | matrix/local-derivation, matrix/outcome-figures:55–64, failure-class/decision-model-failure-classifier | matrix/choice-evidence, pipeline/recent-limit | Failure enum | J matrix/local-derivation matrix/outcome-figures failure-class/decision-model-failure-classifier pipeline/recent-limit (RO) + T L |
| Suffix R | matrix/seed-catalog-match, ranking/score | C/cli-adapters/antigravity-cli.adapter, matrix/capability-matrix.store | none | J matrix/seed-catalog-match ranking/score-choice + T L |

### PR2 ownership

| Component | Write set | Read set | Depends on | Verify |
| --- | --- | --- | --- | --- |
| Learning R | matrix/blend, matrix/local-derivation, matrix/choice-evidence | matrix/matrix.types, matrix/capability-matrix.store:373–395, S/types/lane-outcome.types:214–242 | none | J matrix/local-derivation matrix/choice-evidence + T L |
| Pair scoring R | ranking/score:279–385,535–595 (including low-risk bonus switch), routing-constants:23–53,191,246–253 | ranking/candidate.types, S/utils/plan-limits/lane-state:248–253,318–347 | Learning | J ranking/score ranking/score-choice + T L |
| Clock R | ranking/rotation.store, pipeline/gather | routing-constants, route-decide.service:154 | none | J ranking/rotation.store pipeline/gather + T L |
| Challenger R | pipeline/phase-plan, pipeline/phase-resolve, pipeline/assemble-gate, +ranking/challenger | ranking/spread:77–116, ranking/rotation.store:97–120, route-decide.service:623–647,888 | Pair scoring, Clock | J +ranking/challenger pipeline/phase-plan pipeline/route-choice pipeline/assemble-gate.trace pipeline/route-off-golden (RO) + T L |
| Commit clock R | route-decide.service | pipeline/gather, pipeline/phase-plan, ranking/rotation.store | Challenger | J route-decide.gate route-decide.rank-for-spawn + T L |
| Diversity R | +scoring/routing-diversity.spec.ts | scoring/lane-routing.metrics.spec, route-decide.service, pipeline/phase-plan | Commit clock | J scoring/routing-diversity + T L |

For the automatic share filter the reserved SUBAGENT_LANE_ID (R/matrix/capability-matrix.store.ts:5,487) at the summary boundary. LaneOutcomeSummary omits executorKind. Count only ranking/model sources. Do not infer a committed challenge from routingSource. Test clock persistence separately from outcome ordering. Clock owns state types and persistence, Challenger owns the pure scheduler, Commit clock owns service orchestration. Pass optional fields with safe inactive defaults until wired.

### PR3 ownership

| Component | Write set | Read set | Depends on | Verify |
| --- | --- | --- | --- | --- |
| Source contracts S | +types/benchmark-source.types, +types/benchmark-source.schema, ../index:33, ../schemas:20–25 (Zod only), types/rpc/rpc-capability-matrix.types:50–end | types/lane-outcome.types, types/rpc.types:2166–2168 | none | J +types/benchmark-source.schema + T L |
| Settings P | file-settings-keys:141–151,340,400–404, file-settings-manager:50–57 | file-settings-manager:901–921, A/types/settings-export.types:90–92 | Source contracts | J file-settings-keys file-settings-manager + T L |
| Identity R | +matrix/model-registry, +matrix/strength-profile, matrix/matrix.types:28–55 | matrix/seed-catalog-match, matrix/seed-source, pipeline/tier-effort-policy | Source contracts | J +matrix/model-registry +matrix/strength-profile + T L |
| Snapshot R | W/scripts/refresh-capability-seed.mjs (+), W/scripts/capability-seed/{manifest.json,README.md} (+), matrix/seed/capability-seed.asset | matrix/seed-document, model registry, R2:20 | Identity (C if unresolved) | J matrix/seed/capability-seed.asset + T L |
| Matrix R | matrix/seed-layer, matrix/capability-matrix.store, di/register, matrix/local-derivation:298–312 | matrix/seed-document, matrix/choice-evidence, P/file-settings-keys | Settings, Identity, Snapshot | J matrix/capability-matrix.store matrix/local-derivation di/register matrix/seed-catalog-match pipeline/gather scoring/lane-routing.metrics matrix/seed-document (RO) + T L |
| Model input R | ranking/score, pipeline/phase-plan, decision-model/decision-payload, pipeline/model-refine | pipeline/phase-score:9–36, pipeline/model-call, matrix/matrix.types | Matrix | J ranking/score-choice pipeline/phase-plan decision-model/decision-payload pipeline/model-refine + T L |
| Settings RPC H | handlers/settings-rpc.handlers, handlers/capability-matrix-rpc.handlers:47–166, handlers/capability-matrix-rpc.schema:62–69 | S/types/rpc/rpc-capability-matrix.types, R/matrix/capability-matrix.store | Matrix | J handlers/settings-rpc.handlers handlers/capability-matrix-rpc.handlers + T L |
| Source section F | decision-matrix-page.component.ts and .html, decision-matrix-dashboard.store:26–62, +benchmark-sources.component.ts and .html and .css | host-routing-setting.component, approved design, S wire contracts | design, Gate 1.7, Settings RPC | J decision-matrix-page.component +benchmark-sources.component + T L |

Coordinator owns Electron visual verification against the approved design in both themes under CLAUDE.md:72–87. Focused TypeScript checks alone cannot prove rendered quality or template compilation. Verify registry changes invalidate cached views and settings export omits imports.

### PR4 ownership

| Component | Write set | Read set | Depends on | Verify |
| --- | --- | --- | --- | --- |
| Default P | file-settings-keys | file-settings-manager:50–57 | none | J file-settings-keys file-settings-manager + T L |
| Warning S | types/agent-process.types | types/phase-contract.types | none | J types/lane-outcome.types (RO) + T L |
| Policy R | scope/spawn-routing-policy-setting, contracts/route-decide-args.schema | P/file-settings-keys, S/types/agent-process.types | Default, Warning | J scope/spawn-routing-policy-setting contracts/route-decide-args.schema + T L |
| Context R | ../index:65, route-spawn.types, route/route-record.registry, route-decide.service | contracts/route-decide-args.schema, ranking/hard-constraints | Policy | J route-decide.gate route/route-record.registry route-decide.reminder-roster route-decide.rank-for-spawn + T L |
| Reminder H | chat/host-routing/{gate01-plan,host-routing.coordinator,routing-reminder.format} | R/route-spawn.types, R/route-decide.service | Context | J chat/host-routing/gate01-plan chat/host-routing/host-routing.coordinator chat/host-routing/routing-reminder.format chat/host-routing/host-routing.multi-turn chat/host-routing/host-routing.metrics + T L |
| Tool inputs M | agent-spawn-args.schema, tool-description.builder, route-tools | R/contracts/route-decide-args.schema, S/types/phase-contract.types | Policy | J agent-spawn-args.schema tool-description.builder route-tools + T L |
| Dispatch M | spawn-route-resolver, route-tool-handlers, ../namespace-builders/route-namespace.builder | spawn-bypass-audit, protocol-dispatcher:1627, R/route-spawn.types | Policy, Context, Warning, Tool inputs | J route-tool-handlers spawn-route-resolver ../mcp-stdio/agent-tool.dispatcher ../namespace-builders/route-namespace.builder agent-spawn-limits.transport protocol-dispatcher + T L |
| Prompt A | prompt-harness/ptah-core-prompt, helpers/__fixtures__/sdk-query-options-builder.golden.json | M/tool-description.builder | Tool inputs | J prompt-harness/ptah-core-prompt helpers/sdk-query-options-builder.golden + T L |
| Guidance M | ../vendor-roster-drift.spec.ts and W/{plugins/ptah-core/skills,.claude/skills}/{agent-lanes/SKILL.md,orchestration/SKILL.md,orchestration/references/lane-assignment.md} | A/prompt-harness/ptah-core-prompt | Prompt, Dispatch | J ../vendor-roster-drift + T L |
| CLI compatibility B | spawn-routing-compat.spec.ts | M/spawn-route-resolver | Dispatch | J spawn-routing-compat + T L |
| Engine compatibility E | harness-boot.spec.ts | M/spawn-route-resolver | Dispatch | T L, CI harness-boot.spec.ts |

All earlier PRs are prerequisites for later PRs. Gate 2 governs content inclusion independently. Keep scheduling and status in the team leader's artifact.

## Revision log

| Review ID | Changed section |
| --- | --- |
| B1 | PR2 due counter, risk rules, warm eligibility, 50-decision simulation and Clock through Diversity batches |
| B2 | Gate 2 content options, PR3 pipeline, acceptance and Snapshot dependency |
| B3 | PR3 Settings P object key and persistence round trip |
| S1 | PR1 Failure enum S operational breaker |
| S2 | PR3 Model input R full-request fitting |
| S3 | PR4 A1 shared gate validation, Context, Tool inputs and Dispatch |
| S4 | PR4 A2 shipped and workspace skills, Guidance |
| M1 | PR1 Quality exclusions R both outcome aggregations |
| M2 | PR4 A3 kind mapping and Dispatch stdio coverage |
| m1 | PR4 A2 literal prompt drift checks |
| m2 | PR1 Completion C structured exit-zero filter |
