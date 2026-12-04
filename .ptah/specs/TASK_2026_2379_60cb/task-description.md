# Requirements - TASK_2026_2379_60cb

## Context

The decision router (`RouteDecideService`, `libs/backend/lane-routing/src/lib/route-decide.service.ts`)
is reached today only when an agent chooses to call it. The 2026-12-01 investigation
(`context.md`) found 12 lane spawns, all `codex`, all `routing_source=pin`, with `decision_model`
null; 8 spawn rankings chose antigravity 6 times and the agent's `cli: codex` pin won every time.
Only one decision-model call happened, from an explicit `ptah_route_decide` pre-flight.

Current behaviour, verified in code:

- `resolveSpawnRoute` (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts:23-83`)
  does not rank every spawn. Its branches: a host with no `rankForSpawn` returns the input
  unranked (lines 27-28); a resume whose record has valid route facts resolves without ranking
  (57-64), otherwise it ranks with the record's lane as the pin (65-67); a `route` with no named
  lane, or with the route's own lane, resolves without ranking (71-77); a `route` plus a
  different named lane ranks with that pin and carries only the route's calibration (79), so the
  result names a new spawn route instead of the passed `routeId`/`phaseId` (dogfood finding 14);
  a named lane with no route ranks with `pin` (81); no lane and no route ranks by phase kind (82).
  Where ranking runs, the pin wins (`resolve(args.pin ?? pick.facts.laneId, ...)`, line 52), and
  a `kind: 'unavailable'` answer (`route-decide.service.ts:297-298`) is thrown as an error
  (line 51). `rankForSpawn`
  (`route-decide.service.ts:271-334`) returns `kind: 'pin-held'` with a `reason`
  (`at-limit | ranked-lower | ineligible`, `route-spawn.types.ts:27-30`) and an `alternative`
  `{ laneId, total }` (line 328). The resolver drops `kind` and `reason`
  (line 52-54); the caller sees only `SpawnRoutingSummary { facts, alternative }`
  (`libs/shared/src/lib/types/agent-process.types.ts:527-530`). The alternative carries no
  model or effort. The dispatcher attaches `routing` to the spawn result
  (`protocol-dispatcher.ts:1428-1500`).
- Outcome rows record `routing_source` (`model | ranking | pin | not-routed`,
  `libs/shared/src/lib/types/lane-outcome.types.ts:61-67`). A pin with a `route` and a pin without
  one both record `pin`, so a bypass cannot be told apart from a deliberate override.
  Subagent runs are stored with `executorKind: 'subagent'` (`lane-outcome-recorder.service.ts:113`)
  in the `executor_kind` and `routing_source` columns (`0054_lane_outcome_records.ts:41,59`).
- The decision-matrix dashboard reads `agent:getRoutingEvidence`
  (`routing-evidence-rpc.handlers.ts:23`, result type `AgentGetRoutingEvidenceResult`,
  `rpc-routing-evidence.types.ts:74-81`): lanes, lane funnels and decision-model evidence. It has
  no bypass data.
- `HostRoutingCoordinator` (`libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts`)
  runs a per-turn scope check and at most one pre-flight per scope revision, then queues one
  next-turn `Routing:` reminder through `NextTurnReminderQueue` with owner `host-routing`
  (`queueReminder`, lines 507-558). The reminder text is built by `formatRoutingReminder`
  (`routing-reminder.format.ts:46-65`). `ROUTING_REMINDER_MAX_LENGTH = 600` (line 10) bounds only
  the optional `Lanes:` additions against a mandatory text built from the fixed roster (lines
  53-63); the mandatory text itself is not budgeted, so a variable-length roster needs its own
  mandatory-text budget.
  The roster it ranks is the fixed six-phase `REMINDER_PHASES` list (`route-spawn.types.ts:33-40`),
  not the task's planned phases. Nothing runs Gate 0.1 when a plan is approved.
- Host events that can carry plan approval exist: `ExitPlanModeService.handleExitPlanMode`
  (`libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.ts:59-90`) asks the user and
  returns the permission result, `behavior: 'allow'` on approval (line 70). The post-tool-use
  hook fans out every tool result (`toolName`, `toolInput`, `toolOutput`, `success`, `sessionId`,
  `workspaceRoot`, optional `agentId`) through `notifyAll`
  (`post-tool-use-hook-handler.ts:355-365`); the payload type and subscriber registration live in
  `post-tool-use-callback-registry.ts:8-27`. Status writes enter through the RPC call
  `this.writer.updateStatus(...)` (`tasks-rpc.handlers.ts:836`) and the MCP dispatch
  `case 'ptah_task_update'` (`protocol-dispatcher.ts:3279`), and share the metadata write path
  `TaskWriterService.updateStatus` -> `updateMetadata`
  (`libs/backend/task-specs/src/lib/task-writer.service.ts:956-961,1023`). The writer's signature
  carries workspace, task id and status only, so session attribution must be taken at the entry
  points.
- The routing switch is `ptah.agentOrchestration.hostRouting` (`host-routing-setting.ts:13-14`),
  listed in `file-settings-keys.ts:142,387`, `ROUTING_KEYS` (`file-settings-manager.ts:50-57`) and
  the export list (`settings-export.types.ts:90`).

The user asked that the router be called at the right workflow points by the host, not only when
skill text persuades an agent to call it. This task covers three of the proposed parts (A, F, C;
`decisions.md` #3), the route-plus-pin fixes for dogfood findings 14 and 15 (`decisions.md` #8),
and, by a later user scope change (`decisions.md` #10), the ranking-evidence fix G for dogfood
finding 17 and the ranking-quality fixes H for dogfood findings 6, 7, 12 (in part) and 19
(H1/H2 = 19, H3 = 6 and 12 in part, H4 = 7, H5 = the combined invariants).

## Classification

- Type: FEATURE — new host behaviour, a new setting and new evidence-RPC data; no existing capability
  is removed.
- Estimate: XL (`decisions.md` #22) — changes span lane-routing (gather, scoring, option cap,
  model choice, reviewer exclusion), vscode-lm-tools (spawn path), agent-sdk (hook events),
  rpc-handlers (coordinator, evidence RPC), task-specs/tasks entry points, shared types, an
  outcome-store migration and platform-core settings; five behaviours (A, F, C, G, H), each with
  failure paths, plus an intended change to the off-mode golden fixture. No renderer change is
  required.
- Priority: not defined here.

## Scope

In scope:

- A. Spawn-time routing policy for a `ptah_agent_spawn` that names a lane (`cli` or `ptahCliId`)
  and carries no `route`, plus two fixes to the route-plus-pin path of the same resolver
  (dogfood findings 14 and 15; `decisions.md` #8).
- F. Bypass audit: counts of pinned-without-route spawns and of unrouted Agent-tool subagent
  runs, exposed through the existing `agent:getRoutingEvidence` RPC contract only.
- C. Host-run Gate 0.1 at plan approval, with a next-turn `Routing:` reminder that carries the
  `routeId`.
- G. Ranking evidence: the gather fixes for dogfood finding 17 from `research-routing-evidence.md`
  §4 (user scope change relayed by the coordinator on 2026-12-01).
- H. Ranking quality: neutral limit score for lanes with no usage source, a non-fixed tie-break at
  the option cap, routed model and effort per lane row and for pinned spawns, and author-family
  exclusion for every review phase (dogfood findings 6, 7, 12 in part and 19; `decisions.md`
  #10, #15-#19). Bound by the same "no scope additions" rule as the out-of-scope list below.

Out of scope:

- B. `PreToolUse` routing of the `Agent` tool — separate PR (`context.md`, `decisions.md` #3).
  F only counts unrouted subagent runs; it does not block or re-route them.
- D. Changes to the scope-check nudge (`ROUTING_NUDGE_TEXT`) — separate PR.
- E. Re-routing after a lane failure — separate PR.
- These dogfood findings in `routing-dogfood.md` are separate follow-up tasks (`decisions.md`
  #8, #18, #19, #22): 1, 2, 5 (rotation bias), 8, 9, 10, 11, 13, 16, 18, 21 and 23 (lanes that
  cannot run a scoped edit; the route input has no required permission per phase), the stop-text
  part of 22 (its error-derived `at-limit` mark is only verified in architecture, see Risks), the
  "reviewed run" clause of H4, and the distinct-executor count of H5. Findings 6, 7, 12 (in part),
  14, 15, 17 and 19 are in scope through A, G and H. Findings 3 and 4 are addressed only to the
  extent that their root cause, finding 17, is fixed by G; any separate persistence, query or
  matrix-file change for them is a follow-up. None of the follow-ups may be added during
  architecture or implementation; moving one into this task needs an explicit scope decision
  recorded in `decisions.md` and an amendment to this document. A must still degrade cleanly when
  ranking is unavailable (criterion 1.10).
- From research §4: moving generated-view publication off the ranking path, a cache-only or
  separately refreshed quota path, and any change to interactive/provider quota timeout
  defaults — follow-ups unless timings prove them necessary.
- Renderer changes to the decision-matrix page — F stops at the RPC result (`context.md` scope F);
  showing the counts is a follow-up.
- Resume spawns (`resume_session_id`) — unchanged by A. Spawns that carry a `route` get no
  `routingBypass`; their only change is the route-plus-pin fix in criteria 1.15-1.16.

## Requirements

### 1. Spawn-time routing policy (A)

Requirement: the spawn path — when an agent pins a lane without a route — applies a
user-chosen policy, so that a bypass of the router is either visible to the agent with a better
option, or refused unless justified.

Setting contract:

- Key: `ptah.agentOrchestration.spawnRoutingPolicy` (section `ptah`, key
  `agentOrchestration.spawnRoutingPolicy`), next to `agentOrchestration.hostRouting`.
- Values: `off | advise | enforce`. Default `advise`.
- A missing, non-string or unknown stored value reads as `advise`.
- Registered in the file-settings key list and defaults (`file-settings-keys.ts`) and the settings
  export list (`settings-export.types.ts`), like `agentOrchestration.hostRouting`.

Justification contract:

- `ptah_agent_spawn` gains an optional `pinReason` string argument. Its presence is the caller's
  statement that the user or the agent named the lane for this task on purpose. The host does not
  judge its content.
- Validation: a non-string value, a value that is empty after trimming, or a value longer than
  500 characters after trimming is a validation error. A valid value is trimmed, and the trimmed
  text is what is echoed.
- Precedence: `pinReason` is validated with the other spawn arguments, before any routing, for
  every input shape — named lane without route, `route`, route plus pin, `resume_session_id` and
  unpinned. An invalid `pinReason` fails every one of them; a valid one on a route, resume or
  unpinned spawn is accepted and has no effect.

Policy entry point: the policy applies to `ptah_agent_spawn` calls handled by the MCP dispatcher
through `resolveSpawnRoute`, whoever the caller is (the main session, a subagent, a provider CLI
lane's nested MCP call, or the benchmark). No caller class is exempt; a first-party caller that
pins a lane must pass `route` or `pinReason` itself.

Result contract (added to the spawn result next to `routing`; every existing field of the spawn
result and of `routing` keeps its name, type and meaning):

- `routingBypass`: present only when the spawn named a lane without a route, the policy is not
  `off`, and the spawn started. Fields:
  - `policy`: `advise | enforce`.
  - `pinnedLane`: the named lane id.
  - `ranking`: `ranked` when the ranker answered, `unavailable` when it did not (degraded cases
    below).
  - `pinHeld`: `true` when the ranking chose another lane; `false` when the pin was also the
    ranked choice or `ranking` is `unavailable`.
  - `reason`: `at-limit | ranked-lower | ineligible`, or `null` when `pinHeld` is `false`.
  - `pinReason`: the trimmed echo, or `null`.
  - `alternative`: `{ laneId, total, model, effort }` or `null`. `null` when the pin was already
    the best choice, when no other eligible, not-at-limit lane exists, or when `ranking` is
    `unavailable`. `model` and `effort` are the values the router resolves for that lane, or the
    router's documented default marker (`lane-default`) when it resolves none.

Degraded cases (named lane, no route, policy not `off`):

| Case | `advise` | `enforce` with valid `pinReason` | `enforce` without `pinReason` |
| --- | --- | --- | --- |
| Host has no ranker (resolver line 28) | spawn; `routing` absent; `routingBypass` with `ranking: "unavailable"`, `pinHeld: false`, `reason: null`, `alternative: null` | same as `advise`, with `policy: "enforce"` and the echo | refuse; error says routing is unavailable and to pass `pinReason` |
| Ranker answers `unavailable`, throws, or times out for an otherwise valid pin | same as the row above | same as the row above | same as the row above |
| Pinned lane is unknown or not a lane (`unknown lane <id>`, `route-decide.service.ts:298`) | today's error, unchanged | today's error, unchanged | today's error, unchanged |

Acceptance criteria:

1. When the setting is `off`, and a spawn names a lane without a route, the system shall spawn
   the named lane and return a result with no `routingBypass` field; the `routing` field and the
   recorded `routing_source` shall be the same as before this change.
2. When the setting is absent, the system shall behave as `advise`.
3. When the setting is `advise`, and a spawn names a lane without a route, the system shall spawn
   the named lane and return `routingBypass` with `policy: "advise"`, `pinnedLane` equal to the
   named lane, `ranking: "ranked"`, and `pinHeld`/`reason` taken from the ranking; the existing
   `routing` field shall still be present with every current field.
4. When the setting is `advise`, and the ranking chose a different eligible lane, the system shall
   return `routingBypass.alternative` with that lane's `laneId` and `total`, and `model` and
   `effort` equal to the values the router resolves for that lane in that ranking, or the
   documented `lane-default` marker when it resolves none; the test shall assert the exact
   expected values, not only non-empty strings.
5. When no other eligible, not-at-limit lane exists, or the pinned lane is itself the ranked
   choice, the system shall return `routingBypass.alternative: null`, `pinHeld: false`,
   `reason: null`, and still spawn the named lane.
6. When the setting is `enforce`, a spawn names a lane without a route and without `pinReason`,
   the system shall refuse the spawn without starting a process; the error text shall name the
   ranked alternative lane (or say none exists) and tell the caller to pass `route` from
   `ptah_route_decide` or a `pinReason`.
7. When the setting is `enforce`, and the spawn carries a non-empty `pinReason`, the system shall
   spawn the named lane and return `routingBypass` with `policy: "enforce"` and the echoed
   `pinReason`.
8. When a spawn carries a `route` (with or without a different pinned lane), or resumes by
   `resume_session_id`, the system shall apply none of criteria 3-7 and return no
   `routingBypass`; it shall behave as today except for the route-plus-pin fixes in criteria
   15-16 and the routed model and effort choice of criterion 5.3 (H3).
9. When a spawn names no lane and no route, the system shall behave as today (ranking chooses).
10. When ranking is unavailable for an otherwise valid pin (no ranker in the host; the ranker
    answers `kind: "unavailable"`, throws, or times out) the system shall follow the degraded-case
    table: under `advise`, and under `enforce` with a valid `pinReason`, spawn the named lane and
    return `routingBypass` with `ranking: "unavailable"`, `pinHeld: false`, `reason: null` and
    `alternative: null`; under `enforce` without `pinReason`, refuse without starting a process,
    with an error that says routing is unavailable. Each of the four causes has its own test.
11. When `pinReason` is not a string, is empty after trimming, or is longer than 500 characters
    after trimming, the system shall reject the spawn arguments with a validation error and start
    no process — for a named-lane, routed, route-plus-pin, resume and unpinned spawn alike. When
    it is valid with surrounding whitespace, `routingBypass.pinReason` shall be the trimmed text.
12. When the setting value changes, the next spawn shall use the new value without a restart.
13. The `ptah_agent_spawn` tool description shall document `pinReason` and the three policy
    values.
14. When the pinned lane is unknown or not a lane, the system shall return today's error
    unchanged under `off`, `advise` and `enforce`, with or without `pinReason`.
15. When a spawn carries a valid `route {routeId, phaseId}` and names a different lane (dogfood
    finding 14), the system shall spawn the named lane and return `routing.facts.routeId` and
    `routing.facts.phaseId` equal to the passed route, not a new spawn route. The outcome row of
    that run shall keep `routing_source: 'pin'` and carry the passed route in two new nullable
    outcome columns, `route_id` and `phase_id` (added by a new outcome-store migration and on the
    shared outcome record type); a non-null `route_id` on a `pin` row is the pin-override marker.
    A test shall assert `routing_source: 'pin'`, `route_id` and `phase_id` equal to the passed
    route, and both columns null for a pinned spawn without a route.
16. When a spawn carries a valid route and names a different lane (dogfood finding 15), the
    system shall rank that override with the route phase's kind and the reviewer rules Gate 0.1
    applied to that phase, so `routing.alternative` never names a lane Gate 0.1 excluded for that
    phase (fixture: a review phase whose Gate 0.1 roster excluded a lane as `reviewer-family`;
    the alternative shall not be that lane).
17. When the stored policy is a non-string, an empty string, or an unknown value (for example
    `42`, `""`, `"ENFORCE"`), the system shall treat it as `advise` and start the spawn.
18. When a legacy pinned spawn (named lane, no route, no `pinReason`) runs with the setting
    absent, `off` or `advise`, the system shall start the process for both lane selectors —
    `cli` and `ptahCliId` — including when ranking times out (the pin starts, per criterion
    1.10).
19. Compatibility: tests shall show that named-lane and route-plus-pin `ptah_agent_spawn` calls
    still start under the default setting through the Electron host, the shared host wiring of
    `resolveSpawnRoute`, a provider CLI lane's nested MCP call, and the benchmark consumers
    `platform-cli` and `cli-engine`.
20. When the setting is `enforce`, every first-party caller that pins a lane without a route
    (identified by the architect in `implementation-plan.md`, including any in `platform-cli` and
    `cli-engine`) shall pass `route` or `pinReason` explicitly and still start; no caller class,
    including provider CLI lanes, is exempted from the policy.

### 2. Bypass audit (F)

Requirement: the host records how often work is dispatched around the router and returns it in
the decision-matrix RPC data, so that the user can see whether routing is being followed.

Counting contract:

- Counted spawn event: a successful process start of a `ptah_agent_spawn` call. Resumes
  (`resume_session_id`) and spawns whose process failed to start are not counted.
  - `pinnedWithoutRoute`: the call named a lane and had no `route`. Split by `policy` at spawn
    time (`off | advise | enforce`) and by `pinReason` presence (`withPinReason`,
    `withoutPinReason`).
  - `routedSpawns`: the call carried a `route` (including a route plus a different pin — an
    override counts as routed, not as a bypass) or named no lane and the ranking chose. This is
    the denominator.
- `enforceRefusals`: policy-only refusals — criterion 1.6 and the `enforce`-without-`pinReason`
  refusal of criterion 1.10. Validation errors (1.11) and unknown-lane errors (1.14) are not
  counted.
- `unroutedSubagentRuns`: starts of an `Agent` or `Task` tool call that the host observes in a
  session of the workspace, from the main conversation or a subagent. In this PR every such start
  counts, because routing of the Agent tool is part B; the counter exists so B's effect can be
  measured.
- Attribution: a spawn is counted under the host-injected `parentSessionId`
  (`protocol-dispatcher.ts:1449`), scoped to its workspace. A nested spawn made by a CLI lane
  counts once, under that lane's injected parent session, and is not also attributed to an
  ancestor session.
- Dedupe identity: one logical invocation has one durable event identity — the `toolUseId` for
  an Agent/Task start, the spawned agent id for a spawn start, and an opaque host-generated event
  id for a refusal. A second write of the same identity (retry, duplicate hook, replay after
  restart) does not change any count.
- Persistence: events go to a separate persistent audit store (not `lane_outcome_records`:
  refusals have no outcome row, and a start must be countable before the run completes). Its
  schema is an architecture decision. Recording is asynchronous and off the spawn path; an event
  is visible to every `agent:getRoutingEvidence` call that starts after its write has completed.
- Window: an event is inside the window when its timestamp is at or after
  `now - windowDays × 24 h`, the same window the existing evidence uses.

Where the counts surface (RPC contract only; no renderer change in this PR):

- `AgentGetRoutingEvidenceResult` gains a `bypass` object (or `null`, criterion 2.8) with
  `totals` for the workspace over the window and `sessions`: per parent session id, the same
  counts. Both levels carry the four counters, the `policy` split and the `pinReason`-presence
  split of `pinnedWithoutRoute`. `sessions` is ordered by the latest event time, most recent
  first (ties by session id), capped at 50; `totals` include every session in the window, also
  those beyond the cap.

Acceptance criteria:

1. When a lane is spawned with a named lane and no route and its process starts, the system shall
   increase `pinnedWithoutRoute` by one for the parent session and in the totals, in the bucket
   for its policy and for its `pinReason` presence; when the process fails to start, or the spawn
   is a resume, no counter shall change.
2. When a spawn is refused by policy under `enforce` (criteria 1.6 and 1.10), the system shall
   increase `enforceRefusals` for that session and shall not increase `pinnedWithoutRoute`; a
   validation or unknown-lane error shall change no counter.
3. When a spawn carries a `route` (with or without a different pin), or ranking chose the lane,
   and its process starts, the system shall increase `routedSpawns` and no bypass count.
4. When an `Agent` or `Task` tool call starts in a session, the system shall increase
   `unroutedSubagentRuns` for that session by one; a retried or duplicate event for the same
   `toolUseId` shall count once.
5. When `agent:getRoutingEvidence` is called, the result shall include `bypass.totals` and
   `bypass.sessions` with the policy and `pinReason`-presence splits at both levels, and every
   number shall be a non-negative integer.
6. When all four counters are zero in the window, the result shall include `bypass` with zero
   totals and an empty `sessions` list, not omit the field; the policy and `pinReason`-presence
   split buckets in `totals` shall be present with value 0, not absent. When only `routedSpawns` is non-zero
   (routed-only fixture), the session shall appear in `sessions` with zero bypass counts.
7. When the app restarts, counts recorded before the restart shall still be returned for events
   inside the window; when the same event identity is written again after the restart (retry
   fixture), it shall be counted once.
8. When the bypass data cannot be read, `agent:getRoutingEvidence` shall still return the lane
   and decision-model evidence, with `bypass: null`, and log the failure with an error class and
   no prompt text.
9. (Removed: no renderer requirement in this PR; F is satisfied through the RPC result alone.)
10. The recorded data shall hold counts, opaque event ids, session ids, lane ids, policy,
    `pinReason` presence and timestamps only — no task text and no `pinReason` text.
11. When events exist in two workspaces, `agent:getRoutingEvidence` for one workspace shall
    return none of the other workspace's events (cross-workspace fixture).
12. When an event's timestamp is exactly at the window start it shall be counted, and one
    millisecond earlier it shall not (window-boundary fixture).
13. When 51 or more sessions have events in the window, `sessions` shall hold the 50 with the
    latest event time, most recent first, and `totals` shall equal the sum over all sessions
    (ordering-and-cap fixture).
14. When an event's write has completed, the next `agent:getRoutingEvidence` call shall include
    it; the spawn result and tool result shall not wait for the write.
15. When a CLI lane makes a nested `ptah_agent_spawn`, the event shall be counted once, under the
    injected `parentSessionId` in its workspace, and not under any ancestor session.

### 3. Host-run Gate 0.1 at plan approval (C)

Requirement: when a plan is approved, the host — not the agent — runs `route_decide` stage
`gate-0.1` with the planned phases and tells the agent the route on its next turn, so that phase
spawns can pass `route {routeId, phaseId}`.

Trigger events (each in a session of the Electron host):

Common conditions for every trigger and every criterion below: host routing is enabled
(`HostRoutingSetting.isEnabled()`), the action succeeded, and — for file triggers — the path
passes validation: it resolves inside the session's `workspaceRoot` to exactly
`.ptah/specs/<TASK_ID>/<name>`, where `<TASK_ID>` is a task folder name (`TASK_YYYY_NNN_xxxx`,
or the legacy form without the suffix) and `<name>` is one of the file names listed below.

Approval triggers (each starts a Gate 0.1 run for the approved revision):

- T1. The user approves an `ExitPlanMode` request (`ExitPlanModeService.handleExitPlanMode`
  returns `behavior: 'allow'`). The plan text is the `ExitPlanMode` `plan` input. The task is the
  one linked to the session, if any; otherwise none.
- T2. A committed status transition of a task from `backlog` or `blocked` to `in_progress`:
  the write returned success and the previous status was `backlog` or `blocked`. It is
  attributed only on the MCP `ptah_task_update` path (`protocol-dispatcher.ts:3279`), by its
  caller session. The `tasks:updateStatus` RPC (`tasks-rpc.handlers.ts:836`) carries no session id
  (`tasks-rpc.schema.ts:143-147`) and never triggers (`decisions.md` #20). Same-status writes,
  `in_review`, `done`, and edits of the status line by hand or through the file watcher do not
  trigger. The plan text is the task's `implementation-plan.md`.
- T3. A successful `Write` or `Edit` (the two are equivalent; no other tool triggers) of
  `.ptah/specs/<TASK_ID>/batches.md` or the legacy `.ptah/specs/<TASK_ID>/tasks.md`. A batch
  breakdown is written after the plan is approved, so this write conveys approval. The plan text
  is the task's `implementation-plan.md`.

Pending-revision updates (never start a Gate 0.1 run by themselves):

- A successful `Write` or `Edit` of `.ptah/specs/<TASK_ID>/implementation-plan.md` only updates
  the pending plan of that task; it is routed at the next approval trigger.

Attribution: a tool call from the main conversation is attributed to its session; a tool call
from a subagent (post-tool-use payload with `agentId`) is attributed to the parent session the
payload carries in `sessionId`. A tool call whose session cannot be resolved is ignored.

Approved-plan identity:

- One canonical identity across T1-T3: the session id plus a SHA-256 of the normalised plan
  text. Normalisation: strip a leading byte-order mark, convert CRLF and CR to LF, and remove
  trailing whitespace at the end of the text. The hash covers the plan text only — not
  `batches.md`/`tasks.md`, not `task.md`, not the task id. So an `ExitPlanMode` plan and a saved
  `implementation-plan.md` with the same text (in any line-ending form) are the same revision.
- When T2 or T3 fires and `implementation-plan.md` is missing or unreadable, the system runs no
  gate, reserves nothing, queues no reminder and logs `plan-missing` with the task id.
- When T1 and a later T2/T3 carry different plan text, they are different revisions; the later
  one supersedes the earlier one (budget rules below).

Run and spend budget:

- Reservation: the identity is reserved before any asynchronous work for it (file read
  excepted, which happens under the per-session serialisation below) and before `route_decide`
  starts. The reservation stays for the life of the session, also when the run fails or times
  out; a replay of a reserved revision does nothing.
- Per session, triggers are handled in arrival order; at most one Gate 0.1 invocation is active
  and at most one revision — the latest — is pending. A newer revision replaces the pending one
  before any model dispatch (rapid edits coalesce).
- Model spend: at most one host-initiated decision-model provider dispatch per plan revision,
  shared across both Gate 0.1 passes (`route-decide.service.ts:479,500`), any host pre-flight
  for that session that starts after the revision's trigger and before its reminder is
  delivered, retries and timeouts. Phases beyond that budget are resolved by ranking alone.
- Ordering rule for a host pre-flight already in flight when the trigger fires (`decisions.md`
  #20): that pre-flight keeps its dispatch, and the Gate 0.1 run for that revision resolves every
  phase by ranking with 0 further decision-model dispatches. So the window from trigger to
  delivery or discard holds at most one host-initiated dispatch for the session, whichever path
  started first.
- Superseded work (a newer revision exists for the session) and expired work (the session ended)
  enqueue no reminder.

Phases passed to `route_decide`:

- Parsed from the plan's phase or batch list, in plan order, each with its phase id and mapped
  to the router's phase kinds (`plan`, `implement`, `review`, `research`, `tests`, `docs`). When
  no phases can be read, the host uses `REMINDER_PHASES`.
- The required task type is the attributed task's `task.md` `type`; with no task, the session's
  latest host pre-flight `taskType` answer. The required depth is the session's latest host
  pre-flight `depth` answer. When a required value has no source, the host runs no gate and logs
  `labels-missing`.

Reminder delivery:

- Delivery means the first eligible turn of the session after the result is queued (the trigger
  itself returns at once).
- Roster rows: one per routed phase, in plan order, `<phaseId> <kind>=<executor>`. A lane
  executor shows its lane label (cut to 32 characters as today); a non-lane executor shows its
  executor label (for example `subagent:plan`, `child-session`); a phase with no choice shows
  `unavailable`.
- Budget: the mandatory text — the `Routing:` heading, `routeId:"<id>"` and the instruction to
  pass `route {routeId, phaseId}` — is always kept. Rows follow in plan order while the whole
  reminder stays within 600 characters; when a row does not fit, it and every later row are
  dropped and ` +N more` is appended, N being the number of dropped rows, still within 600.

Acceptance criteria:

1. When the user approves an `ExitPlanMode` request, host routing is enabled, and the required
   task type and depth have a source (see Phases; otherwise no gate runs and `labels-missing` is
   logged, criterion 3.16), the system shall call `route_decide` stage `gate-0.1` once for that
   plan, with the request text taken from the
   plan (at most 8000 characters) and at least one phase.
2. When a committed `backlog`/`blocked` -> `in_progress` transition is attributable to a session
   (T2) and the task has a readable `implementation-plan.md`, the system shall run Gate 0.1 once
   for that plan revision; for a same-status write, `in_review`, `done`, a watcher-observed edit,
   or any `tasks:updateStatus` RPC call, it shall not run Gate 0.1.
3. When a `Write` or `Edit` of `.ptah/specs/<TASK_ID>/batches.md` or legacy `tasks.md` succeeds
   (T3), the system shall run Gate 0.1 once for the task's current plan revision. When a `Write`
   or `Edit` of `implementation-plan.md` succeeds, the system shall run no gate and shall route
   the updated plan at the next approval trigger.
4. When a write targets any other file name, a path outside `.ptah/specs/<TASK_ID>/` of the
   session's workspace, uses another tool, or fails, the system shall not run Gate 0.1; when
   `implementation-plan.md` is missing, it shall log `plan-missing` and reserve nothing.
5. When a subagent (post-tool-use payload with `agentId`) makes a qualifying write, the system
   shall run the gate for the parent session in the payload's `sessionId` and queue the reminder
   there, not for the subagent; when no session can be resolved, it shall do nothing.
6. When two or more triggers fire for the same approved-plan identity — including overlapping
   triggers that arrive while the first run is active, an `ExitPlanMode` plan and a saved
   `implementation-plan.md` that differ only in line endings or a trailing newline, and a replay
   after a failed run — the system shall make at most one `route_decide` call.
7. When a newer plan revision is approved while a run is active, the system shall keep only the
   latest pending revision, run it after the active run, and queue no reminder from the
   superseded run, also when the older result arrives last.
8. When Gate 0.1 returns for the latest revision, the system shall queue one reminder for the
   session, beginning with `Routing:`, containing `routeId:"<id>"` and the roster rows defined
   under Reminder delivery, delivered on the first eligible turn after it is queued through the
   existing next-turn reminder queue.
9. When the reminder with all rows would exceed 600 characters, the system shall keep the
   mandatory text, keep rows in plan order while they fit, and end with ` +N more` where N is
   the number of omitted rows; the result shall be at most 600 characters. Fixtures: a roster
   that fits (all rows shown), and a 12-phase roster with 32-character labels (rows omitted and
   counted correctly).
10. When a host-routing pre-flight reminder and a Gate 0.1 reminder are both pending for the
    same session, the system shall deliver the Gate 0.1 reminder, regardless of enqueue order,
    and at most one `Routing:` reminder per turn; when a pre-flight that started before a Gate
    0.1 reminder was delivered finishes after that delivery, its reminder shall not be
    delivered.
11. When `agentOrchestration.hostRouting` is off or the decision model is unset
    (`HostRoutingSetting.isEnabled()` false), the system shall not run Gate 0.1 on any trigger.
12. When `route_decide` fails, times out, or returns no roster, the system shall not block the
    turn, shall log the stage and error class without plan text, and shall queue no reminder.
13. When the trigger fires, the user's turn and the tool result shall not wait for Gate 0.1;
    the gate runs in the background.
14. When the session ends before Gate 0.1 returns, the system shall discard the result, queue
    nothing, and drop the session's pending revision and reservations (teardown fixture).
15. When a spawn in that session later passes the queued `routeId` with a listed `phaseId`, the
    spawn shall resolve through the existing route path (`resolveSpawnRoute` line 71-79) and
    record no bypass under requirement 2.
16. When a plan fixture with a recognisable phase list (for example `plan`, `implement`,
    `review`, `tests`) is approved, the `route_decide` call shall receive exactly those phase
    ids, in plan order, with the mapped kinds; when a plan fixture has no readable phase list,
    it shall receive `REMINDER_PHASES`. Both fixtures shall assert the task type and depth passed
    and their source; with no source, no gate shall run and `labels-missing` shall be logged.
17. Provider-dispatch budget: with a counting fake provider, the system shall make at most one
    decision-model provider dispatch per plan revision in each of these fixtures — a mixed
    implementation/review roster (both passes run), concurrent duplicate triggers, a cold load
    (empty caches), a timed-out dispatch (no retry dispatch), a host pre-flight for the same
    session that starts after the trigger and before delivery, and a host pre-flight for the same
    session that started before the trigger and is still in flight when it fires (that pre-flight
    keeps its one dispatch; the gate makes 0 dispatches and ranks every phase); phases beyond the
    budget shall be ranked.
18. When rapid successive revisions arrive while a run is active, the system shall dispatch no
    model request for any revision that was replaced while pending.

### 4. Ranking evidence (G)

Requirement: the router's evidence gather (`libs/backend/lane-routing/src/lib/pipeline/gather.ts`)
keeps the capability-matrix, outcome and lane-limit evidence that is ready when one lane is slow,
so that rankings — at spawn time (A) and in Gate 0.1 (C) — use real priors instead of a neutral
50 for every candidate. Today `loadMatrix` receives `listedPromise` (gather.ts:243-246) and waits
for all model listings before reading any matrix file, and a gather timeout fabricates
`matrix-invalid (timeout)` and `outcomes-unavailable` (research §1-§3; dogfood finding 17).

Acceptance criteria:

1. (G1) When lane ids are known, the system shall start the capability-matrix load without
   waiting for model listings; when listing completes, the matrix load's `reasons` array shall
   still contain the catalog-match entry that the seed-to-catalog match
   (`matchSeedToCatalog`, `matrix/capability-matrix.store.ts:36`) produces today for the same
   fixture. A test shall assert that `reasons` entry.
2. (G2) When the gather times out before the matrix load finishes, the system shall report the
   reason token `matrix-timeout`; when it times out before the outcome reader finishes, it shall
   report `outcomes-timeout`. A timeout is not a file or reader failure (`decisions.md` #21):
   `matrix-invalid:` shall appear only when the matrix file is missing, unreadable or invalid, and
   `outcomes-unavailable` only when the outcome reader throws or rejects. Tests shall assert the
   exact tokens `matrix-timeout` and `outcomes-timeout` and the absence of `matrix-invalid:` and
   `outcomes-unavailable` in the timeout fixtures.
3. (G3) When lane-limit evidence is gathered for routing, the gather shall fan out one bounded
   limit read per row through the existing limit-evidence port, all rows in parallel, each with
   the same deadline: the remaining gather budget minus a settlement margin (`decisions.md` #21).
   Rows that are ready shall be kept; a row that misses the deadline shall be reported for that
   row only, not lose the whole batch. A test with one slow row and fast rows shall assert
   `lookup: 'timeout'` for the slow row and `lookup: 'ok'` with a non-neutral limit state for each
   fast row.
4. (G4) A test with one slow lane catalog (listing slower than the gather budget) and a valid
   matrix with outcome history shall show that the other candidates do not all receive a neutral
   prior with zero samples, and that the fast lanes' limit rows are kept.

### 5. Ranking quality (H)

Requirement: with evidence available (G), the router shall spread work across eligible lanes by
merit, not by which lane happens to have a usage source. Added by user decision on 2026-12-01
(decisions.md row 10). Evidence from this task's own Gate 0.1 roster (route `55371de6…`):
codex scored 55 and every other lane 50 only because unknown limits score `limit -5`; grok,
kimi, opencode and Anubis were `pruned` with cause `option-cap` (`pipeline/model-refine.ts:435`,
`pipeline/phase-plan.ts:456`) in plan, architecture and review phases; every lane row returned
`model: lane-default`; and a claude-written document was routed to a claude-family reviewer.

Acceptance criteria:

1. (H1) When a lane's limit state is `unknown` and its `LimitEvidence.status` is
   `no-usage-source`, the system shall score its limit part as 0, the same as `confirmed-room`.
   Every other `unknown` reading (for example an unconfirmed provider reading) keeps today's
   `limit -5`, except an unconfirmed pool reading at 90% or more, which I5 classifies as
   `near-limit` or `at-limit`; `near-limit` keeps its current adjust; `at-limit` is not scored (it is excluded
   before scoring, `score.ts:428`) and is not part of this rule (`decisions.md` #16). A test shall
   show that `unknown` with `LimitEvidence.status: 'no-usage-source'` versus `confirmed-room`,
   with equal priors and learned parts, both have limit part 0 and tie on score. Golden-fixture
   consequence: the off-mode fixture `pipeline/__fixtures__/route-off-golden.json` changes on
   purpose for its `no-usage-source` lanes (`parts.limit` -5 to 0, `total` 50 to 55, and the
   `limit -5` text in `explanation`/`reason`); `decisions.md` #16 supersedes the pinned values,
   and no other field of that fixture shall change because of H1.
2. (H2) When eligible candidates exceed the option cap, a candidate `pruned` with cause
   `option-cap` shall have a strictly lower score than every kept candidate, or an equal score
   and lose a tie-break that is not a fixed lane order (`decisions.md` #15). A test with all
   eligible lanes tied on score and a cap of 4 shall show that successive routes from a defined
   starting state put every eligible lane in the kept set at least once.
3. (H3) When a lane's model list is available (`modelListStatus: ok`) and the matrix has a cell or
   seed row for that lane and phase kind, the roster row shall name a concrete model and effort
   from that evidence. `lane-default` shall appear only when the lane has no usable model list or
   no evidence row, and the row's `reason` shall say which; the existing "no profile" reason text
   satisfies this for the no-evidence case (`decisions.md` #17). A pinned spawn without `model`
   shall use the routed model when one exists, and the setting (`codexModel`, `antigravityModel`)
   only as the fallback. Effort precedence: the request's effort, then the routed effort, then the
   setting or default; when the evidence carries no efforts, the routed effort is absent and the
   setting or default applies. The outcome row of a spawn that used the routed model shall carry
   the new `model_source` value `route` (added to `OUTCOME_MODEL_SOURCES`) and the routed choice
   in the existing `routed_model`/`routed_effort` columns; tests shall assert `model_source:
   'route'` with `routed_model` set, and `model_source: 'setting'` when no routed model exists.
4. (H4) When a phase is a `document-review` or `review` and any chosen earlier phase of the same
   route (any kind, not only `implement`) has a known author family, the system shall exclude
   every candidate of those families, including subagents and child sessions, and choose from the
   other families (`decisions.md` #18). When no other-family candidate is eligible, the row shall
   use the existing `exclusionReason: 'reviewer-family'` with `needsDisclosedFallback: true`; no
   new fallback cause is added. Fixtures: a `plan` -> `plan-review` pair whose plan executor is
   claude-family shall not get a claude-family reviewer; a route where every eligible reviewer is
   of the author's family shall return the disclosed-fallback row.
5. (H5) A Gate 0.1 golden test for a 9-phase FEATURE roster with 6 eligible lanes of 5 families
   shall show no `option-cap` prune of a candidate with a strictly higher score than a kept one,
   no same-family reviewer for a document review, and no score gap between two lanes caused only
   by one of them lacking a usage source (`decisions.md` #19).

### 6. Per-model-pool limits (I)

Requirement: limit evidence, ranking and spawn checks shall work per **(lane, model pool)**, not
per lane, for every provider that reports more than one quota pool. Added by user decision on
2026-12-01 (decisions.md rows 24, 27). Evidence: antigravity reports separate windows
"Claude and GPT models" (5-hour **100%**, weekly 61%) and "Gemini Models" (5-hour 3%, weekly 2%),
but the lane state is one `unknown` value and the router ranks antigravity as one candidate
(dogfood finding 27). The Kimi plan meter itself is restored in a separate task
(`TASK_2026_2380_ccfc`, branch `fix/kimi-plan-usage-meter`); this section only consumes its
windows when that task lands.

Grounding (verified by review `review-task-description-i.md`): antigravity windows already carry
`PlanLimitWindow.group` (`plan-limit.types.ts:91`, set in `antigravity-usage.parser.ts:80`), but the
group is display-only (`plan-limit.types.ts:87-89`) and windows carry no `modelScope`, so
`applicableLimits` applies every window to every model (`lane-state.ts:90-98`). I changes the
`group` contract from a display name to a pool identity; the doc comment changes with the code.

Acceptance criteria:

1. (I1) When a provider's usage reading names the model group a window applies to, the system
   shall keep that window under a pool key for the lane. The pool key is derived by a Ptah-owned,
   per-provider pool table (I2), not by parsing display text; keys such as
   `antigravity/claude-gpt` and `antigravity/gemini` are illustrative. A reading with no model
   group shall keep today's lane-wide key.
2. (I2) A Ptah-owned per-provider pool table (provider id → pool key → model-id match rules and
   the provider group name it covers) shall live in the shared plan-limits utilities and map each
   listed lane model to exactly one pool. The provider does not report which models belong to a
   group, so the table is maintained by Ptah. On a lane with more than one pool, a model that
   maps to no pool shall get the most restrictive state across all of that lane's pools (today's
   lane-wide classification). A test shall cover antigravity Claude, GPT and Gemini model ids and
   an unknown model id (asserting the most-restrictive fallback).
3. (I3) When the router ranks a lane, the row's model shall be resolved first (H3 routed model,
   else setting model, else lane default), and then the candidate's limit state shall be the state
   of that model's pool. A test shall show, from one antigravity reading with the Claude/GPT
   5-hour window at 100% (`provider-unofficial`) and Gemini at 0%, `at-limit` for a Claude row and
   not `at-limit` for a Gemini row.
4. (I4) A pool "has room" when its state is `confirmed-room` or `unknown` (not `near-limit`, not
   `at-limit`). When the pool of the row's model is `at-limit` and another pool of the same lane
   has room, the roster row shall offer the lane with a model from that pool; this free-pool model
   overrides the H3 model only in that case. The row's `reason` shall name both pools. When no
   pool of the lane has room and every pool is `at-limit`, the lane shall be excluded as today
   (`hard-constraints.ts:153`).
5. (I5) For a pool reading from an unconfirmed (`provider-unofficial`) source: used >= 100% shall
   count as `at-limit` for the pool (matching the spawn gate's `fullWindow` rule,
   `agent-limit.formatter.ts:199-209`); used 90% to under 100% shall count as `near-limit`. So the
   pool scores `at-limit` (excluded) or `near-limit` (-10) instead of `unknown` (-5). H1's "every
   other `unknown` reading keeps -5" sentence shall reference this exception.
6. (I6) A spawn with a pinned `cli` and no `model` (A path) shall check the pool of the model it
   would run. When that pool is `at-limit` and another pool of the same lane has room, the A
   result shall be `pinHeld: true` with `alternative = { laneId: <pinned lane>, model: <free-pool
   model>, effort, total }`. Criterion 1.5 (`alternative: null`, `pinHeld: false`) applies only when
   the ranked choice is the pinned lane with a model from the same pool. The spawn gate's existing
   block on a full pool is unchanged in every policy mode; `enforce` adds no extra rule here. So:
   an unforced spawn whose pool is `at-limit` is refused by the gate, and the refusal shall name
   the free-pool model of the same lane first in its alternatives (so the caller can spawn again
   with that `model`); the `pinHeld: true` A result above applies only to a spawn that starts
   past the gate (`force: true`). A test shall cover both paths.
7. (I7) An error-derived `at-limit` mark from a lane failure (for example HTTP 402/429) shall
   record the failed model's I2 pool key in `OwnerLimitEvidence.modelScope`, with the reset time
   from the error when present, else from the latest pool reading, else a fixed cool-down. A test
   shall assert that a sibling pool of the same lane stays unmarked.
8. (I8) For a lane with more than one pool: `AgentRoutingEvidenceLane`
   (`rpc-routing-evidence.types.ts:47`) shall gain a `pools` array
   (`{ poolKey, label, state, usedPercent, resetAt }`), and the `ptah_agent_list` per-lane limit
   lines and "Alternatives by limit state" (`agent-limit.formatter.ts`) shall show one line per
   pool. Single-pool lanes shall render as today, with `pools` absent.

## Non-functional requirements

- Performance: the trigger path for C and the counting path for F shall not add an awaited step
  to the turn or the tool result (the coordinator's existing contract: "Nothing on the reply path
  waits for it", `host-routing.coordinator.ts:9-10`).
- Security and privacy: logs and the bypass store carry ids, counts and error classes only; plan
  text, task text and `pinReason` stay in memory (coordinator privacy rule, lines 25-26).
- Compatibility: Electron is the priority host. The VS Code host and CLI lanes shall keep
  spawning; a host without the new setting shall read `advise`. Existing spawn results keep every
  current field.

## Stakeholders

| Stakeholder | What they need from this change | How they will judge it |
| --- | --- | --- |
| Ptah user | Lanes chosen by the router, or a visible reason when not | `bypass` totals in the evidence RPC fall; `enforce` refusals name an alternative; rankings show non-neutral priors |
| Coordinating agent | A route without having to remember to ask for one | A `Routing:` reminder with a `routeId` arrives the turn after plan approval |
| Routing maintainers | Data on how often routing is bypassed | `bypass` counts in `agent:getRoutingEvidence` per session |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| `enforce` blocks legitimate pins in automation (fleets, benchmark `platform-cli`) | MEDIUM | HIGH | Default stays `advise`; architect lists every internal spawner and passes `pinReason` or `route` where it pins |
| Ranking timeouts (`capability matrix load timed out`) add latency to every pinned spawn | HIGH | MEDIUM | Architect bounds the advise-mode ranking by the existing gate deadline and spawns the pin when it expires |
| Repeated plan edits fire many Gate 0.1 calls and decision-model spend | MEDIUM | MEDIUM | Canonical approved-plan identity, kept reservation, one active run plus latest pending revision, one provider dispatch per revision (C.6-C.7, C.17-C.18); tests use a counting fake provider |
| A Gate 0.1 roster for a 9+ phase plan exceeds result size (dogfood finding 9) | MEDIUM | LOW | Host consumes the roster internally; only the 600-character reminder reaches the agent |
| H1 removes the penalty for lanes with no usage source, so a lane that is in fact exhausted is favoured | MEDIUM | MEDIUM | Architect verifies in `implementation-plan.md` that the error-derived `at-limit` mark (dogfood finding 22) reaches ranking and excludes the lane, and adds a test if it does not |
| H2's non-fixed tie-break makes rankings differ between runs and breaks deterministic tests | MEDIUM | MEDIUM | Architect defines the tie-break state as an explicit input so tests set a starting state (criterion 5.2) |
| H3 routes pinned spawns to a model the user did not set, which may be unavailable or costlier | LOW | MEDIUM | Routed model comes only from an `ok` model list; the setting stays the fallback and `model_source: 'route'` makes every case visible in outcome rows |
| H4 leaves no eligible reviewer in small rosters | MEDIUM | LOW | Disclosed fallback via `needsDisclosedFallback: true`; orchestrator records the weaker-evidence label |

## Resolved questions

Resolved as the reviewer answered them (`decisions.md` #9); no open questions remain.

- T2 approval: a committed `backlog` or `blocked` -> `in_progress` transition attributable to a
  session with a qualifying plan. Same-status writes, `in_review` and `done` do not trigger
  (criterion 3.2).
- Manual and file-watcher status edits do not trigger T2: they carry no reliable session
  attribution.
- Bypass store: a separate persistent audit store, because refusals have no outcome row and a
  start must be countable before completion. Its schema is an architecture decision, bound by
  F's criteria.
- Nested MCP spawns are counted under the host-injected `parentSessionId`
  (`protocol-dispatcher.ts:1449`), scoped to the workspace; each admitted spawn or refusal is
  counted once and not also attributed to an ancestor (criterion 2.15).

## Handoff

- Next specialist: software-architect
- Why: the shape is the question — where the policy reads the setting, how the bypass counts are
  stored, and how three trigger sources feed one deduped Gate 0.1 runner in the coordinator.
