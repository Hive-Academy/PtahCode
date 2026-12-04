# Implementation Plan - TASK_2026_2379_60cb

> STATUS: ASSEMBLED (2026-12-02). This file is the index. The component designs live in the
> four part files below; the evidence tables in this file are the shared baseline they cite.
> Gate 2 done (2 rounds): see `review-implementation-plan.md`. Its R2-1..R2-9 rows are binding
> and override the part files. Awaiting user approval before B1.

## Plan parts

| Part | Scope | File | Tests section |
| --- | --- | --- | --- |
| A | Spawn routing policy `off\|advise\|enforce`, `pinReason`, `routingBypass`, H3 runtime, dogfood 14/15/33/34/35/37 | [plan-part-A.md](plan-part-A.md) | "Tests mapped to acceptance criteria" |
| F (+A.20) | Bypass audit store, recorder, evidence `bypass`; first-party pinned callers | [plan-part-F-A20.md](plan-part-F-A20.md) | "Tests mapped to F criteria" |
| C | Host-run Gate 0.1 runner, triggers T1-T3, reminder priority, dogfood 29 | [plan-part-C.md](plan-part-C.md) | "Tests mapped to criteria" |
| G/H/I | Ranking evidence gather, ranking quality, per-model-pool limits | [plan-part-GHI.md](plan-part-GHI.md) | per-section test tables (G, H, I) |

The TODO list of the partial draft is closed: (1) component specs → the four parts;
(2) first-party pinned callers → F-A20 "A.20" section (three entry points, none first-party);
(3) finding 22 chain → GHI I7; (4) golden fixture → GHI "Exact H1 golden delta" (the only
intended change to `route-off-golden.json`; C must keep it unchanged); (5) tests, risks,
batches → sections at the end of this file.

## Inputs and constraints

- Requirements used: `task-description.md` (A 1.1-1.20, F 2.1-2.15, C 3.1-3.18, G1-G4, H1-H5,
  I1-I8), `decisions.md` rows 8-29 (binding), `research-routing-evidence.md` §1-§4.
- Corrections applied: none.
- Design handoff used: none (no renderer change in this task).
- Missing decision-critical input: none found so far.

## Codebase evidence (verified)

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| `resolveSpawnRoute` returns early with no ranker; pin wins via `resolve(args.pin ?? pick.facts.laneId, …)`; `kind`/`reason` dropped; `unavailable` thrown | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts:27-28,47-55` | A's policy lives in this resolver; it must keep `kind`/`reason` and stop throwing on `unavailable` for a pinned lane (degraded table). |
| `resolve()` builds `spawnArgs` with `cli`/`ptahCliId`/`route`/`routingSource` only; `model`/`effort` of `facts` are not forwarded | `spawn-route-resolver.ts:30-42` | H3 delivery point: forward routed model/effort to the runtime as route facts, not as a request `model` (that would record `model_source: 'request'`). |
| Route plus different pin calls `rank({ pin, calibration })` without phase kind or route identity | `spawn-route-resolver.ts:71-79` | Findings 14/15: keep the passed `routeId`/`phaseId` in `routing.facts`, and pass the route phase's kind and Gate 0.1 reviewer exclusions into ranking. |
| `AgentSpawnArgsSchema` is `.strict()`; has `model`, `effort` (max 32), `route {routeId, phaseId}`, `routingSource` | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts:88-150` | `pinReason` is added here (`z.string()` + trim + 1..500 refine) so it is validated before any routing for every input shape (A.11). |
| `RankForSpawnInput` has `task, phaseKind, pin, sourceOverride, callerSessionId, calibration, deadlineAtMs`; `RankForSpawnResult` = `chosen` / `pin-held {reason}` / `unavailable {reason}` | `libs/backend/lane-routing/src/lib/route-spawn.types.ts:9-31` | Extend input with an optional `exclude` / `reviewerFamilies` set and the route phase kind for 1.16; extend `alternative` with `model`, `effort`. |
| `REMINDER_PHASES` fixed six phases | `route-spawn.types.ts:33-40` | C fallback phase list when a plan has no readable phases. |
| `rankForSpawn` runs a one-phase `gate-0.1` with `Promise.resolve({kind:'unset'})` model (no decision-model dispatch); deadline = `min(now + ROUTE_DEADLINE_MS['gate-0.1'], deadlineAtMs)` | `libs/backend/lane-routing/src/lib/route-decide.service.ts:271-291` | Spawn ranking spends no decision-model dispatch; its own gate deadline bounds it. The resolver adds an outer wall-clock guard of the same deadline plus return reserve so a hung ranker degrades to `ranking: 'unavailable'` (A.10 timeout case). |
| Unknown pin returns `unavailable` with reason `unknown lane <pin>` | `route-decide.service.ts:297-298` | Distinguish this (today's error, A.14) from other `unavailable` reasons (degraded). Make the result discriminate it: add `cause: 'unknown-lane' | 'no-ranking'` to the `unavailable` variant rather than string-matching. |
| Record model = `scored?.model ?? configuredModel ?? LANE_DEFAULT_MODEL`; effort = `scored?.effort ?? plan.policy.effort`; alternative = best non-excluded, non-at-limit candidate `{laneId, total}` | `route-decide.service.ts:305-328` | `alternative.model/effort` come from that candidate's scored row (H3/A.4); `lane-default` when none. |
| `RouteSpawnFacts` already carries `model`, `effort`; `SpawnRoutingSummary.alternative = {laneId, total} \| null` | `libs/shared/src/lib/types/agent-process.types.ts:515-530` | Extend `alternative` with `model: string`, `effort: string` (additive). Add `SpawnRoutingBypass` type and `routingBypass?` on the spawn result next to `routing` (`agent-process.types.ts:665`). |
| `resolveLaneModel(cli, request, setting)` → source `request \| setting \| cli-default` | `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts:259-277`; caller `agent-spawn-environment.service.ts:236-253` | H3: insert the routed model between request and setting with new source `route`; `LaneModelSource` (`cli-adapters/cli-adapter.interface.ts:163-164`) and `OUTCOME_MODEL_SOURCES` gain `'route'`. |
| Routed model today only stamped into `routeFacts` after resolution (`model: resolvedModel ?? request.routeFacts.model`) | `agent-process-manager.service.ts:1414-1447` | The runtime reads `request.routeFacts.model` (when not `lane-default`) as the routed model; no new request field needed. |
| `resolveLaneEffort` R2.3 steps 1-6; outcome effort source = `OUTCOME_EFFORT_SOURCES[step-1]` | `lane-spawn-policy.ts:336-448`; `agent-process-manager.service.ts:1425-1436`; `libs/shared/src/lib/types/lane-outcome.types.ts:92` | Routed effort is offered right after the spawn effort (still step 1 position) with a `fromRoute` flag; outcome source becomes `'route'` (append to `OUTCOME_EFFORT_SOURCES`, see Decisions). |
| `OUTCOME_ROUTING_SOURCES = model \| ranking \| pin \| not-routed`; `OUTCOME_MODEL_SOURCES = request \| setting \| ptah-default \| cli-default` | `lane-outcome.types.ts:61-67,89` | Add `'route'` to model sources; `routing_source` unchanged; new `routeId`/`phaseId` nullable record fields. |
| Outcome zod schema `modelSource: z.enum(OUTCOME_MODEL_SOURCES).nullable()`; SQLite column map `['modelSource','model_source']` | `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:93`; `libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.ts:56` | New columns follow the same mapping pattern (`['routeId','route_id']`, `['phaseId','phase_id']`). |
| Completion outcome built from process info: `modelSource: info.modelSource`, `routedModel: routeFacts?.model` | `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:82,92` | `routeId`/`phaseId` filled here from `routeFacts` only when `routing_source === 'pin'` and the spawn carried a caller route (pin-override marker, A.15). |

## Architecture decision (parts verified so far)

- Chosen approach for A: keep one entry point, `resolveSpawnRoute`. It gains a `policy` reader
  dependency (`() => 'off' | 'advise' | 'enforce'`, read per call for A.12) and returns
  `{ spawnArgs, routing?, routingBypass?, refusal? }`. The dispatcher attaches `routingBypass`
  next to `routing` and turns `refusal` into the tool error before any process starts.
- H3 delivery: resolver forwards nothing new; the runtime treats `routeFacts.model`/`effort`
  (when not `lane-default`) as the routed step between request and setting.
- Rejected: a separate pre-spawn "policy service" in rpc-handlers — the dispatcher already owns
  `resolveSpawnRoute` and every caller class reaches it; a second layer would duplicate argument
  parsing.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Discriminate `unknown lane` by a typed `cause` on `RankForSpawnResult.unavailable`, not by reason text | string match on `unknown lane` / typed cause | `route-decide.service.ts:298` builds the text inline | yes |
| Routed effort recorded with a new appended `OUTCOME_EFFORT_SOURCES` value `'route'` | reuse `'request'` (misreports) / append `'route'` | `lane-outcome.types.ts:92`, mapping by step index at `agent-process-manager.service.ts:1436` | yes (additive enum value) |
| Outer timeout around `rankForSpawn` = `ROUTE_DEADLINE_MS['gate-0.1']` + return reserve; on expiry the pin starts with `ranking: 'unavailable'` | no outer guard / guard | Risk row "bound advise-mode ranking by the existing gate deadline"; `route-decide.service.ts:274` | yes |

## Evidence gathered for G / H / I (exploration; line numbers marked ~ are approximate)

| Evidence | Location | Implication |
| --- | --- | --- |
| `loadMatrix` awaits the model `listing` promise inside its budget race; timeout → `neutralSnapshot('timeout')` fabricates `matrix-invalid: … (timeout)` + `outcomes-unavailable` | `libs/backend/lane-routing/src/lib/pipeline/gather.ts:213-251,664,682-703,715-733` | G1: start the store load without the listing wait; join catalog match after. G2: `neutralSnapshot('timeout')` emits `matrix-timeout` / `outcomes-timeout` instead. |
| Reason tokens are string constants `MATRIX_INVALID_PREFIX`, `OUTCOMES_UNAVAILABLE_REASON`; `classifyMatrixReasons` maps them | `matrix/capability-matrix.store.ts:57,60`; `gather.ts:958-977` | Add `MATRIX_TIMEOUT_REASON`, `OUTCOMES_TIMEOUT_REASON` constants next to them; classifier passes them as `extra` (not `matrix-file`). |
| `matchSeedToCatalog` used once, store `:252`; reasons assembled `:270` | `matrix/seed-catalog-match.ts:18`; `capability-matrix.store.ts:252-270` | G1 test asserts the catalog-match reason once listing completes (lines 252-270 still to read). |
| `readLimits` races the whole batch; timeout → all `null`; abort `signal` discarded | `gather.ts:347-424` (`:362,:374-376,:397`) | G3: per-row deadline via options. |
| `LaneLimitLookupService.lookup(rows, { deadlineMs?, allowCliFallback?, signal? })` already per-row timer → `lookup: 'timeout'` | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts:100-106,161,187,303` | G3 needs no runtime change: thread `{deadlineMs, signal}` through `RouteCandidateSource.limitEvidence?(rows, options?)` (`lane-routing/src/lib/route-candidate-source.port.ts:6-23`) and `buildRouteCandidateSource` (`vscode-lm-tools/.../namespace-builders/route-namespace.builder.ts:~99-128`), and make the gather keep rows on timeout. |
| `LIMIT_ADJUST = {confirmed-room:0, unknown:-5, near-limit:-10}`; `score.ts:427-442`; `LimitEvidence.status` enum includes `no-usage-source` (`contracts/route-decide-result.schema.ts:~88-103`) | `routing-constants.ts:39-43`; `ranking/score.ts:408-447`; `ranking/spread.ts:175-178` | H1: candidate needs `limitEvidence.status` at scoring; limit part 0 when `unknown` + `no-usage-source`. Also `legacyLimitAdjustment` in spread. |
| Comparator: total, preferenceRank, limitRank, executor kind, `compareOrdinal(id)` (fixed order); rotation store `laneRouting.rotation.v1` exists and rotates within band | `ranking/spread.ts:77-121,180-204`; `ranking/rotation.store.ts`; `pipeline/phase-plan.ts:299-326` | H2: final tie-break uses the existing rotation cursor (explicit input), not `compareOrdinal`; cap slicing in `model-refine.ts:356-361,487-502` and `route-decide.service.ts:674-680` follows that order. |
| System CLI lanes never get a promoted model → `lane-default` unless configured | `ranking/score.ts:123-157,377-393`; "no profile" `reasons/compile-reasons.ts:296`; `modelListStatus` `assemble-gate.ts:~385-396` | H3: allow promoted model for system CLI lanes when `modelListStatus: ok` and a matrix cell/seed row exists. |
| Reviewer families only from `implement` phases | `pipeline/phase-plan.ts:505-517` (`implementersOf`); `ranking/hard-constraints.ts:70-74,127-144,153-170,232`; call `route-decide.service.ts:493` | H4: include every chosen earlier phase of any kind; `rankForSpawn` must accept the same forbidden families for 1.16. |
| Golden `route-off-golden.json` read only by `pipeline/route-off-golden.spec.ts:528,549`; harness has no `limitEvidence` (`:239-259`), so no lane is `no-usage-source` today | fixture + spec | Superseded by GHI "Exact H1 golden delta": the harness adds synthetic `no-usage-source` evidence, so `route-off-golden.json` changes once, in B3 only. Other pins of `limit: -5`: `contracts/contracts.spec.ts:242`, `ranking/spread.spec.ts:569,586`, `pipeline/phase-plan.spec.ts:923,1010`. |
| `OwnerLimitEvidence { …, modelScope? }`, `source 'error-derived'`; `PlanLimitWindow.group` display-only | `libs/shared/src/lib/types/plan-limit.types.ts:32-37,69-109` | I1/I7 build on these fields. |
| plan-limits utils barrel → public `@ptah-extension/shared` | `libs/shared/src/lib/utils/plan-limits/index.ts`; `libs/shared/src/lib/utils/index.ts:170`; `libs/shared/src/index.ts:82` | I2 pool table: new `libs/shared/src/lib/utils/plan-limits/model-pools.ts`, exported via the barrel. |
| `fullWindow`, `effectiveLaneState`, "Alternatives by limit state" | `vscode-lm-tools/.../mcp-core/agent-limit.formatter.ts:199-249,601,623` | I5/I8. |
| Finding 22 chain: error-derived evidence → ledger → `classifyLaneState(applicableLimits(...))` → `effectiveLaneState` → `candidate.limitState` → excluded at `hard-constraints.ts:153` | `lane-limit-classifier.ts:241-275`; `agent-process-manager.service.ts:4600-4646`; `lane-limit-lookup.service.ts:~228-318`; `route-namespace.builder.ts:106` | Chain exists, but UNVERIFIED breaks: (a) `NO_USAGE_SOURCE_CLIS` early return (`lane-limit-lookup.service.ts:143,~228`) may skip ledger evidence for grok/kimi/copilot/cursor/pi — exactly the lanes H1 un-penalises; (b) model-scope mismatch; (c) gather timeout (fixed by G3); (d) per-run Copilot owner key. Architect must confirm (a) and add the regression test. |

## Evidence gathered for C and the A setting (exploration)

| Evidence | Location | Implication |
| --- | --- | --- |
| Coordinator API `admitUserTurn`, `onTurnEnded`, `dispose`; deps incl. `SDK_NEXT_TURN_REMINDER_QUEUE`, `SDK_SESSION_END_CALLBACK_REGISTRY`, `PTAH_API_BUILDER`; session-end teardown clears route records, `queue.discard(alias,'host-routing')` | `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:72-77,137-210,217-288` | Gate 0.1 runner lives in the same folder as a collaborator owned by the coordinator; teardown (3.14) extends the existing session-end handler. |
| Pre-flight is `decide({stage:'pre-flight'})`; one per revision via `inFlight`/`attemptedRevision`; `queueReminder` calls `rankReminderRoster` (ranking-only Gate 0.1 over `REMINDER_PHASES`) and `queue.put(..., 'host-routing', gen)` | `host-routing.coordinator.ts:369-445,447-505,507-558` | Finding 29: suppress `rankReminderRoster` roster while a Gate 0.1 route is active for the session; a pre-flight in flight at trigger time keeps its dispatch and the gate runs ranking-only (3.17). |
| `NextTurnReminderQueue.put` replaces any entry for the key regardless of owner; no priority; `takeEntry` once per turn | `libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.ts:20,38-84` | 3.10: add an owner/priority rule (Gate 0.1 entry is not overwritten by a later pre-flight reminder) — either a priority argument on `put` or a distinct owner `host-routing-gate` checked by the coordinator before `put`. |
| `RouteDecideArgs` has no dispatch cap; ranking-only mode is internal (`{kind:'unset'}` caller, `dispatchMode` → `ranking`); gate runs 2 passes (`runPass` 479, 500) | `lane-routing/src/lib/route-decide.service.ts:166-230,237-334,417-560,662-711`; `pipeline/phase-plan.ts:366-370` | Add a host-only entry (e.g. `runHostGate(input, source, { modelBudget: 0 \| 1 })`) on `RouteDecideService` that shares one dispatch across both passes; do not widen the public MCP schema. |
| `ExitPlanModeService.handleExitPlanMode(input, toolUseId, sessionId?, signal?, tabId?)` — approval only posts `PLAN_MODE_CHANGED`; no backend event | `libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.ts:27-91`; constructed `sdk-permission-handler.ts:369,951-957` | T1: add a `PlanApprovedCallbackRegistry` (`CallbackRegistryBase`, `agent-sdk/src/lib/helpers/callback-registry.base.ts:12-54`) with a new `SDK_TOKENS` entry; notify on `allow`. |
| `PostToolUsePayload {toolName, toolInput, toolOutput, exitCode, success, sessionId, workspaceRoot, timestamp, agentId?}`; no `toolUseId`; `success` defaults true for Write/Edit | `agent-sdk/src/lib/helpers/post-tool-use-callback-registry.ts:8-28`; `post-tool-use-hook-handler.ts:54-69,333-375` | T3 subscriber registers on `SDK_POST_TOOL_USE_CALLBACK_REGISTRY` (`agent-sdk/src/lib/di/tokens.ts:211`); F's `toolUseId` dedupe needs the payload extended with `toolUseId` (Assumption: the SDK hook input carries `tool_use_id`; verify in `post-tool-use-hook-handler.ts`). |
| `ptah_task_update` → `tasks.update` → `writer.updateMetadata`; previous status not returned; caller session via `getCallerSessionId()` | `vscode-lm-tools/.../protocol-dispatcher.ts:246,1370,3279-3286`; `tasks-namespace.builder.ts:1052-1090`; `task-specs/src/lib/task-writer.service.ts:258-318,956-982` | T2: read the previous status (`TaskIndexService.getDetail`, `task-index.service.ts:436`) before the write in the namespace builder, and emit a status-transition notice through a `Symbol.for` port (vscode-lm-tools must not import agent-sdk/rpc-handlers). |
| Session ↔ task link: `SessionOrganizationService.queryWorkspace(root).get(sessionId).tasks` | `libs/backend/session-organization/src/lib/session-organization.service.ts:595-616` | T1 task attribution. |
| Setting siblings: `FILE_BASED_SETTINGS_KEYS` (hostRouting `:142`), defaults (`:387`), `ROUTING_KEYS` (`file-settings-manager.ts:50-57`), `KNOWN_CONFIG_KEYS` (`agent-sdk/src/lib/types/settings-export.types.ts:90`); readers validate on read | `libs/backend/platform-core/src/file-settings-keys.ts`; `host-routing-setting.ts:13-59` | A setting reader: new `SpawnRoutingPolicySetting` next to `HostRoutingSetting` in `lane-routing/src/lib/scope/`, read per spawn. |

## Test list by criterion ID

Each row points to the part file that owns the exact spec and assertion. Spec paths use the
prefixes of `plan-part-A.md` "File ownership" (MCP, LR, SH, CLI, OUT, SQL, CORE, SDK) and RPC =
`libs/backend/rpc-handlers/src/lib`.

| Criteria | Owner part | Primary specs |
| --- | --- | --- |
| A 1.1-1.12, 1.14-1.18 | A | Resolver `MCP/mcp-core/spawn-route-resolver.spec.ts`; HTTP `protocol-dispatcher.spec.ts`; stdio `MCP/mcp-stdio/agent-tool.dispatcher.spec.ts`; rank `LR/route-decide.rank-for-spawn.spec.ts`; setting reader spec |
| A 1.13, dogfood 37 | A §5 | `MCP/mcp-core/tool-description.builder.spec.ts` (recursive RE2-safe pattern check) |
| A 1.15 | A §4 | `CLI/lane-completion-outcome.spec.ts`, `OUT/store/sqlite-lane-outcome.store.spec.ts`, 0083 migration spec |
| A 1.19, 1.20, dogfood 33 | A + F-A20 | HTTP + stdio dispatcher specs; `platform-cli` host seam spec |
| Dogfood 14/15/34/35 | A §2-§3 | Resolver + rank + stdio specs |
| F 2.1-2.15 | F | dispatcher specs, `SqliteRoutingBypassStore` spec, recorder spec, 0084 migration spec, `routing-evidence.service.spec.ts` |
| C 3.1-3.18, dogfood 29 | C | `gate01.runner.spec.ts`, `gate01-plan.spec.ts`, `host-routing.coordinator.spec.ts`, `routing-reminder.format.spec.ts`, `next-turn-reminder.queue.spec.ts`, `exit-plan-mode.service.spec.ts` |
| G1-G4 | GHI §G | `LR/pipeline/gather.spec.ts`, `LR/matrix/capability-matrix.store.spec.ts`, `LR/reasons/compile-reasons.spec.ts`, `LR/route-decide.gate.spec.ts` |
| H1-H5 | GHI §H | `LR/ranking/score.spec.ts`, `spread.spec.ts`, `hard-constraints.spec.ts`, `LR/pipeline/phase-plan.spec.ts`, `model-refine.spec.ts`, `route-off-golden.spec.ts` (H1 delta only), `route-decide.gate.spec.ts` (H5 nine-phase golden) |
| I1-I8 | GHI §I | `SH/utils/plan-limits/model-pools.spec.ts`, `lane-state.spec.ts`, `window-state.spec.ts`; `MCP/mcp-core/agent-spawn-limit-gate.spec.ts`; `CLI/limits/*.spec.ts`; `RPC/.../routing-evidence-rpc.handlers.spec.ts`; `agent-limit.formatter.spec.ts` |

## Batches (sequential; one writer per Nx project at a time)

Order follows the dependency chain G → I shared → H/I ranking → A → F → C. Each batch ends with
the coordinator inner loop: `npm run verify -- --related -p <projects>` and then
`npm run verify -- -t lint,typecheck -p <projects>`, logs in `.ptah/tmp/b<N>-*.log`. Lanes run
focused checks only (`npx jest --config … --runInBand --coverage=false --runTestsByPath`,
`npx tsc --noEmit --project`, `npx eslint <files>`), never `nx`/`npm run verify`, and never commit
or push.

| Batch | Content | Nx projects (verify scope) |
| --- | --- | --- |
| B1 | G1-G4 (gather, matrix store, `RouteCandidateSource.limitEvidence` options, route-namespace builder) + dogfood 37 (`tool-description.builder` base pattern) | lane-routing, vscode-lm-tools |
| B2 | I1/I2/I5 shared pools (`model-pools.ts`, lane-state, window-state), I7 classifier/lookup/manager, auth-providers pool mapping | shared, cli-agent-runtime, auth-providers |
| B3 | H1/H2/H4/H5 + I3/I4 ranking core (score, spread, rotation, phase-plan, hard-constraints, model-refine, H1 golden delta), H3 promotion in ranking, and the I3-I5 per-pool plumbing in `route-namespace.builder.ts` (pool summaries instead of one `effectiveLaneState`) | lane-routing, vscode-lm-tools |
| B4a | A contracts + H3 runtime: shared DTOs/types (`SpawnRoutingBypass`, `alternative.model/effort`, `'route'` model/effort sources and every consumer of those enums), rank `cause`/context in `route-decide.service.ts`, setting key + reader (platform-core, agent-sdk, lane-routing), `'route'` step in `lane-spawn-policy.ts`, 0083 + outcome columns | shared, lane-routing, platform-core, agent-sdk, cli-agent-runtime, lane-outcomes, persistence-sqlite |
| B4b | A transport + dogfood 14/15/33/34/35/37-spec: resolver, both dispatchers (stdio gains the resolver per decision "stdio off/unpinned" below), `pinReason` schema, tool description, I6 spawn gate, `platform-cli` host seam spec, `cli-engine` `harness-boot.spec.ts` | vscode-lm-tools, platform-cli, cli-engine, ptah-electron |
| B5 | F + I8: 0084, bypass store + recorder, PostToolUse `toolUseId`, dispatcher recording, evidence read path; all of I8 (DTO `rpc-routing-evidence.types.ts`, `routing-evidence-rpc.handlers.ts`, `routing-evidence.service.ts`, `agent-limit.formatter.ts`), Electron DI | persistence-sqlite, lane-outcomes, agent-sdk, vscode-lm-tools, lane-routing, rpc-handlers, shared, ptah-electron, platform-cli, cli-engine (+ ptah-extension-webview if the evidence DTO is rendered) |
| B6 | C: runner, plan identity, triggers T1-T3, reminder queue priority, host gate entry, dogfood 29, Electron DI + `expected-resolvable.ts` | rpc-handlers, agent-sdk, task-specs, lane-routing, vscode-lm-tools, ptah-electron, cli-engine |

Before B1: merge `origin/main` into `feat/host-routing-hooks` (it now has `56133c1c9c` and the
Kimi meter merge `ae1878dc93`, which touches auth-providers quota readers used by B2).
Commit per part after its batch is green: `fix(lane-routing,vscode-lm-tools)` for B1, then one
commit each for I, H, A (B4a + B4b), F, C.

### Gate 2 decisions (round 1, from `review-plan-A-GHI.md`)

- **`off` mode never calls the ranker.** `off` = today's resolver code path exactly (HTTP) and
  today's direct spawn (stdio). No bypass field, no watchdog. This resolves "off + unavailable
  ranker" (minor 2): `off` cannot see an unavailable ranker.
- **stdio off/unpinned (major 3).** Stdio gains `resolveSpawnRoute` for pinned and routed
  spawns in `advise`/`enforce`. For an unpinned, unrouted stdio spawn the resolver keeps
  today's stdio behavior (request passed through, default lane chosen by the runtime) when
  ranking returns `unavailable` / no eligible lane: it never throws `no eligible lane` on stdio.
  When ranking returns `chosen`, stdio uses it (same as HTTP 1.9). Tests: stdio spec cases for
  unpinned + `unavailable`, unpinned + `chosen`, and `off` with a throwing ranker (never called).
  `platform-cli` / `cli-engine` nested lanes therefore start as today in every mode.
- **Advise latency (minor 1).** Accepted: bounded by the existing gate-0.1 deadline + reserve
  (≈8.25 s worst case, only when a source hangs; G3 per-row deadlines make the common case
  fast). Rollback is `off`.
- **Shared `rowsById` (minor 6).** B1 makes `rows()` build a new map per call and return it
  (no `clear()` on a shared map); the identity recheck reads the map of its own call.
- **`'route'` enum consumers (minor 4).** B4a owner greps every `OUTCOME_MODEL_SOURCES` /
  `OUTCOME_EFFORT_SOURCES` / `LaneModelSource` switch and label (renderer included) and adds
  the case; renderer change → `typecheck-templates` for `ptah-extension-webview`.
- **Setting default in step (minor 5).** One exported default constant in the lane-routing
  setting reader; `file-settings-keys.ts` and `settings-export.types.ts` reference it or a spec
  asserts equality.

## Risks and rollback

| Risk | Mitigation | Rollback |
| --- | --- | --- |
| `enforce` refuses spawns that agents need | Default is `advise`; `pinReason` always admits a pin; unknown setting values fall back to `advise` (1.17) | Set `agentOrchestration.spawnRoutingPolicy` to `off`: resolver returns today's behavior with no bypass field (1.1) |
| Ranking hangs or is slow in advise mode | Outer watchdog = gate-0.1 deadline + reserve; pin starts with `ranking: 'unavailable'` (1.10) | Same `off` setting |
| H1/H2/H5 change lane choice | Golden delta limited to H1; H5 golden asserts fairness; rotation is explicit input | Revert the B3 commit (ranking core is isolated in lane-routing) |
| Migrations 0083/0084 | Additive nullable columns / new table only; numbers confirmed free | Revert behavior only; KEEP the migration modules and index entries (the runner refuses a DB above the bundled max, `migration-runner.ts:93-98`) |
| Host-run Gate 0.1 adds load or reminders | Deduped runner, budget, reminder priority below user content, `route-off-golden` unchanged | Revert the B6 commit; host-routing setting `off` disables triggers |
| stdio path change (dogfood 33) breaks nested lanes | Same resolver as HTTP; legacy pins start under absent/off/advise (1.18) | `off` setting |
| `platform-cli`/`cli-engine` break | B4 includes `platform-cli` in verify scope; host seam spec (1.19) | Revert B4 commit |
