# Lane-routing data flow: from raw data to the score of a gate-0.1 candidate

Scope: `libs/backend/lane-routing/src/lib/` (call it `LR/`), read at worktree HEAD. Read-only investigation.
Nothing was executed; every claim below comes from reading the cited lines. Where I infer rather than read, it says INFERRED.
Writers of outcomes live in `libs/backend/lane-outcomes/src/lib/` (call it `LO/`).

## How it works (one screen)

```
 RAW DATA                      LAYERS (per family/model/effort/taskKind cell)           PER-CALL SCORING
 ---------                     ------------------------------------------------         ----------------------------
 Terminal-Bench 4.1 rows  -->  SEED  (matrix/seed/capability-seed.asset.ts)  -+
 (11 hand-copied rows,         label->score strong80/good65/weak35            |
  all taskKind=implement,      or  ~/.ptah/routing/capability-seed.json       |   resolveIndexed()  store:518-556
  all effort=max)              (user-supplied seed replaces asset)            +-> user ?? local ?? seed ?? unknown(50)
                                                                              |        |
 lane outcome rows        -->  LOCAL (local-derivation.ts / choice-evidence)  -+        v
 (LaneOutcomeRecord:           delivery rate, review rate, each blended              scoreResolvedCell()  score.ts:458-492
  verdict, finalReview,        toward the seed prior: k=10                           total = prior + learned(+explor.)
  taskKind, model, effort,     90-day window, dedupe by runId                              + preference + limit + override
  failureClass)                                                                      |
                               USER matrix  ~/.ptah/routing/capability-matrix.json   v
                                                                              spread.ts  rank by total, 5-pt band,
 live catalog (models,         limit state per lane (plan-usage -> state)      rotation inside band, tie-breaks
  efforts, limits, roles)  --> gather.ts                                              |
                                                                                      v
 phase {kind,shape,weight} --> tier-effort-policy.ts: tier + policy effort     laneQuestion(): in-band primaries +
                                                                              model alternates -> options o1..oN
                                                                                      |
                                       System One / structured decision model <-------+  (<=2 questions/call for System One,
                                       sees: request(<=8000 chars), options             <=4 options/question, <=64 KiB)
                                       "eN total limit samples", pastOutcomes            |
                                                    |                                    v
                                                    +--> answer oK (+confidence) -->  resolvePhase()  phase-resolve.ts:37-125
                                                         conf<0.5 / bad / absent  -->  fallback = ranking pick (spread.pick)
```

Key one-liners (each substantiated below):
- Seed is thin: 11 benchmark rows, only `implement`, only effort `max`, only the `codex` and `antigravity` families (asset aliases `capability-seed.asset.ts:149-292`). Every other cell starts at neutral 50.
- Local evidence is a Bayesian-style shrinkage toward the seed (or 50) with prior weight 10 (`routing-constants.ts:236`).
- The total that ranks candidates is additive and integer; the 5-point closeness band decides who is "tied" and who the decision model is allowed to see.
- The decision model can override the ranking completely among at most 4 options per question (`phase-resolve.ts:94-124`).

---

## 1. Seed / initial matrix

### 1.1 What is in the seed
- The packaged seed is one TS constant `CAPABILITY_SEED_ASSET` with `schemaVersion: 1`, `generatedAt: '2026-11-29'` (`matrix/seed/capability-seed.asset.ts:1-3`), `rows`, `aliases` (starts L149), `gaps` (starts L294).
- Rows: 11 rows, all `sourceId: 'terminal-bench-4.1'`, all `taskKind: 'implement'`, all `benchmarkEffort` `max` except one `high` (Gemini 4 Hydrogen) (rows L4-148, aliases L149-292). Counted with grep over the file: 22 `sourceId` lines = 11 rows + 11 aliases; 11 `taskKind` lines, all `implement`.
- Row values are labels, not measured scores: `note` says "label by rank tercile" (e.g. L14 "62.1% (rank 6/54...); label by rank tercile; implement only"). Mapping `SEED_LABEL_SCORE = {strong:80, good:65, weak:35}` (`routing-constants.ts:55-59`). Verified rows: GPT-6.2 Astra/Sol, GPT-6.1 Sol/Terra, GPT-6 Astra/Sol = strong (80); GPT-5.6 Sol/Terra = good (65); GPT-5.6 Luna, GPT-6 Luna = weak (35); Gemini 4 Hydrogen = strong.
- Targets (aliases): `family: 'codex'` with model ids `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6.1-terra`, `gpt-6-sol`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-6-luna`, each `effort: 'max'`; and `family: 'antigravity'`, model `gemini-4-hydrogen-high`, effort `high` (L149-292).
- `gaps` (L294-374) record what was NOT found: antigravity claude-opus-5-5-medium, kimi-code models, opencode, `claude` subagent tiers (`opus/sonnet/haiku`: "do not identify the model version named by a benchmark row", L343-353) and "all families" for `review, tests, docs, research, plan` (L354-373).
- Dimensions: the seed carries family x model x effort(optional) x taskKind. There is no `shape`/`weight` dimension anywhere in the matrix. Types: `matrix/matrix.types.ts:14-23` (`FAMILY_PROFILE_MODEL='*'`, sources `seed|user|local`).

### 1.2 Where the numbers came from
- Hand-authored from a public leaderboard, not generated. I found no generator under `scripts/`, `tools/` or `libs/**/benchmark*` that emits this file. The only references to `CAPABILITY_SEED_ASSET`/`terminal-bench` are the asset, its spec, `seed-layer.ts`, and specs (grep over repo excluding node_modules).
- The provenance document is `.ptah/specs/TASK_2026_2354_d7a8/research-seed-evidence.md` (read L1-25): "Collected 2026-11-29", "Every value comes from a public, dated board row", `licenseId` `NOASSERTION`, "every row is `implement`", "Gaps are recorded, never filled", plus the live codex slugs read from `~/.codex/models_cache.json` that day (`gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`).
- Git history of the asset: `9b2dca5fbc feat(lane-routing): add a cited Terminal-Bench seed asset`, `157b8b00ff fix(lane-routing): keep the antigravity seed row at its effort`.
- Interpretation (INFERRED from the note text): the score is a coarse tercile of a leaderboard rank, produced by one harness (Codex) on one benchmark; it is not Ptah's own benchmark.

### 1.3 Versioning, validation and refresh
- Schema is Zod, strict: `SeedSourceRowSchema` (`matrix/seed-source.ts:19-41`) and alias (L45-64). Document-level rules add a license-id regex, `fetchedAt >= asOf` (L69-74), and rejection of a row copied to another task kind (`copiedTaskKind`, L175-187).
- Compile (`compileSeed`, `seed-source.ts:146-243`): exact key match `[sourceId, benchmarkModel, benchmarkEffort]` with "no case folding, trimming or fuzzy match" (L141-145); one row fills one task kind per target profile; duplicates keep the first (L225-228). Profile key is `[family, model, effort ?? '*']` (L213-217) so a seed cell is stored under the effort bucket of its target.
- Staleness: `isStale` = age > `STALENESS_AGE_DAYS=180` (`routing-constants.ts:227-228`, `seed-source.ts:103-106`). Stale is only a flag on the cell (`cellOf` L132) and a counter in catalog match; I found no code that lowers or drops a stale seed score (`matrix/capability-matrix.store.ts:593-603` recomputes `stale` and returns the cell unchanged).
- Refresh: there is no automatic refresh. Resolution order for the seed layer (`matrix/seed-layer.ts:29-54`): user file `~/.ptah/routing/capability-seed.json` (`capability-matrix.store.ts:231`) if parseable and not wholly invalid, else last good user seed, else the packaged asset, else an empty seed. A user seed REPLACES the packaged one; they do not merge (`readSeed` returns one matrix).
- Separate from the seed: `capability-matrix.json` is the user-edit layer (precedence user > local > seed, `capability-matrix.store.ts:38-55`) and `capability-matrix.view.json` is a written merged view (L605-658).

### 1.4 How a seed row meets a live model id
- Resolution at score time is an exact-key lookup, not a catalog match. `resolveIndexed` (`capability-matrix.store.ts:518-556`): `profileModelFor(model, hasExact)` (L563-572) returns the model's own profile only when one exists in some layer; `lane-default`, `auto` and any model with no profile fall to the family profile `*`. `valueAt` (L593-603) prefers the pair cell (`[family, model, effort]`) then the effort-agnostic one.
- Consequence A: because every seed profile carries `effort: 'max'`/`'high'`, the effort-agnostic key `[family, model, '*']` does not exist in the seed. A seed cell is reached only through `resolvePair(...effort)` with that exact effort (`capability-matrix.store.ts:295-296`, `:532-537`). `resolve()` without effort (used by subagents and by the non-choice path) finds no seed cell for `codex` models. INFERRED from reading the key construction; I did not execute it.
- Consequence B: any model id not in the seed (for example a new `gpt-6.2-terra`, which the asset does not list, L149-292) has `noProfile` and a neutral 50.
- Catalog matching exists only as a DIAGNOSTIC: `matchSeedToCatalog` (`matrix/seed-catalog-match.ts:19-39`) requires `lane.family === family && lane.modelIds.includes(model)` and effort in the lane's native effort list (L67-71; unknown efforts are not a mismatch). `formatUnmatchedSeedCatalog` (L41-60) emits `seed-catalog-unmatched: family/model/effort, ...` (truncated at 240 chars, `routing-constants.ts:218`). It is called by `diagnoseCatalog` (`capability-matrix.store.ts:274-282`, `pipeline/gather.ts:277,646-667`) and only appended to `matrix.reasons`. It never changes a score.
- What `seed-catalog-unmatched` means: a seed profile whose family is installed but whose exact model id (or required effort) is not in that lane's listing. Families flagged incomplete (listing failed) are skipped (`:49`).

---

## 2. Local evidence

### 2.1 Where outcomes come from
- Record shape: `LaneOutcomeRecord` (`libs/shared/src/lib/types/lane-outcome.types.ts:98-167`): `runId`, `executorKind`, `laneId`, `family`, `model` (as spawned or `lane-default`), `taskKind`/`taskKindSource`, `phaseKind`, `verdict` (`delivered|no-deliverable|failed|unverified`), `failureClass`, `reviseRounds`, `finalReview` (`approved|rejected|null`), tokens, cost, `effort`, `routedModel/Effort`, `decisionModel`, `proposalConfidence`.
- Writer: `LO/lane-outcome-recorder.service.ts` (rows created with `taskKind: null`, `taskKindSource: 'unclassified'`, `verdict: 'unverified'` at L123-136, then updated by completion). Task kind resolution `resolveTaskKind` (`LO/task-kind-mapping.ts:66-78`): explicit, else phase kind map, else role alias, else null; later a classifier may set it (`recorder:628-636`).
- Review verdicts: a review run's deliverable is parsed with a strict verdict-line grammar and attached to the REVIEWED run once per pair (`recorder:366-400`, `captureReview`, `attachReview` L345-367). So `finalReview` is stored on the author's row: the review rate scores the author's model, not the reviewer's. Self-review is refused (`:390-395`).
- Explicit reporting: tool `ptah_outcome_report` reaches `LO/write/report-effect.ts` (grep hit; not read further).
- Reader: `LO/lane-outcome-reader.service.ts` supplies `recentOutcomes(laneId,{sinceMs})` and `recentWorkspaceOutcomes`; the store calls it per lane id plus `SUBAGENT_LANE_ID` for subagents (`capability-matrix.store.ts:366-396`, `readerLaneIds` L480-491). Missing reader or non-persistent store returns reasons `outcomes-reader-absent`, `outcomes-unavailable`, `no outcome history` (L60-68, L370-380) and local cells are omitted.

### 2.2 Local cell derivation (rates and blend)
- Window: `OUTCOME_WINDOW_DAYS=90` (`routing-constants.ts:239-240`). One row per `runId` (`dedupeByRun`, `matrix/local-derivation.ts:106-117`).
- Excluded from rates: `failureClass` in `usage-limit|auth|timeout` (capacity failures, `local-derivation.ts:46-49`) and `user-stop` (L55-57). `unverified` verdicts count nowhere (L189-190).
- Counts per bucket (`countSummary`, L171-218): delivery rate = `delivered / (delivered + noDeliverable + failed)`; review rate = `approved / (approved + rejected + unresolvedRevise)` where `unresolvedRevise` is a run with `finalReview=null` and `reviseRounds>0` (L207-211, L252). A revise-only run therefore counts as a review FAILURE in the denominator. A run with `user-stop` yields no review count either (L197).
- Blend (`matrix/blend.ts:43-54`): `score = round(100 * (s + k*prior/100) / (n + k))`, half away from zero, `k = BLEND_PRIOR_WEIGHT = 10` (`routing-constants.ts:236`). Implemented as integer `floor((200*(100s + k*prior) + 100(n+k)) / (2*100(n+k)))`.
- When both rates exist: each rate blended with the same prior then averaged: `roundMean` (`blend.ts:57-82`, `local-derivation.ts:290-299`). With only one rate, just that rate (L280-289).
- Prior (`priorScore`, `local-derivation.ts:~235-244`): exact-effort seed cell if present, else effort-agnostic seed cell, else `NEUTRAL_SCORE=50`.
- Cell metadata: `source:'local'`, `asOf` = newest contributing run, `sampleCount` = number of unique runs contributing to the used rate(s) (`cellFrom`, L246-267; `unionByRun` L301-309).
- Worked numbers (computed from the formula, not executed): prior 50, 1 delivered of 1: (100+500)/11 -> 55. 2 of 2: 700/12 -> 58. 5 of 5: 1000/15 -> 67. 0 of 3: 500/13 -> 38. A single success moves a cell only 5 points.

### 2.3 Which key a run lands on (`matrix/choice-evidence.ts`)
- `choiceModelOf` (L72-80): `lane-default` becomes the resolved native model if the lane reported one (`resolvedModelProvenance==='native'`), else family `*`; `auto` becomes `*`.
- For a `lane-default` run with a known resolved model the run is counted under BOTH that model and `*` (L258-260). If effort was sent (`sentEffortBucket`, L67-70) the run is counted under that effort AND under `*` effort (L261-266).
- Rows with `taskKind === null` still feed lane funnels but produce no choice cells (L254). Decision-model telemetry (`decisionModel`, `proposalConfidence`) is aggregated per decision model (L205-226).
- `ChoiceEvidence.cell(key)` returns `funnel` (spawned/completed/delivered/reviewed/approved/capacityDropped/...), aggregates and the derived `local` cell (L277-292).

### 2.4 Meaning of the evidence labels
Set in `choiceScoreCell` (`ranking/score.ts:323-364`). Bucket order tried, first with a local cell wins (L330-352):
1. `pair`: same model and the same effort.
2. `model`: same model, any effort (`*`).
3. `family`: family profile `*` with the same effort, then `*` any effort. Only tried when the model is the family fallback (`useFamily`, L337).
4. `prior`: no local cell found anywhere. The score then comes from `user ?? seed` or 50.
Final value `user ?? local ?? seed` (L353). `sampleCount` is `local.sampleCount ?? 0` (`score.ts:468`).

### 2.5 `priorSource`, `learned`, `exploration` exactly (`score.ts:458-492`)
Two modes:
- `capped` (default; used by subagents, child sessions, alternate/pin paths): `prior = user ?? seed ?? 50`. `delta = (local.score ?? prior) - prior` (only if no user cell). `learned = clamp(delta, -15, +15) + exploration`. `exploration = +5` when no user cell and `sampleCount < 3` (`EXPLORATION_BONUS=5`, `EXPLORATION_MIN_SAMPLES=3`, `LEARNED_DELTA_CAP=15`, `routing-constants.ts:24-30`). `total = prior + learned + preference + limit + override`.
- `blended` (used for lane choice scoring, `score.ts:235-237`): `prior = user ?? local ?? seed ?? 50`, `learned = 0`, `exploration` reported separately, `total = prior + exploration + preference + limit + override` (L489-490). Here the "prior" IS the local blended score when one exists.
- `priorSource` is `user` if a user cell exists, else `seed` if a seed cell exists, else `neutral` (L481). It does not reflect `local`. This is the root of finding F5(c).
- Another separate `evidence` part (`pair|model|family|prior`) is attached for choice scoring only (`score.ts:242`).

---

## 3. Scoring and selection

### 3.1 Which scorer for which candidate
- Lanes with choice evidence: `scoreChoice` (`score.ts:203-321`), called when `phase-score.ts:29` passes `choice` (only `candidate.kind==='lane'`). `choice` exists only when `gathered.matrix.evidence !== undefined` (`phase-plan.ts:207-214`).
- Subagents and child sessions: never get `choice` (`phase-score.ts:29`); they use the capped `score()` path (`score.ts:130-188`). Their model is the tier from policy: `configuredModel = { id: tier, provenance: 'tier' }` (`phase-score.ts:19-21`).
- Lanes without evidence (legacy): `score()` model-promotion path: a listed model is promoted over the lane default only if its total beats the baseline by more than `CLOSENESS_BAND=5` and it has its own profile (`promotedModel`, `score.ts:402-418`).
- Pool/limit-aware lanes with `modelLimits`: `scoreModelPool` (`pipeline/phase-pool.ts:112-138`) scores with `limitState: 'confirmed-room'` first so model comparison is quota-neutral (L121), then swaps in the real limit part: `total = selected.total - selected.parts.limit + limit` (L131). At-limit model: tries sibling pools (`scoreSiblingPool`, L140-160).

### 3.2 `scoreChoice` model and effort selection (the part that picks effort)
1. `baseline = resolve(fallback model, policyEffort)` where `policyEffort` = `policy.effort` from `tier-effort-policy.ts` (`score.ts:246`, `phase-plan.ts:209-211`).
2. For every promotable listed model and every effort in `MODEL_EFFORTS` it supports natively (`supportsEffort`: only `provenance==='native'` lists, `score.ts:366-368`), evaluate the pair (L250-266). A pair is skipped as "prior only" if its evidence is `prior` and it has no seed/user pair profile (L261). It replaces `exploit` only if `total - baseline.total > CLOSENESS_BAND` (L263-264) and is the highest so far.
3. If `effortFixed` (a pin or a matched routing rule with `set.effort`), only `policyEffort` is considered (L253, `phase-plan.ts:212`).
4. System CLI lanes with `lane-default` fallback and no clear winner promote the best concrete model with its own profile (L268-270).
5. With no evidence at all the legacy model ranking is preserved (L272-282).
6. Exploration turn (L286-304): if `exploreTurn`, task kind is not `review`, lane has `confirmed-room|unknown` limit, baseline `sampleCount >= 3`, and `routedRuns(lane, taskKind) % 5 === 4` (`EXPLORATION_PERIOD=5`, `routing-constants.ts:181`), the least-sampled other model (fewer than 3 funnel spawns) is selected, else a neighbouring effort of the exploit model. In that case `selected` differs from `exploit` while `total` is still `exploit.resolved.total` (L314-315) and `score` is `selected.resolved.score` (L314).

### 3.3 Total composition (`score.ts:489-490`) and constants
- `total = prior + learned (+ exploration in blended) + preference + limit + override`.
- Preference points `PREFERENCE_BOOST=[12,8,4,2]` for ranks 1,2,3,4+ (`routing-constants.ts:33`, `preferenceBoost` `score.ts:511-514`). Preference sources, precedence rule > call > configured `preferredRank` (`ranking/preference-match.ts:75-108`; INFERRED order from `selectPreferences` header, not traced fully). Preference is re-applied in `spread.rankCandidates` (`spread.ts:127-171`), replacing the one computed earlier: `total = entry.total - parts.preference + preference`.
- Limit part (`limitAdjustment`, `score.ts:494-505`): `at-limit` throws (must be excluded earlier); `LIMIT_ADJUST = confirmed-room 0, unknown -5, near-limit -10` (`routing-constants.ts:39-43`); exception: a lane with `unknown` AND `limitEvidence.status==='no-usage-source'` gets 0 (L500-503). Subagents and child sessions are treated as `unknown` (L495) so they always get -5.
- Override: only builtin `subagent` candidates for `visual-review` and `design` phases, only when no pin and no routing rule (`phase-plan.ts:292-293`, `:303-310`). It is NOT a constant +50: the override is `target - (preOverrideBase + preference)` with `target = SCORE_MAX = 100` (`spread.ts:131-141`), i.e. the total is forced to exactly 100 and `parts.override` records the gap. See F-override below.

### 3.4 Policy: tier and effort (`pipeline/tier-effort-policy.ts:29-141`)
First match wins:
- R1 kind plan/architecture/batch: tier opus, effort `high`, or `xhigh` if `weight >= 8000` (L34-52).
- R2 kind review/document-review/visual-review/completion: opus, `high`, or `xhigh` at weight >= 8000 (L53-76).
- R3 shape contract/logic: sonnet/`high`, opus/`xhigh` at >= 8000 (L77-95).
- R4 shape mechanical/test/docs: haiku/`low` below 4000, opus/`high` at >= 12000, else sonnet/`medium` (L96-122).
- R5 otherwise: sonnet/`medium`, opus/`high` at >= 8000 (L123-140).
`applyRoutingRule` clamps tier within `[minTier,maxTier]` and can replace effort (L147-191). For lanes the tier is not used to pick a model (`phase-score.ts:19-21`); the policy effort is the baseline effort.

### 3.5 Hard constraints (`ranking/hard-constraints.ts`)
Rule order for a lane: `at-limit`, `disabled`, `not-installed`, missing/unknown capability, `reviewer-family` (L7-8, L143-163). Subagents/child sessions skip the lane checks (L143). User-rule exclusions come after, and an accepted pin beats them (L252-259).

### 3.6 Band, spread, rotation, tie-breaks (`ranking/spread.ts`)
- `insideClosenessBand(top, x)` is `top - x <= 5` (`closeness-band.ts:3-5`).
- `rankCandidates` sorts by (1) total desc, (2) preference rank asc (unranked last), (3) limit rank (`confirmed-room`, `unknown`, `near-limit` order from `INSIDE_BAND_LIMIT_ORDER`, `routing-constants.ts:74-78`), (4) executor kind `lane < subagent < child-session` (L102), (5) candidate id ordinal (`spread.ts:218-230`).
- `select` (L175-190): with no remembered last pick, take first. Otherwise the band = all candidates within 5 of the top; if the last picked id is in the band, take the next band member in order (modulo), so equal peers round-robin. If the last pick is ranked below the band the first is kept; if it is gone, the band member with the next greater id is taken.
- `ranking` (offer order) puts the rotated pick at the front of the band (L93-103) while `rankingByTotal` keeps pure total order. `rotation` state is updated with the pick unless `rotate===false` (L112-114); pinned picks also update it (`phase-plan.ts:344`).
- Rotation store: global storage key `laneRouting.rotation.v1`, key `${phaseId}|${taskKind}`, max 200 keys, oldest dropped (`routing-constants.ts:113-119`, `rotation.store.ts:130-150`). Saved in the background (`route-decide.service.ts:845-858`).
- Rotation is the only mechanism that spreads load across calls. Nothing counts how many phases of THE SAME route already went to a lane (see F4).

### 3.7 What is offered to the decision model (`laneQuestion`, `phase-plan.ts:400-422`)
`top = max total`; primaries = ranked rows inside the band; options = primaries (mapped by `toOption`, score = total, `phase-plan.ts:696-705`) plus model alternates of those primaries. Alternates: for system CLI lanes, other `reported` listed models inside the band, max `LANE_MODEL_ALTERNATES_CAP=2` per lane (`phase-plan.ts:486-522`). `isSendable` requires >= 2 options (`phase-resolve.ts:29-35`).

---

## 4. Model refinement

### 4.1 Per-pass flow (`route-decide.service.ts:791-843`)
1. Mode: `model` only if the caller is a decision model and budget remains (L803). `sendable = plans.filter(isSendable)` (L804).
2. Sort: `sendable.sort(by Number(primaryCount >= 2) desc)` (L805-808). This is a boolean partition, so the order inside each group is the original phase order (stable sort). INFERRED: relies on the JS engine's stable sort (Node >= 11).
3. Cap: `DECISION_QUESTIONS_PER_CALL = 2` for System One, `QUESTIONS_PER_REQUEST = 32` for structured output (L809-811, `routing-constants.ts:52,139`). Overflow phases get `questionCap` (System One) or `limited` (structured) and fall back to ranking with cause `question-cap`/`question-limit` (`route-decide.service.ts:812-839`, `phase-resolve.ts:68-78`).
4. `runLaneRequest` repeats the slice: filters phases with >= 2 options and slices to 2 again (`pipeline/model-refine.ts:184-196`).
5. Budget: `MAX_DECISION_REQUESTS = 2` requests, timeout 3000 ms each (`routing-constants.ts:148,190`). A System One call takes its target's `timeoutMs`.

### 4.2 Payload the model sees (`decision-model/decision-payload.ts:97-180`, fit in `model-refine.ts:348-408`)
- `request` truncated to 8000 chars (L13, L98); `taskType`, `depth` when known.
- `availableExecutors`: `eN -> [laneId, family, model(, effort)]` (L136-143), indexed across questions.
- Per question: `type:'choice'`, `instructions: "Choose the executor for <taskKind>."` (`model-refine.ts:377`), and criteria `o1..oN = "eK <total> <limitState> <samples>"` (`decision-payload.ts:164`). `total` is the additive total ("includes outcomes", legend L106-107), `samples` = delivered+failed count for that lane/model/effort/taskKind (L148-163).
- `pastOutcomes`: label -> `[deliveryPercent, samples]` for the offered lanes (L115-129, L152). Aggregation is `outcomeFiguresFrom` (`matrix/outcome-figures.ts:22-86`): counts `delivered` vs `failed + no-deliverable`; skips subagents, `unverified`, and capacity/user-stop failures.
- Option width: `min(OPTIONS_PER_PHASE_CAP=4, provider limit)` shrinking to `MIN_OPTIONS_PER_PHASE=2` until the body fits `REQUEST_SIZE_LIMIT_BYTES=64 KiB` (`model-refine.ts:358-407`, `routing-constants.ts:126-134,209`). Over-wide primaries are cut by `orderCappedOptions` which sorts by `score` desc then lane id and rotates only peers tied at the cut (`spread.ts:193-216`, `model-refine.ts:489-495`).
- Typical size: at most 2 questions x 4 options plus up to 8000 chars of request. In practice a few KB; the request text dominates.
- The model sees NO sub-scores (prior/learned/preference/limit parts), no price, no phase weight/shape, no reviewer-family reasoning, no list of excluded candidates. It sees one number per option plus a handful of delivery percentages.

### 4.3 How the answer overrides the ranking (`phase-resolve.ts:37-125`)
- Pin accepted: pinned candidate, source `pin` (L42-48).
- Answer must be an offered label `oK`; invalid label or confidence outside [0,1] -> `bad-output`; confidence `< CONFIDENCE_THRESHOLD = 0.5` -> `low-confidence`, which keeps the label only as a "proposal" and FALLS BACK to the ranking pick (`pipeline/answer-validation.ts:33-65`, `routing-constants.ts:206`). A null confidence is accepted (comment `reasons/confidence.ts:14-17`).
- An accepted choice picks that option's lane even if it is not the ranking pick; if the option carries an alternate model, that alternate's score replaces the row's (`phase-resolve.ts:94-124`). There is no re-check of the total gap: the model can pick any offered option, i.e. anything within 5 points of the top (plus alternates, which are also band-filtered, `phase-plan.ts:511`).
- Ranking fallback pick is `plan.spread.pick` (rotation-aware) else `ranked[0]` (`phase-resolve.ts:143-149`).
- Overall confidence: `null` unless every model-sourced answer has a number; then the minimum (`reasons/confidence.ts:13-17`).

### 4.4 Why usage can say `outputTokens: 0`
- Tokens come straight from the provider response: `usage: {input_tokens?, output_tokens?}` (`decision-model/system-one.schema.ts:122-127`), parsed by `tokenCount` which returns the number if it is a non-negative integer and `null` otherwise (`pipeline/model-call.ts:435-440`, assigned L249-250). A provider that returns `output_tokens: 0` produces `0` as-is; absent usage gives `null` (`model-call.ts:77,236,336-380`).
- So `0` is whatever the System One endpoint reported. I could not find any place in this lib that computes output tokens itself. INFERRED explanation: the local daemon/Ollama path returns structured output without counting generated tokens, or the answer was served from a cache or constrained decoder that does not report them. Not verifiable without a live call (see Unknowns). Also: when no usage is returned, input tokens fall back to `bytes/4` for logging only (`model-call.ts:255-262`, `model-refine.ts:209`).

---

## 5. Findings F1-F8

### F1 reviewer-family forbids every earlier executor family, ignoring `phase.reviews` - CONFIRMED
- `forbiddenReviewerFamilies` returns `new Set(knownExecutors.map(e => e.family))` for review/document-review phases (`ranking/hard-constraints.ts:126-135`). `ConstraintPhase.reviews` exists (L65) and `phase-plan.ts:635` passes it, but nothing reads it for the family filter (grep for `.reviews` finds only schema validation `contracts/route-decide-args.schema.ts:27,112` and the pass-through at `phase-plan.ts:635`).
- `knownExecutors` = all earlier chosen phases: `earlierAuthorsOf` walks every phase before the current one, including earlier reviews and non-authoring phases like plan/batch (`phase-plan.ts:524-537`). So a reviewer must differ from the family of every earlier phase's pick. With few families (e.g. codex + subagent + one more) later reviews run out of eligible families; the failure is disclosed as `reviewer-family` / `needsDisclosedFallback` (`hard-constraints.ts:211-225`).
- Note the family of every subagent is the single `SUBAGENT_FAMILY`, so a subagent plan phase also forbids subagent reviewers.

### F2 question cap picks phases by option count, not by weight or closeness - PARTIAL
- Right that it ignores weight and closeness: the comparator is only `Number(primaryCount >= MIN_OPTIONS_PER_PHASE)` (`route-decide.service.ts:805-808`) and then `slice(0, cap)` (L811).
- Imprecise: it is a boolean "has >= 2 in-band primaries", not option count. Phases with 2 primaries rank equal to phases with 4. Within each group the order is plan order, so early phases win the 2 slots and later phases (often the ones that matter most, e.g. review) get `question-cap`.
- Same truncation is repeated inside `runLaneRequest` (`model-refine.ts:184-196`).

### F3 learned effort with few samples overrides the tier-effort policy effort - CONFIRMED (mechanism)
- `scoreChoice` evaluates every natively supported effort and takes the best if it beats the baseline pair (policy effort) by more than 5 (`score.ts:250-264`, threshold L263).
- The policy-effort baseline typically has no local evidence (`parts.evidence==='prior'`, total 50 + 5 exploration = 55). An alternative effort with 2 delivered runs scores 58 + 5 = 63 (blend 700/12, then exploration since n < 3). 63 - 55 = 8 > 5, so it wins. Also blended cells use the prior-shrunk score, so 2 clean runs beat an untested policy effort with no cost/latency term.
- Only pins or a matching routing rule with `set.effort` freeze effort (`phase-plan.ts:212`, `score.ts:253`).
- Plan phases get `xhigh` only at weight >= 8000 (`tier-effort-policy.ts:34-41`); the policy never emits `max` or `minimal`.
- Compounding with F7: evidence for `plan` effort pools in `architecture/batch/completion` runs (`phase-plan.ts:645-651`).
- Whether this produced the observed `low` for a plan phase I did not reproduce; the mechanism is sufficient.

### F4 limit penalty - CONFIRMED (with refinement)
- Penalties: confirmed-room 0, unknown -5, near-limit -10 (`routing-constants.ts:39-43`); unknown with `limitEvidence.status==='no-usage-source'` is 0 (`score.ts:500-503`); at-limit is excluded before scoring (`hard-constraints.ts:144-146`, `score.ts:496`).
- Derivation of state: `classifyLaneState` in `libs/shared/src/lib/utils/plan-limits/lane-state.ts` (doc L372-385): `at-limit` active owner-level evidence; `near-limit` any applicable near window; `confirmed-room` successful lookup, status `available`, window known; `unknown` everything else (stale, status other than available, `no-usage-source`, model-scope-unknown, owner missing). I read that doc block, not the whole classifier.
- Subagents and child-sessions always use `unknown`, so -5 (`score.ts:495`). Because lanes with no usage source get 0, a lane without usage data beats a subagent by 5 on limit alone while a lane with unknown-but-available data loses 5. A lane with real confirmed-room gets 0, same as a no-usage-source lane; the penalty is therefore not strictly "less data = lower" (INFERRED from constants).
- No route-level load: limit state comes from one gather (`phase-plan.ts:204` uses `gathered.lanes`), constant across phases of one call; the only cross-phase effect is rotation (`spread.ts:89-91`, key `phaseId|taskKind`, so different phases do NOT rotate against each other). A plan that sends 5 phases to the same lane never sees its estimated consumption. Confirmed by absence of any per-route counter in `phase-plan.ts:194-370`.

### F5 row `score` differs from candidate `total`; parts do not sum alike; `priorSource: neutral` with model evidence - CONFIRMED (3 sub-claims)
- (a) `score` vs `total`: `score` is the matrix cell score of the SELECTED pair (`score.ts:314`), `total` is the exploit pair's additive total (`score.ts:315`) and includes preference, limit, exploration, override. `orderScored` then overwrites `total` from the spread result, leaving `score` unchanged (`phase-plan.ts:683-686`). So 69 vs 59 is expected: 10 points of preference/limit/exploration/override separate them. The model sees `total` (`phase-plan.ts:703`); the legacy `score` is used by `orderCappedOptions` for the cut (`spread.ts:201-202`, `model-refine.ts:489-495` via `DecisionOption.score`, which equals total). So both representations feed different decisions: band uses total, cut uses option `score`=total; only the display row exposes the raw cell `score`.
- (b) lanes vs subagents: capped mode puts exploration inside `learned` AND reports `parts.exploration` (`score.ts:473-475,483`), while the total adds it only once (L489-490). Blended mode reports `learned: 0` and adds exploration separately (L474,489). A consumer that sums `prior + learned + exploration + preference + limit + override` double-counts exploration for subagents (and child sessions).
- (c) `priorSource` never says `local`: `prior = user ?? (blended ? local : undefined) ?? seed ?? 50`, `priorSource = user ? 'user' : seed ? 'seed' : 'neutral'` (`score.ts:467,481`). A lane with no seed (e.g. `claude`, `kimi`) whose prior came from local blended evidence shows `neutral`. `parts.evidence` carries the truth (`pair|model|family|prior`, `score.ts:242`).

### F6 a chosen candidate can also be in `excluded[]` with `pruned/option-cap` - CONFIRMED (mechanism, not reproduced)
- Pruned causes come only from the offered set: `computeLaneOfferDispositions` marks any in-band lane that is not in `outcome.offered` (`phase-plan.ts:471-481`) and `assemble-gate.ts:284-289` pushes it into `excluded` with `rule:'pruned', cause`.
- Offered options are cut by `orderCappedOptions` by option `score` and lane id (`spread.ts:193-216`), but the fallback ranking pick is `spread.pick` which is rotation-ordered inside the band (`phase-resolve.ts:143-149`, `spread.ts:76-103`). When the model is sent, fails (`low-confidence`, `bad-output`) and the rotation pick is below the cut of 4 options, the pick is both chosen (`rankingResolution`) and listed as pruned. Also when payload-fit shrinks width to 2.
- Nothing in `computeLaneOfferDispositions` checks the final resolution.
- Validation needed: construct a phase with >= 5 in-band lanes and a low-confidence answer.

### F7 `taskKind` for architecture is `plan`, for design is `docs` - CONFIRMED
- `phase-plan.ts:645-664` `taskKindFor`: plan/architecture/batch/completion -> `plan`; review/document-review/visual-review -> `review`; docs/design -> `docs`.
- Recorder mirrors it: `LO/task-kind-mapping.ts:21-24,33,36-41` (`architecture`->plan, `batch`->plan, `completion`->plan, `design`->docs). Those rows are stored with `taskKind` only, plus `phaseKind` (migration 0075, `lane-outcome.types.ts:120-124`); the matrix key uses `taskKind` alone (`choice-evidence.ts:21-31`), never `phaseKind`. So a design phase's outcomes (visual/UI work) pool with documentation, and `completion` and `batch` pool with plan quality. Also `visual-review` pools with `review`.
- The `ptah_outcome_report` explicit taskKind has precedence (`resolveTaskKind` L71).

### F8 seed references stale model ids (gpt-5.6-*) while live models are gpt-6.2-* - PARTIAL
- The asset at this HEAD already contains `gpt-6.2-astra` and `gpt-6.2-sol` (both `strong`) in addition to 6.1, 6 and 5.6 ids (`capability-seed.asset.ts:149-292`, rows L4-148). The evidence doc recorded the live codex list on 2026-11-29 and it contained all ten slugs including 5.6 and 6.x with `max` supported (`research-seed-evidence.md`, lines under "Live model lists").
- What is true: the asset has no `gpt-6.2-terra` / `gpt-6.2-luna`; if the live catalog now has only 6.2-* ids then every seeded id other than 6.2-astra/6.2-sol is unmatched, shows in `seed-catalog-unmatched`, and no seed score reaches those models. Exact-key matching, no alias for "newer version" (`seed-source.ts:141-145`, evidence doc "no fuzzy match, no 'newer version' equivalence").
- Not verifiable from code: what the live catalog contains on the user's machine (see Unknowns).

### F-override (the "+50" claim) - REFUTED as a constant
- It is `target(100) - (base + preference)` (`spread.ts:131-141`) and applies only to builtin subagent candidates in `visual-review`/`design` phases with no pin and no matching routing rule (`phase-plan.ts:292-293,303-310`). A subagent with base 50 gets about +50 because 50 + 5 - 5 = 50 typically; a subagent with base 60 would get +40. Result: those subagents always score exactly 100 and dominate every lane.

---

## 6. Cold start and weak spots

### 6.1 Fresh install, zero outcomes
- Reader absent / non-persistent -> reasons only; no local cells (`capability-matrix.store.ts:370-380`). With a persistent but empty store `deriveLocalMatrix([])` returns no profiles and `deriveChoiceEvidence([])` has no cells.
- `matrix.evidence` is defined only when `choice` is requested at load (`capability-matrix.store.ts:297`); with it, lane scoring runs `scoreChoice` with all pairs at evidence `prior`.
- Totals (computed from the code, not run):
  - Seeded codex gpt-6.2-sol at effort `max`, evidence `prior` but `pairProfile` true: 80 (seed) + 5 (exploration, n=0<3) + limit 0/-5 -> 80-85; it beats the 55 baseline by > 5, so effort `max` and that model win the lane's own selection (`score.ts:261-264`). INFERRED: needs native effort list to include `max` (`supportsEffort`, L366-368).
  - Any other lane or model: 50 + 5 + limit (0 or -5) -> 50-55.
  - Subagents and child sessions: 50 + 5 - 5 = 50 (capped mode: `learned = 0 + 5` inside prior 50, limit -5), unless the `visual-review`/`design` override sets 100.
  - Same-band candidates then rotate round-robin by rotation store (`spread.ts:175-190`), so a cold-start user gets near-uniform spread, except codex (seed) which is above the band.
- Preference points (12/8/4/2) dominate cold start since they are as large as the 5-point band: rank 1 preferred lane gets +12 -> outside the band of an unseeded lane.
- Effort at cold start: only the baseline policy effort is evaluated for lanes with no seed pair; the codex `max` seed makes `max` the effective effort for those models, exceeding `xhigh` in policy.

### 6.2 Where data is lost or mislabelled
1. Seed covers only `implement` (`capability-seed.asset.ts` taskKinds; gaps L354-373). `plan/review/research/tests/docs` have no prior anywhere -> 50, so those phases depend only on local data from day 0 plus preference/limit.
2. Seed only at effort `max`/`high` -> reached only through `resolvePair` with that exact effort (`capability-matrix.store.ts:532-537`, `seed-source.ts:213-222`); subagents (no effort) never see it, and lanes at any other effort see 50.
3. `claude`/subagent tier models are explicitly a gap (asset L343-353), so Opus/Sonnet/Haiku subagents start at 50 and compete only through local data.
4. Task kind pooling (F7) and `phaseKind` not in the key.
5. Review verdicts are stored on the author run, and `finalReview` from a 'revise-only' run counts as a failure (`local-derivation.ts:207-211`).
6. `unverified` runs are discarded from rates (`:189-190`) and from decision-model figures (`outcome-figures.ts:57-62`). If completion verification is flaky, evidence never accumulates.
7. `taskKind === null` rows (unclassified, `LO/lane-outcome-recorder.service.ts:123-124`) are dropped from choice cells (`choice-evidence.ts:254`).
8. Capacity failures (usage-limit/auth/timeout) are removed from rates entirely (`local-derivation.ts:46-49`), so a flaky-but-fast-failing lane keeps its score; they only show as `capacityDropped` in the funnel.
9. Local cells only exist for the lanes queried for this call (`readerLaneIds`, store L480-491). Sibling model evidence on other lanes is invisible.
10. 90-day window with no recency weighting inside it (`routing-constants.ts:239-240`); staleness of local cell is only a flag.

### 6.3 Computed but not used (or used only for display)
- Seed `gaps`: parsed and validated (`seed-document.ts:17,49-60`), no non-test reader of `.gaps` in the lib.
- Seed `stale` flag and `unmatchedProfiles`: diagnostics only (`seed-catalog-match.ts:19-39`).
- `funnel` fields (`reviewed`, `approved`, `rejected`, `unresolvedRevise`, `reviseRounds`) and aggregates (`durationMs`, `inputTokens`, `outputTokens`, `costUsd`) in `ChoiceCell` (`choice-evidence.ts:48-55,119-157`): only `funnel.spawned` feeds exploration (`score.ts:298`); cost and time are never in a total.
- `effortNotSent` count (`choice-evidence.ts:54,200-202`): not read by the scorer.
- `decisionModels()` evidence (`proposals`, `accepted`, `meanConfidence`, `choice-evidence.ts:296-302`): reporting only; no feedback into which decision model or threshold is used.
- `policy.tier` for lanes: only subagents use it as model id (`phase-score.ts:19-21`).
- Phase `shape`/`weight`: affect policy tier/effort only; not scoring.
- `parts.exploration` duplicates `learned` for subagents (F5b).
- The `view.json` document (`capability-matrix.store.ts:605-658`) is written for humans; routing reads layers directly.

---

## Top 10 weaknesses ranked by impact on pick quality

1. Seed only informs `implement` at effort `max`/`high` for two families (`capability-seed.asset.ts` rows/aliases/gaps; `seed-source.ts:213-222`), so for 5 of 6 task kinds and all subagents the starting point is a flat 50 and picks come from preference, rotation and the 5-point exploration bonus rather than quality.
2. Effort chosen by 1-2 samples overrides the tier-effort policy (F3; `score.ts:250-264`, `routing-constants.ts:236`): shrinkage `k=10` is weak enough that two good low-effort runs beat an unsampled `xhigh`, with no quality-risk term for plan/review phases.
3. Task-kind pooling in the matrix key (F7): `design`, `architecture`, `batch`, `completion`, `visual-review` share cells with docs/plan/review; `phaseKind` is stored but never used in the key (`choice-evidence.ts:21-31`).
4. Reviewer-family rule forbids every earlier executor family including non-authors and earlier reviewers (F1; `hard-constraints.ts:126-135`, `phase-plan.ts:524-537`), shrinking review pools and forcing fallbacks in multi-phase routes.
5. Decision model sees only a total and delivery percent per option and can override within the band regardless of scores (`decision-payload.ts:164`, `phase-resolve.ts:94-124`); null confidence is accepted (`confidence.ts:14-17`), and the cap of 2 questions plus plan-order priority leaves later phases unrefined (F2; `route-decide.service.ts:805-811`).
6. No route-level load or cost model: limit state is constant across phases of a route, rotation is per `phaseId|taskKind` (`spread.ts:79`), so a plan can send every phase to one lane; subagents always carry -5 (`score.ts:495`) while lanes without a usage source carry 0 (`score.ts:500-503`), biasing the lane-vs-subagent choice by 5 for reasons unrelated to quality.
7. Builtin `visual-review`/`design` subagent override forces total 100 (`spread.ts:131-141`, `phase-plan.ts:292-310`), bypassing evidence entirely and masking whether a lane would be better.
8. Reporting and trust problems: `score` vs `total` (F5a), `priorSource: neutral` hiding local evidence (F5c, `score.ts:481`), exploration double-listed for subagents (F5b), and `pruned/option-cap` on a chosen lane (F6, `phase-plan.ts:471-481`) make it hard to audit why a pick won.
9. Evidence quality losses: `unverified` runs and `taskKind: null` runs never count (`local-derivation.ts:189-190`, `choice-evidence.ts:254`), revise-only runs count as review failures (`local-derivation.ts:207-211`), capacity failures are invisible to rates (`:46-49`), and review verdict lands on the author's row only.
10. Seed matching is exact, unrefreshed, with no automatic update: new model ids (e.g. a 6.2 sibling not in the asset, F8) silently fall to 50; `seed-catalog-unmatched` is only a diagnostic string (`seed-catalog-match.ts:41-60`), stale cells keep their score (`capability-matrix.store.ts:593-603`), and nothing in the repo regenerates the asset (no generator found).

## Unknowns and smallest experiments
- Live catalog ids on the user's machine versus seed ids (F8): run `ptah_route_decide` and read the `seed-catalog-unmatched` reason, or read the codex models cache.
- Provenance of `outputTokens: 0`: capture one System One response body and check `usage`; compare Ollama `eval_count` handling in the daemon (outside this lib; I did not find the producer).
- F6 reproduction: unit-style call to `computeLaneOfferDispositions` plus `resolvePhase` with 5 in-band lanes and a `low-confidence` outcome.
- F3 as observed: check the outcome rows for plan phases (`effort`, count per effort) via `LO/lane-outcome-reader.service.ts`.
- `preference-match.ts` source precedence and `ptah_outcome_report` write path (`report-effect.ts`) were identified, not read in full.
- `lane-state.ts` classifier body was read at the doc-comment level only; the exact mapping of `unknown` reasons relies on that comment.
