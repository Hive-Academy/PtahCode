# Parity Inventory - TASK_2026_2404_442d

Surface replaced/rebuilt: `ptah_route_decide` results — `stage:'gate-0.1'` (default becomes the
Decision Brief; today's result moves behind `detail:'trace'`) and `stage:'pre-flight'`.

Paths: `LR/` = `libs/backend/lane-routing/src/lib/`, `MCP/` =
`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`, `SCH` =
`LR/contracts/route-decide-result.schema.ts`, `AG` = `LR/pipeline/assemble-gate.ts`. Lines read at
HEAD `61f80b5169` (and cited in `research-output-contract.md`).

Decision meanings: **keep** = present in the brief (default) and in trace; **move** = present only
with `detail:'trace'`; **remove-proposed** = would no longer be emitted anywhere (needs user
approval). Test names are the spec that must prove the row; "extend" means add a case to an
existing spec, "new" means a new spec file the architect names.

## Gate-0.1 — top level

| Capability | Where today (file:line) | Backing producer | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| `stage` discriminant | SCH:335 | schema literal | keep | `stage` | extend `LR/route-decide.gate.spec.ts`: both modes parse with `stage:'gate-0.1'` |
| `routeId` (spawn handle) | SCH:336; attached AG:171 | `randomUUID` `LR/route-decide.service.ts:528` | keep | `routeId` + inside every lane `do.args.route` | extend `LR/route-decide.rank-for-spawn.spec.ts`: `do.args` + `task` passes `AgentSpawnArgsSchema` and spawns via route path, source unchanged; a fallback lane on the same route resolves as `pin` (R2.1, R2.3) |
| `roster[]` per-phase rows | SCH:337-342; AG:85-173 | `assembleGateResult` | keep (renamed) | `phases[]` cards (trace adds today's row fields per card) | new brief-assembly spec: one card per input phase, input order |
| `overallSource` | SCH:343; AG:758-771 | `overallSourceOf` | keep (moved field) | `decidedBy.mode` (brief); `overallSource` (trace) | new brief-assembly spec: equals `overallSourceOf` |
| `overallConfidence` (min of model self-reports) | SCH:344; `LR/reasons/confidence.ts:120-134` | `overallRosterConfidence` | move | trace `overallConfidence`; brief uses data-derived `confidence.band` per card (R4) | extend gate spec: trace value unchanged for the same decision |
| `excluded[]` | SCH:345; AG:267-290 | `pushExcluded` | move | trace `excluded[]`; phase-independent exclusions also as brief `unavailable[]` (whole executors only); per-model limits as `lanes[].modelsAtLimit` + `partial-limit` (R8.2) | extend gate spec: chosen never in `excluded` (R17); `unavailable[]` lists each not-installed/disabled executor once; no card names an `unavailable[]` executor |
| `reasons[]` | SCH:346; `LR/reasons/compile-reasons.ts:719-782` | `compileGateReasons` | move | trace `reasons[]`; degradations as typed brief `warnings[]` | extend gate spec: every `MISSING_INPUT_REASON` / `seed-catalog-unmatched` reason has a typed warning |
| `usage.requests` | SCH:290; `LR/pipeline/preflight-answer.ts:111-118` | `usageOf` | keep | `usage.requests` | extend gate spec |
| `usage.inputTokens` | SCH:291 | `usageOf` | keep | `usage.inputTokens` | extend gate spec |
| `usage.outputTokens` | SCH:292; `LR/pipeline/model-call.ts:249-250,435-440` | provider `usage.output_tokens` | keep (semantics fixed) | `usage.outputTokens` — `null` + `usage-unreported` when a request was sent and the provider reported 0 for a non-empty answer or no usage; no warning when no request was sent (R19.1-1a) | new/extend model-call spec: 0 with non-empty answer → null + warning |
| `usage.costUsd` (always null) | SCH:293; `preflight-answer.ts:116` | `usageOf` | move | trace `usage.costUsd` | extend gate spec: trace still carries the field |

## Gate-0.1 — chosen row

| Capability | Where today (file:line) | Backing producer | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| `phaseId` | SCH:203 | args echo | keep | `phase` + `do.args.route.phaseId` | brief-assembly spec |
| `status:'chosen'` | SCH:204; AG:731 | `chosenEntry` | keep | `status` | brief-assembly spec |
| `executor.kind/id/cli/ptahCliId/role/phaseKind` | SCH:162-170; AG:237-261 | `executorOf` | keep | `do.tool` + `do.args` (`cli`/`ptahCliId`/`subagent_type`; child session has no selector); `kind` on card; full object in trace | new spec: `do` per executor kind (lane, ptah-cli, subagent, child-session) matches skill spawn rules |
| `executor.family` | SCH:170; AG:239,245,254 | `executorOf` | keep | `reviews.authorFamilies/reviewerFamily` (review cards); trace `executor.family` | extend gate spec (R7.5) |
| `model` | SCH:206; AG:733 | `selected.model` | keep | `do.args.model` | brief-assembly spec |
| `tier` | SCH:207; AG:681-684 | policy/pinned tier | keep for Claude/Ptah CLI and subagents; move for other system CLIs | `do.args.modelTier` / `do.args.model` alias (subagent); trace `tier` | new spec: no `modelTier` on non-Claude system CLI cards (R2.5) |
| `effort` | SCH:208; AG:132 | `selected.effort ?? policy.effort` | keep | `do.args.effort` (omitted when not native, R2.4); floor applies to the returned pair on gate and `rankForSpawn` (R14.6-7) | extend gate spec |
| `effortCheck` | SCH:209-215; AG:617-642 | `effortCheckOf` | move | trace `effortCheck`; brief `effort-not-sent` / `effort-below-policy` warnings | extend gate spec: `not-in-native-list` → `effort-not-sent` |
| `provenance` | SCH:216; AG:737 | `chosenEntry` | move | trace `provenance`; `lane-default` also as `lane-default-model` warning | extend gate spec |
| `score` (raw cell score) | SCH:217; AG:738; `LR/ranking/score.ts:314` | `selected.score` | move (semantics fixed) | trace `score` = candidate `total`; raw cell as a named part (R15.1) | extend score spec: `score === total`; raw cell part present |
| `source` | SCH:218; `LR/pipeline/phase-resolve.ts:37-125` | `resolution.source` | keep | card `source` (and `report.routingSource`, R11.1) | extend gate spec |
| `taskKind` | SCH:219; AG:740 | `plan.taskKind` | keep | `do.args.taskKind` (lanes) and `report.taskKind` | extend gate spec; `OutcomeReportArgsSchema.safeParse` of `report` + after-run fields (R11.3) |
| `confidence` (model self-report) | SCH:220; `confidence.ts:137-147` | `rosterEntryConfidence` | move | trace per-row `confidence`; brief `confidence` is data-derived (R4) | new spec: band ignores model confidence (R4.3) |
| `fallbackCause` | SCH:221; `phase-resolve.ts:58-125` | `resolution.cause` | move | trace `fallbackCause`; brief warnings `question-cap`, `model-proposal-rejected` | extend gate spec |
| `modelProposal{option,confidence}` | SCH:69-75,222; `LR/pipeline/answer-validation.ts:56-62` | validation proposal | move (decoded added) | trace `modelProposal{option,value,confidence}`; brief `model-proposal-rejected` warning carries decoded value | extend gate spec (R18.1) |
| `reason` (prose) | SCH:223; `compile-reasons.ts:607-645`; AG:352-359,750-756 | `compileChosenReason` | move | trace `reason`; brief `why` (≤160 chars) | new spec: `why` names runner-up, margin, factor, n (R3) |
| `candidates[]` trace | SCH:124-141; AG:396-490 | `buildCandidateTrace` | move | trace `candidates[]` | extend `MCP/route-tool-handlers.compaction.spec.ts` |
| `candidates[].candidate/displayName/total/disposition/rule/cause` | SCH:125-131 | `buildCandidateTrace` | move | trace | compaction spec |
| `candidates[].parts` (prior/learned/preference/limit/exploration/priorSource/sampleCount/override/evidence/explore) | SCH:109-122 | `score()` / `scoreChoice()` | move (semantics fixed) | trace; `sampleCount` also as brief `confidence.n` | extend score spec: parts sum to total for lanes and subagents; `priorSource:'local'` (R15) |
| `candidates[].limitEvidence` | SCH:88-104,132; AG:382-394 | `laneMetaOf` | move | trace; summarized in brief `lanes[].limit/window` | new spec: ledger limit equals chosen candidate's limitEvidence state |
| `candidates[].modelListStatus` | SCH:86,133; AG:387-392 | `laneMetaOf` | move | trace; `model-list-timeout` brief warning | extend gate spec |
| `candidates[].preferenceSource/overriddenPreferenceSources` | SCH:134-135; AG:419-432 | `buildCandidateTrace` | move | trace; decisive factor `preference` in `why` | extend gate spec |
| Runner-up / ordered alternatives | `plan.rankedByTotal` AG:401,496-497 (not emitted as a list) | ranking | keep (new exposure) | brief `fallbacks[]` (≤2, typed triggers) | new spec: ≥1 fallback whenever ≥2 eligible (R5.1) |
| `explanation` | `compile-reasons.ts:573-585`; AG:695-720 | `compileChosenExplanation` | move | trace `explanation`; brief `why` | compaction spec |
| `traceOmitted` | `MCP/route-tool-handlers.ts:116-121,184` | compaction | move | trace | compaction spec |

## Gate-0.1 — unavailable row

| Capability | Where today (file:line) | Backing producer | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| `status:'unavailable'`, `executor:'unavailable'` | SCH:236-237 | `unavailableEntry` AG:566-615 | keep | card `status:'unavailable'`, `do:null` | brief-assembly spec |
| `exclusionReason` | SCH:238-243; AG:592 | constraint | keep | card `exclusion.reason` | extend gate spec |
| `excludedBy[]` | SCH:244; AG:593 | constraint | move | trace `excludedBy`; counts per rule in brief `why` (R3.3) | extend gate spec |
| `pinRule` | SCH:245; AG:594 | constraint | move | trace `pinRule`; named in `why` | extend gate spec |
| `needsDisclosedFallback` | SCH:246; AG:595 | constraint | keep | card `exclusion.needsDisclosedFallback` | extend gate spec |
| `source` (`pin`/`ranking`) | SCH:247; AG:597 | constraint | keep | card `source` | extend gate spec |
| Null `model/provenance/score/confidence/fallbackCause` | SCH:248-254; AG:598-604 | schema-mandated | move | trace only | schema spec: trace unavailable row still validates |
| `tier/effort` on unavailable rows | SCH:250-251; AG:599-600 | policy | move | trace | schema spec |
| `reason/explanation/candidates` | SCH:255-256; AG:605-613 | as chosen | move | trace; brief `why` | extend gate spec |

## Gate-0.1 — invariants and behaviours

| Capability | Where today (file:line) | Backing producer | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| Pin/source invariant (`source:'pin'` iff `pin-unavailable`, pin rule named) | SCH:259-277 | `superRefine` | keep | brief schema refinement + trace | schema spec |
| Reviewer-family disclosure invariant | SCH:278-285 | `superRefine` | keep | brief + trace; plus `independence-weakened` warning (R7.6) | schema spec |
| Reviewer-family exclusion | `LR/ranking/hard-constraints.ts:126-135`; `LR/pipeline/phase-plan.ts:524-537,635` | `forbiddenReviewerFamilies` | keep (scoped to `reviews`, R7) | selection; brief `reviews` block | new hard-constraints spec: code-review `reviews:[implement,tests]` forbids exactly those families |
| Budget compaction ladder (shortlist → round-robin drop → 96-char explanations → drop traces → legacy roster) | `MCP/route-tool-handlers.ts:137-213` | compaction | keep (trace mode only) | trace; brief fields never compacted (R1.4); `traceOmitted` set when trace fields are cut; existing over-budget error when still over (R1.2, R1.4) | extend compaction spec: no brief field removed at any rung; `traceOmitted` present after a cut |
| Over-budget tool error | `MCP/route-tool-handlers.ts:243-249` | handler | keep | both modes; brief must fit at 100 phases (R1.6) | new spec: 100-phase brief fits budget |
| Deadline-checked compaction falling back to legacy | `MCP/route-tool-handlers.ts:142,158-163` | handler | keep | trace mode | compaction spec |
| Self-validation before return | `LR/route-decide.service.ts:442-445,649-676` | service | keep | both modes validate against their schema | gate spec |
| Route records / spawn facts | `LR/route/route-record.registry.ts:53-103`; `MCP/spawn-route-resolver.ts:254-296` | registry | keep (unchanged, D6) | unchanged | extend `route-decide.rank-for-spawn.spec.ts` |
| Host gate reminder | `libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts:21-43` | `formatGateReminder` | keep (unchanged) | unchanged | extend `LR/route-decide.reminder-roster.spec.ts` |
| Decision-summary log | `LR/reasons/decision-summary.ts:14-62` | logger | keep (unchanged) | unchanged | existing decision-summary spec stays green |
| Outcome facts from route (`routedModel`, `decisionModel`, `proposalConfidence`) | `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:103-115` | route facts | keep (unchanged) | unchanged | existing outcome spec stays green |
| Decision-model identity | `decisionModelIdOf` `LR/route-decide.service.ts:934-938` (stored, not emitted) | service | keep (new exposure) | brief `decidedBy.decisionModel` | brief-assembly spec |
| Phases asked vs capped | `LR/route-decide.service.ts:805-839` (cause only) | refine pass | keep (new exposure) | brief `decidedBy.asked/notAsked` | new spec: stakes ordering (R13.2) |
| Seed-catalog diagnostics | `LR/matrix/seed-catalog-match.ts:41-60`; `LR/pipeline/gather.ts:277,646-667` | `diagnoseCatalog` | keep | brief `seed-unmatched`/`seed-stale` warnings; trace `reasons[]` | extend gate spec |

## Pre-flight

| Capability | Where today (file:line) | Backing producer | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| `taskType.value` / `depth.value` | SCH:325-326; `preflight-answer.ts:147,175-184` | `labeledValue` | keep | unchanged | extend `LR/route-decide.preflight.spec.ts` |
| `*.source` (`model`/`skill-table`) | SCH:302; `preflight-answer.ts:148` | `preflightAnswer` | keep | unchanged | preflight spec |
| `*.confidence` | `preflight-answer.ts:154-157` | `preflightAnswer` | keep | unchanged | preflight spec |
| `*.fallbackCause` | `preflight-answer.ts:134-149` | `preflightAnswer` | keep | unchanged + reason naming the cause and threshold (R18.2) | preflight spec: null value → decoded proposal + threshold reason |
| `*.modelProposal.option` (opaque `o3`) | SCH:69-75; `preflight-answer.ts:150-153`; `model-refine.ts:319-333` | answer validation | keep + decoded `value` added | `modelProposal{option,value,confidence}` | preflight spec: `o3` for depth decodes to `Minimal` |
| `overallConfidence` | SCH:327; `route-decide.service.ts:429-438` | service | keep | unchanged | preflight spec |
| `reasons[]` incl. `'reused host pre-flight result'` | SCH:328; `compile-reasons.ts:688-707`; `route-decide.service.ts:220` | `compilePreflightReasons` | keep | unchanged | preflight spec |
| `usage` (zeroed on reuse) | SCH:329; `route-decide.service.ts:221-226` | `usageOf` | keep (R19.1a: `requests: 0`, no `usage-unreported` on reuse) | unchanged | preflight spec: reused result carries no `usage-unreported` |
| Host reminder labels | `routing-reminder.format.ts:68-98` | `reminderLabels` | keep (unchanged) | unchanged | reminder spec |
| Persisted proposal labels | `lane-outcome.schema.ts:115-116`; `host-routing.coordinator.ts:780-781` | coordinator | keep (interpretable, R18.3) | unchanged storage; label vs value distinguishable | outcome schema spec |

## Proposed Removals

None. Every capability of today's gate-0.1 and pre-flight results stays in the brief or moves to
`detail:'trace'`. Two semantic changes are not removals but should be noted for the user: trace
`score` will equal `total` (the raw cell score moves to a named part, and model/effort/parts/total all
describe the returned pair, R15), and `usage.outputTokens`
reports `null` instead of a provider-reported `0` for a non-empty answer.
