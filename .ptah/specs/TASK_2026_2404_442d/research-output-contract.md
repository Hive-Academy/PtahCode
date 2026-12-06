# Research — `ptah_route_decide` output contract: what is returned and who consumes it

Task: TASK_2026_2404_442d. Date: 2026-12-05. Scope: `stage:'gate-0.1'` and `stage:'pre-flight'` results of `ptah_route_decide`, their producers, consumers, size, gaps and contract constraints. All claims cite file:line. Lane note: no `ptah_*` tools were listed in this lane's tool set, so native Read/Grep/Glob were used throughout.

**Consumer classes** (columns in the tables): **A** = agent-facing text (the calling LLM reads the JSON / skill instructs it), **S** = spawn path (`ptah_agent_spawn` / `resolveSpawnRoute` / route records), **U** = UI, **O** = outcome/learning store (lane-outcomes SQLite, matrix evidence). **Host** = backend non-UI consumers (reminders, logs, audit), listed in the consumers column.

**UI headline:** no UI consumer of the route result exists. Grep over `libs/frontend` and `apps/ptah-extension-webview` for `roster|routeDecide|route_decide|overallConfidence|decidingFactor|limitEvidence|spawnRouting|routeFacts|RoutingBypass` finds only the unrelated session-agent tray roster (`libs/frontend/chat/src/lib/services/session-agents/session-agent-roster.service.ts`) and the decision-model provider settings row (`libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.ts:374-388`, which renders decision-model *provider* status, not route results). The U column is `—` for every field.

## 1. Gate-0.1 result — field inventory

Schema: `GateResultSchema` (libs/backend/lane-routing/src/lib/contracts/route-decide-result.schema.ts:333-349), `ChosenEntrySchema` (:201-226), `UnavailableEntrySchema` (:233-286), `CandidateTraceSchema` (:124-136). Serialization: `JSON.stringify` in `handleRouteToolCall` (libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tool-handlers.ts:242) after budget compaction (:137-213).

### 1a. Top level

| Field | Type | Producer | Consumers | A/S/U/O | Verdict |
|---|---|---|---|---|---|
| `stage` | `'gate-0.1'` | schema :335 | discriminant for every parser; compaction branch route-tool-handlers.ts:143 | ✓/✓/—/— | essential |
| `routeId` | string ≤64, optional | `randomUUID` route-decide.service.ts:528; attached assemble-gate.ts:171 | agent passes `{routeId, phaseId}` to spawn (route-tools.ts:126-127; tool-description.builder.ts:921-938); `resolveSpawnRoute` lookup spawn-route-resolver.ts:254-260; route-record key route-record.registry.ts:99; host reminder routing-reminder.format.ts:22, host-routing.coordinator.ts:330 | ✓/✓/—/— | essential — the only handle to stored spawn facts |
| `roster[]` | Chosen\|Unavailable per phase | `assembleGateResult` assemble-gate.ts:85-173 | see 1b/1c | ✓/✓/—/✓ | essential |
| `overallSource` | `model\|ranking\|mixed` | `overallSourceOf` assemble-gate.ts:758-771 | agent display lane-assignment.md:37; log meta decision-summary.ts:49 | ✓/—/—/— | useful |
| `overallConfidence` | 0-1 \| null | `overallRosterConfidence` assemble-gate.ts:167 → reasons/confidence.ts:120-134 | agent records it orchestration/SKILL.md:43, lane-assignment.md:37; log decision-summary.ts:25 | ✓/—/—/— | useful |
| `excluded[]` | `{phaseId, candidate, rule, capability?, cause?}[]` | `pushExcluded` assemble-gate.ts:267-290 | agent told to consume it agent-lanes/SKILL.md:64; feeds top-level `reasons` compile-reasons.ts:754-760; log count only decision-summary.ts:51 | ✓/—/—/— | **misleading** — duplicates `candidates[]` + `reasons[]`; a chosen candidate can also appear here (observed: context.md finding 6) |
| `reasons[]` | string[] | `compileGateReasons` compile-reasons.ts:719-782; assembled assemble-gate.ts:148-155,169 | agent records orchestration/SKILL.md:43, lane-assignment.md:37-38 | ✓/—/—/— | useful, but restates `excluded[]` as prose (duplication §3) |
| `usage` | `{requests, inputTokens, outputTokens, costUsd}` | `usageOf` preflight-answer.ts:111-118 | agent records orchestration/SKILL.md:44; log decision-summary.ts:14-28 | ✓/—/—/— | debug-only; `costUsd` is always null (preflight-answer.ts:116); `outputTokens` observed 0 (context.md finding 8) |

### 1b. Chosen roster entry (`status:'chosen'`)

| Field | Type | Producer | Consumers | A/S/U/O | Verdict |
|---|---|---|---|---|---|
| `phaseId` | string | echo of args.phases[].id | agent route key; route-record key route-record.registry.ts:91; spawn validation spawn-route-resolver.ts:258; reminder routing-reminder.format.ts:35 | ✓/✓/—/— | essential |
| `status` | `'chosen'` | assemble-gate.ts:731 | discriminator everywhere; route-record skips non-chosen route-record.registry.ts:69 | ✓/✓/—/✓ | essential |
| `executor.kind/id/cli/ptahCliId/role/phaseKind` | object | `executorOf` assemble-gate.ts:237-261 | agent picks executor lane-assignment.md:34-36; spawn selector rebuild route-record.registry.ts:33-46; non-lane refusal spawn-route-resolver.ts:264-278; reminder label routing-reminder.format.ts:27-33 | ✓/✓/—/— | essential |
| `executor.family` | string | assemble-gate.ts:239,245,254 | none on the output (internal reviewer-family logic uses `KnownPhaseExecutor.family`, route-decide.service.ts:594-608) | —/—/—/— | unused in output |
| `model` | string | assemble-gate.ts:733 (`selected.model`) | agent spawn `model` arg lane-assignment.md:62-65, agent-lanes/SKILL.md:76-79; route facts route-record.registry.ts:76 → outcome `routedModel` lane-completion-outcome.ts:103 | ✓/✓/—/✓ | essential |
| `tier` | `haiku\|sonnet\|opus` | policy tier or pinned subagent tier assemble-gate.ts:681-684 | agent: `modelTier` for ptah-cli/claude, `model` alias for subagents lane-assignment.md:57-58,66, agent-lanes/SKILL.md:45,80 | ✓/✓/—/— | essential for subagent/claude/ptah-cli rows; noise for other system CLI rows (skill says ignore it there) |
| `effort` | `low…max` | `selected.effort ?? plan.policy.effort` assemble-gate.ts:132 | agent spawn `effort` lane-assignment.md:67, agent-lanes/SKILL.md:55,81; route facts route-record.registry.ts:77 | ✓/✓/—/— | essential |
| `effortCheck` | object, optional | `effortCheckOf` assemble-gate.ts:617-642 | reason clause when `not-in-native-list` compile-reasons.ts:639-643; raw JSON to agent | ✓/—/—/— | useful; the "spawn sends no effort" consequence exists only as prose |
| `provenance` | `reported\|fallback\|configured\|tier\|lane-default` | assemble-gate.ts:737 | none found (skills never read it) | —/—/—/— | debug-only |
| `score` | int 0-100 | assemble-gate.ts:738 (`selected.score`) | none found; skills read `total` from explanation/candidates | ✓/—/—/— | **misleading** — legacy score ≠ additive `total` (phase-plan.ts:396-398; context.md finding 5) |
| `source` | `model\|ranking\|pin` | `resolution.source` phase-resolve.ts:37-125 | agent spawn `routingSource` agent-lanes/SKILL.md:50; outcome report `routingSource` orchestration/SKILL.md:191; spawn args spawn-route-resolver.ts:160; route facts route-record.registry.ts:79 → outcome row → routed-run evidence choice-evidence.ts:268-269; `overallSourceOf` assemble-gate.ts:758-771 | ✓/✓/—/✓ | essential |
| `taskKind` | `plan\|implement\|review\|research\|tests\|docs` | `plan.taskKind` assemble-gate.ts:740 | agent spawn `taskKind` agent-lanes/SKILL.md:49; outcome report `taskKind` orchestration/SKILL.md:190-191; rotation key route-decide.service.ts:499; outcome row lane-completion-outcome.ts:115 → matrix keys choice-evidence.ts:164-170 | ✓/✓/—/✓ | essential — drives learning; mislabels pollute it (context.md finding 7) |
| `confidence` | 0-1 \| null | `rosterEntryConfidence` assemble-gate.ts:676-680 → confidence.ts:137-147 | agent display `—` for null lane-assignment.md:36-37; log decision-summary.ts:59 | ✓/—/—/— | useful |
| `fallbackCause` | enum \| null | `resolution.cause` phase-resolve.ts:58-125 | agent: "why ranking, not the model, decided" agent-lanes/SKILL.md:64-66; log decision-summary.ts:60; deadline cost text appended route-decide.service.ts:649-655 | ✓/—/—/— | useful |
| `modelProposal` | `{option, confidence}` \| null | `validation.proposal` answer-validation.ts:56-62 via phase-resolve.ts:89-93, assemble-gate.ts:743 | route record: gates `decisionModel` and sets `proposalConfidence` route-record.registry.ts:80-81 → outcome row lane-completion-outcome.ts:107,112 → decision-model evidence choice-evidence.ts:210-220; agent records it lane-assignment.md:38-39 | ✓/✓/—/✓ | useful internally; **opaque** — `option` is a label like `"o2"` (§2 note) |
| `reason` | string | `compileChosenReason` compile-reasons.ts:607-645 + `withPolicyReason` assemble-gate.ts:352-359 + `withOnlyEligible` :750-756 | agent display + decisions.md lane-assignment.md:36,38, agent-lanes/SKILL.md:67; deadline/unavailable suffixes route-decide.service.ts:649-673 | ✓/—/—/— | essential for agent trust; ~40% of legacy row bytes (§3) |
| `candidates[]` | CandidateTrace[] | `buildCandidateTrace` assemble-gate.ts:396-490 | agent agent-lanes/SKILL.md:62-64, lane-assignment.md:46-48; budget compaction keeps chosen + best alternative by `total` route-tool-handlers.ts:100-122 | ✓/—/—/— | useful; first thing compaction cuts |
| `candidates[].candidate` | string id | assemble-gate.ts:423,443,460,480 | agent; compaction key route-tool-handlers.ts:105-114 | ✓/—/—/— | essential within trace |
| `candidates[].displayName` | string | `candidateDisplayName` assemble-gate.ts:424 etc. | agent readability; explanation text | ✓/—/—/— | debug-only for machines |
| `candidates[].total` | number \| null | `effectiveTotal` assemble-gate.ts:425,461,476 | agent comparison; compaction picks alternative route-tool-handlers.ts:108-111 | ✓/—/—/— | useful |
| `candidates[].parts` | ScoreParts | assemble-gate.ts:426,462,483 | agent (same content as explanation's `formatScoreParts` compile-reasons.ts:394-410) | ✓/—/—/— | debug-only as JSON; prose version suffices |
| `candidates[].disposition/rule/cause` | enums | assemble-gate.ts:427,446-447,464-466 | agent agent-lanes/SKILL.md:63-64 | ✓/—/—/— | useful; duplicates `excluded[]` |
| `candidates[].limitEvidence` | object | `laneMetaOf` assemble-gate.ts:382-394 | explanation age clause only for the chosen row compile-reasons.ts:561-571; raw JSON otherwise unread | ✓/—/—/— | debug-only; bulky (~160-230 B/lane) |
| `candidates[].modelListStatus` | enum | assemble-gate.ts:387-392 | none (chosen-row detail prose uses it assemble-gate.ts:725-727) | —/—/—/— | debug-only |
| `candidates[].preferenceSource/overriddenPreferenceSources` | enums | assemble-gate.ts:419-432 | agent; explanation preference clause compile-reasons.ts:494-542 | ✓/—/—/— | useful |
| `explanation` | string | `compileChosenExplanation` compile-reasons.ts:573-585 via assemble-gate.ts:695-720 | agent agent-lanes/SKILL.md:62,67, lane-assignment.md:45-46; shortened to 96 chars then dropped under budget route-tool-handlers.ts:124-130,197-207 | ✓/—/—/— | useful — the one-sentence brief; explicitly sacrificed first |
| `traceOmitted` | int | compaction only route-tool-handlers.ts:116-121,184 | agent (knows trace was cut) | ✓/—/—/— | debug-only |

### 1c. Unavailable roster entry (`status:'unavailable'`)

| Field | Type | Producer | Consumers | A/S/U/O | Verdict |
|---|---|---|---|---|---|
| `exclusionReason` | enum | constraint assemble-gate.ts:592 | agent disclosed fallback lane-assignment.md:35-36; explanation compile-reasons.ts:604 | ✓/—/—/— | essential |
| `excludedBy[]` | `{candidate, rule, capability?}[]` | assemble-gate.ts:593 | agent; merged into top-level reasons compile-reasons.ts:737-745 | ✓/—/—/— | useful; 4th copy of exclusion facts (§3) |
| `pinRule` | enum \| null | assemble-gate.ts:594 | agent (which rule the pin broke); reason compile-reasons.ts:592-594 | ✓/—/—/— | useful |
| `needsDisclosedFallback` | boolean | assemble-gate.ts:595 | agent fallback protocol agent-lanes/SKILL.md §6 | ✓/—/—/— | essential for review phases |
| `source` | `pin\|ranking` | assemble-gate.ts:597 | schema invariant with `pin-unavailable` route-decide-result.schema.ts:259-268 | ✓/—/—/— | useful |
| `model/provenance/score/confidence/fallbackCause` | all null | assemble-gate.ts:598-604 | none — schema-mandated nulls :248-254 | —/—/—/— | unused (dead bytes by design) |
| `tier/effort` | policy values | assemble-gate.ts:599-600 | none found for unavailable rows | —/—/—/— | debug-only |
| `reason/explanation/candidates` | as chosen | assemble-gate.ts:605-613 | as chosen; orchestrator-phase text :605-606 | ✓/—/—/— | useful |

## 2. Pre-flight result — field inventory

Schema: `PreflightResultSchema` route-decide-result.schema.ts:322-331. Producer: `decidePreflight` route-decide.service.ts:402-448, answers `preflightAnswer` preflight-answer.ts:120-173.

| Field | Type | Producer | Consumers | A/S/U/O | Verdict |
|---|---|---|---|---|---|
| `taskType.value` / `depth.value` | enum \| null | `labeledValue` preflight-answer.ts:147,175-184 | agent classification orchestration/SKILL.md:40-41; host reminder labels reminderLabels routing-reminder.format.ts:68-72 → formatRoutingReminder :79-98; coordinator calibration host-routing.coordinator.ts:778-779; reuse cache route-decide.service.ts:213-240 | ✓/—/—/✓ | essential |
| `taskType.source` / `depth.source` | `model\|skill-table` | preflight-answer.ts:148 | agent (null value → skill tables) orchestration/SKILL.md:41; reminder `(model, 0.87)` text routing-reminder.format.ts:74-77 | ✓/—/—/— | essential |
| `taskType.confidence` / `depth.confidence` | 0-1 \| null | preflight-answer.ts:154-157 | reminder text routing-reminder.format.ts:75; `overallConfidence` route-decide.service.ts:429-438 | ✓/—/—/— | useful |
| `taskType.fallbackCause` / `depth.fallbackCause` | enum \| null | preflight-answer.ts:134-149 | agent records orchestration/SKILL.md:42-43 | ✓/—/—/— | useful |
| `taskType.modelProposal` / `depth.modelProposal` | `{option, confidence}` \| null | preflight-answer.ts:150-153 (only on `low-confidence`, answer-validation.ts:56-62) | coordinator → route calibration `proposalTaskType/proposalDepth` host-routing.coordinator.ts:780-781 and route-decide.service.ts:370-372,490-491 → outcome row lane-completion-outcome.ts:110-111 → sqlite columns lane-outcome.schema.ts:115-116; log decision-summary.ts:36-41 | ✓/—/—/✓ | **misleading as emitted**: `option` is an opaque criteria label (`"o3"`) |
| `overallConfidence` | 0-1 \| null | `overallConfidence` route-decide.service.ts:429-438 → confidence.ts:97-117 | agent records orchestration/SKILL.md:43; log decision-summary.ts:25 | ✓/—/—/— | useful |
| `reasons[]` | string[] | `compilePreflightReasons` compile-reasons.ts:688-707; reuse appends `'reused host pre-flight result'` route-decide.service.ts:220 | agent records orchestration/SKILL.md:43-44 | ✓/—/—/— | useful |
| `usage` | as gate | `usageOf` preflight-answer.ts:111-118; zeroed on reuse route-decide.service.ts:221-226 | agent + log | ✓/—/—/— | debug-only |

**What `"o3"` maps to:** options are positional criteria keys. `criterionLabels` builds `{o1: values[0], o2: values[1], …}` (model-refine.ts:327-333); `optionIndex` reverses `oN → index N-1` (model-refine.ts:319-325); `labeledValue` maps the index into `TASK_TYPES` or `DEPTHS` (preflight-answer.ts:175-184; value lists at route-decide-args.schema.ts:7 and shared TASK_TYPES). So for `taskType`, `o3` = `TASK_TYPES[2]`; for `depth`, `o3` = `'Minimal'` (DEPTHS order Full/Partial/Minimal). The mapping is never emitted: the agent (and the outcome store, which persists the raw label) cannot decode `o3` without reading model-refine.ts. Gate chosen rows have the same opacity (`modelProposal.option` is the offered lane-option label, answer-validation.ts:61).

## 3. Size analysis — 9-phase route, 12 candidates/phase

Budget: 64,000 chars / 25,600 tokens (`ROUTE_DECIDE_RESULT_BUDGET` tool-result-budget.ts:99-102), checked char-first then piecewise tokens (route-tool-handlers.ts:93-96). Measured anchors: a 100-phase legacy result with 250-char reasons = 57,775 chars (~578 chars/phase) (route-tool-handlers.spec.ts:315-318,254-262); score/id-dense JSON runs ~2.4 chars/token, so 58,775 chars ≈ 24,655 tokens (tool-result-budget.ts:93-97).

Per-phase byte estimate (full, uncompacted):

| Section | Bytes/phase (est.) | Basis |
|---|---|---|
| Chosen row fixed fields (phaseId…modelProposal) | ~340 | fixture row shape route-tool-handlers.spec.ts:267-287 |
| `reason` (11 clauses + policy suffix) | 300-500 | clause list compile-reasons.ts:620-644; suffix assemble-gate.ts:352-359 |
| `explanation` | 400-650 | two `formatScoreParts` + 5 clauses compile-reasons.ts:573-585 |
| `candidates[]` ×12 (5 lanes + 7 subagents) | ~4,700 | lane entry ≈ 450-550 (base ~110 + parts ~160 + limitEvidence ~200 + status ~25); subagent ≈ 300 (buildCandidateTrace assemble-gate.ts:415-487) |
| **Per phase total** | **~5,700-6,200** | |
| **9 phases** | **~52-56 KB** | + top-level `excluded[]`/`reasons[]` lines (60-90 B per excluded pair, up to 108 pairs worst case ≈ +7-10 KB) |

So a full 9×12 result lands at ~55-65 KB — at or over the 64,000-char ceiling, matching the ~40 KB observed for a smaller real route (context.md finding 9). Compaction then degrades it in order: shortlist to chosen + best alternative per row (route-tool-handlers.ts:160-164) → round-robin drop trace entries (:166-194) → shorten explanations to 96 chars (:196-203) → drop traces+explanations (:205-209) → legacy roster with no trace/explanation (:147-149,211-212). Post-shortlist size ≈ 9 × (340+450+1,000+500) ≈ 20 KB.

**Duplication (same fact, multiple copies):**
1. One exclusion fact appears up to 4×: `excluded[]` (assemble-gate.ts:275-289), top-level `reasons[]` line (compile-reasons.ts:669-686,754-760), `candidates[].disposition:'excluded'+rule` (assemble-gate.ts:437-469), and for unavailable rows again in `excludedBy` (route-decide-result.schema.ts:244) + explanation text (compile-reasons.ts:598-602).
2. The chosen candidate's numbers appear 4×: `score` (legacy int), `candidates[0].total+parts`, `explanation` (parts prose), `reason` (score clause). `score` and `total` can legitimately differ (phase-plan.ts:396-398) — two "the score" fields that disagree (context.md finding 5).
3. Limit state appears 3×: `reason` clause, `explanation` limit clause, `candidates[].limitEvidence` JSON.
4. Policy tier/effort appears 3×: top-level fields, `reason` policy suffix, `explanation` policy clause.
5. Preference diagnostics appear 2-3×: `explanation` preference clause, `candidates[].preferenceSource/overriddenPreferenceSources`, chosen `reason` preference clause (compile-reasons.ts:630).

## 4. Gaps — what an agent needs but cannot get from the result

| # | Missing | Evidence it exists internally, just not emitted |
|---|---|---|
| G1 | **Ordered per-phase fallbacks.** After compaction only chosen + one alternative survive (route-tool-handlers.ts:100-122); the agent gets no structured ranked list to try when the chosen lane fails at spawn. | Full ordered ranking exists: `plan.rankedByTotal` (assemble-gate.ts:401,496-497); spawn-side alternative computed at route-decide.service.ts:385-394 and returned on the *spawn* result (`SpawnRoutingSummary.alternative`, agent-process.types.ts:530-535,547-550) — never on the gate result. |
| G2 | **Route expiry/TTL.** Spawn fails with "Unknown or expired route" (spawn-route-resolver.ts:258-260) but the gate result says nothing about lifetime; records are in-memory, per-process, evicted past 200 routes (route-record.registry.ts:100-103; ROUTE_RECORD_CAP routing-constants.ts:183) and dropped on session cleanup (host-routing.coordinator.ts:796-797). | The cap and clear paths exist; the registry has no clock, so no `expiresAt` can be emitted today (route-record.registry.ts:48-137). |
| G3 | **Route-level lane load.** Nothing says "codex already holds 3 phases of this route" or "4 codex lanes run machine-wide" (context.md findings 4, and spawn observation). | Per-phase `limitEvidence` is gathered (assemble-gate.ts:382-394); the roster itself is the only cross-phase view; no aggregate is computed anywhere in assemble-gate.ts. |
| G4 | **Which phase a review covers.** Input `phases[].reviews` (route-decide-args.schema.ts:27) is not echoed; the reviewer-family starvation it causes is invisible (context.md finding 1). | `earlierAuthors` per review phase is computed (route-decide.service.ts:594-608) and stored in route records (route-record.registry.ts:83-90) — not emitted. |
| G5 | **Exact spawn arguments.** The agent must hand-assemble `cli/ptahCliId/model/modelTier/effort/taskKind/routingSource` from prose rules (lane-assignment.md:55-69, agent-lanes/SKILL.md:44-83). | Every ingredient is on the chosen row + `executor`; `rankForSpawn` already emits a spawn-ready `{executor:{cli,ptahCliId}, facts}` projection (route-decide.service.ts:357,375-399) — the gate JSON has no equivalent. |
| G6 | **Structured warnings.** Degradations are prose inside `reasons[]` ('models unknown for X', `MISSING_INPUT_REASON` compile-reasons.ts:84-92) or per-candidate `modelListStatus`; no `warnings[]` channel. | `gathered.missing` and per-lane statuses exist (assemble-gate.ts:148-155, 387-392). |
| G7 | **Machine-readable effort consequence.** "spawn sends no effort at this step" only appears inside `reason` text (compile-reasons.ts:639-643). | `effortCheck.expected`/`inList` are structured on the row (assemble-gate.ts:617-642) — a consumer must know to read them. |
| G8 | **Decision-model identity.** Which model made/refined the decision is not in the result; only `usage.requests` hints a call happened. | `decisionModelIdOf` (route-decide.service.ts:934-938) is stored in route records (route-record.registry.ts:66,80) and flows to outcomes (lane-completion-outcome.ts:107). |
| G9 | **Spawn acknowledgement symmetry.** The gate returns `routeId` but the spawn response's agentId had to be discovered via `ptah_agent_status` (context.md live observation); the routing summary on the spawn result (protocol-dispatcher.ts:1543,1565) is a separate contract. | `SpawnAgentResult.routing` exists (agent-process.types.ts:684-686) — out of scope for the gate JSON but part of the same brief. |

## 5. Contract constraints

- **Size ceiling.** 64,000 chars / 25,600 tokens; a result that cannot fit even as a legacy roster is a tool error (route-tool-handlers.ts:243-249). Token count is `countTokensPiecewise`, not chars/4 (route-tool-handlers.ts:19,95; budget rationale tool-result-budget.ts:93-97). Any field added to the roster is multiplied by phase count and competes with `candidates[]`/`explanation` under the compaction ladder (route-tool-handlers.ts:137-213); the ladder and its legacy fallback are documented to agents (route-tools.ts:128-129; lane-assignment.md:49-53; agent-lanes/SKILL.md:68-72).
- **Schema validation.** Zod `.strict()` on every object (route-decide-result.schema.ts throughout); the service validates its own output before returning (route-decide.service.ts:442-445, 649-676). Strict objects cut both ways: removing a field breaks consumers, **adding** a field breaks any consumer parsing with an older schema copy (e.g. compaction specs parse with `GateResultSchema`, route-tool-handlers.compaction.spec.ts:145). Cross-field invariants (pin/source, reviewer-family disclosure) are enforced by `superRefine` (route-decide-result.schema.ts:259-286) — emitters cannot degrade gracefully past them.
- **Input contract.** The MCP input schema is a flattened projection of the zod union; zod stays the enforcement point (route-tools.ts:43-91). `phases` max 100, `pins` max 100, `prefer` max 32 (route-decide-args.schema.ts:75-94) — 100 phases × ~578 B legacy ≈ 58 KB means the legacy form alone nearly exhausts the budget at the schema maximum.
- **Backward-compat consumers that break if fields are removed/renamed:**
  - Agent skills: roster `status/executor/model/tier/effort/reason/source/confidence/fallbackCause/modelProposal/taskKind/explanation/candidates`, top-level `excluded/overallSource/overallConfidence/reasons/usage/routeId` (orchestration/SKILL.md:37-44,173-177,185-196; lane-assignment.md:28-69; agent-lanes/SKILL.md:49-83). These are prompt-level contracts — the "consumer" is instruction text, so a field removal silently degrades agent behavior rather than erroring.
  - Spawn path: `routeId/phaseId` → route-record lookup (spawn-route-resolver.ts:254-260); record fields `status/phaseId/executor/model/effort/source/modelProposal` (route-record.registry.ts:53-91); `SpawnRoutingSummary` on the spawn result (agent-process.types.ts:547-550; protocol-dispatcher.ts:1543).
  - Host reminder: `formatGateReminder` needs `routeId` + roster `phaseId/executor` (routing-reminder.format.ts:21-43; host-routing.coordinator.ts:325-330); `reminderLabels` needs preflight `taskType/depth.value/source/confidence` (routing-reminder.format.ts:68-72).
  - Outcome/learning: `taskKind`, `source`, `model`, `effort`, `modelProposal.confidence` → route facts → outcome row → matrix evidence (route-record.registry.ts:71-82; lane-completion-outcome.ts:103-113; choice-evidence.ts:210-220,268-269). Opaque `proposalTaskType/Depth` labels are persisted (lane-outcome.schema.ts:115-116) — renaming the label scheme breaks that history's interpretability.
  - Logs/audit: `decision-summary` reads nearly every top-level field (decision-summary.ts:14-62); bypass audit consumes `resolveSpawnRoute`'s audit, not the gate JSON (spawn-bypass-audit.ts:77-117).
- **Deadlines shape the payload.** Gate 8 s / pre-flight 4 s with a 250 ms return reserve (routing-constants.ts:46-49); compaction itself is deadline-checked and falls back to legacy when expired (route-tool-handlers.ts:142,158-163). Model questions are capped at 2/request (routing-constants.ts:52,139; route-decide.service.ts:805-811) — the cause of the question-cap finding (context.md finding 2).

## Summary verdicts

- **Essential (keep, agent acts on them):** `routeId`, `roster[].status/phaseId/executor(kind,id,cli,ptahCliId,role)/model/effort/source/taskKind`, unavailable `exclusionReason/needsDisclosedFallback`, preflight `taskType/depth.value+source`, `reason`/`explanation` (the actual brief).
- **Useful (keep, cheap):** `overallSource/overallConfidence`, per-row `confidence/fallbackCause`, `candidates[].total/disposition/rule`, preference diagnostics, `effortCheck`.
- **Debug-only (candidates for demotion behind a verbosity flag):** `provenance`, `candidates[].limitEvidence/modelListStatus/parts`, `displayName`, `traceOmitted`, `usage` (with `costUsd` always null), `executor.family`.
- **Unused:** the six schema-mandated nulls on unavailable rows; `executor.family` on chosen rows.
- **Misleading (fix or annotate):** top-level `excluded[]` (duplicated 3-4×, can list the chosen candidate), `score` vs `candidates[].total` divergence, opaque `modelProposal.option` labels (`o3`) that are persisted but undecodable from the output, `tier` on non-claude system CLI rows.
