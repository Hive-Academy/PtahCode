# Plan part AB - TASK_2026_2354_d7a8 (workstreams A and B)

> Evidence rows already verified in `implementation-plan.md` are cited by file:line and not
> re-verified here. Batch sizes and the open checks were completed by the orchestrator
> (decisions.md D18).

## Design

### R1 automatic selection: model-free `rankForSpawn` (lane-routing)
- Verified: `decideGate` (`route-decide.service.ts:284-427`) opens the caller and gathers in
  parallel (`:295-311`); `dispatchMode({kind:'unset'})` returns `'ranking'`
  (`pipeline/phase-plan.ts:365-369`), and `runPass` sends nothing in `'ranking'` mode
  (`route-decide.service.ts:568`, `:578-582`). So a gate run with a fixed `{ kind: 'unset' }`
  caller is deterministic ranking with zero decision-model requests.
- Change (MODIFY `libs/backend/lane-routing/src/lib/route-decide.service.ts`): extract the
  body of `decideGate` into `private async runGate(args, source, started, deadline, ioDeadline,
  caller: Promise<OpenedCaller>, record: RouteRecordOptions)`. `decideGate` passes
  `this.openCaller(ioDeadline)`; new public `rankForSpawn` passes
  `Promise.resolve({ kind: 'unset' })`. `openCaller`/`DecisionCaller` are never touched on the
  spawn path (AC1 spy seam: `deps.seams.systemOne` and `DecisionCaller.openCaller`).
- `rankForSpawn` builds `GateArgs` itself: `stage:'gate-0.1'`, `request` = spawn task cut to
  8000 chars (schema max, `contracts/route-decide-args.schema.ts:78`), `taskType` and `depth`
  from `input.calibration` when present else `'FEATURE'`/`'Partial'` (enums
  `task-spec.types.ts:25`, `route-decide-args.schema.ts:7`), one phase
  `{ id: 'spawn', kind: input.phaseKind ?? 'implement', role? }` (R1 default), `pins` =
  `[{ phaseId:'spawn', executor: pin }]` for R2, `preferences` omitted (R31 boost already comes
  from `candidate.preferredRank`, evidence row `preference-match.ts:66-110`). Validate through
  `RouteDecideArgsSchema` (same as `decide`, `:180-183`).
- Lane-only pool, filtered BEFORE planning (Serious 3). `candidatesForPhase`
  (`pipeline/candidate-tools.ts:107-127`) always adds a phase subagent (`:119-122`) and may add
  `child-session` (`:112-118`). `runGate` gains internal `laneOnly: boolean` (not in
  `RouteDecideArgsSchema`) passed to `candidatesFor` (`phase-plan.ts:518-520`), which then
  filters `c.kind === 'lane'`. Planning, assembly, trace and stored roster see lanes only, so
  the stored lane is the returned lane. `decide`/`decideGate` pass `laneOnly: false`.
- Alternative: highest `total` in the chosen row's `candidates` trace
  (`route-decide-result.schema.ts:124-137`, `assemble-gate.ts:614`/`:739`) with
  `disposition === 'ranked'` and `limitEvidence?.state !== 'at-limit'` (R7); else `null`.
- Calibration (Serious 4): `input.calibration` given (even all-null) is copied verbatim; only
  `undefined` builds it from `args` plus `PreflightReuseCache.get(input.callerSessionId, ...)`.
- Record: `this.routeRecords.store(routeId, roster, null, { calibration })`; no rotation write
  (keeps `:414-422` semantics).
- Pin held (Blocking 2): `hard-constraints.ts:302-310` excludes an at-limit pin. When
  `input.pin` is in the roster but not the chosen row, return `pin-held` (facts from the pin
  roster row, `source:'pin'`, stored like `chosen`), never `unavailable`. The resolver treats
  it as `chosen`, so the named target reaches `evaluateSpawnLimitGate`
  (`protocol-dispatcher.ts:1459-1479`): refused without `force`, spawned with it, never
  substituted. Pin not in the roster -> `unavailable` (`unknown lane <id>`).
- Failure: unpinned, no eligible lane -> `unavailable` (no throw); schema failure -> throws
  `schemaError` like `decide`. Deadline `ROUTE_DEADLINE_MS['gate-0.1']` capped by
  `input.deadlineAtMs`.

### R7/R10/R11 reminder route producer: `rankReminderRoster` (lane-routing, Blocking 1)
- `rankReminderRoster(input, source): Promise<RouteRef | null>`: one `runGate` with the fixed
  `{ kind: 'unset' }` caller (zero decision-model requests), `laneOnly: true`, the six
  `REMINDER_PHASES` in fixed order p1-p6, `taskType`/`depth` from `input`, request cut to 8000.
- Result: one shared `routeId`; `laneLabel` = the phase's chosen lane, or `null` when absent or
  at-limit; `lanes` = distinct ranked lane ids, at-limit excluded.
- Record: `store(routeId, roster, null, { sessionId, calibration })` -> session-pinned map
  (R32), removed by `clearRouteRecords(sessionId)` / `clearRouteRecords()` (CE calls).
- Failure: schema error, deadline (`gate-0.1` cap) or empty pool -> `null`, never throws;
  part C formats without a route (`plan-part-c.md:119-120`). No rotation write.

### R2 pin, R32 route/mismatch/resume (vscode-lm-tools dispatcher)
CREATE `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts`,
one function `resolveSpawnRoute(input, deps): Promise<SpawnRouteResolution>`, called in the
`ptah_agent_spawn` case after parse and BEFORE `spawnRequestTarget(spawnArgs)`
(`protocol-dispatcher.ts:1400`), so the limit gate sees the chosen lane. Order:
1. `resume_session_id` set -> `deps.resumeRecord(resumeSessionId, cli?)` (new optional port,
   below). Lane = record lane (no rerank). Facts: record `routeFacts` if its route id still
   resolves (`spawnFacts`), else `rankForSpawn({ task: spawnArgs.task, pin: recordLane, sourceOverride:
   record.routeFacts?.source ?? 'pin', callerSessionId, calibration:
   record.routeFacts?.calibration ?? null })` for a fresh route reference. No record and no
   `cli`/`ptahCliId` -> deterministic tool error before process start.
2. `route` set -> `routeReader.spawnFacts(routeId, phaseId)`. `null` -> tool error
   `Unknown or expired route <routeId>/<phaseId>; call ptah_route_decide again or spawn
   without route.` before `beginSpawn`. Named lane absent -> lane = facts.laneId (route-only).
   Named lane equals facts.laneId -> use facts. Named lane differs -> pin path (3) with new
   facts (`source: 'pin'`) and `calibration: facts.calibration ?? null` forwarded from the
   route record.
3. `cli` or `ptahCliId` set -> `rankForSpawn({ task: spawnArgs.task, pin, callerSessionId,
   calibration })` (`calibration` = the route record value on a mismatch from step 2, else `null`). `chosen` or
   `pin-held` (ranked lower, at-limit, or otherwise ineligible; R25) both keep the pin with
   `source:'pin'` facts and the best eligible alternative; at-limit stays the gate's job (R8).
4. none -> `rankForSpawn({ task: spawnArgs.task, phaseKind: phase?.kind ?? taskKind ??
   'implement', callerSessionId, calibration: null })`. Unavailable -> tool error listing the reason; no silent auto-detect.
- Output sets `spawnArgs.cli`/`ptahCliId` (a `cli: 'ptah-cli'` row maps to `ptahCliId`) and
  passes `routeFacts` and `alternative` forward. `model`, `modelTier`, `effort` from the caller
  are never replaced (R2).
- Transport: the dispatcher cannot set host-only `routeFacts` through `spawnRequest` because
  the namespace strips caller `routeFacts` (`agent-namespace.builder.ts:764`). Replace that
  strip + the lines 542-556 lookup with a host-resolved channel: add
  `readonly hostRouteFacts?: RouteSpawnFacts` read from an `AsyncLocalStorage` set by the
  dispatcher (pattern: `agentSpawnTiming.run(namespaceTiming, ...)` at
  `protocol-dispatcher.ts:1481`). Assumption: `agentSpawnTiming` is an AsyncLocalStorage
  (`agent-namespace.builder.ts:440` uses `.getStore()`); reuse the same mechanism as a second
  store `spawnRouteContext` in the same module. Namespace callers outside MCP (execute_code)
  keep the old route-match lookup as fallback.
- Resume port: AB3 declares in `AgentNamespace` (`code-execution/types.ts`, next to `limits`
  at `:356-359`) `resumeRecord?: (cliSessionId: string) => Promise<ResumeLaneRecord | null>`
  with `ResumeLaneRecord { cli; ptahCliId?; routeFacts: RouteSpawnFacts | null }`. AB4
  implements it in `agent-namespace.builder.ts`, backed by a new `AgentProcessManager` method
  returning the latest record from `laneRecordsForSession` (`cli-agent-runtime/.../
  lane-restore.ts:13`, used at `agent-process-manager.service.ts:1168`). Port absent -> the
  resolver treats it as "no record".

### R3/R5 facts on every successful spawn
- Process manager stamps effective values: at `agent-process-manager.service.ts:1427` (and the
  Ptah CLI meta path `:1816`) write `routeFacts: { ...request.routeFacts, model: resolvedModel
  ?? request.routeFacts.model, effort: laneEffort.effort ?? request.routeFacts.effort }`
  (`resolvedModel` `:1405`, `laneEffort` `:1411`). The router model is never sent as an
  override: saved lane settings win, explicit overrides stay authoritative.
- `SpawnAgentResult.routing` (B0) echoes the stamped facts so the reply reports the effective
  model (return sites: Open questions).

### R31 host source wins
- `lane-completion-outcome.ts:115` becomes `routeFacts?.source ?? info.routingSource ??
  'not-routed'`. The namespace forwards `routingSource: routeFacts.source` when facts exist
  (`agent-namespace.builder.ts:646`). Caller `routingSource` is still accepted (schema
  `agent-spawn-args.schema.ts:118`) and used only when no facts exist.

### R32 record lifetime and routing reset (registry)
- `RouteRecordRegistry` (`route/route-record.registry.ts:11-40`) gets a second map
  `sessionRoutes: Map<sessionId, Map<routeId, phases>>` exempt from FIFO eviction, written when
  `store(..., { sessionId })` is called (reminder routes, part CE), plus `clearSession(id)` and
  `clearAll()`. `spawnFacts` reads session map first, then FIFO. `clearRouteRecords(id?)`
  is called by part CE on session end and routing reset.

### R4 compact result
- `formatAgentSpawn` (`mcp-response-formatter.ts:1853`) appends at most 3 lines when
  `routing` is passed: `Routing: <laneId> (<source>) model <model> effort <effort>`,
  `Route: <routeId>/<phaseId>`, `Alternative: <laneId> (<total>)` or `Alternative: none`.
  No trace, no candidate list.

### B limit state (R6, R7, R8)
- Exact change in `route-namespace.builder.ts:96-109`: call
  `agent.limits?.(rows, { allowCliFallback: true })` and map
  `state: effectiveLaneState(entry, now())` (import from `../mcp-core/agent-limit.formatter`,
  `:243-249`); add optional `now: () => number = Date.now` parameter to
  `buildRouteCandidateSource`. `limitKey` keeps Ptah CLI identity by `ptahCliId` (`:85-88`).
  `undefined` from `limits` stays `null` evidence = `unknown` (`LIMIT_ADJUST` unknown -5), never
  room. `force` and `agent-spawn-limit-gate.ts:153-189` are unchanged: after resolution the gate
  sees a named target, so an unforced at-limit pin is refused and never substituted.

## Batch 0 contracts (part AB)

```ts
// libs/shared/src/lib/types/agent-process.types.ts (public: @ptah-extension/shared)
export interface RouteCalibration {            // R33, explicit nulls
  readonly taskType: TaskType | null;          // gate args or R30 rule value. TaskType = the TASK_TYPES union (task-spec.types.ts:25-35), as GateArgs.taskType (route-decide-args.schema.ts:79)
  readonly depth: 'Full' | 'Partial' | 'Minimal' | null;
  readonly proposalTaskType: string | null;    // latest pre-flight answer
  readonly proposalDepth: string | null;
  readonly proposalConfidence: number | null;
}
export interface RouteSpawnFacts {             // existing fields kept (:503-512)
  /* ...routeId, phaseId, laneId, model, effort, source, decisionModel, proposalConfidence */
  readonly calibration?: RouteCalibration | null; // optional in B0 so route-record.registry.ts:19-28
}                                                // still type-checks; AB2b always writes it
export interface SpawnRoutingSummary {
  readonly facts: RouteSpawnFacts;
  readonly alternative: { readonly laneId: string; readonly total: number | null } | null;
}
export interface SpawnAgentResult { /* existing */ readonly routing?: SpawnRoutingSummary; }

// libs/backend/lane-routing/src/lib/route-spawn.types.ts (export from lane-routing index.ts)
export interface RankForSpawnInput {
  readonly task: string;
  readonly phaseKind?: (typeof PHASE_KINDS)[number];   // default 'implement'
  readonly pin?: string;                               // cli id or ptahCliId
  readonly sourceOverride?: RouteSpawnFacts['source']; // resume keeps the record's source
  readonly callerSessionId?: string;                   // dispatcher session id
  readonly calibration?: RouteCalibration | null;      // given -> copied verbatim (resume)
  readonly deadlineAtMs?: number;
}
type SpawnPick = { readonly facts: RouteSpawnFacts;
  readonly executor: { readonly cli?: string; readonly ptahCliId?: string };
  readonly alternative: SpawnRoutingSummary['alternative'] };
export type RankForSpawnResult =
  | ({ readonly kind: 'chosen' } & SpawnPick)
  | ({ readonly kind: 'pin-held'; readonly reason: 'at-limit' | 'ranked-lower' | 'ineligible' }
      & SpawnPick)                                     // pin kept; limit gate decides
  | { readonly kind: 'unavailable'; readonly reason: string };
export const REMINDER_PHASES = [['p1','plan'],['p2','implement'],['p3','review'],
  ['p4','research'],['p5','tests'],['p6','docs']] as const;
export interface RankReminderInput {
  readonly sessionId: string; readonly request: string;
  readonly taskType: TaskType; readonly depth: 'Full' | 'Partial' | 'Minimal';
  readonly calibration: RouteCalibration | null; readonly deadlineAtMs?: number;
}
export interface RouteRef {                            // replaces part C's local copy
  readonly routeId: string;
  readonly phases: ReadonlyArray<{ readonly phaseId: string; readonly kind: string;
    readonly laneLabel: string | null }>;
  readonly lanes: readonly string[];                   // at-limit lanes excluded
}
// RouteDecideService.rankForSpawn(input, source): Promise<RankForSpawnResult>;
// RouteDecideService.rankReminderRoster(input: RankReminderInput, source): Promise<RouteRef | null>;
// RouteDecideService.clearRouteRecords(sessionId?: string): void;
```
`calibration` is optional-nullable in B0 (Blocking 4); every AB2a/AB2b writer states it
explicitly (`null` when unknown) and the AB2b registry spec asserts the key is present (AC11).
Part C-1 imports `RouteRef` from `@ptah-extension/lane-routing` (rpc-handlers already imports
that barrel, `host-routing.coordinator.ts:51`). Calibration source for
gate routes: `args.taskType`/`args.depth`; proposal from the session's latest pre-flight
answer (`pipeline/preflight-answer.ts:150-164`) via `PreflightReuseCache.get(sessionKey, ...)`
(`route-decide.service.ts:197-200`). Assumption: the cache holds the latest answer per session;
part CE confirms for reminder routes.

## Batches (lane-1)

All lane verify commands: `npx jest --config <project>/jest.config.ts --runInBand
--coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`,
`npx eslint <files>`.

Context weight: estimate = characters / 3.6 + 10% over the read ranges (not measured). Large
files are read by listed range only.

| Batch | Estimated weight |
| --- | --- |
| AB0 | ~4,000 |
| AB1 | ~2,300 (below target; kept separate because it can start at once after AB0) |
| AB2a | estimate ~5,000 (AB2's ~6,200 read ranges minus the registry, plus `candidate-tools.ts:107-127`; same chars/3.6 method) |
| AB2b | estimate ~3,500 (registry 40 lines + `route-decide.service.ts` gate entry points; same method, not measured) |
| AB3 | ~3,800 plus the new resolver, its spec and the formatter spec range |
| AB4 | ~5,400 plus the resume-port lines (estimate, not measured) |

- **AB0 contracts** (deps: none). Write: `libs/shared/src/lib/types/agent-process.types.ts`,
  `libs/backend/lane-routing/src/lib/route-spawn.types.ts`, `libs/backend/lane-routing/src/
  index.ts`. Read: `agent-process.types.ts:498-675` only (`RouteSpawnFacts` 503,
  `SpawnAgentRequest` 514, `SpawnAgentResult` 646). Covers AC11 types. Verify: tsc
  `libs/shared/tsconfig.lib.json`, `libs/backend/lane-routing/tsconfig.lib.json`.
- **AB1 B limit state** (deps AB0). Write: `route-namespace.builder.ts`, its spec. Read:
  `route-namespace.builder.ts:60-140`, `agent-limit.formatter.ts:215-249`. Covers AC3,
  "at-limit chosen" row. Verify: jest `libs/backend/vscode-lm-tools/jest.config.ts` spec
  `.../namespace-builders/route-namespace.builder.spec.ts`; tsc
  `libs/backend/vscode-lm-tools/tsconfig.lib.json`.
- **AB2a rankForSpawn + lane-only plan + registry store** (deps AB0; 5 writes, 1 project).
  Write: `route-decide.service.ts`, `pipeline/phase-plan.ts` (`candidatesFor` `laneOnly`
  filter only), new `route-decide.rank-for-spawn.spec.ts`, `route/route-record.registry.ts`
  (the fourth `store` argument and the explicit `calibration` write only; the signature today
  is at `route-record.registry.ts:14`), `route/route-record.registry.spec.ts` (store with
  calibration). Read: `route-decide.service.ts:152-435,
  556-606`, `phase-plan.ts:365-369,518-560`, `candidate-tools.ts:107-127`,
  `route-decide-result.schema.ts:124-250`. Spec: default implement, boost, 0 decision calls; no
  subagent/child-session in trace or record; stored lane === returned lane; at-limit pin ->
  `pin-held` (not `unavailable`); unknown pin -> `unavailable`; given null-field calibration
  copied verbatim; `callerSessionId` keys the pre-flight read. Verify: jest lane-routing that
  spec + `route-decide.service.spec.ts` (decide unchanged); tsc lane-routing.
- **AB2b session records + rankReminderRoster** (deps AB2a; 4 writes, 1 project). Write:
  `route-decide.service.ts` (`rankReminderRoster`, `clearRouteRecords`),
  `route/route-record.registry.ts` (session map, `clearSession`, `clearAll`; the `store`
  argument and the `calibration` write already exist from AB2a), `route/route-record.registry.spec.ts`, new
  `route-decide.reminder-roster.spec.ts`. Specs: all six phases p1-p6 in order with one shared
  `routeId`, 0 decision calls; at-limit lane -> `laneLabel: null` and absent from `lanes`;
  record stored with `{ sessionId, calibration }` and readable by `spawnFacts`; FIFO
  eviction keeps session records; `clearRouteRecords(id)` removes only that session,
  `clearRouteRecords()` removes all; empty pool / deadline -> `null`. Verify: jest lane-routing
  those specs; tsc lane-routing.
- **AB3 resolver + dispatcher + reply** (deps AB1, AB2b; 6 writes, 1 project). Write: new
  `mcp-core/spawn-route-resolver.ts` + spec, `protocol-dispatcher.ts` (spawn case only),
  `mcp-response-formatter.ts` (`formatAgentSpawn` only, lines 1853-1902),
  `mcp-core/mcp-response-formatter.spec.ts` (new `formatAgentSpawn` describe block),
  `code-execution/types.ts` (spawn signatures 325-350 and `resumeRecord` port at 356-359).
  Read: `protocol-dispatcher.ts:1352-1500,1622-1664`, `agent-spawn-limit-gate.ts:140-195`.
  Resolver spec: route-only/mismatch/unknown; pins; `pin-held` at-limit refused without
  `force`, spawned with `force`, spawned lane === pin (no substitution) through the real
  `evaluateSpawnLimitGate`; resume with expired route passes `callerSessionId` and the record
  calibration and keeps explicit `null` proposal fields; port absent -> "no record". Formatter
  spec (R4): at most 3 routing lines, exact `Routing:`/`Route:`/`Alternative:` text,
  `Alternative: none`, and no `candidates`, `trace`, `disposition` or score list in output;
  no routing lines when `routing` is absent. Verify: jest vscode-lm-tools resolver spec,
  `mcp-response-formatter.spec.ts`, `agent-spawn-limit-gate.spec.ts`,
  `agent-spawn-limits.transport.spec.ts`; tsc vscode-lm-tools.
- **AB4 namespace + process manager facts + resume port** (deps AB3; 5 writes, 2 projects).
  Write: `agent-namespace.builder.ts` (implements `AgentNamespace.resumeRecord`), its spawn
  spec, `agent-process-manager.service.ts` (latest-lane-record method + stamped facts),
  `lane-completion-outcome.ts` + spec. Read: `agent-namespace.builder.ts:420-460,540-560,
  640-650,755-780`, `agent-process-manager.service.ts:1160-1175,1395-1430,1800-1825`,
  `lane-completion-outcome.ts:55-118`. Covers AC1 resume + source precedence (spec: resume
  record returns lane, source and calibration; unknown session -> `null`), AC2 antigravity
  effective model, R3 row. Verify: jest vscode-lm-tools and
  `libs/backend/cli-agent-runtime/jest.config.ts` touched specs; tsc both.

Note for the coordinator (Blocking 4): B0 takes optional `calibration?: RouteCalibration | null`;
`route-record.registry.ts` stays out of B0. Please update `implementation-plan.md`: AB2 -> AB2a,
AB2b; CE-W2 and CE-W5 wait for AB2b (last writer of `route-decide.service.ts`); B0 exports add
`RouteRef`, `RankReminderInput`, `REMINDER_PHASES`; part C-1 drops its local `RouteRef`.

## Compatibility tests
- Pin, valid `route`, `force` (`agent-spawn-limit-gate.spec.ts` kept), resume, caller
  `model`/`modelTier`/`effort` (forwarded unchanged): AB3 resolver spec and AB4 specs above.

## Decisions
- Model-free rank = gate assembly with fixed `{kind:'unset'}` caller, not a new pipeline.
  Evidence `phase-plan.ts:365-369`, `route-decide.service.ts:568`. Reversible.
- Router model is not forwarded as a spawn override; facts are stamped post-resolution in the
  process manager (R5). Reversible.
- Unknown/expired route now fails before process start (R32 requires it; changes the doc
  comment "Unknown ids are ignored" at `agent-process.types.ts:515`).
- No rotation write on spawn/reminder ranking; revision 1 `pin-held` over `unavailable`;
  lane filter before planning. Reversible.

## Lane-introduced constraints
- Part CE must call `clearRouteRecords(sessionId)` on session end and `clearRouteRecords()` on
  a routing reset, and obtain reminder routes only through `rankReminderRoster` (which stores
  them with `{ sessionId, calibration }`).

## Open questions (closed by the orchestrator)
- Batch sizes: each under 16,000 (estimate), <= 6 writes, <= 2 projects; AB2 split in rev 1.
- Lane filter: before planning in `candidatesFor` (§ R1); "after ranking" is withdrawn.
- `agentSpawnTiming` is an `AsyncLocalStorage<AgentSpawnTiming>`
  (`mcp-core/agent-spawn-dedupe.ts:26`, read at `agent-namespace.builder.ts:440`). It can carry
  the host route-facts channel.
- `SpawnAgentResult` returns in `agent-process-manager.service.ts`: the spawn entry points are
  at lines 764, 816, 867, 1376, 1768, 1903, result object at 2229. AB4 sets `routing` there;
  its spec asserts `routing` on success and absence on refusal.

## Revision 1 resolution
- Blocking 1: resolved - § "R7/R10/R11 reminder route producer", B0 `RankReminderInput`/`RouteRef`/`REMINDER_PHASES`, AB2b specs.
- Blocking 2: resolved - § R1 "At-limit / ineligible pin", B0 `pin-held` variant, resolver step 3, AB2a and AB3 force specs.
- Blocking 4: resolved - optional `calibration?: RouteCalibration | null` in B0; registry stays out of B0; coordinator note after AB4.
- Serious 3: resolved - § R1 "Lane-only pool, filtered BEFORE planning" (`laneOnly` in `candidatesFor`); Open questions corrected; AB2a spec.
- Serious 4: resolved - `callerSessionId` and `calibration` in `RankForSpawnInput` and resolver steps 1, 3, 4; `resumeRecord` declared in AB3, implemented in AB4; AB3 expired-route null-proposal test.
- Minor R4: resolved - AB3 writes `mcp-response-formatter.spec.ts` with compact-output and no-trace assertions.
