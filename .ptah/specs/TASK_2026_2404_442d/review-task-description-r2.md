VERDICT: APPROVED

# Re-review r2 — TASK_2026_2404_442d (scoped)

Scope: the 15 findings of `review-task-description.md` (r1) against the revised
`task-description.md`, the new material (R1.5 budget, R1.6 bounds, S7 refinement, R7.7, R14.7),
and the parity rows named in `review-response.md`. Untouched sections not re-reviewed. Every
load-bearing citation was re-read in code; the worked example was re-measured and machine-checked.

## Finding resolution

| Finding | Resolved? | Evidence |
|---|---|---|
| B1 (`do` not a legal call) | yes | R2 rewritten to `{tool, args}`; `args` bars `tool`/`task`/`prompt`/`description`/`branch`; orchestrator adds `task` (+`branch` for session start). Verified: `AgentSpawnArgsSchema` is `.strict()` with required `task` and accepts every key the sketch/example use — `cli`, `model`, `modelTier` enum, free-string `effort` ≤32, `taskKind`, `route{routeId≤64, phaseId≤64}` (`agent-spawn-args.schema.ts:87-138`); all example `cli` values ∈ `SYSTEM_CLI_TYPES` (`agent-process.types.ts:101-111`), all `taskKind` values ∈ `OUTCOME_TASK_KINDS` (`lane-outcome.types.ts:27-34`). `SessionStartArgsSchema` `.strict()`, requires `task`+`branch`, accepts `model`/`effort` (`session-tool-args.schema.ts:45-73`); child-session selector is `null` (`route-record.registry.ts:16`). Route path resolves matching lane with no refusal (`spawn-route-resolver.ts:262-279`); different-lane fallback resolves `source:'pin'`, `pinOverride:true`, no `policy-unjustified-pin` (`:282-299`). Machine check: every example `do.args` key ∈ schema keys. |
| B2 (`learn` fails outcome schema) | yes | R11 rewritten: per-card `report` prefill + top-level `learn.afterRun`/`onFallback`; "without further field mapping" gone. Verified `OutcomeReportArgsSchema` strict discriminated union: `deliverables` requires `target`+`paths`, accepts `taskKind`/`taskId`/`routingSource`; `review` requires `target`+`verdict`, accepts `reviewerRunId`, nothing else (`lane-outcome.schema.ts:15-44`). Prefill `routingSource` values ∈ `OUTCOME_ROUTING_SOURCES` (`lane-outcome.types.ts:61-66`). Review target = reviewed author run (`lane-outcome-recorder.service.ts:348-400`). R11.3 acceptance shape parses with no schema change (checked key-by-key). P3 path corrected to `libs/backend/lane-outcomes/...` (task-description.md:121). |
| S1 (omitted `reviews` weakens independence) | yes | R7.2: omitted `reviews` covers every earlier `chosen` non-review phase; example forbids exactly {codex, opencode}. R7.2a: later/non-chosen id adds no family + `reviews-ignored` warning (in R6.1 enum and sketch). Matches `forbiddenReviewerFamilies` ignoring `reviews` today (`hard-constraints.ts:126-135`) and args schema accepting any existing id (`route-decide-args.schema.ts:111-120`). |
| S2 (R7.4 overrode other exclusions) | yes | R7.4: outsider must pass at-limit, disabled, not-installed, capability, `not-listed`, user rules; criterion is "not `unavailable` with reason `reviewer-family`". Cited exclusion order confirmed (`hard-constraints.ts:137-163`, `not-listed` at `:288-290`). |
| S3 (`high` unreachable) | yes | R4.2: `near` forces `low`; `unknown` does not; `high` = n≥10 ∧ margin>5. Constants confirmed: `BLEND_PRIOR_WEIGHT=10` (`routing-constants.ts:236`), `CLOSENESS_BAND=5` (`:67`), `no-usage-source` is a kind of unknown scoring 0 (`score.ts:494-505`). Machine check: all 9 example bands match the rule; plan-review/code-review (n=18, margin 8, unknown) now `high`. |
| S4 (partial limit = dead lane) | yes | R8.1: `unavailable[]` only when no model selectable, no card may name one; R8.2: `lanes[].modelsAtLimit` + `partial-limit` on cards naming the lane. Example: antigravity out of `unavailable[]`, `modelsAtLimit` on its `lanes[]` entry, `partial-limit` on design and design-review cards (the only two naming it). Parity `excluded[]` row updated. |
| S5 (trace size contradiction) | yes | R1.2 scopes completeness to pre-compaction with today's `traceOmitted` marker (confirmed `route-tool-handlers.ts:116-121`); R1.4: brief fields never cut, then existing over-budget error. Budget constants confirmed (`tool-result-budget.ts:99-102`). Parity compaction row updated. |
| S6 (floor not on returned effort) | yes | R14.6: floor applies to the pair `scoreChoice` returns after exploration (`score.ts:284-304` confirmed). R14.7: floor on `runGate` and `rankForSpawn`; `rankForSpawn` spans `route-decide.service.ts:300-400`, stores `scored?.effort` in the record at L363 and `scored?.routedEffort` at L374 (both confirmed), with a `document-review` acceptance test and the dogfood `c0d78def` evidence. Parity effort row updated. |
| S7 (score/parts split pair) | yes | R15.1–15.4: one returned pair for model/effort/parts/total/score; ranking by that total; exploration only in `parts.exploration`; `priorSource:'local'`. Code gaps confirmed: split at `score.ts:306-316` (`total: exploit.resolved.total` L315), double-count at `:473-490`, `priorSource` enum at `:467-481`. The refinement (gap carried in `parts.exploration`, ranking order unchanged) is internally consistent and preserves today's behaviour; rationale recorded in Decisions. |
| M1 (timeout on every card) | yes | R6.5: one route-level `model-list-timeout`; card copy only when chosen executor or a fallback names the lane. |
| M2 (`usage-unreported` on reuse) | yes | R19.1 limited to sent requests; R19.1a: no request → no warning, `usage.requests: 0`. Confirmed reuse zeroes usage (`route-decide.service.ts:221-226`) and `tokenCount` null-vs-0 semantics (`pipeline/model-call.ts:435-440`). Example (`requests:1`, `outputTokens:null` + warning) consistent. Parity usage rows updated. |
| M3 (fallback triggers inoperable) | yes | R5.2a: array order, each `on` mapped to an observation; resolver codes `unknown-lane`/`non-lane-executor`/`policy-unjustified-pin` confirmed (`spawn-route-resolver.ts:62,268-317`); unknown/expired route throws and maps to re-decide, not fallback (`:259`). R5.2b: different-lane fallback records `pin` (`:292-299`). Example fallbacks carry `spawn-refused`. |
| M4 (size oracle / example) | yes | R1.5: oracle is the assembler's unabbreviated spec fixture; budget 12,288 justified by re-measurement. I re-measured the worked example: valid JSON, minified `JSON.stringify` = **10,393 bytes exactly** as claimed (~18% headroom). R1.6a/b measured bounds (53,676 / 60,556 chars) are arithmetically plausible against the fixture (~950 B/card) and R1.6c keeps the over-budget error for 100-phase/64-char briefs — the unbounded promise is gone. R3.2 literal-token rule: machine check passes on all 9 cards, including architecture-review `tie-break`. |
| Parity/moat/implicit items | yes | Moat "Whole-roster view" now scopes machine-wide load to P2 (:871). R7.7 added (below). `rankForSpawn` floor = R14.7. Parity rows 21/25/29/38/41/42/46/47/54/83/106 all updated consistently with the revisions. |

## New material check

- **R1.5/R1.6**: verified above (M4 row). The 8,000-char gate request (`route-decide-args.schema.ts:72,78`) justifies keeping prompts out of `do`.
- **R7.7 (same vendor = one family)**: outcome-only acceptance (Anubis Code on `anthropic-api` vs Claude subagent, both directions), derivation left to the architect; consistent with R7.1–R7.3 and the risk row now points at it. Sound.
- **R14.7**: verified above (S6 row). `rankForSpawn` scores through `scoreCandidate` (`route-decide.service.ts:348`), so a `scoreChoice`-level floor reaches both paths; R14.5 pin precedence (`phase-plan.ts:212`) is not contradicted — R14.7 governs ranked effort, not `set.effort` pins.

## New Blocking/Serious issues introduced by the revision

None.

Minor observations (non-blocking, no re-review needed):
1. Example `design-review.reviews.authorFamilies: ["subagent"]` uses an executor kind as a family label, which reads oddly next to R7.7's vendor-family rule; independence still holds either way (antigravity vs Claude). Architect should pick the label when deriving family identity.
2. Parity row 47 says `report.taskKind` unqualified; R11.1 correctly scopes `taskKind` to non-review cards (the review variant accepts none). Wording only.
3. The design card's antigravity fallback omits `effort` without an `effort-not-sent` warning; R2.4 speaks to the chosen lane only. Ambiguity predates this revision.

## Checks run / remaining uncertainty

Read in full: revised R1–R20, schema sketch, worked example, moat/consumers/NFR/risks/decisions,
`review-response.md`, r1 review. Code re-read at every citation listed above (16 files). Machine
checks on the example JSON: parses; 10,393 B; R3.2 token in every `why`; R4.2 band rule on all
cards; R11 prefill keys per kind; B1 args-key subset. Not verified: the synthetic 53,676/60,556
measurements (plausibility only — the assembler does not exist yet; the doc correctly names the
future spec fixture as oracle); `agent-lanes/SKILL.md:44-83` (secondary citation; the schema
acceptance it supports was verified directly).

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| APPROVED despite minor observations 1–3 | approve / revise for nits | None affects implementability of R1–R20; each is a label/wording issue the architect or implementer settles without changing the contract | yes |
| R1.6a/b measurements accepted as plausible, not reproduced | reproduce / accept | Synthetic assembler output cannot be built in a doc review; arithmetic consistent with the 10,393 B fixture I did reproduce; R1.5 names the spec fixture as the real oracle | yes |
