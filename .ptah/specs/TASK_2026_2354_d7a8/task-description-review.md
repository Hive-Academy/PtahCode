# Review: task-description.md
Verdict: REVISE
Reviewer: team-leader subagent (in-process). Author: Kimi Code (CLI lane).

Paths below are relative to the worktree `D:/projects/PtahCode/.claude-worktrees/auto-lane-routing`.

## Blocking defects

1. **R9, AC4 (lines 36, 72): the "rule-based" task type, depth and scope have no source.** The doc says the reminder carries "its rule-based task type and workflow depth", as if the host already computed them. It does not. `preflight-answer.ts:147-149` sets `value` to `null` on every fallback, and `'skill-table'` is only a source label (`reasons/confidence.ts:38`, `contracts/route-decide-result.schema.ts:302`). No lane-routing code implements a table. For an unavailable scope there is also no rule-based engineering, relation or material-change detector (`host-routing.coordinator.ts:297-308`). context.md:82-83 requires the host to supply the value. As written, R9/AC4 cannot be implemented or tested.
   Change: add a requirement for a deterministic host classifier in `libs/backend/lane-routing`. Name its inputs (turn text, and library or file counts if used). Name its outputs: the `taskType`/`depth` labels of `PreflightResult` plus a scope `engineering` yes/no. Name the rule table it encodes, ported from the orchestration skill's table and cited. Require the reminder to tag the values as rule-based. Add a fixture table of inputs and expected labels, including the context.md request (expected FEATURE/Full, decisions.md:5).
2. **R28, AC10 (lines 56, 78): a remote Ollama target loses the cold-load protection, which reproduces the measured incident on the user's planned LAN server.** R28 exempts a `remote` target from the residency skip and forbids a `Cold` badge. A remote Ollama daemon loads cold exactly like a local one. The 17 aborted loads came from a 15 s abort during a load (context.md:43-56), and machine locality played no part. The rule is tagged `[user-requested]`, but the user never asked for it (context.md:67-69 asks only that `custom` work).
   Change: apply R26 and R27 to every target that answers `GET /api/ps` (an Ollama daemon), local or remote. Keep the R20 free-memory check local-only, because a remote host's memory cannot be read: there the residency skip and back-off are the guard. Allow `Cold — not loaded` for a remote Ollama target. Show `Reachable`/`Unreachable` only for a non-Ollama `custom` endpoint. Define locality deterministically: loopback host or IP means local, anything else remote. Define the read-only reachability probe for a non-Ollama endpoint, and state that it never POSTs.

## Serious defects

1. **R9 (line 36): scope `engineering === null` also suppresses the reminder.** Rule 1 returns on `answer.kind === 'unavailable' || answer.engineering === null` (`host-routing.coordinator.ts:298`). A reachable cloud model with a low-confidence scope answer therefore drops the turn, just as `unavailable` does. Change: R9 and AC4 must cover `unavailable`, `engineering === null` and a low-confidence pre-flight (`fallbackCause: 'low-confidence'`, context.md:75-80), each with its own fixture.
2. **R6 (line 30): the router and the spawn gate classify limits differently.** The candidate source maps the raw engine state `entry.state.state` (`route-namespace.builder.ts:102`). `ptah_agent_list` and the spawn gate use `effectiveLaneState`, which also reads cooldown and full-window as `at-limit` (`mcp-core/agent-limit.formatter.ts:244-249`). The router also calls `agent.limits(rows)` without `{ allowCliFallback: true }` (`route-namespace.builder.ts:97` vs `mcp-core/protocol-dispatcher.ts:356-358`). The "already exposes" claim hides the defect, and the doc never names why the gate said `limits unavailable` (decisions.md:32-34). Change: require `effectiveLaneState` and the same lookup options as `ptah_agent_list`. Name the null-limits cause with a fixture that reproduces decisions.md:32-34, plus cooldown and full-window fixtures in AC3.
3. **R1, R3, R10 (lines 22, 24, 37): a route-only spawn and a mismatched route are undefined.** R1 leaves `route` spawns out of automatic selection, and R10 hands the agent route references to spawn with. Today a route-only spawn takes `laneId = request.ptahCliId || request.cli` = `undefined`, logs a warning and records no facts (`agent-namespace.builder.ts:543-555`). That breaks R3's "every successful spawn" and the 100% facts metric. Change: (a) a spawn with only `route` resolves its lane from the route record. (b) Define the result for a route whose lane differs from the named lane: refuse, or treat as a pin with new facts. (c) State the lifetime of a reminder route record, so a route id from an earlier turn resolves or fails deterministically. (d) State the facts for `resume_session_id` spawns.
4. **R1 (line 22): precedence with the user's preferred agent order and the caller's `routingSource` is not stated.** The agent list already sorts by the user setting `getPreferredAgentOrder` (`agent-namespace.builder.ts:1012-1028`). The spawn tool documents "default (auto-detected or user-configured)". Callers may also set `routingSource` (`agent-spawn-args.schema.ts:118`). Change: say whether a user-configured order or default overrides ranking, breaks ties or is ignored. Say that the host-recorded `source` overrides a caller-supplied `routingSource`. This decision is in the user items below.
5. **R20, R26, R27 (lines 53-55): the guards are not decidable by fixture.** (a) R20 names no source for "the model requirement" (for example the `size` in `GET /api/tags`) and no threshold formula. (b) No rule covers a probe that returns `resident === null`: today it keeps the warm budget and still POSTs (`system-one.client.ts:247-258`). (c) "Load budget" is not tied to `coldTimeoutMs` or to a constant. (d) The back-off scope is open. The scope client and `route-decide.service.ts:468` already diverge (one skips, one POSTs), so a per-client back-off would let one path keep loading. Change: give the formula and source, give the `null` residency rule (recommended: treat as unverifiable, no POST for a local target), name the budget constant, and require one shared guard keyed by `(baseUrl, model)` for every decision-model caller.
6. **R13 (line 43): the file location, precedence and fallback are missing.** A user-editable `~/.ptah/routing/capability-matrix.json` already exists (`capability-matrix.store.ts:48,73`). The doc does not say where the new seed file lives (shipped asset or Ptah home) or how it layers with the user matrix and the compiled seed. It also omits the behavior for a missing or wholly invalid file: keep the compiled seed, or go neutral. Change: state all three. AC5 must define "refresh" (restart, store `load`, or matrix refresh RPC).
7. **R12 vs the user bar (line 39): the next-turn delivery is left implicit.** The reminder is queued for the next turn (context.md:96-97), so the turn that states a new task gets no roster. "For each user message" then depends on R1 and R2 alone. Change: state this explicitly. Add a scoring row counting spawns in the admitting turn that carry complete facts via R1 or R2.

## Minor notes

1. R3 cites `agent-process.types.ts:503-518`. `RouteSpawnFacts` is lines 503-512; 514-518 belongs to `SpawnAgentRequest`.
2. R8 restates an existing gate: "AT LIMIT lanes refuse spawns" (`mcp-core/tool-description.builder.ts:1241`, `mcp-core/agent-spawn-limit-gate.ts`). Reword it as "preserve" and cite those files. The schema comment says `force` "bypasses duplicate and memory gates" (`agent-spawn-args.schema.ts:129`). AC3 should cite where `force` bypasses the limit gate.
3. R10/R12: the reminder fits in 600 characters only with one shared `routeId` and short phase ids (see the example below). Require that, and require a lane label rather than a long `ptahCliId`. Six per-phase UUIDs reach about 570 characters before any closing instruction.
4. R18: no badge state is given for `ollama-cloud`, `structured` and `jev` selections.
5. R17 and the seed row metric: "installed" depends on the machine. State that the shipped file does not depend on the machine and that matching is evaluated at load against the lane catalog.
6. R14 cites `seed-source.ts:18-66`, and R15 cites `122-159`. `compileSeed` is lines 126-189; widen the citation.
7. Delivery: D (`libs/backend/lane-routing/src/lib/matrix/*` plus a data file) is disjoint from the PR 1 files. It can run as a parallel lane instead of strictly after PR 1. PR 1 as one slice touches `libs/shared` (facts and status RPC types), `vscode-lm-tools` (spawn, candidate source), `lane-routing` (decision-model client, residency, back-off, rule classifier), `rpc-handlers` (coordinator, formatter, status RPC), `agent-sdk` (queue cap, read-only), `frontend/chat` (badge) and the renderer template. A workable file-disjoint split: one lane takes A+B (`vscode-lm-tools`, `shared` spawn types), the other takes C+E (`lane-routing/decision-model`, `rpc-handlers/host-routing`, `frontend/chat`). The `libs/shared` contracts batch must land first. C's roster depends on B's limit state, so the C batch must come after B or run against a fixture contract.
8. The lane-proposed values are safe and do not change user intent: R8, R17, R27 and the six listed constraints. R28's "never Cold" is lane-made and unsafe (Blocking 2).
9. Removals: none proposed. Out of scope line 15 and R25 keep every existing spawn control.

## Citation check

| Citation | Correct | Note |
| --- | --- | --- |
| agent-spawn-args.schema.ts:86-128 | yes | `cli`, `ptahCliId`, `route` optional |
| agent-namespace.builder.ts:542-556 (R3) | yes | facts only when `route` is set and the lane matches |
| agent-process.types.ts:503-518 | partly | the interface is 503-512 |
| route-namespace.builder.ts:84-126 (R6) | yes, misleading | exposes evidence, but raw state and no CLI fallback (Serious 2) |
| hard-constraints.ts:146-160 (R7) | yes | `limitState === EXCLUDED_LIMIT_STATE` gives `at-limit` (line 153) |
| routing-reminder.format.ts:28-48 (R9) | yes | null at 37-39; `.slice(0, 600)` at 48 |
| routing-reminder.format.ts:15-18 | yes | `CLOSING` defers to gate-0.1 at line 18 |
| routing-reminder.format.ts:10-11 | yes | `ROUTING_REMINDER_MAX_LENGTH = 600` |
| host-routing.coordinator.ts:297-308 (R9) | yes | inside `applyAssessment`; also returns on `engineering === null` |
| host-routing.coordinator.ts:471 (context.md) | yes | `discarded(..., 'fallback-only')` in `settlePreflight` |
| decision-matrix-page.component.html:7-10 (R18) | yes | only `Unknown`/`On`/`Off` |
| system-one.client.ts:247-258 (R19) | yes | the probe selects only the budget |
| system-one.residency.ts:47-64 (R26) | yes | `selectRequestBudgetMs` |
| decision-model.types.ts:25-40 (R28) | yes | `CustomEndpointSelectionSchema` |
| seed-matrix.ts:42-56, 10-13 | yes | one `GLM-5 high` row; implement-only note |
| seed-aliases.ts:6-13 | yes | one alias to `z-ai`/`glm-5` |
| route-decide.service.ts:468 (context.md) | yes | `emptyOutcome('model-cold')` |

## Reminder length example

One shared route id, phase ids p1 to p6, rule-based values:

`Routing: task=feature depth=full (rules). Route 89b97653-1dae-4704-a48f-292f875b0d25. Roster phaseId=lane: plan=p1 kimi-code; implement=p2 codex; review=p3 kimi-code; research=p4 opencode; tests=p5 kimi-code; docs=p6 antigravity. Lanes: codex, antigravity, opencode, kimi-code (grok at limit, excluded). Spawn each phase with route={routeId,phaseId} and its lane; do not re-route.`

Length: 380 characters, which fits. With six separate UUID route ids and no closing instruction, the same content is 502 characters, and about 570 with a closing instruction. That is feasible but fragile, hence Minor 3.

## Open items for the user

1. Scope intent (Serious 4): should automatic routing override the user's saved preferred agent order or default CLI? Options: (a) treat a saved default or order as a pin (Recommended: it keeps an explicit user preference), (b) use it only as a tie-breaker, (c) ignore it when ranking selects.
