# Implementation Plan - TASK_2026_2404_442d (P1: Decision Brief + selection fixes)

Paths: `LR/` = `libs/backend/lane-routing/src/lib/`, `MCP/` =
`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`, `SH/` = `libs/shared/src/lib/`.
All paths are relative to the worktree `C:\projects\PtahCode\.claude-worktrees\routing-decision-brief`.
Line numbers were read at HEAD `61f80b5169` in this worktree.

## Inputs and constraints

- Requirements used: `task-description.md` (R1-R21, schema sketch, worked example, consumer table,
  NFRs), `parity-inventory.md`, `research-data-flow.md` (RDF), `research-output-contract.md` (ROC),
  `review-task-description.md`, `review-response.md`, `review-task-description-r2.md`, `context.md`,
  `decisions.md` (D1-D10; Gate 1 approved, D10).
- Corrections applied: (1) R13.2's example (plan vs code-review competing for one cap) cannot occur:
  non-review and review phases are asked in two separate passes with separate caps
  (`LR/route-decide.service.ts:559-600`, cap per pass at `:809-812`). R13 is applied per pass; the
  acceptance test is restated in "Selection fixes / R13". (2) parity-inventory row "Over-budget tool
  error ... brief must fit at 100 phases" conflicts with R1.6c (100 phases / 64-char ids may return
  the over-budget error); R1.6 (user-approved requirement) wins. (3) RDF cites `scoreModelPool` at
  `pipeline/phase-pool.ts:112-160`, but that file has 79 lines; the function must be located by symbol
  (Assumption A4).
- Design handoff used: none (no UI; ROC headline).
- Missing decision-critical input: the raw JSON of the reviewed 40 KB result is absent; the size
  oracle is therefore the assembler's spec fixture (R1.5), not a captured payload. No other gap.
- Repository rules honoured: `LR` "May import only `@ptah-extension/shared` and
  `@ptah-extension/platform-core`" (`libs/backend/lane-routing/src/index.ts:1-9`); verification per
  root `CLAUDE.md` (scoped `npm run verify`, lanes run focused checks only); Electron first.
- Orchestrator coordination (mid-task): R21 consumes TASK_2026_2405_c2fb's shared limit-evidence
  function (component 8, batch B8, last); off-limit areas listed in the handoff.

## Codebase evidence

Rows below are the load-bearing facts; per-change citations are in the component sections.

| Evidence | Location | Architectural implication |
|---|---|---|
| Gate result is one strict zod object; rows are a `status` union | `LR/contracts/route-decide-result.schema.ts:201-226,233-286,333-349` | Keep it as the in-process decision object ("trace"); add new brief schema beside it |
| Row `confidence` (number), `source`, `reason` exist on today's rows | same file `:218-223` | Brief card fields with the same names collide; trace rows must nest under the card, not merge flat |
| `runGate` returns result, plans, gathered, caller, phaseContexts, routedEfforts | `LR/route-decide.service.ts:508-526,630-639` | Everything the brief needs is already in scope here; add resolutions + pass facts to the return |
| `decide()` returns `gate.result` after `commit` | `LR/route-decide.service.ts:243-245` | The projection to the wire brief happens here; `commit` (route records, rotation) keeps reading `GateResult` |
| `decideHostGate` returns `GateResult` to the host reminder | `LR/route-decide.service.ts:450-465` | Host reminder untouched (R20.3) |
| Route records store `result.roster` + `decisionModelIdOf(caller)` | `LR/route-decide.service.ts:484-494,934-938` | `decidedBy.decisionModel` reuses `decisionModelIdOf`; records unchanged (D6) |
| Review phases are planned in pass 2 with `authorsFor` = verified + `earlierAuthorsOf` | `LR/route-decide.service.ts:580-608` | Coverage (R7) replaces `earlierAuthorsOf` at this seam |
| `earlierAuthorsOf` returns every earlier chosen phase | `LR/pipeline/phase-plan.ts:524-537` | F1 root cause #1 |
| `forbiddenReviewerFamilies` = every known executor family; `reviews` ignored | `LR/ranking/hard-constraints.ts:126-135`, `ConstraintPhase.reviews` `:61-67` | F1 root cause #2 |
| Families: subagent = `'claude'`; ptah-cli = `providerId` (e.g. `anthropic-api`) | `SH/utils/lane-family.ts:23,32-42`; `SH/providers/entries/anthropic-api-lane-entry.ts:6`; `claude-cli-provider-entry.ts:26` | R7.7 needs a vendor alias map (`anthropic-api`, `claude-cli` -> `claude`) |
| Question order = boolean partition, slice per pass | `LR/route-decide.service.ts:804-812`; repeat slice `LR/pipeline/model-refine.ts:184-196` | R13 sort key goes into one pure comparator used by `runPass` |
| `scoreChoice` takes a lower-effort pair if it beats baseline by > 5, no sample floor | `LR/ranking/score.ts:246-266`; exploration `:284-304` | R14 floor must gate both the exploit loop and exploration |
| `rankForSpawn` stores `scored.effort` from the same `runGate` plans | `LR/route-decide.service.ts:322-324,344-349,363,374` | Floor in `scoreChoice` covers the spawn path (R14.7) without a second change |
| Gather builds lanes after matrix load | `LR/pipeline/gather.ts:273-281` | Seed diagnostics land here; R21 (B8, last) applies the sibling verdict here |
| `LR` may import only shared/platform-core; host data enters through `RouteCandidateSource` | `libs/backend/lane-routing/src/index.ts:1-9`; port `LR/route-candidate-source.port.ts:29-52` | R21 consumes the sibling task's limit-evidence function through a new optional port method, implemented by the host adapter |
| Orchestrator directive: TASK_2026_2405_c2fb (`ptah_lane_usage`) owns the one function that turns recent usage-limit outcomes + lane stopReason/stopResetAt + ledger cooldowns into a limit verdict with basis | coordinator message (this task) | R21 implements no evidence logic of its own; its batch is last and depends on that PR |
| Limit adapter has the full owner `snapshot` for every lane | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts:109-138` | `lanes[].window` filled here (R9.2); pool states for `modelsAtLimit` at `:117-127` |
| `SpreadResult.rotationChangedChoice`, `preferenceChangedChoice`, `rankingByTotal` | `LR/ranking/spread.ts:61-74` | `decidedBy` derivation (R3/R4) and fallback order (R5) |
| Compaction ladder works on `roster[].candidates/explanation` | `MCP/route-tool-handlers.ts:98-213`; error `:243-249` | Move to trace rows under cards; add brief rungs (R1.6b) |
| Tool input schema is a flattened stage union; first branch wins per key | `MCP/route-tools.ts:49-91,93-109`; description `:112-133` | Declare `detail` with the same schema on both branches; reject pre-flight use in `superRefine` |
| Args union: pre-flight branch `.strict()`; `superRefine` returns early for non-gate | `LR/contracts/route-decide-args.schema.ts:67-97` | R1.3 check inserted before the early return |
| `AgentSpawnArgsSchema` keys incl. `cli, ptahCliId, model, modelTier, effort, taskKind, routingSource, route{routeId,phaseId}` | `MCP/agent-spawn-args.schema.ts:87-138` | `do.args` keys are a subset (R2.1) |
| `SessionStartArgsSchema` | `MCP/session-tool-args.schema.ts:45-73` | R2.2 child-session `do` |
| `OutcomeReportArgsSchema` strict union | `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:20-44`; used by `MCP/tools/outcome-report.tool.ts:7,50` | vscode-lm-tools may import it in a spec (R11.3 test) |
| Pin path builds `routingBypass` with `reason: 'at-limit'` | `MCP/spawn-route-resolver.ts:303-325`; type `SH/types/agent-process.types.ts:537-545`; result field `:686` | R21.2 structured warning |
| `/testing` secondary entries are an established pattern | `tsconfig.base.json:25,149,172,267,289` | Reference fixture exported as `@ptah-extension/lane-routing/testing` |
| Skill copies: orchestration + lane-assignment identical; agent-lanes copies differ (`142,145c142`, `366,373c363,366`) | `.claude/skills/**`, `plugins/ptah-core/skills/**` | Six files edited; agent-lanes edited per copy |

## Architecture decision

- **Chosen approach: a pure projection.** `GateResult` stays the in-process decision object and the
  trace. A new pure module `LR/brief/` projects `GateResult` plus the facts `runGate` already holds
  (`plans`, `resolutions`, `gathered`, coverage, pass facts, caller) into `DecisionBrief`.
  `RouteDecideService.decide()` returns the brief (default) or brief + trace (`detail:'trace'`).
  Every internal consumer (`commit` -> route records and rotation, decision-summary log,
  `decideHostGate` -> host reminder, `rankForSpawn` -> spawn facts) keeps reading `GateResult`.
- **Rationale:** R1.2 requires the brief values to be identical in both modes; one projection called
  once guarantees it. R20.3 / backward-compat rule 3 require internal consumers not to depend on the
  serialized mode; leaving them on `GateResult` satisfies it with zero edits there. NFR latency: the
  projection does no I/O.
- **Rejected alternatives:** (a) rewrite `assembleGateResult` to emit the brief: touches every
  consumer and every assemble spec, and mixes trace prose with the brief; (b) build the brief in the
  MCP handler from the serialized `GateResult`: the handler has no plans/rankings/limits, so
  fallbacks, coverage, `n`, margin and windows would be unavailable; (c) flat trace fields on the
  card as in the sketch: `confidence`, `source`, `reason` collide between brief card and today's row
  (`route-decide-result.schema.ts:218-223`), so trace rows nest as `card.trace`.
- **Assumptions:** listed with checks in "Assumptions" below (A1-A9).
- **Effect on existing code:** default wire result changes (D6). `GateResult` gains small fields
  (`modelProposal.value/threshold`, `priorSource:'local'`, `parts.cellScore`, unbounded row `score`).
  Selection modules change only for R7, R13-R17, and (last batch, after TASK_2026_2405_c2fb) R21.
  No storage, route-record, outcome-schema or spawn-path change except the additive R21.2 spawn warning.

## Contracts

### C1. Brief schema - CREATE `LR/contracts/decision-brief.schema.ts`

Zod is the source of truth; types are `z.infer`. Enum arrays are exported `as const`.

```ts
export const BRIEF_DETAILS = ['brief', 'trace'] as const;
export const DECIDED_BY = ['evidence','seed','preference','limit','policy-override','pin',
  'model-choice','rotation','tie-break','only-eligible'] as const;
export const FALLBACK_TRIGGERS = ['at-limit','spawn-failed','spawn-refused','run-failed','review-rejected'] as const;
export const WARNING_CODES = ['lane-default-model','cold-evidence','tie-break','decided-by-rotation',
  'model-list-timeout','limit-unknown','near-limit','near-limit-concentration','independence-weakened',
  'effort-below-policy','effort-not-sent','question-cap','policy-override','no-fallback','seed-stale',
  'seed-unmatched','usage-unreported','model-proposal-rejected','partial-limit','reviews-ignored',
  'recent-usage-limit'] as const;                                   // R6.1 + R21.1
export const REFRESH_TRIGGERS = ['expired','host-restarted','lane-state-changed','route-evicted'] as const;
export const UNAVAILABLE_STATES = ['not-installed','disabled','at-limit','missing-capability','capability-unknown'] as const;

WarningSchema   = { code: enum(WARNING_CODES), lane?: string.max(64), detail?: string.max(120) } strict
RouteArgSchema  = { routeId: string.min(1).max(64), phaseId: string.min(1) } strict
SpawnDoSchema   = discriminatedUnion('tool', [
  { tool:'ptah_agent_spawn', args:{ cli?, ptahCliId?, model?, modelTier?: enum(MODEL_TIERS),
      effort?: ModelEffortSchema, taskKind: enum(OUTCOME_TASK_KINDS), route: RouteArgSchema } strict
      + refine(exactly one of cli/ptahCliId) },
  { tool:'Agent', args:{ subagent_type: string.min(1), model: enum(MODEL_TIERS) } strict },
  { tool:'ptah_session_start', args:{ model?: string, effort?: ModelEffortSchema } strict } ])
ConfidenceBriefSchema = { band: enum(['high','medium','low']), n: int>=0, margin: int|null,
  limit: enum(['room','near','unknown']), decidedBy: enum(DECIDED_BY) } strict
ReportPrefillSchema = discriminatedUnion('kind', [
  { kind:'deliverables', taskKind: enum(OUTCOME_TASK_KINDS), routingSource: enum(['model','ranking','pin']) },
  { kind:'review' } ])
ReviewsSchema   = { covers: string[], authorFamilies: string[], reviewerFamily: string|null } strict
FallbackSchema  = { on: enum(FALLBACK_TRIGGERS)[] .min(1), do: SpawnDoSchema } strict
CardSchema = {
  phase: string, kind: enum(PHASE_KINDS), status: enum(['chosen','unavailable']),
  source: enum(['model','ranking','pin']), do: SpawnDoSchema.nullable(), why: string.max(160),
  confidence: ConfidenceBriefSchema.nullable(), fallbacks: FallbackSchema[].max(2),
  warnings: WarningSchema[], reviews?: ReviewsSchema, report?: ReportPrefillSchema,
  exclusion?: { reason: enum(PHASE_EXCLUSION_REASONS), needsDisclosedFallback: boolean } strict,
  truncated?: enum(['fallbacks','warnings'])[],
  trace?: discriminatedUnion('status',[ChosenEntrySchema, UnavailableEntrySchema])   // detail:'trace' only
} strict + superRefine:
  chosen  => do!==null, confidence!==null, report present, exclusion absent,
             why.includes(confidence.decidedBy) (R3.2)
  unavailable => do===null, confidence===null, fallbacks.length===0, report absent, exclusion present,
             exclusion.reason==='reviewer-family' => needsDisclosedFallback (SCH:276-285 invariant),
             (source==='pin') === (exclusion.reason==='pin-unavailable')   (SCH:259-268 invariant)
  do/fallback 'ptah_agent_spawn' => args.route.phaseId === phase
  review kind (REVIEW_PHASE_KINDS) && chosen => reviews present
  report.kind==='review' iff card is review kind
LaneLedgerSchema = { lane: string, phases: string[], limit: enum(LaneLimitState),
  window?: { name: string, usedPct: number|null, resetsAt: string|null } strict,
  modelsAtLimit?: { models: string[], window: string } strict, projectedBurn: z.null() } strict
DecisionBriefSchema = {
  stage: literal('gate-0.1'), detail: enum(BRIEF_DETAILS), routeId: string.min(1).max(64),
  issuedAt: iso string, expiresAt: iso string, refreshIf: enum(REFRESH_TRIGGERS)[],
  decidedBy: { mode: enum(['model','ranking','mixed']), decisionModel: string|null,
               asked: string[], notAsked: string[] } strict,
  phases: CardSchema[], unavailable: { executor: string, state: enum(UNAVAILABLE_STATES) }[],
  lanes: LaneLedgerSchema[], warnings: WarningSchema[],
  evidence: { cold: {lane, taskKind: enum(OUTCOME_TASK_KINDS), n}[],
              next: { phase, try:{ executor, model? }, why: string.max(160) } | null } strict,
  learn: { tool: literal('ptah_outcome_report'),
           afterRun: { deliverables: tuple(['target','paths','taskId'] literals),
                       review: tuple(['target','verdict','reviewerRunId'] literals) },
           onFallback: { routingSource: literal('pin') } } strict,
  usage: { requests: int 0..MAX_DECISION_REQUESTS, inputTokens: int|null, outputTokens: int|null,
           costUsd?: number|null } strict,
  // trace-only top level:
  overallSource?: enum, overallConfidence?: ConfidenceSchema, excluded?: ExcludedSchema[],
  reasons?: string[], traceOmitted?: int>=0
} strict + superRefine:
  detail==='brief' => no card has trace; overallSource/overallConfidence/excluded/reasons/costUsd absent (R1.1)
  no card do/fallback names an executor listed in unavailable[] (R8.1)
export type DecisionBrief = z.infer<typeof DecisionBriefSchema>;  Card, Warning, SpawnDo, ... likewise
```

`ExcludedSchema` and `ConfidenceSchema` become exported from `route-decide-result.schema.ts` so the
brief schema reuses them (no restatement).

### C2. Changes to `LR/contracts/route-decide-result.schema.ts`

- `ModelProposalSchema` (`:69-75`) -> `{ option: string, value: string | null, confidence, threshold: number }`
  (internal; `value` = decoded TASK_TYPES/DEPTHS member or `<executorId>/<model>`; threshold =
  `CONFIDENCE_THRESHOLD`). R18.1.
- `ScorePartsSchema` (`:109-122`): `priorSource` adds `'local'`; add `cellScore: z.number().optional()`.
- `ChosenEntrySchema.score` (`:217`): `z.number().int()` (it now carries the additive total, which
  can exceed `SCORE_MAX` with preference points; R15.1).
- `RouteDecideResultSchema` (`:351-354`) keeps describing the internal union; add
  `PreflightWireSchema` = pre-flight with `modelProposal` as `{value, confidence, threshold}` (no
  `option`, R18.1) and `export const RouteDecideWireSchema = z.union([PreflightWireSchema, DecisionBriefSchema])`;
  `export type RouteDecideWire`.

### C3. Args - MODIFY `LR/contracts/route-decide-args.schema.ts:67-97`

`DetailSchema = z.enum(BRIEF_DETAILS).describe("gate-0.1 only. 'brief' (default) returns the Decision
Brief; 'trace' adds per-phase candidates, explanation, reason and top-level excluded/reasons.")`
declared on both branches as `detail: DetailSchema.optional()`; in `superRefine` before the
`stage !== 'gate-0.1'` return (`:97`): pre-flight with `detail !== undefined` -> issue on `['detail']`
"detail applies only to stage gate-0.1 (allowed: 'brief' | 'trace')". Same schema object on both
branches keeps `flattenStageUnion` (`MCP/route-tools.ts:61-62`) emitting one enum property. R1.3.

### C4. Function signatures (new or changed)

```ts
// LR/brief/assemble-brief.ts (CREATE)
export interface BriefInput {
  readonly args: GateArgs; readonly detail: BriefDetail; readonly result: GateResult; // validated
  readonly routeId: string; readonly nowMs: number;
  readonly plans: ReadonlyMap<string, PhasePlan>;
  readonly resolutions: ReadonlyMap<string, PhaseResolution>;
  readonly gathered: GatheredCall;
  readonly coverage: ReadonlyMap<string, ReviewCoverage>;     // review phases only
  readonly passes: { readonly asked: readonly string[]; readonly notAsked: readonly string[] };
  readonly decisionModel: string | null;
  readonly usage: { readonly unreported: boolean };
}
export function assembleDecisionBrief(input: BriefInput): DecisionBrief;
// LR/brief/: do-args.ts spawnDoOf(); confidence-band.ts decidedByOf(), bandOf({n,margin,limit,decidedBy});
//   fallbacks.ts fallbacksOf(); warnings.ts cardWarnings(), routeWarnings(); lanes-ledger.ts lanesLedger(),
//   unavailableExecutors(); evidence-health.ts evidenceHealth(); why.ts chosenWhy() (<=160), unavailableWhy()
// LR/pipeline/review-coverage.ts (CREATE)
export interface ReviewCoverage { readonly covers: readonly string[];
  readonly authors: readonly KnownPhaseExecutor[]; readonly ignored: readonly string[] }
export function reviewCoverageOf(phase: GatePhase, phases: readonly GatePhase[],
  resolutions: ReadonlyMap<string, PhaseResolution>): ReviewCoverage;      // replaces earlierAuthorsOf
// LR/ranking/review-family.ts (CREATE)
export function reviewFamilyOf(family: string): string;   // 'anthropic-api'|'claude-cli' -> SUBAGENT_FAMILY
// LR/pipeline/question-order.ts (CREATE)
export function byStakes(stakesOf: (plan: PhasePlan) => number,
  phaseOrder: ReadonlyMap<string, number>): (a: PhasePlan, b: PhasePlan) => number;
export function stakesOf(plan: PhasePlan, phases: ReadonlyMap<string, GatePhase>,
  coverage: ReadonlyMap<string, ReviewCoverage>): number;
// LR/ranking/choice.types.ts  ChoiceInput += readonly effortFloor?: ModelEffort
// LR/route-decide.service.ts
decide(...): Promise<RouteDecideWire>                    // was RouteDecideResult
runGate(...) return += { resolutions; coverage; passes; usageUnreported }
// LR/pipeline/phase-plan.ts
computeLaneOfferDispositions(plan, outcome, chosenId?: string)   // R17
// LR/pipeline/model-call.ts  ModelRequestOutcome += readonly usageUnreported?: boolean
// LR/pipeline/preflight-answer.ts  UsageTally += unreported: boolean
// LR/matrix/capability-matrix.store.ts  CapabilityMatrixSnapshot += seedStale?: boolean
// LR/route-candidate-source.port.ts  RouteLimitEvidence += window?: { name; usedPct: number|null; resetsAt: number|null }
//   (B8) RouteCandidateSource += recentLimitInputs?(rows: readonly CliDetectionResult[],
//        options: LimitReadOptions & { sinceMs: number }):
//        Promise<ReadonlyMap<string, RecentLimitInputs> | null>   // host gathers inputs only
//   RecentLimitInputs = Pick<LaneLimitEvidenceInput, 'outcomes' | 'stops'>   // types from @ptah-extension/shared
// LR/pipeline/recent-limit.ts (B8, CREATE)
//   recentLimitOf(evidence: RouteLimitEvidence | undefined, inputs: RecentLimitInputs, nowMs: number):
//     RecentLimit | null   // builds LaneLimitEvidenceInput, calls deriveLaneLimitVerdict (shared), maps the result
// LR/ranking/candidate.types.ts  LaneCandidate += limitWindow?: ...;
//   (B8) recentLimit?: { basis: 'recent-failure'; lastUsageLimitAt: number; resetsAt: number | null; resetEstimated: boolean }
// SH/types/agent-process.types.ts  += SpawnRoutingWarning {code:'pinned-at-limit'; lane; alternative: SpawnRoutingAlternative|null}
//                                    spawn result (:686 interface) += routingWarnings?: readonly SpawnRoutingWarning[]
// MCP/spawn-route-resolver.ts  SpawnRouteResolution (:57-66) += routingWarnings?
// MCP/route-result-compaction.ts (CREATE)  compactRouteWire(result: RouteDecideWire, deadlineAtMs, now): string | null
```

New constants in `LR/routing-constants.ts`: `ROUTE_BRIEF_TTL_MS = 30 * 60_000`,
`RECENT_USAGE_LIMIT_WINDOW_MS = 6 * 60 * 60_000`, `BRIEF_WHY_MAX = 160`, `WARNING_DETAIL_MAX = 120`,
`BRIEF_FALLBACKS_MAX = 2`, `EFFORT_FLOOR_SAMPLES = BLEND_PRIOR_WEIGHT` (alias, `:236`).

## Component specifications

File lists per component are the batch write sets (section Batches); they are not repeated here.

### 1. Brief contracts (C1-C3)

- Purpose: wire contract for gate-0.1 brief/trace and pre-flight, and the `detail` input; shared deps
  only (`index.ts:1-9`). Verified bases: `route-decide-result.schema.ts:22-45,67-75,109-122,201-286,333-358`,
  `route-decide-args.schema.ts:67-97`.
- Integration/failure: `decide()` validates its return with `RouteDecideWireSchema`; failure throws
  `schemaError(...)` as `route-decide.service.ts:674-676` does, which the MCP handler reports as a tool error.
- Verification seam: new `decision-brief.schema.spec.ts`; extend `contracts.spec.ts`,
  `route-decide-args.schema.spec.ts` (pre-flight `detail` rejected naming the stage; bad value names
  `'brief' | 'trace'`).

### 2. Selection fixes in ranking (R7 family rule, R14 floor, R15, R16)

- Purpose: make the picks correct before they are projected.
- Responsibilities and exact changes:
  - **R7.7 family identity** - CREATE `LR/ranking/review-family.ts`: `reviewFamilyOf(f)` returns
    `SUBAGENT_FAMILY` for `'claude'`, `'anthropic-api'`, `'claude-cli'`; otherwise `f`. MODIFY
    `forbiddenReviewerFamilies` (`hard-constraints.ts:126-135`) to map author families through
    `reviewFamilyOf`, and the reviewer-family check for a candidate (rule order `:137-163`) to compare
    `reviewFamilyOf(candidate.family)`. `knownExecutors` it receives are now the covered authors only
    (component 3). Signature unchanged.
  - **R14 floor** - MODIFY `choice.types.ts:4-11` (+`effortFloor?`). MODIFY `scoreChoice`
    (`score.ts:250-266`): skip a pair when `effortFloor` is set, `rank(effort) < rank(effortFloor)`
    and `(pair.resolved.parts.sampleCount ?? 0) < EFFORT_FLOOR_SAMPLES`; apply the same test to
    `concrete` (`:258-260`, promoted at `:268-270`) and to the exploration pair (`:299-303`: when the
    candidate pair fails the floor, keep `selected = exploit`). Effort order = index in
    `MODEL_EFFORTS` (`route-decide-result.schema.ts:105`). Learned evidence above the floor is never
    blocked (R14.2). Pins/`set.effort` keep precedence because `effortFixed` already restricts to
    `policyEffort` (`score.ts:253`; R14.5).
  - **R14.1 kinds** - MODIFY `LR/pipeline/tier-effort-policy.ts`: export
    `EFFORT_FLOOR_PHASE_KINDS = ['plan','architecture','batch','review','document-review','visual-review','completion']`
    next to rules R1/R2 (`:34-76`) and a spec asserting the list equals the kinds of R1 and R2.
  - **R15** - MODIFY `scoreResolvedCell` (`score.ts:458-492`): `learned` = clamped delta only (no
    exploration) in capped mode; `total = prior + learned + exploration + preference + limit + override`
    in both modes (numerically equal to today in both); `priorSource` = `user` | (`blended && local`
    -> `local`) | `seed` | `neutral`. MODIFY `scoreChoice` return (`:306-316`): when `selected !==
    exploit`, `parts.exploration = (selected.parts.exploration ?? 0) + (exploit.total - selected.total)`
    so parts sum to the returned `total = exploit.resolved.total`; add `parts.cellScore =
    selected.resolved.score`. Ranking order is unchanged (decision S7 in task-description).
  - **R16** - MODIFY `limitAdjustment` (`score.ts:494-505`): delete the `no-usage-source` branch
    (`:500-503`). Result: room 0 > every unknown -5 > near -10, subagent/child-session -5.
- Failure behaviour: unchanged throws (`score.ts:476-478,496-499`).

### 3. Pipeline fixes (R7 coverage, R13, R14 wiring, R15.1-2, R17, R18 gate)

- **R7 coverage** - CREATE `LR/pipeline/review-coverage.ts` `reviewCoverageOf(phase, phases,
  resolutions)`:
  - `phase.reviews` present: `covers` = ids that are earlier in plan order and resolved `chosen`;
    each other id goes to `ignored` (R7.2a). `authors` = executors of `covers`.
  - absent: `covers` = every earlier phase that is not review-kind (`isReviewPhase`,
    `phase-plan.ts:385-387`) and resolved `chosen` (R7.2, finding S1); earlier reviews never covered (R7.3).
  - MODIFY `route-decide.service.ts:594-608`: `authorsFor` = `[...verifiedEarlierAuthors,
    ...coverage.authors]`; store `coverage` per review phase and return it from `runGate`.
    `phaseContexts.earlierAuthors` (`:606-607`) receives the same covered authors, so spawn context
    stays the author set the review is judged against. DELETE `earlierAuthorsOf`
    (`phase-plan.ts:524-537`). Its callers at HEAD are `route-decide.service.ts:67,595` (rewired in
    B5), `pipeline/phase-plan.spec.ts:12,28` and `pipeline/live-model-options.spec.ts:7,143`; both
    specs are in B4's write set and switch to `reviewCoverageOf(...).authors` (re-confirm with
    `ptah_lsp_references` before deleting). Until B5 rewires the service, B4 keeps the export (see B4
    note) so the project compiles between batches; B5 deletes it.
  - R7.4 follows: forbidden = covered author families only, so a non-author family that passes the
    other rules stays eligible.
- **R13 stakes** - CREATE `LR/pipeline/question-order.ts`. `stakesOf(plan)` = `phase.weight ?? 0`;
  for a review phase `max(own, ...weights of coverage.covers)`. Comparator: stakes desc; then gap
  between the top two in-band option scores of `laneQuestion(plan)` asc (single option -> +Infinity);
  then plan order. MODIFY `runPass` (`route-decide.service.ts:804-808`): replace the boolean sort with
  `sendable.sort(byStakes(...))`; `runPass` gains a `stakes` parameter supplied by `runGate` (pass 1:
  own weights; pass 2: coverage-aware). `runLaneRequest` (`model-refine.ts:184-196`) keeps order (its
  filter is stable and its slice equals `runPass`'s cap) - no logic change; add a comment and a spec
  proving the two cuts agree (R13.3).
- **R14 wiring** - MODIFY `phase-plan.ts:209-214`: `effortFloor: EFFORT_FLOOR_PHASE_KINDS.includes(phase.kind) && !effortFixed ? policy.effort : undefined`.
- **R15.1-2** - MODIFY `assemble-gate.ts` chosen row (`score` at `:738` per ROC):
  `score: effectiveTotal(selected)` (`phase-plan.ts:396-398`). MODIFY `orderScored`
  (`phase-plan.ts:672-694`, overwrite at `:681-687`): expected no change - it already copies
  `row.parts` whenever the spread row carries them (`:686`), and the spread writes
  `preference`/`override` into those parts (`spread.ts:148-153,169`). Keep only a spec asserting the
  parts-sum invariant after `orderScored` (Assumption A3). Pool scoring still needs the check (A4).
- **R17** - MODIFY `computeLaneOfferDispositions` (`phase-plan.ts:429-484`): new `chosenId` param;
  the chosen id is always recorded `offered: true` (never `prunedCause`). Callers: `assemble-gate.ts:106`
  passes `resolution.kind==='chosen' ? resolution.candidate.id : undefined`. Guard in `pushExcluded`
  (`assemble-gate.ts:284-289`) skips the chosen id as defence in depth.
- **R18 gate** - MODIFY `phase-resolve.ts:89-92`: when `validation.proposal` is set, decode
  `options[optionIndex(proposal.option)]` (`:94-96` show the list and `optionIndex`) into
  `value = laneId + '/' + model` (null when the label is out of range) and `threshold =
  CONFIDENCE_THRESHOLD`; `ChosenResolution.proposal` (`phase-plan.ts:152-155`) gains `value`,
  `threshold`. `assemble-gate.ts:743` passes it through.
- Failure behaviour: coverage never throws; an ignored id becomes a `reviews-ignored` warning (brief).

### 4. Data plumbing (R9 window, R10.3 seed, R18 pre-flight, R19)

R21 is not in this component; it is component 8 (consumer of the sibling task's function).

- **R10.3 seed** - snapshot gains `seedStale` (any seed cell `stale`, `capability-matrix.store.ts:602,653`);
  `GatheredCall` gains `seedUnmatched?: string` = the `catalogReason` already computed at
  `gather.ts:277` (host text). The string still goes to `matrix.reasons` for trace.
- **R9.2 window** - MODIFY `RouteLimitEvidence` (`route-candidate-source.port.ts:11-22`) + `toLaneCandidate`
  (`candidate.types.ts:115-143`) to carry `window`. Filled by the MCP adapter (component 6).
- **R19** - MODIFY `model-call.ts:241-250` (and the structured success branch, `:372-382`, which
  already returns `outputTokens: null` and only needs `usageUnreported: true`):
  when `usage.output_tokens === 0` and at least one answer was parsed, or usage is absent, set
  `outputTokens: null`, `usageUnreported: true`. MODIFY `noteUsage`/`usageOf`
  (`preflight-answer.ts:89-118`): `tally.unreported ||= outcome.usageUnreported === true`. No warning
  when `requests === 0` (R19.1a; reuse zeroes usage at `route-decide.service.ts:221-226`).
- **R19.2 record:** the observed `0` is produced by the System One success branch, which copies
  `usage.output_tokens` verbatim (`model-call.ts:241-250` via `tokenCount`, `:435-440`); no code in
  `LR` computes output tokens. It could not be reproduced during planning (no live decision-model call
  is allowed in this role); the implementer reproduces it by a unit fixture with
  `usage:{input_tokens:2140, output_tokens:0}` and a non-empty answer.
- **R18 pre-flight** - MODIFY `preflightAnswer` (`preflight-answer.ts:150-153`): proposal gains
  `value = labeledValue(question.values, proposal.option)` and `threshold`. When `value` is null the
  answer is `source:'skill-table'` already (`:148`); add the reason "taskType fell back to skill table:
  <cause>, proposal <value> at <confidence> below <threshold>" to `compilePreflightReasons` input.
  Wire projection (component 5) removes `option`. Persisted calibration keeps the label
  (`route-decide.service.ts:370-371,490-491`), so stored rows do not change (D6); R18.3 is met because
  labels match `/^o\d+$/` while decoded values are `TASK_TYPES`/`DEPTHS` members - add exported
  `isProposalLabel(s)` in `preflight-answer.ts` with a spec.

### 5. Brief assembler (`LR/brief/`) and service wiring

- Purpose: pure projection `BriefInput -> DecisionBrief`; one file per concern.
- Card rules (each cites its source):
  - `do` (R2): lane -> `ptah_agent_spawn` with `cli` or `ptahCliId` (from `executor`,
    `assemble-gate.ts:237-261`), `model` unless `lane-default`, `modelTier = row.tier` only when
    `cli === 'claude'` or `ptah-cli` (R2.5), `effort` unless `effortCheck` says it is not sent (then
    `effort-not-sent`, R2.4; Assumption A1), `taskKind = row.taskKind`, `route:{routeId, phaseId}`.
    Subagent -> `Agent {subagent_type: role, model: tier}` (A2). Child session ->
    `ptah_session_start {model?, effort?}` (A5). No `route` on non-lane (R2.2).
  - `confidence` (R4): `n = selected.parts.sampleCount ?? 0`; `margin = effectiveTotal(chosen) -
    max effectiveTotal(other eligible in plan.rankedByTotal)` or null; `limit` = room/near/unknown from
    `limitState` (non-lane -> unknown, R16.3); `decidedBy` precedence: pin (source) > model-choice
    (source model) > policy-override (`parts.override` set) > only-eligible (1 eligible) > rotation
    (`spread.rotationChangedChoice`) > tie-break (margin 0) > preference (`spread.preferenceChangedChoice`
    or preference part is the largest positive part gap) > limit (limit part is the largest gap) >
    evidence (`n > 0`) > seed (`priorSource === 'seed'`) > evidence. `band`: low if `n < 3` or
    decidedBy in {rotation, tie-break} or limit near; else high if `n >= 10` and `margin > 5`; else
    medium (R4.2). Model self-report never read (R4.3).
  - `why` (R3): `"<decidedBy>: <exec> <total> vs <runner|no eligible runner-up> <rtotal> (+m), n=<n>"`
    then optional qualifiers ("effort held at policy xhigh", "author families x excluded") appended only
    while length <= 160; the decidedBy token is first so truncation never drops it. Unavailable:
    `"<reason>: " + counts per rule from constraint.excluded`.
  - `fallbacks` (R5): walk `plan.rankedByTotal` (already non-excluded and already reviewer-family
    filtered, so R5.3 holds), skip the primary executor, keep the first two whose (executor, model)
    differs; each `do` via `spawnDoOf`. `on` describes how the *primary* can fail (R5.2a), so it
    depends on the primary's kind; the fallback's kind does not change it:

    | Primary \ fallback | lane fallback | non-lane fallback (subagent, child session) |
    |---|---|---|
    | lane primary | `[at-limit, spawn-failed, spawn-refused, run-failed]` | `[at-limit, spawn-failed, spawn-refused, run-failed]` |
    | non-lane primary | `[spawn-failed, run-failed]` | `[spawn-failed, run-failed]` |

    Basis: `at-limit` is observed only for a lane at spawn time; `spawn-refused` is a route-resolver
    refusal of `ptah_agent_spawn` (`spawn-route-resolver.ts:62,268-317`), which an `Agent` or
    `ptah_session_start` primary cannot receive. In every cell, the first fallback of a non-review
    card also gets `review-rejected`. A card with 1 eligible candidate gets `[]` and `no-fallback`.
    This table differs from the worked example, which is illustrative; see Decisions AD12.
    Near-limit fallback lane -> card `near-limit` warning with that lane (R5.5).
  - `reviews` (R7.5): from `coverage`: `covers`, `authorFamilies` = distinct `reviewFamilyOf`,
    `reviewerFamily` = `reviewFamilyOf(chosen.family)`; `independence-weakened` when reviewer family is
    in author families (R7.6); `reviews-ignored` per `coverage.ignored` id (R7.2a).
  - `report` (R11.1): review kind -> `{kind:'review'}`; else `{kind:'deliverables', taskKind,
    routingSource: card.source}`.
  - Card warnings (R6): `lane-default-model` (model `lane-default`), `cold-evidence` (n<3),
    `decided-by-rotation`/`tie-break`, `limit-unknown` (lane with unknown; detail "no usage source"
    when `limitEvidence.status === 'no-usage-source'`), `near-limit`, `recent-usage-limit`
    (added in B8 from `recentLimit`; see component 8), `effort-below-policy` (row effort < policy and
    floor kind, or lane max native effort < floor - R14.3/14.4), `effort-not-sent`, `question-cap`
    (resolution cause `question-cap`/`question-limit`), `policy-override`, `model-proposal-rejected`
    (resolution proposal set; detail = decoded value + confidence), `partial-limit` and
    `model-list-timeout` (only when chosen or a fallback names that lane, R6.5/R8.2). Details are built
    only from ids, enums and numbers (R6.9).
- Route-level: `routeId`; `issuedAt = new Date(nowMs)`; `expiresAt = min(issuedAt + ROUTE_BRIEF_TTL_MS,
  earliest window.resetsAt of a chosen near-limit lane)`; `refreshIf` = all four triggers;
  `decidedBy = {mode: result.overallSource, decisionModel, asked, notAsked}`; `unavailable[]` (R8.1:
  executor excluded in every phase where it was a candidate with one of the five phase-independent
  rules, never named by a card/fallback; a lane whose `modelLimits.pools` has a non-at-limit pool is
  never listed); `lanes[]` (R9: one per primary lane + per partial-limit lane; `window` copied from
  `limitWindow`, ISO `resetsAt`; `modelsAtLimit` = at-limit pool keys + pool label; `projectedBurn:
  null`); route warnings: `near-limit-concentration` (near lane with >= 2 primaries, detail
  "<k> primaries at <window> <pct>%"), `model-list-timeout` (`gathered.models` status timeout/error),
  `seed-unmatched`, `seed-stale`, `usage-unreported` (requests > 0 && unreported); `evidence` (R10:
  `cold` dedup of primary+fallback pairs with n<3; `next` = among non-review phases, in-band
  (`insideClosenessBand`) non-chosen candidates on room/unknown lanes, lowest n, then plan order,
  then id; null when none); `learn` constant; `usage` from `result.usage` with `outputTokens: null`
  when unreported.
- Trace (`detail:'trace'`): each card gets `trace: row` (today's row, unchanged), top level gets
  `overallSource`, `overallConfidence`, `excluded`, `reasons`, `usage.costUsd`.
- Service wiring: MODIFY `route-decide.service.ts` - `runGate` returns `resolutions`, `coverage`,
  `passes` (`asked` = phases in `outcome.offered`; `notAsked` = phases capped by
  `questionCap`/`limited`), `usageUnreported`; `computeGate` passes them through; `decide()` (`:243-245`)
  calls `assembleDecisionBrief({... detail: args.detail ?? 'brief', decisionModel:
  decisionModelIdOf(caller), nowMs: this.nowMs })` after `commit`, validates with
  `DecisionBriefSchema`, returns it. Pre-flight return paths (`:213-241`) map through
  `toPreflightWire` (drop `option`). `decideHostGate` and `rankForSpawn` unchanged in signature.
- Testing entry: CREATE `libs/backend/lane-routing/src/testing/index.ts` exporting
  `referenceRouteBriefInput()` and `referenceRouteBrief()` (the 9-phase fixture: lane states of
  context.md 17:05Z, picks of the worked example); add path `@ptah-extension/lane-routing/testing` to
  `tsconfig.base.json` (pattern `:267`).
- Failure: assembler throws only on an internal inconsistency (chosen row without a plan score), the
  same class of error `assemble-gate.ts:127-131` throws today.
- Quality: <= 12,288 B minified for the reference fixture (R1.5); no I/O; deterministic.

### 6. MCP surface (R1.3-R1.6, R2.3, R9.2 adapter, R20.2)

- **Compaction** - CREATE `MCP/route-result-compaction.ts` holding today's ladder
  (`route-tool-handlers.ts:93-213`) retargeted to `phases[i].trace` rows. The ladder depends on the
  mode, which `compactRouteWire` reads from the result (a trace result carries `card.trace` or the
  trace top-level fields):
  - **Trace mode** (R1.4): today's trace ladder, then (a) drop every `trace` and trace top-level
    field and set top-level `traceOmitted` = phases whose trace was dropped (R1.2), then (c) `null`
    -> today's over-budget error (`route-tool-handlers.ts:243-249`). Trace mode never removes or
    shortens a brief field; it never enters rung (b). A trace call whose brief alone exceeds the
    budget gets the over-budget error, not a cut brief.
  - **Brief mode** (R1.6): starts at (b): from the last card backwards drop `fallbacks` then
    `warnings` and append the dropped names to `card.truncated`. It never touches `do`, `why`,
    `confidence`, `reviews` or `report`. Then (c) `null` -> the over-budget error (R1.6c).
  - **Deadline guard (mode-aware):** when the deadline has expired, trace mode jumps to rung (a) and
    then (c); brief mode jumps to rung (b) and then (c). No path in trace mode reaches rung (b).
  Pre-flight unchanged (`:143-146`). `route-tool-handlers.ts` keeps parse + call + error only.
- **Tool definition** - MODIFY `route-tools.ts:112-133` description: default returns the Decision
  Brief (per phase `do` = tool + args to copy, add the phase prompt; `why`, `confidence`,
  `fallbacks` with `on` triggers, `warnings`, `reviews`, `report`; route-level `unavailable`,
  `lanes`, `learn`, `expiresAt`/`refreshIf`); `detail:'trace'` adds candidates/explanation/reason and
  top-level excluded/reasons; budget sentence kept. Remove the tier/modelTier prose (now inside
  `do.args`). Input schema unchanged mechanism (C3 makes `detail` appear once).
- **Spawn description** - MODIFY `tool-description.builder.ts:923-935`: "Route identity: copy
  `do.args.route` from a ptah_route_decide card."
- **Window adapter** - MODIFY `namespace-builders/route-namespace.builder.ts:129-135`: add
  `window` = the snapshot window with the highest used percent (`label`, `used` percent, `resetsAt`)
  when present (A6).
- R21.2 moved to component 8 (batch B8).

### 7. Skills (R20.1) - both copies

- `.claude/skills/orchestration/SKILL.md:37-44` and `plugins/ptah-core/skills/orchestration/SKILL.md`
  same lines: pre-flight records `value`, `confidence`, decoded `modelProposal.value` and threshold;
  drop "`overallConfidence`"; `:173-177`: subagent model = card `do.args.model` (`Agent`).
- `.claude/skills/orchestration/references/lane-assignment.md:28-69` and the plugin copy: replace
  "Use `roster` entries ... explanation ... candidates[] ... compaction ... tier as modelTier" with:
  read `phases[]` cards; spawn with `do.tool` + `do.args` + phase prompt (`task`; `branch` for
  `ptah_session_start`; `description`+`prompt` for Agent); on a failure use the first fallback whose
  `on` has the observed trigger (map of R5.2a); act on `warnings` codes; `reviews.covers` names the
  author runs a verdict targets; check `unavailable[]` and `lanes[]` before spawning (near-limit
  concentration); report with `report` + `learn.afterRun`, `routingSource:'pin'` after a fallback;
  re-decide on `refreshIf`/after `expiresAt`; request `detail:'trace'` only to audit or dispute.
  Record in `decisions.md`: phase, `do.tool`, executor, `confidence.band`, `decidedBy`, warnings.
- `.claude/skills/agent-lanes/SKILL.md:57-83` and `plugins/ptah-core/skills/agent-lanes/SKILL.md`
  (equivalent block; copies differ at `142-145` and `366-373` only - preserve those differences):
  replace the row-consumption paragraph (`:62-72`) and tier rules (`:76-83`) with "copy the card's
  `do.args`; do not hand-assemble cli/model/modelTier/effort/taskKind/route"; keep pin and model
  resolution sentences; add the `pinned-at-limit` spawn warning.
- Acceptance: `grep -n "candidates\[\]\|explanation\|overallConfidence\|roster" ` over the six files
  returns no default-mode instruction (trace mentions allowed only under "detail:'trace'").

### 8. Recent usage-limit evidence (R21) - consumer of TASK_2026_2405_c2fb

- Purpose: a lane's recent `usage-limit` failure counts as limit evidence, and a pin to an at-limit
  lane warns, without this task owning any evidence logic (orchestrator directive: the sibling task
  TASK_2026_2405_c2fb, tool `ptah_lane_usage`, owns the one function that turns usage-limit outcomes,
  lane stopReason/stopResetAt and ledger cooldowns into a verdict with basis).
- The shared function (decisions.md D11; sibling plan Component 1): `deriveLaneLimitVerdict(input:
  LaneLimitEvidenceInput): LaneLimitVerdict`, exported from `@ptah-extension/shared`
  (`libs/shared/src/lib/utils/lane-limit-evidence.ts`, re-exported by `SH/utils/index.ts`). It is
  pure and total. Input: `engine {state, basis, resetsAt?}`, `outcomes` (`Pick<LaneOutcomeSummary,
  'verdict'|'failureClass'|'endedAt'|'model'>[]`), `stops` (`LaneStopSignal[]`), `now`, `windowMs`.
  Output: `{verdict, basis, provenance?, resetsAt?, resetEstimated?, usageLimitFailures,
  lastUsageLimitAt?, lastSuccessAt?, expired?}`. B8 consumes the function as published. It does not
  restate or fork its rules: the window, success-since, reset-passed and reset-estimate rules all
  belong to the function. The sibling plan is still being revised (reset-expiry order, pool
  roll-up). B8 therefore reads the merged export before it starts (A9).
- Shape: `LR` may import `@ptah-extension/shared` (`index.ts:1-9`), so `LR` calls the function
  itself. The host only gathers the inputs that `LR` cannot read:
  - Port: the optional `RouteCandidateSource.recentLimitInputs?` (C4) returns per-lane `outcomes` and
    `stops`. The host adapter (`route-namespace.builder.ts:109-138`, beside `limitEvidence`)
    implements it with the sibling's outcome reader and the process `status()` read (the same
    sources the sibling's `agent.limits` `includeLocalEvidence` builder uses), filtered by
    `sinceMs = now - RECENT_USAGE_LIMIT_WINDOW_MS`.
  - Gather (`gather.ts:273-275`) makes one port call for all rows inside the existing deadline
    (`withinBudget`), then calls `recentLimitOf` per lane.
  - `recentLimitOf` (`LR/pipeline/recent-limit.ts`) builds the input:
    - `engine.state` = the lane's `RouteLimitEvidence.state`, or `unknown` when it is absent;
    - `engine.basis` = `'none'` when the state is `unknown`, otherwise `'windows'` (Assumption A9);
    - `windowMs` = `RECENT_USAGE_LIMIT_WINDOW_MS`.
    It then calls `deriveLaneLimitVerdict`. Only `verdict === 'at-limit' && basis === 'recent-failure'`
    produces a result: `limitState: 'near-limit'` plus `recentLimit` (R21.1 says near, so this source
    never excludes a lane). Every other result leaves today's state unchanged. Because the engine wins
    whenever its state is known (sibling U4), R21 changes only `unknown` lanes, and a
    `confirmed-room` lane stays as it is.
  - Pooled lanes: one lane-level call. Per-pool roll-up is out of scope for P1.
  - Scoring uses the normal near part, and quality cells are untouched (R21.3,
    `local-derivation.ts:46`). The brief adds the card warning `recent-usage-limit` (detail = minutes
    since `lastUsageLimitAt`, plus "reset estimated" when `resetEstimated`). The band is low through
    `limit = near` (R4.2).
- R21.2: `spawn-route-resolver.ts:319-325` adds `routingWarnings:[{code:'pinned-at-limit', lane,
  alternative}]` when `held?.reason === 'at-limit'` (pin proceeds); forwarded beside `routingBypass`
  (`protocol-dispatcher.ts:1467,1544,1566,1727-1730`; `agent-tool.dispatcher.ts:505,561,582,656`);
  type in `SH/types/agent-process.types.ts` near `:537-545,686` (not a plan-limit file).
- Failure: port absent (other hosts, `platform-cli` benchmark), rejected or timed out -> today's state.
- Off-limits (another session's uncommitted work): `libs/backend/auth-providers` quota readers and
  ledger, shared plan-limit types/utils, `acp-runtime`, agent-sdk provider-session, `usage-analytics`.

## Selection fixes - invariants and spec impact

| Req | Change (file:line) | Invariant | Specs whose expectations change |
|---|---|---|---|
| R7 | `review-coverage.ts` (new); `route-decide.service.ts:594-608`; `hard-constraints.ts:126-163`; delete `phase-plan.ts:524-537` | forbidden = `reviewFamilyOf` of covered authors; earlier reviews never forbidden | `hard-constraints.spec.ts` (cases: reviews:[implement,tests] forbids {codex,opencode}; no reviews covers all earlier non-review; later/non-chosen id ignored; anthropic-api author forbids subagent and vice versa; grok eligible with plan-review=grok); `route-decide.gate.spec.ts` (final code review no longer `reviewer-family`); `phase-plan.spec.ts` (earlierAuthorsOf cases move to `review-coverage.spec.ts`); `live-model-options.spec.ts:7,143` (switch to `reviewCoverageOf(...).authors`) |
| R13 | `question-order.ts` (new); `route-decide.service.ts:804-808` | per pass: stakes desc, gap asc, plan order; `runLaneRequest` cut equals `runPass` cut | `route-decide.gate.spec.ts`/`model-refine.spec.ts` cases asserting which phases get `question-cap`. New acceptance (replaces R13.2 example): pass 1 with plan(8000) and implement(12000) both sendable, cap 2, plus a third phase -> implement asked first; pass 2 with plan-review (covers plan 8000), code-review (covers implement 12000) and design-review (weight 1000), cap 2 -> code-review and plan-review asked, design-review `question-cap` |
| R14 | `choice.types.ts`; `score.ts:250-304`; `phase-plan.ts:209-214`; `tier-effort-policy.ts` | returned effort >= policy for floor kinds unless that pair has n >= 10; floor after exploration | `score-choice.spec.ts` (n=2 `low` no longer beats `xhigh` on plan; n=12 `low` does + `effort-below-policy`; exploration below floor rejected); `route-decide.rank-for-spawn.spec.ts` (R14.7: document-review spawn facts effort >= policy) |
| R15 | `score.ts:458-492,306-316`; `assemble-gate.ts` row score; `orderScored` | `prior+learned+exploration+preference+limit+override == total` for every candidate kind; row `score == total`; `priorSource:'local'` for blended local | `score.spec.ts` (capped `learned` values drop by exploration), `score-choice.spec.ts`, `assemble-gate.spec.ts`, `assemble-gate.trace.spec.ts`; `phase-plan.spec.ts:1080-1095` (`learned: 5` on a capped cell, if it included exploration). `compile-reasons.spec.ts` is not broken: its fixtures are hand-built parts (`priorSource: 'seed'` at `:1114,1127`) and it imports no scoring code (`:1-14`); `'local'` renders through the existing `compile-reasons.ts:396`; B3 may add one new case |
| R16 | `score.ts:500-503` deleted | room > unknown(any cause) > near | `score.spec.ts` (no-usage-source lane -5), `spread.spec.ts`/`route-off-golden.spec.ts:257,565`/`route-choice.spec.ts` where a no-usage-source lane won by 5 - update expected picks explicitly; `route-decide.gate.spec.ts:456,494` (grok `total: 55, limit: 0` -> 50 / -5, re-check its order against opencode 50); `route-decide.rank-for-spawn.spec.ts:232-251` (copilot "zero limit adjustment" -> `limit: -5`, pick unchanged). All of these are B2 edits (Decisions AD13) |
| R17 | `phase-plan.ts:429-484`; `assemble-gate.ts:106,284-289` | chosen id never in `excluded`, never `pruned` in its trace | `assemble-gate.spec.ts` new case: 5 in-band lanes, low-confidence answer, rotation pick below the option cap; and payload-fit width 2 |
| R18 | `phase-resolve.ts:89-92`; `preflight-answer.ts:150-153`; schema C2 | decoded `value` beside confidence; wire hides `option` except trace rows | `preflight-answer.spec.ts`, `route-decide.preflight.spec.ts`, `contracts.spec.ts` |
| R19 | `model-call.ts:241-250` (+structured branch); `preflight-answer.ts:89-118` | 0 with non-empty answer -> null + flag; no flag when `requests === 0` | `model-call.spec.ts`, `preflight-answer.spec.ts` |
| R21 (B8) | port `route-candidate-source.port.ts`; `recent-limit.ts` (new); adapter `route-namespace.builder.ts:109-138`; `gather.ts:273-275`; `spawn-route-resolver.ts:319-325` | `deriveLaneLimitVerdict` returns at-limit with basis `recent-failure` (possible only on an engine-`unknown` lane) -> near-limit; no evidence rule in this task; quality cells unchanged | `recent-limit.spec.ts` + `gather.spec.ts` (10-minute-old usage-limit, no usage source -> near-limit + `recentLimit`; 7-hour-old -> unchanged; newer success -> unchanged; confirmed-room lane -> unchanged; port absent -> unchanged); spawn-resolver spec (at-limit pin carries `pinned-at-limit`) |

## Data plumbing - brief field sources

| Brief field | Source (file:line) |
|---|---|
| `routeId` | `runGate` `randomUUID` `route-decide.service.ts:528` |
| `issuedAt` | `this.nowMs` (`route-decide.service.ts:860-862`) |
| `expiresAt` | `ROUTE_BRIEF_TTL_MS` (new) capped by `lanes[].window.resetsAt` of chosen near-limit lanes. The registry has no clock (`route/route-record.registry.ts`, ROC G2); P1 is advisory, spawn acceptance unchanged (R12.2) |
| `decidedBy.mode` / `decisionModel` | `result.overallSource` (`assemble-gate.ts:166`); `decisionModelIdOf(caller)` (`route-decide.service.ts:934-938`) |
| `decidedBy.asked/notAsked` | `outcome.offered` keys; `outcome.questionCap` / `context.limited` (`route-decide.service.ts:812,832,839`) |
| card `do` | `result.roster[i].executor/model/tier/effort/effortCheck/taskKind` (`route-decide-result.schema.ts:201-226`) |
| `confidence.n` | selected `parts.sampleCount` (`score.ts:468,484`) via `plan.ranked` score (`assemble-gate.ts:124-126`) |
| `confidence.margin`, `fallbacks` | `plan.rankedByTotal` (`phase-plan.ts:125,269-281,338-363`) |
| `decidedBy` (card) | `resolution.source` (`phase-plan.ts:146-159`), `plan.spread.rotationChangedChoice/preferenceChangedChoice` (`spread.ts:61-74`), `parts.override` |
| `reviews` | `coverage` (new, built from `resolutions` + `args.phases[].reviews`, `route-decide-args.schema.ts:111-120`) |
| `report` | `row.taskKind` (`route-decide-result.schema.ts:219`), card `source` |
| `unavailable[]` | `plan.constraint.excluded` per phase (`hard-constraints.ts:100-118`), `gathered.lanes[].modelLimits` (`candidate.types.ts:33`) |
| `lanes[].limit/window/modelsAtLimit` | `LaneCandidate.limitState`, new `limitWindow` (adapter `route-namespace.builder.ts:109-138`), `modelLimits.pools[].state` (`route-candidate-source.port.ts:16-20`) |
| `warnings` limit/list | `limitEvidence.status` (`route-decide-result.schema.ts:88-103`), `gathered.models` status (`gather.ts:531,582,612`) |
| `recent-usage-limit` | `LaneCandidate.recentLimit` from `recentLimitOf` -> `deriveLaneLimitVerdict` (`@ptah-extension/shared`, TASK_2026_2405_c2fb) over port `recentLimitInputs` (A9) |
| `seed-unmatched` / `seed-stale` | `catalogReason` `gather.ts:277`; `stale` `capability-matrix.store.ts:602` |
| `evidence.cold/next` | card `n`; `plan.rankedByTotal` + `insideClosenessBand` (`ranking/closeness-band.ts:3-5`) |
| `usage` | `usageOf(tally)` (`preflight-answer.ts:111-118`) + `tally.unreported` |

## Integration architecture and quality

- Data flow: `handleRouteToolCall` parse (`route-tool-handlers.ts:236-237`) -> `route.decide` ->
  `runGate` (gather -> pass 1 -> coverage -> pass 2 -> `assembleGateResult` -> validate -> log) ->
  `commit` (route records + rotation, unchanged) -> `assembleDecisionBrief` -> validate ->
  `compactRouteWire` -> text. State: none new; `expiresAt` advisory.
- Boundaries/security: `detail` validated by zod at entry; `why` and warning `detail` built from ids,
  enums and numbers only (R6.9); request text and model output never copied.
- Failure/rollback: brief schema failure -> tool error (no partial brief); over budget after all rungs
  -> existing over-budget error; R21 port absent/rejected/timed out -> today's limit state. Rollback =
  revert the PR; no migration. Observability: decision-summary log unchanged
  (`reasons/decision-summary.ts:14-62`); trace mode is the audit path.
- Performance: no new model call; the only new I/O is B8's port read inside the existing gather
  deadline (`routing-constants.ts:46` unchanged). Maintainability: `LR` imports only
  shared/platform-core; brief code pure, one concern per file; `earlierAuthorsOf` deleted.
  Testability: reference fixture via `@ptah-extension/lane-routing/testing`; schema-compat tests in
  vscode-lm-tools (the only project that sees the spawn, session and outcome schemas).

## Test plan

1. **Size oracle** (`LR/brief/assemble-brief.size.spec.ts`): `referenceRouteBrief()` - 9 phases
   (plan, plan-review, architecture, architecture-review, design, design-review, implement, tests,
   code-review), lane states of context.md 17:05Z (codex near-limit weekly 91%; antigravity Claude/GPT
   pool at limit, Gemini unknown; kimi confirmed-room; grok, opencode no usage source; claude disabled;
   copilot/cursor/pi not installed; Anubis Code ptah-cli available), full UUID route id, complete
   fallback `do`. Assert `Buffer.byteLength(JSON.stringify(brief)) <= 12288`, and log the measured
   size in the assertion message.
2. **Brief shape** (`assemble-brief.spec.ts`): one card per input phase in order; brief has no
   `candidates/explanation/reason/excluded/reasons` (R1.1); trace = brief values + traces, deep-equal
   on brief keys (R1.2); `why.includes(confidence.decidedBy)` and `why.length <= 160` per card (R3);
   unavailable card why names counts; band examples incl. n=18 margin 8 unknown evidence -> high
   (R4.2) and determinism over two runs (R4.4); `unavailable[]` lists claude/copilot/cursor/pi once,
   antigravity absent and its cards carry `partial-limit` (R8); `lanes` codex phases 3 +
   `near-limit-concentration` (R9.4); `evidence.next` never a review phase (R10.2); `report`/`learn`
   (R11); `decidedBy.asked/notAsked` (R12.3).
3. **Schema compat** (`MCP/route-brief.contract.spec.ts`, imports
   `@ptah-extension/lane-routing/testing`): for every lane card and lane fallback,
   `AgentSpawnArgsSchema.safeParse({...do.args, task:'x'})` succeeds (R2.1); for child-session cards
   `SessionStartArgsSchema.safeParse({...do.args, task:'x', branch:'feat/x'})` (R2.2, synthetic card);
   for every chosen card `OutcomeReportArgsSchema.safeParse({...card.report, target:{agentId:'a'},
   paths:['x.md']})` (non-review) or `{...report, target:{agentId:'a'}, verdict:'approved'}` (review)
   succeeds (R11.3).
4. **Spawn path** (spawn-route-resolver spec): `do.args` + task resolves via the route with the
   card's `source`; a lane fallback on the same route resolves as `source:'pin'` without
   `policy-unjustified-pin` (R2.3); B8 adds: at-limit pin carries `pinned-at-limit` (R21.2).
5. **Reviewer family** (`hard-constraints.spec.ts`, `review-coverage.spec.ts`): plan=codex,
   implement=codex, tests=opencode, code-review no `reviews` -> forbids exactly {codex, opencode};
   with plan-review=grok and code-review `reviews:['implement','tests']` grok stays eligible (R7.4);
   `reviews:['later-phase']` -> no family + `reviews-ignored`; Anubis Code (`anthropic-api`) author
   forbids Claude subagent reviewer and the reverse (R7.7); pinned same-family reviewer ->
   `independence-weakened`, `needsDisclosedFallback` invariant still holds (R7.6).
6. **Compaction** (`route-tool-handlers.compaction.spec.ts`): trace ladder never removes a brief
   field and sets `traceOmitted` (R1.2/R1.4); a trace result whose brief alone exceeds the budget
   returns the over-budget error with no card `truncated` (R1.4); an expired deadline in trace mode
   drops traces and never cuts `fallbacks`/`warnings` (mode-aware guard); synthetic briefs: 40 phases / 32-char ids / 2 fallbacks
   fits untruncated; 75 phases fits with `truncated` on trailing cards; 100 phases / 64-char ids
   returns the over-budget error; no card ever loses `do` (R1.6).
7. **Args** (`route-decide-args.schema.spec.ts`, `route-tool-handlers.spec.ts`): `detail` with
   pre-flight and `detail:'full'` fail naming allowed values and stage (R1.3); flattened MCP input
   schema has one `detail` enum and still validates through zod (R20.2).
8. **Unchanged consumers** (R20.3): `route-decide.reminder-roster.spec.ts`,
   `route/route-record.registry.spec.ts`, `reasons/decision-summary.spec.ts` pass with only R13-R17
   expectation edits; `route-decide.gate.spec.ts` asserts route records equal for brief and trace calls.
9. **Parity sweep** (R20.4): each parity-inventory `keep`/`move` row is reachable with a named test.
   The three rows that had no named test before:
   - `tier` row (R2.5): `LR/brief/do-args.spec.ts` "no modelTier on non-Claude system CLI cards";
   - `confidence` row (R4.3): `LR/brief/confidence-band.spec.ts` "band ignores model confidence"
     (same plan with the proposal confidence 0.1 and 0.99 gives the same band);
   - runner-up row (R5.1): `LR/brief/fallbacks.spec.ts` "at least one fallback whenever two or more
     are eligible" (plus 1 eligible -> `[]` + `no-fallback`).
   B5 closes only when every parity `keep`/`move` row maps to a passing spec. The coordinator
   records this mapping in B5's batch report.

## Assumptions (each must be checked by the implementer)

| # | Assumption | Check |
|---|---|---|
| A1 | `effortCheck.expected` / `inList` identify "effort not sent natively" | open `EFFORT_DISPOSITIONS` in shared and `effortCheckOf` (`assemble-gate.ts:617-642`); use the disposition that `compile-reasons.ts:639-643` treats as not-in-native-list |
| A2 | A subagent candidate always resolves to a `subagent_type` | `SubagentCandidate.role` is optional (`candidate.types.ts:38-45`); when absent use the role gather assigns for `phaseKind` (read `candidatesForPhase` in `phase-plan.ts`) or mark the card `unavailable`-safe: never emit `subagent_type` empty |
| A3 | Likely no change: `orderScored` already copies spread `parts` (`phase-plan.ts:686`), and the spread writes `preference`/`override` into them (`spread.ts:148-153,169`) | spec the parts-sum invariant after `orderScored`; edit `phase-plan.ts:681-687` only if that spec fails |
| A4 | `scoreModelPool` swaps the limit part into `total` only | locate with `ptah_code_search_symbols "scoreModelPool"`; set `parts.limit` alongside |
| A5 | `SessionStartArgsSchema` accepts `model` and `effort` | open `MCP/session-tool-args.schema.ts:45-73`; drop unsupported keys from the child-session `do` |
| A6 | `ptah_agent_list` shows the window with the highest used percent | find the formatter that renders "weekly 91%" (grep `usedPercent`/`weekly` in vscode-lm-tools agent list tool) and reuse its selector so both surfaces agree |
| A7 | (withdrawn: R21 no longer reads outcome rows) | - |
| A9 | Name and location are settled (decisions.md D11): `deriveLaneLimitVerdict(input: LaneLimitEvidenceInput): LaneLimitVerdict` from `@ptah-extension/shared` (`SH/utils/lane-limit-evidence.ts`). Still assumed: (a) the merged signature equals the sibling plan's Component 1, which is under revision; (b) `engine.basis` `'windows'` for a known state and `'none'` for `unknown` is acceptable, because the engine wins when its state is known and the basis of a known state is never shown in the brief; (c) the host can read the per-lane outcomes and stop signals through the sibling's outcome reader and `status()` | before B8, open the merged `lane-limit-evidence.ts` and `utils/index.ts` export; if the input or output fields differ, adapt `recentLimitOf` and the port type only (the brief contract does not change); confirm (c) in the merged `agent.limits` builder |
| A8 | Pool keys are acceptable as `modelsAtLimit.models` | if pool keys are opaque, use pool label patterns from `MODEL_POOLS` (`route-namespace.builder.ts:124`) |

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| AD1 | Brief = pure projection of `GateResult` + runGate facts; `GateResult` stays internal/trace | rewrite assembler; project in MCP handler; project in service | internal consumers read `GateResult` (`route-decide.service.ts:484,677`, `:450-465`); handler lacks plans | yes |
| AD2 | Trace rows nest as `card.trace`; trace top-level fields flat | flat merge (sketch) | key collisions `confidence/source/reason` (`route-decide-result.schema.ts:218-223`) | yes |
| AD3 | Review family = `reviewFamilyOf` alias map (`anthropic-api`, `claude-cli` -> `claude`) inside `LR` | provider registry vendor field (none exists); per-model detection | `SH/utils/lane-family.ts:23,32-42`; provider ids `anthropic-api-lane-entry.ts:6`, `claude-cli-provider-entry.ts:26` | yes |
| AD4 | R16 by deleting the no-usage-source exception | shift all parts (+5 room) | smallest change meeting R16.1-2; LIMIT_ADJUST already ordered (`routing-constants.ts:39`) | yes |
| AD5 | R13 applied per pass; acceptance restated | merge passes | passes are separate requests (`route-decide.service.ts:573-600`) | yes |
| AD6 | `expiresAt` = 30-minute constant capped by near-limit `resetsAt` (open question in task-description) | limit freshness window | registry has no clock; per-lane freshness differs; constant is simplest to enforce in P2 | yes |
| AD7 | R21: `LR` calls `deriveLaneLimitVerdict` (`@ptah-extension/shared`) itself; an optional `RouteCandidateSource.recentLimitInputs` port only gathers outcomes and stop signals; batch B8 last | own derivation from matrix outcome rows (first draft); host adapter computes the verdict (previous draft) | orchestrator directive and sibling plan R2 ("must call `deriveLaneLimitVerdict` and not fork it"); D11; `LR` may import shared (`index.ts:1-9`), and the host owns the outcome/process reads | yes |
| AD8 | Pre-flight wire hides `option`; persisted calibration keeps labels; `isProposalLabel` distinguishes | persist decoded values | D6 keeps route-record contents; R18.3 satisfied by pattern | yes |
| AD9 | Reference fixture via `@ptah-extension/lane-routing/testing` | JSON golden read across projects | `/testing` precedent `tsconfig.base.json:25,149,172,267,289`; boundary-clean import | yes |
| AD10 | Compaction moves to `MCP/route-result-compaction.ts` | keep in handler | handler 257 lines mixing parse, call, compaction; brief rungs add a second concern | yes |
| AD11 | Row `score` schema widened to unbounded int | clamp total to 0-100 | clamping would break `score == total` (R15.1); preference can lift total above 100 | yes |
| AD12 | Fallback `on` is set by the primary's kind: lane primary `[at-limit, spawn-failed, spawn-refused, run-failed]`; non-lane primary `[spawn-failed, run-failed]`; the first fallback of a non-review card also gets `review-rejected`. This differs from the worked example: (1) the example gives `at-limit` only where the primary is near-limit or partially at limit, but the plan gives it to every lane primary; (2) the example's first lane fallback of plan/architecture/design-review omits `run-failed`; (3) the example never emits `review-rejected` | copy the example's per-card sets; derive `on` from the primary's limit state | R5.2a defines each trigger by what the agent observes for the primary. `at-limit` is observed at spawn time, and the R21 evidence shows a lane with no usage source that hit its limit after the decision. `spawn-refused` is a route-resolver refusal (`spawn-route-resolver.ts:62,268-317`), so only a lane primary can receive it. `run-failed` is observable for every primary. `review-rejected` is in the approved enum and R5.2a maps it, so leaving it out would make it dead. The example matches the table in the subagent-primary -> lane-fallback cell (design card `[spawn-failed, run-failed]`) | yes - one function `fallbacksOf`, one spec table |
| AD13 | R15/R16 code stays in B2. B2 also owns every R15/R16 expectation edit, in `route-off-golden.spec.ts`, `route-choice.spec.ts`, `route-decide.rank-for-spawn.spec.ts`, `route-decide.gate.spec.ts` and `phase-plan.spec.ts`. Later batches own those files in turn | move the R15/R16 code to B4 | the code and the spec changes it causes land in one batch, so B2's `--related` run is green. Moving the code to B4 would still break `route-decide.gate.spec.ts:494` (owned by B5), and it would split `score.ts` (R14 + R15 + R16) across two batches. Sequential reuse of a file already has a precedent here (B8). `compile-reasons.spec.ts` stays in B3: it uses hand-built parts and no scoring code | yes |
| AD14 | Trace-mode compaction never enters the brief-field rung (b); the deadline guard depends on the mode | one shared ladder | approved R1.4 ("not a brief with fields removed"); R1.6b is scoped to a brief | yes |

## Batches (file-disjoint)

Every batch: Required Skills: none. Lanes follow root CLAUDE.md: lanes run only `npx jest --config
<project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit
--project <tsconfig>`, `npx eslint <changed files>`; never `npm run verify`, `nx`, build or git. The
coordinator runs the subagent-batch commands shown.

### B1 - Contracts and constants (Component 1)
- Write set: `LR/contracts/decision-brief.schema.ts` (C), `LR/contracts/decision-brief.schema.spec.ts` (C),
  `LR/contracts/route-decide-result.schema.ts`, `LR/contracts/route-decide-args.schema.ts`,
  `LR/routing-constants.ts`, `LR/contracts/contracts.spec.ts`, `LR/contracts/route-decide-args.schema.spec.ts`,
  `libs/backend/lane-routing/src/index.ts`.
- Read set: `route-decide-result.schema.ts:1-360`; `route-decide-args.schema.ts:60-142`; `routing-constants.ts:1-80,230-259`; `hard-constraints.ts:47-57`.
- Contract: C1, C2, C3, constants.
- Verify: `npm run verify -- --related -p @ptah-extension/lane-routing`; `npm run verify -- -t lint,typecheck -p @ptah-extension/lane-routing`.
- Acceptance: R1.3, schema invariants for R3.2, R7.6, R8.1, R1.1 (schema level).

### B2 - Ranking fixes (Component 2) - depends B1
- Write set: `LR/ranking/review-family.ts` (C) + spec, `LR/ranking/score.ts`, `LR/ranking/choice.types.ts`,
  `LR/ranking/hard-constraints.ts`, `LR/pipeline/tier-effort-policy.ts`, specs `LR/ranking/score.spec.ts`,
  `LR/ranking/score-choice.spec.ts`, `LR/ranking/hard-constraints.spec.ts`, `LR/ranking/spread.spec.ts`,
  `LR/pipeline/tier-effort-policy.spec.ts`; and R15/R16 expectation edits only (AD13) in
  `LR/pipeline/route-off-golden.spec.ts`, `LR/pipeline/route-choice.spec.ts`,
  `LR/route-decide.rank-for-spawn.spec.ts`, `LR/route-decide.gate.spec.ts`, `LR/pipeline/phase-plan.spec.ts`.
  B4 and B5 own those files later, one batch at a time.
- Before editing, the B2 lane runs the five specs above against its R15/R16 change (focused jest)
  and edits only the expectations that change moves. The batch report lists each edited expectation
  against its R15/R16 row in the Selection-fixes table.
- Read set: `score.ts:130-548`; `hard-constraints.ts:120-260`; `tier-effort-policy.ts:29-141`; `spread.ts:120-230`; `SH/utils/lane-family.ts:1-45`.
- Verify: as B1 (same project).
- Acceptance: R7.7, R14.1-14.6, R15.2-15.4, R16.

### B3 - Data plumbing (Component 4) - depends B1; parallel with B2
- Write set: `LR/matrix/capability-matrix.store.ts`, `LR/pipeline/gather.ts`, `LR/route-candidate-source.port.ts`,
  `LR/ranking/candidate.types.ts`, `LR/pipeline/model-call.ts`, `LR/pipeline/preflight-answer.ts`,
  `LR/reasons/compile-reasons.ts`, specs `gather.spec.ts`, `model-call.spec.ts`, `preflight-answer.spec.ts`,
  `compile-reasons.spec.ts`, matrix store spec.
- Read set: `capability-matrix.store.ts:140-170,590-660`; `gather.ts:80-110,240-300,520-620`; `model-call.ts:200-260,330-440`; `preflight-answer.ts:1-184`.
- Verify: as B1.
- Acceptance: R18.2-18.3, R19, R10.3 inputs.
- Note: B2 and B3 both live in `@ptah-extension/lane-routing`, and project-wide `tsc` sees both
  lanes' files. The coordinator therefore runs no project check (`--related` or
  `-t lint,typecheck`) for B2 or B3 while either lane is still editing. It runs one combined inner
  loop for B2+B3 after both lanes are idle (CLAUDE.md: no check while a lane edits that project).
  Inside each lane, focused checks (`--runTestsByPath` on that lane's own specs) are allowed.

### B4 - Pipeline fixes (Component 3) - depends B2, B3
- Write set: `LR/pipeline/review-coverage.ts` (C) + spec, `LR/pipeline/question-order.ts` (C) + spec,
  `LR/pipeline/phase-plan.ts`, `LR/pipeline/phase-resolve.ts`, `LR/pipeline/assemble-gate.ts`,
  `LR/pipeline/model-refine.ts` (comment only), specs `phase-plan.spec.ts`, `assemble-gate.spec.ts`,
  `assemble-gate.trace.spec.ts`, `model-refine.spec.ts`, `LR/pipeline/live-model-options.spec.ts`
  (`earlierAuthorsOf` use at `:7,143` -> `reviewCoverageOf`), `LR/route-decide.rank-for-spawn.spec.ts`
  (R14.7 case; its R16 expectation was already changed in B2). `route-choice.spec.ts` and
  `route-off-golden.spec.ts` moved to B2 (AD13).
- `earlierAuthorsOf`: B4 moves both spec callers (`phase-plan.spec.ts:12,28`,
  `live-model-options.spec.ts:7,143`) to `reviewCoverageOf`, and keeps the export, because
  `route-decide.service.ts:595` (B5) still calls it. B5 deletes it.
- Read set: `phase-plan.ts:100-170,190-370,380-540,620-700`; `phase-resolve.ts:1-149`; `assemble-gate.ts:85-300,600-806`; `model-refine.ts:170-210`; `route-decide.service.ts:300-400,508-690,790-843`.
- Note: `route-decide.service.ts` edits for R7/R13 wiring belong to B5 (single owner of that file);
  B4 exports `reviewCoverageOf`, `byStakes`, `stakesOf` and tests them as units.
- Verify: as B1.
- Acceptance: R7.1-7.4 (unit), R13.1 (unit), R14.7, R15.1, R17, R18.1 (gate rows).

### B5 - Brief assembler + service wiring (Component 5) - depends B4
- Write set: `LR/brief/*.ts` (C, incl. specs and `__fixtures__/reference-route.ts`),
  `libs/backend/lane-routing/src/testing/index.ts` (C), `LR/route-decide.service.ts`,
  `LR/route-decide.gate.spec.ts`, `LR/route-decide.preflight.spec.ts`, `LR/route-decide.reminder-roster.spec.ts`
  (expectation edits only), `libs/backend/lane-routing/src/index.ts`, `tsconfig.base.json`,
  `LR/pipeline/phase-plan.ts` (only to delete `earlierAuthorsOf` once the service no longer calls it).
- Read set: `route-decide.service.ts:186-260,440-700,790-870,930-942`; C1; `spread.ts:61-74`; `closeness-band.ts:1-5`; `task-description.md:686-870` (worked example).
- Verify: as B1, plus `npm run verify -- -t lint,typecheck -p @ptah-extension/vscode-lm-tools,@ptah-extension/rpc-handlers`
  (consumers of `RouteDecideService` types).
- Acceptance: R1.1, R1.2, R1.5, R2.1-2.2, R2.4-2.5, R3, R4, R5, R6, R7.2a/7.5/7.6, R8, R9, R10, R11.1-11.2,
  R12, R13 wiring (R13.1-13.4 end to end), R20.3, R20.4 for the brief rows (test plan 9: the three
  named parity specs pass, and every parity `keep`/`move` row is mapped to a spec).

### B6 - MCP surface (Component 6) - depends B5
- Write set: `MCP/route-result-compaction.ts` (C), `MCP/route-brief.contract.spec.ts` (C),
  `MCP/route-tool-handlers.ts`, `MCP/route-tools.ts`, `MCP/tool-description.builder.ts`,
  `namespace-builders/route-namespace.builder.ts` (R9.2 window), specs `route-tool-handlers.spec.ts`,
  `route-tool-handlers.compaction.spec.ts`, spawn-route-resolver spec (R2.3 tests only; the source
  is unchanged in B6), route-namespace builder spec. The R21.2 source files
  (`spawn-route-resolver.ts`, `protocol-dispatcher.ts`, `agent-tool.dispatcher.ts`,
  `SH/types/agent-process.types.ts`) belong to B8 only.
- Read set: `route-tool-handlers.ts:1-257`; `route-tools.ts:1-133`; `tool-result-budget.ts:90-110`; `spawn-route-resolver.ts:190-338`; `route-namespace.builder.ts:100-160`; `agent-spawn-args.schema.ts:87-138`; `session-tool-args.schema.ts:45-73`; `lane-outcome.schema.ts:15-44`.
- Verify: `npm run verify -- --related -p @ptah-extension/vscode-lm-tools,@ptah-extension/shared`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/vscode-lm-tools,@ptah-extension/shared,ptah-electron`.
- Acceptance: R1.3 (MCP), R1.4, R1.6, R2.1/2.2 safeParse, R2.3, R9.2, R11.3, R20.2.

### B7 - Skills and docs (Component 7) - depends B5 (contract frozen); parallel with B6
- Write set: `.claude/skills/orchestration/SKILL.md`, `.claude/skills/orchestration/references/lane-assignment.md`,
  `.claude/skills/agent-lanes/SKILL.md`, `plugins/ptah-core/skills/orchestration/SKILL.md`,
  `plugins/ptah-core/skills/orchestration/references/lane-assignment.md`, `plugins/ptah-core/skills/agent-lanes/SKILL.md`.
- Read set: `.claude/skills/orchestration/SKILL.md:30-50,165-180`; `lane-assignment.md:25-75,155-200`; `agent-lanes/SKILL.md:40-90` (both copies; agent-lanes hunks `142-145`, `366-373` stay as they are); C1.
- Verify: `diff` of orchestration/lane-assignment pairs is empty; the agent-lanes pair differs only in
  the two pre-existing hunks; grep from component 7 acceptance.
- Acceptance: R20.1, backward-compat rule 5.

### B8 - Recent usage-limit evidence (Component 8, R21) - LAST; depends B5, B6 and the merged PR of TASK_2026_2405_c2fb
- Write set: `LR/route-candidate-source.port.ts`, `LR/pipeline/recent-limit.ts` (C) + spec,
  `LR/ranking/candidate.types.ts`, `LR/pipeline/gather.ts`,
  `LR/brief/warnings.ts`, `namespace-builders/route-namespace.builder.ts`, `MCP/spawn-route-resolver.ts`,
  `MCP/protocol-dispatcher.ts`, `mcp-stdio/agent-tool.dispatcher.ts`, `SH/types/agent-process.types.ts`,
  specs `LR/pipeline/gather.spec.ts`, spawn-route-resolver spec, route-namespace builder spec.
  (Reuses files of B3/B5/B6 sequentially; file-disjoint in time because it starts after them.)
  Never written: `SH/utils/lane-limit-evidence.ts` and `SH/utils/index.ts` (the sibling task owns
  them; B8 imports `deriveLaneLimitVerdict` and its types only).
- Read set: merged `SH/utils/lane-limit-evidence.ts` + `SH/utils/index.ts` export and the merged
  `agent.limits` `includeLocalEvidence` builder (A9); `route-candidate-source.port.ts:1-52`; `gather.ts:240-300`; `route-namespace.builder.ts:100-160`; `spawn-route-resolver.ts:300-338`; `protocol-dispatcher.ts:1460-1570,1720-1735`; `agent-tool.dispatcher.ts:500-590,650-660`; `SH/types/agent-process.types.ts:530-560,680-690`.
- Contract excerpt: component 8 (port method `recentLimitInputs`, `recentLimitOf` calling
  `deriveLaneLimitVerdict`, `SpawnRoutingWarning`).
- Off-limits: auth-providers quota readers/ledger, shared plan-limit types/utils, acp-runtime,
  agent-sdk provider-session, usage-analytics.
- Verify: `npm run verify -- --related -p @ptah-extension/lane-routing,@ptah-extension/vscode-lm-tools,@ptah-extension/shared`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/lane-routing,@ptah-extension/vscode-lm-tools,@ptah-extension/shared,ptah-electron`.
- Acceptance: R21.1 (10-minute-old usage-limit verdict, no usage source -> card `recent-usage-limit`,
  band low), R21.2, R21.3.

## Risks and rollback

| Risk | Mitigation |
|---|---|
| R16 shifts picks toward confirmed-room lanes and away from no-usage-source lanes (grok/opencode lose 5) | explicit expected-pick updates in golden/choice specs; `limit-unknown` warning keeps the fact visible; reversible (AD4) |
| R14 raises effort/cost on near-limit lanes | `near-limit`/`effort-below-policy` warnings; P2 optimizer |
| Brief over 12,288 B with long model ids | size spec prints the measured size; `why` qualifiers are optional and dropped first |
| Stale skills read removed fields | B7 ships in the same PR; grep acceptance on six files |
| `reviewFamilyOf` misses a provider that serves Claude models (e.g. a router) | alias map is one constant; P3 measures catch-rate per family |
| TASK_2026_2405_c2fb PR not merged, or the merged `deriveLaneLimitVerdict` signature or rules differ from its plan (it is under revision) | B8 is last and isolated; P1 ships without R21 only if the user accepts; adapt `recentLimitOf` and the port's input type, never the brief contract and never a forked rule |
| Off-limit areas with another session's uncommitted work | no batch writes `libs/backend/auth-providers` quota/ledger, shared plan-limit types/utils, `acp-runtime`, agent-sdk provider-session, `usage-analytics` |
Rollback: revert the PR; no storage, migration or route-record change.

## Team-leader handoff

- Recommended executors: B1-B5 backend-developer (pure TypeScript/zod in `lane-routing`, tightly
  coupled contracts - keep on one executor family for consistency); B6 and B8 backend-developer (MCP host
  wiring; B8 only after TASK_2026_2405_c2fb merges); B7 technical-content-writer or backend-developer (prompt contracts must match C1 exactly).
- Complexity: HIGH - 30+ files across 3 projects, five behavioural changes that move existing picks,
  and a new public contract.
- Dependencies and ordering: B1 -> {B2, B3} -> B4 -> B5 -> {B6, B7} -> B8 (B8 also waits for the merged PR of TASK_2026_2405_c2fb; nothing else waits for B8).
- Parallel-safe work: B2 and B3 (file-disjoint, same project; one combined project check after both
  lanes are idle, see B3 note); B6 and B7.
- Files affected: the union of the B1-B8 write sets (CREATE files marked `(C)`); REWRITE - none.
  Never written: `libs/backend/auth-providers` quota readers/ledger, shared plan-limit types/utils,
  `acp-runtime`, agent-sdk provider-session, `usage-analytics` (another session's uncommitted work).
- Verification points: every Assumption A1-A9 resolved before its batch closes; `earlierAuthorsOf`
  has no remaining reference; `GateResultSchema` consumers (`ptah_lsp_references`) still compile;
  commands per batch above; CI runs the full gate after push.
