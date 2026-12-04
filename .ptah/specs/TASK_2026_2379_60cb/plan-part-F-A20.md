# Implementation Plan (part F and A.20) - TASK_2026_2379_60cb

Status: F designed; A.20 caller inventory done (by the orchestrator, see end).
Inputs: `task-description.md` §2 (F 2.1-2.15), criterion 1.20 (`task-description.md:258-261`);
`decisions.md` row 9 (separate persistent audit store; nested spawns once under injected
`parentSessionId`); `implementation-plan.md` A decision (`resolveSpawnRoute` returns
`{ spawnArgs, routing?, routingBypass?, refusal? }`, dispatcher turns `refusal` into the tool error).

## Codebase evidence (verified)

| Evidence | Location | Implication |
| --- | --- | --- |
| Highest migration is version 82; version 80 is an unused gap | `libs/backend/persistence-sqlite/src/lib/migrations/index.ts:537-551` (79, 81, 82) | Do not reuse 80. A's outcome columns (`route_id`, `phase_id`) take **83**; F's audit table takes **84** (`0084_routing_bypass_events.ts`). Slots are fixed: 0083 stays reserved for A, 0084 for F; no renumbering (Gate 2 r1, R11). |
| Migrations are `export const sql` strings registered as `{ version, name, sql }` | `migrations/0079_lane_outcome_calibration.ts:1-7`; `index.ts:537-541` | Same shape; one `.spec.ts` beside it like `0021_skill_invocation_events.spec.ts`. |
| `lane-outcomes` owns the SQLite outcome store, SQLite-or-KeyValue factory, SDK registry subscriptions | `lane-outcomes/src/lib/di/register.ts:30-48`; `di/start.ts:69-120` (subscribes `SDK_SUBAGENT_STOP_CALLBACK_REGISTRY` at 97-106); tags `scope:extension, type:feature` (`lane-outcomes/project.json:6`) | The audit store and its PostToolUse subscriber live here; depends on `persistence-sqlite` and `agent-sdk` already. |
| Workspace matching = root equal **or under** the root, normalized | `sqlite-lane-outcome.store.ts:12-17` (`WORKSPACE_MATCH`, `workspaceBindings`) | Reuse verbatim for F.11 (PostToolUse `workspaceRoot` is the SDK `cwd`, often a worktree under the root). |
| Reader scopes to `workspace.getWorkspaceRoot()` normalized | `lane-outcome-reader.service.ts:44-54` | Bypass reader uses the same `activeRoot()`. |
| lane-routing reads outcomes through a port bound in Electron with `useToken` | `apps/ptah-electron/src/di/phase-2-libraries.ts:433-437` | Bind `LANE_ROUTING_TOKENS.ROUTING_BYPASS_READER` / `ROUTING_BYPASS_RECORDER` to the lane-outcomes tokens at the same place (phase 2). |
| Evidence service: window `OUTCOME_WINDOW_DAYS = 90` | `lane-routing/src/lib/routing-constants.ts:237-238`; `evidence/routing-evidence.service.ts:62-102` | Bypass uses `nowMs - OUTCOME_WINDOW_MS` from the same `nowMs` (F window). |
| Evidence service factory, optional reader | `lane-routing/src/lib/di/register.ts:250-267` | Add optional `bypassReader` and the lane-routing logger to deps. |
| RPC handler wraps any service throw as unavailable | `rpc-handlers/.../routing-evidence-rpc.handlers.ts:60-70` | Bypass failure must be caught inside the service, not thrown (F.8). |
| Result type has no `bypass` | `libs/shared/src/lib/types/rpc/rpc-routing-evidence.types.ts:74-81` | Add `bypass: AgentRoutingBypass \| null`. |
| Spawn: `callerSessionId` = `request._callerSessionId` trimmed; passed as `parentSessionId` | `protocol-dispatcher.ts:1370`, `1449` | Attribution key; nested CLI-lane spawns arrive with the lane's injected id, so no ancestor walk (F.15). |
| Spawn workspace = `knownWorkspaceFolders(deps)[0] ?? process.cwd()` | `protocol-dispatcher.ts:1408` | `workspaceRoot` of spawn/refusal events. |
| Process start resolves inside `pipeline()`; admission race may reply `status:'starting'` earlier | `protocol-dispatcher.ts:1467-1527` (spawn result at 1491-1500; early reply 1512-1527) | Record the start event at 1499-1500 (after `executeSpawn`/`spawn` resolved), not at the reply. A throw (1504-1508) records nothing (F.1). Dedupe replays (1549-1563) record nothing (same agentId anyway). |
| Route namespace resolves lane-routing services from the container, optional | `vscode-lm-tools/.../namespace-builders/route-namespace.builder.ts:45-80` | Add optional `recordBypass?(event)` to `RouteNamespace`, resolved by token when registered; hosts without it (CLI benchmark) record nothing. |
| `PostToolUsePayload` has no tool-use id | `agent-sdk/src/lib/helpers/post-tool-use-callback-registry.ts:8-19` | Add `readonly toolUseId: string`. |
| SDK `PostToolUseHookInput.tool_use_id: string` (required), SDK 0.3.329 | `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:2871-2877` | Fan-out sets `toolUseId: input.tool_use_id` at `post-tool-use-hook-handler.ts:355-365`. |
| Precedent: Agent/Task detection on PostToolUse by `tool_use_id` | `agent-sdk/.../compaction/subagent-budget-hooks.ts:96` | Same predicate: `toolName === 'Agent' \|\| 'Task'`. |

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Store in `lane-outcomes`, ports in `lane-routing`, bound in Electron phase 2 | new lib / lane-routing owns SQLite / lane-outcomes | lane-outcomes already owns SQLite+SDK subscriptions; port pattern at `phase-2-libraries.ts:435` | yes |
| ~~Agent/Task counted on PostToolUse~~ **Superseded (Gate 2 r1, R1):** Agent/Task counted at SDK `task_started` correlated to an `Agent`/`Task` tool_use id; PostToolUse success only as an idempotent fallback | PostToolUse / SubagentStart / PreToolUse / `task_started` | See "Gate 2 round 1 resolution" R1. | yes |
| Dedupe by `PRIMARY KEY (event_id)` + `INSERT OR IGNORE` | app-level set / PK | survives restart (F.7) | yes |
| Spawn event kind is derived from the original call args (`parsed.data`), not resolved args | resolved / original | resolver fills `cli` on a routed spawn; a bypass is "the call named a lane and had no route" (`task-description.md:272`) | — |
| No KeyValue fallback store | add one / none | Electron always has SQLite; without SQLite the reader is absent and `bypass: null` | yes |

## Component specifications

### 1. Migration `0084_routing_bypass_events`

- Files: CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0084_routing_bypass_events.ts`
  and `.spec.ts`; MODIFY `migrations/index.ts` (import + `{ version: 84, ... }`).
- Schema (counts only, F.10 — no task text, no pinReason text):
  ```sql
  CREATE TABLE routing_bypass_events (
    event_id TEXT PRIMARY KEY,            -- agentId | toolUseId | host UUID (refusal)
    kind TEXT NOT NULL CHECK (kind IN ('pinned','routed','refusal','subagent')),
    session_id TEXT NOT NULL,
    workspace_root TEXT,                  -- normalizeWorkspaceRoot()
    lane_id TEXT,                         -- cli or ptahCliId; NULL for subagent
    policy TEXT CHECK (policy IN ('off','advise','enforce')),
    has_pin_reason INTEGER CHECK (has_pin_reason IN (0,1)),
    occurred_at INTEGER NOT NULL          -- epoch ms
  );
  CREATE INDEX idx_routing_bypass_events_time ON routing_bypass_events(occurred_at);
  CREATE INDEX idx_routing_bypass_events_session ON routing_bypass_events(session_id, occurred_at);
  ```
- Failure: migration-runner owns rollback. Verification: spec applies 1..84 on a fresh DB and
  asserts columns and the PK conflict is ignored.

### 2. `SqliteRoutingBypassStore` + `RoutingBypassRecorder` (lane-outcomes)

- Purpose: write events idempotently, read aggregated counts for a workspace window.
- Contract (shared type `RoutingBypassEvent` in CREATE
  `libs/shared/src/lib/types/routing-bypass.types.ts`, exported from the shared barrel):
  `{ eventId, kind, sessionId, workspaceRoot, laneId?, policy?, hasPinReason?, occurredAt }`.
- Store: `insertIfAbsent(event)` = `INSERT OR IGNORE`; `aggregate({ sinceMs, workspaceRoot })`
  runs one `GROUP BY session_id` query with `occurred_at >= ?` (F.12: inclusive) and the
  `WORKSPACE_MATCH` clause copied from `sqlite-lane-outcome.store.ts:12-17`; per session it returns
  `routedSpawns`, `pinnedWithoutRoute` split by policy × hasPinReason, `enforceRefusals`,
  `unroutedSubagentRuns`, `MAX(occurred_at)`. Totals summed in TS over all rows (F.13), then
  sessions sorted by latest desc, session id asc, sliced to 50.
- Recorder: `record(event): void` — validates with zod, fires
  `void store.insertIfAbsent(e).catch(log warn {errorName})`; never awaited by callers (F.14).
  Tracks in-flight writes in the existing `LANE_OUTCOME_TOKENS.DISPOSER` drain.
- Reader: `readBypass({ sinceMs }) → AgentRoutingBypass` using `activeRoot()` as in
  `lane-outcome-reader.service.ts:44-49`; throws on store failure (caller maps to null).
- Subscriber: in `di/start.ts` beside the SubagentStop subscription (97-106), when
  `SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY` is registered, register a callback that records
  `{ kind:'subagent', eventId: payload.toolUseId, sessionId: payload.sessionId,
  workspaceRoot: payload.workspaceRoot, occurredAt: payload.timestamp }` for `Agent`/`Task`.
  `payload.sessionId` is the parent session also inside a subagent (`agentId` set), so subagent
  calls count in the main session (F 2.4).
- Files: CREATE `lane-outcomes/src/lib/bypass/sqlite-routing-bypass.store.ts`,
  `routing-bypass-recorder.service.ts`, specs; MODIFY `di/tokens.ts` (`BYPASS_RECORDER`,
  `BYPASS_READER`), `di/register.ts`, `di/start.ts`, `src/index.ts`.
- Failure: write failure is logged with error class only; read failure throws.

### 3. PostToolUse payload `toolUseId` (agent-sdk)

- MODIFY `agent-sdk/src/lib/helpers/post-tool-use-callback-registry.ts:8-19` (add field) and
  `post-tool-use-hook-handler.ts:355-365` (`toolUseId: input.tool_use_id`). Update every
  test fake that builds a `PostToolUsePayload` (find with ptah_grep `PostToolUsePayload`).

### 4. Spawn and refusal recording (vscode-lm-tools)

- MODIFY `route-namespace.builder.ts`: `RouteNamespace.recordBypass?(e: RoutingBypassEvent): void`
  resolved from `LANE_ROUTING_TOKENS.ROUTING_BYPASS_RECORDER` when registered; wraps in try/catch.
- MODIFY `protocol-dispatcher.ts`:
  - after a resolved spawn (1499-1500), when `!parsed.data.resume_session_id` and `callerSessionId`
    is set: `kind = (parsed.data.cli || parsed.data.ptahCliId) && !parsed.data.route ? 'pinned' : 'routed'`;
    `eventId = spawned.agentId`; `policy` = the value A's resolver read for this call (return it
    on the resolver result); `hasPinReason = !!parsed.data.pinReason`; `laneId` = resolved lane.
  - on A's `refusal` (policy refusals 1.6 and 1.10 only): `kind:'refusal'`, `eventId = randomUUID()`.
    Validation (`parsed.success === false`, 1371) and unknown-lane errors record nothing (F.2).
  - no `callerSessionId` → no event (no attribution key; logged at debug).
- MODIFY `lane-routing/src/lib/di/tokens.ts` (two port tokens), CREATE port types in
  `lane-routing/src/lib/evidence/routing-bypass.port.ts`.

### 5. Read path (lane-routing, shared, Electron)

- MODIFY `rpc-routing-evidence.types.ts:74-81`: add
  `AgentRoutingBypassCounts { routedSpawns; pinnedWithoutRoute; enforceRefusals;
  unroutedSubagentRuns; pinnedByPolicy: { off; advise; enforce };
  pinnedByPinReason: { withPinReason; withoutPinReason } }`,
  `AgentRoutingBypassSession extends Counts { sessionId; latestAt }`,
  `AgentRoutingBypass { totals: Counts; sessions: readonly Session[] }`, and
  `readonly bypass: AgentRoutingBypass | null` on the result.
- MODIFY `routing-evidence.service.ts:62-102`: optional `bypassReader` + `logger` deps; after
  outcome evidence, `try { bypass = await reader.readBypass({ sinceMs: nowMs - OUTCOME_WINDOW_MS }) }
  catch (e) { logger.warn('Routing bypass read failed', { errorName }); bypass = null }`;
  reader absent → `null`. Zero-filled totals and `[]` sessions when empty (F.6).
- MODIFY `lane-routing/src/lib/di/register.ts:250-267` (optional resolve),
  `apps/ptah-electron/src/di/phase-2-libraries.ts:435` (two `useToken` bindings),
  `apps/ptah-electron/src/di/expected-resolvable.ts` (new tokens).
- Renderer: none (F.9 removed). Frontend compile only needs the new required field handled
  where `AgentGetRoutingEvidenceResult` fixtures are built (find with ptah_grep).

## Tests mapped to F criteria

| Criterion | Seam / spec |
| --- | --- |
| 2.1, 2.3 | `protocol-dispatcher` spec with fake `route.recordBypass`: pinned start → 1 `pinned` event with policy + hasPinReason; route+pin and auto → `routed`; spawn throw and `resume_session_id` → none |
| 2.2 | same spec: A refusal → `refusal`; schema error and unknown-lane → none |
| 2.4 | lane-outcomes start spec: PostToolUse `Agent` twice with same `toolUseId` → count 1; `Read` → none |
| 2.5, 2.6, 2.13 | store spec on in-memory SQLite: splits present, zero-filled; routed-only session listed; 51 sessions → 50 newest, totals over all |
| 2.7 | store spec: close/reopen DB file, counts kept, re-insert same id ignored |
| 2.8 | routing-evidence.service spec: reader throws → `bypass: null`, lanes present, warn with errorName only |
| 2.10 | migration spec: column list equals the schema above |
| 2.11 | store spec: two roots, plus a worktree child path counted under its root only |
| 2.12 | store spec: `occurred_at = since` counted, `since-1` not |
| 2.14 | recorder spec: `record` returns before the write promise settles; reader sees it after |
| 2.15 | dispatcher spec: nested call with `_callerSessionId = laneParent` → event `session_id = laneParent` only |

## A.20 first-party pinned callers (completed by the orchestrator, 2026-12-01 ~19:45Z)

Search: `ptah_agent_spawn|agent\.spawn\(|beginSpawn\(|executeSpawn\(` over `libs/**` (non-spec),
a multiline `.spawn({ ... cli ... })` search, and `cli: '<lane>'` / `ptahCliId:` in review-runs,
tribunal, cron, setup-wizard, platform-cli, cli-engine and fleet code; `cli: <lane>` in
`.claude/**`. Result: **no first-party code spawns a pinned lane on its own.** Every pinned spawn
comes from an agent through one of three entry points, and the policy must sit at all three:

| # | Entry point | file:line | Today | Required change |
| --- | --- | --- | --- | --- |
| 1 | HTTP MCP `ptah_agent_spawn` (main agent, Electron) | `vscode-lm-tools/.../mcp-core/protocol-dispatcher.ts:1370-1500` | calls `resolveSpawnRoute` (`:1428`) | A policy lands in `resolveSpawnRoute` (already planned) |
| 2 | **stdio MCP `agent_spawn` (CLI lanes spawning nested lanes)** | `vscode-lm-tools/.../mcp-stdio/agent-tool.dispatcher.ts:450-528` | **never calls `resolveSpawnRoute`**: builds `spawnRequest` (`:488-510`) and calls `ptahAPI.agent.spawn`/`executeSpawn` (`:526-528`) with `route` and `routingSource` passed through unchecked | Call `resolveSpawnRoute` (same deps: `ptahAPI.route`, resume record, `callerSessionId` `:464`) before `beginSpawn`; apply the A policy and return `refusal` as a tool error; count in F under the injected `parentSessionId` (`:500`). **New dogfood finding 33.** |
| 3 | `execute_code` `ptah.agent.spawn({...})` | documented in `namespace-builders/system-namespace.builders.ts:603`; implemented in `agent-namespace.builder.ts` (no `resolveSpawnRoute` call found) | bypasses routing | Out of A's MCP scope (criterion 1.20 names the MCP entry point). Record `routing_source: 'not-routed'` as today. **Not counted in F** (Gate 2 r1, R9: the F counting contract counts `ptah_agent_spawn` calls only; no `unrouted-execute-code` kind exists). Follow-up to route it. |

See "Gate 2 round 1 resolution" R9 for the expanded inventory (apps, review gateway, benchmark).

Not a caller: `cli-agent-runtime/.../lane-resumers/system-cli-lane-resumer.ts:37` is a resume
(`manager.spawn` after `releaseIdleForResume`), which A and F exclude. Skills under `.claude/**`
contain no hard-coded `cli:` pins; their spawns are agent decisions through entry point 1 or 2, so
no skill change is needed for `enforce` beyond documenting `pinReason` in `agent-lanes` §2.

Migration numbers: part A's outcome columns `route_id`/`phase_id` take **0083**; F's audit store
takes **0084** (confirmed: highest existing is 0082, 0080 is a gap).

## Gate 2 round 1 resolution

Input: `review-plan-C-F.md` rows whose Part contains F or A.20 (lines 13-21; row 12 is C/A/GHI
and is answered in `plan-part-C.md`). The design below **supersedes** the earlier components
where they conflict.

| # | Finding (short) | Result | Change made (section) | Evidence |
| --- | --- | --- | --- | --- |
| R1 | PostToolUse sees completion; foreground start invisible, failed start lost | accepted | Decisions row 2; R1 | `sdk.d.ts:2954-2958` (PreToolUse has `tool_use_id` but fires before the permission decision, so it would count denials; repo hooks deny there: `subagent-budget-hooks.ts:32,107`); `sdk.d.ts:10524-10528` (SubagentStart has no `tool_use_id`); `sdk.d.ts:6780-6788` (`task_started.tool_use_id?`); already consumed at `session-query-executor.service.ts:315-323,377-393` |
| R2 | Recording HTTP-only; stdio path has no recorder in the owning workspace | accepted in part | R2 | Electron lanes reach the host over **HTTP** with URL-borne identity (`cli-agent-runtime/.../ptah-mcp-url.ts:47-58`; `http-server.handler.ts:577-592`). The stdio server takes identity from env (`stdio-mcp-server.service.ts:478-503`) and has **no composition root in this repo** (`mcp-stdio/register.ts:22-45` has no caller outside its lib). |
| R3 | Workspace = first folder/cwd; NULL roots match everywhere; overlapping roots | accepted | R3; schema | `protocol-dispatcher.ts:1408,4554`; `mcp-caller-workspace-resolver.ts:56-81`; URL root at `http-server.handler.ts:592`, request context `protocol-dispatcher.ts:486`; `sqlite-lane-outcome.store.ts:12-16` |
| R4 | Resolver lacks policy snapshot; fallback counted as routed; refusal set too broad | accepted | R4; `plan-part-A.md` §3 edited | `plan-part-A.md` §3 (no policy/provenance on result); `task-description.md:272-280` |
| R5 | Fresh refusal UUID not durable across retry; PK test must use production insert | accepted | R5; schema | `agent-spawn-dedupe.ts:113-137` (rejected reservation deleted, retry re-runs `start`) |
| R6 | I8/F overlap; no combined RPC fixture; unbounded read; absent SQLite; sync SQLite on tool path | accepted | R6 | `lane-outcomes/.../di/register.ts:30-48`; `di/start.ts:69-128`; `write/outcome-write-pipeline.ts`; `cli-engine/src/lib/lane-outcomes-wiring.ts:10-28` |
| R7 | A.20 misses Electron review gateway pinning a CLI on the process manager | accepted (inventory); scope reading flagged | R9 table | `apps/ptah-electron/src/services/review/review-lane-gateway.ts:182-211` (`manager.spawn({ cli: lane.cli, ... })` at :209), wired `phase-2-libraries.ts:612-614`; lane chosen by host code `review-core/src/lib/lanes/review-lane.runner.ts:196` |
| R8 | `unrouted-execute-code` not in schema/contract | accepted | A.20 row 3 | `task-description.md:270-284` counts `ptah_agent_spawn` only; `kind` CHECK has no such value |
| R9 | No enforce fixtures for first-party/benchmark paths | accepted | R9 | `cli-engine/src/lib/container.ts:888,928,1000` (benchmark wires lane-outcomes and vscode-lm-tools) |
| R10 | B5/B6 file ownership, verification scope, rollback (F part) | accepted | R10 | `implementation-plan.md:125-156` (index is the team-leader's; this part publishes F's list) |
| R11 | Renumber-to-0083 advice conflicts with fixed slots | accepted | Evidence row 1 | `migrations/index.ts:537-552` |

Counts: 11 findings; 10 accepted, 1 accepted in part (R2, stdio re-scoped with evidence); 0 disputed.

### R1. Agent/Task start producer

- Producer: the SDK `task_started` system message, already received per message by the query
  executor (`session-query-executor.service.ts:315-323`). It is emitted when the task registers —
  after permission allow, while a foreground subagent still runs — so a denied call never
  produces it and a start that later fails is already counted.
- Correlation (Agent/Task only; background Bash tasks also emit `task_started`): CREATE
  `agent-sdk/src/lib/helpers/session-lifecycle/subagent-start-tap.ts`, one per query run, fed from
  the same per-message loop as `CompactionSessionTap.observe` (:255). It keeps the ids of
  assistant `tool_use` blocks named `Agent` or `Task` (main thread and subagent frames) in a
  bounded set (cap 512, oldest evicted; cleared on run release like :422). On `task_started`
  whose `tool_use_id` is in the set it emits once and removes the entry. `task_started` without
  `tool_use_id` is a resumed run (comment at :316) and emits nothing.
- Fan-out: CREATE `agent-sdk/src/lib/helpers/subagent-tool-start-callback-registry.ts` extending
  `CallbackRegistryBase` exactly as `post-tool-use-callback-registry.ts:1-28`; token
  `SDK_TOKENS.SDK_SUBAGENT_TOOL_START_CALLBACK_REGISTRY` beside `di/tokens.ts:205-211`. Payload
  `{ toolUseId, sessionId, workspaceRoot, timestamp }`: `sessionId` = the message `session_id`
  (same rule as `monitorSessionId`, :404-412, so a nested subagent's call counts in the parent
  conversation session — F 2.4); `workspaceRoot` = the run `queryOptions.options.cwd` (:1847);
  `timestamp` = host receipt time.
- Fallback: the lane-outcomes subscriber still records successful PostToolUse `Agent`/`Task` with
  the same `toolUseId` (comp. 3 kept), for a CLI build whose `task_started` lacks the id. PK
  dedupe counts the two producers once. PostToolUseFailure is never recorded (it cannot tell a
  denial from a failed start).
- Assumption (implementer check before coding): the pinned SDK emits `task_started` with
  `tool_use_id` for a **foreground** Agent call. Check with a recorded stream fixture or an
  Electron session debug log. If not, foreground start is only observable at PreToolUse (counts
  denials) or PostToolUse (completion); that becomes a binding scope decision for the
  orchestrator — recommended: accept completion-time counting for that SDK build, record it in
  `decisions.md`.
- Tests (agent-sdk tap spec): Agent tool_use then `task_started` → 1 emit before any PostToolUse
  (visible while running); Bash background `task_started` → none; PreToolUse deny (no
  `task_started`) → none; `task_started` then PostToolUseFailure → 1; Agent call in a subagent
  frame → parent `sessionId`; duplicate `task_started` → 1; resumed `task_started` without id →
  none. lane-outcomes start spec: tap emit + PostToolUse with the same id → one row; reopen DB
  and replay → still one.

### R2. Nested-spawn transport and recorder composition

- Electron (priority host): provider CLI lanes call `ptah_agent_spawn` over the **HTTP** MCP
  server with `/agent/{id}/workspace/{root}` (`ptah-mcp-url.ts:47-58`); the HTTP handler sets
  `_callerSessionId`/`_callerWorkspaceRoot` only from the URL (`http-server.handler.ts:577-592`).
  Nested lane spawns therefore go through `protocol-dispatcher.ts` and the Electron-bound
  recorder; this is the F 2.15 path. Test: drive the request through the HTTP handler identity
  extraction (`_callerSessionId = laneParent`, URL workspace = a worktree under folder B while A
  is also open) → exactly one row, `session_id = laneParent`, `workspace_root = B`, none for any
  ancestor session.
- One audit seam for both dispatchers: CREATE
  `vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-bypass-audit.ts` with
  `auditSpawnStart(route, ctx, resolverAudit, agentId)` and `auditSpawnRefusal(route, ctx, refusal)`,
  both calling `route.recordBypass?.(event)` in try/catch. Called by `protocol-dispatcher.ts`
  after the spawn resolves (1499-1500) and by `agent-tool.dispatcher.ts` after
  `ptahAPI.agent.spawn`/`executeSpawn` resolves (:526-528), inside the existing dedupe attempt so a
  replay writes nothing. Never called on admission-only replies, startup failure, resume or replay.
- stdio host: its dispatcher uses its own container's `ptahAPI` (`stdio-mcp-server.service.ts:492-503`);
  `route.recordBypass` resolves from that container's `ROUTING_BYPASS_RECORDER` when registered.
  No composition root in this repo starts the stdio server, so this repo cannot supply a
  persistent store in that process. Contract: a host that composes the stdio server **and**
  registers the recorder gets the same one-event behaviour (fake-recorder test through
  `AgentToolDispatcher`); a host without it records nothing and spawns as today (absent-port
  test). stdio workspace = `getCwd()` (:499) mapped as in R3; `session_id` =
  `PTAH_MCP_HOST_SESSION_ID`; no env id → no event.

### R3. Workspace attribution

- Write: `workspace_root` = validated caller workspace
  (`McpCallerWorkspaceResolver.resolveCallerWorkspaceRoot()`, `mcp-caller-workspace-resolver.ts:56-81`),
  mapped to its **owning open folder**: the deepest open folder that equals or contains it
  (overlapping roots: deepest wins; a worktree under a folder is stored as that folder).
  Unresolved or resolver throws → **no event**, debug log; never `knownWorkspaceFolders()[0]` or
  `process.cwd()`. Agent/Task starts map the run `cwd` the same way in the lane-outcomes
  subscriber, using the workspace provider's folders.
- Schema: `workspace_root TEXT NOT NULL`.
- Read: do **not** copy `WORKSPACE_MATCH` (its NULL branch admits NULL rows,
  `sqlite-lane-outcome.store.ts:12-16`); match `workspace_root = ?` on the normalised owning folder.
  Reader root unresolved → typed `WorkspaceUnresolved` → service returns `bypass: null`.
- Tests (store + RPC): open folders A and A/sub plus worktree A/.claude-worktrees/x → each event in
  its deepest owning folder; RPC for A excludes A/sub; missing write root → no row; missing
  reader root → `bypass: null`.

### R4. Resolver policy snapshot and provenance (`plan-part-A.md` §3 edited)

- The resolver result carries a required `audit` field on every exit, including `off` and
  refusals: `{ policy: 'off'|'advise'|'enforce'; intent: 'pinned'|'route'|'route-plus-pin'|'unpinned'|'resume';
  laneSelectedBy: 'route'|'ranking'|'pin'|'native-fallback'; hasPinReason: boolean }`. `intent` is
  computed from the original call arguments.
- F mapping: `pinned` → `pinned` (policy and hasPinReason from the snapshot); `route` /
  `route-plus-pin` → `routed`; `unpinned` + `ranking` → `routed`; `unpinned` + `native-fallback`
  (no ranking, host default) → **no event**; `resume` → none.
- Refusal: only `refusal.code === 'policy-unjustified-pin'` (1.6, 1.10) is recorded; `unknown-lane`,
  `non-lane-executor`, invalid/expired route, validation and quota/limit refusals never are.
- Tests: table-driven over policy × intent × laneSelectedBy, plus each excluded refusal code.

### R5. Durable refusal identity

- `event_id` = `'refusal:' + sha256(callerSessionId + '\0' + dedupeKey + '\0' + mcpRequestId)`,
  where `dedupeKey` is the key `agent-spawn-dedupe.ts` already computes and `mcpRequestId` is the
  JSON-RPC `id`. A transport retry/replay of the same request → same id; a deliberately new
  request has a new JSON-RPC id → fresh event. Starts keep `agentId`, Agent/Task keep
  `toolUseId`; the `refusal:` prefix keeps namespaces disjoint.
- Assumption: the JSON-RPC `id` reaches both dispatchers at the refusal point (check the
  `protocol-dispatcher.ts` request and `AgentToolDispatcher` call args); if stdio lacks it, use
  `dedupeKey` plus the deduper reservation start time.
- Tests (production `SqliteRoutingBypassStore.insertIfAbsent` on a real file DB): same refusal
  twice → 1; close/reopen and repeat → 1; a start whose `agentId` equals the hash suffix → separate row.

### R6. I8/F integration, bounded read, deferred write

- Ownership: B5 owns both `routing-evidence.service.ts` edits (I8 and F) and
  `rpc-routing-evidence.types.ts`; one combined spec in
  `rpc-handlers/.../routing-evidence-rpc.handlers.spec.ts` asserts I8 fields and `bypass`
  together (integer counts, zero-filled buckets, tie order by session id).
- Conditional binding: `registerLaneOutcomeServices` registers the bypass store/recorder/reader
  only when `PERSISTENCE_TOKENS.SQLITE_CONNECTION` is registered (same test as `register.ts:36`);
  no KeyValue store. Electron phase 2 binds the lane-routing ports only if those tokens exist;
  absent → `bypassReader` undefined → `bypass: null`.
- Bounded read: the service races `readBypass` with `BYPASS_READ_TIMEOUT_MS = 2000` (new in
  `routing-constants.ts`); timeout → `bypass: null`, warn `{ errorName: 'Timeout' }`.
- Deferred write: `record(e)` validates, enqueues, and schedules a flush with `setImmediate`; the
  flush runs the synchronous SQLite insert, so no SQL runs on the spawn or tool-completion path.
  The lane-outcomes disposer (`di/start.ts:122-125`) drains the queue on shutdown. Queue cap
  1000 (drop oldest, warn).
- Tests: service — reader empty / absent / throws / never resolves (fake timers); recorder —
  `record` returns with zero store calls, the next RPC after the flush sees the event, the
  disposer drains a pending queue.

### R9. A.20 expanded inventory and fixtures

Search widened to `apps/**` and direct `AgentProcessManager.spawn` / `manager.spawn(` callers.

| Caller | file:line | Through `ptah_agent_spawn`? | Under `enforce` |
| --- | --- | --- | --- |
| Electron review gateway | `review-lane-gateway.ts:209`; lane chosen by host code `review-lane.runner.ts:196` | No — process manager directly | Outside the spawn policy (A's policy is a `ptah_agent_spawn` contract); still starts; not counted by F. Fixture: gateway spec with setting `enforce` → `manager.spawn` once, policy reader never read. |
| HTTP MCP, main agent (Electron) | `protocol-dispatcher.ts:1370-1500` | Yes | policy applies; agent passes route/pinReason |
| HTTP MCP, nested CLI lane (Electron) | same; URL identity `http-server.handler.ts:592` | Yes | policy applies; lanes not exempt (1.20) |
| stdio MCP (external host) | `agent-tool.dispatcher.ts:450-528` | Yes | policy applies via the shared resolver |
| Benchmark `cli-engine` | `cli-engine/src/lib/container.ts:1000` | Yes, through its MCP surface | policy applies; no setting → `advise` |
| `cli-agent-runtime` resumer | `system-cli-lane-resumer.ts:37` | resume | excluded |

No first-party code passes a named lane to `ptah_agent_spawn` on its own behalf, so no caller
needs a code change to add `route`/`pinReason`. Fixtures, default and `enforce`: (a) Electron
HTTP dispatcher, pinned call with `pinReason` → starts; (b) nested HTTP call with injected
identity → starts with `pinReason`, refused without; (c) `AgentToolDispatcher` (stdio) same pair;
(d) `cli-engine` container smoke with no `ROUTING_BYPASS_RECORDER` → named-lane spawn starts under
default, no audit write; (e) `platform-cli` settings with no `spawnRoutingPolicy` → `advise`;
(f) review gateway under `enforce` as above.

### R10. F file list, verification scope, rollback

- CREATE: `persistence-sqlite/.../migrations/0084_routing_bypass_events.ts` + spec;
  `lane-outcomes/src/lib/bypass/{sqlite-routing-bypass.store,routing-bypass-recorder.service,routing-bypass-reader.service}.ts` + specs;
  `agent-sdk/.../session-lifecycle/subagent-start-tap.ts` + spec;
  `agent-sdk/.../helpers/subagent-tool-start-callback-registry.ts` + spec;
  `vscode-lm-tools/.../mcp-core/spawn-bypass-audit.ts` + spec;
  `lane-routing/src/lib/evidence/routing-bypass.port.ts`; `shared/.../types/routing-bypass.types.ts`.
- MODIFY: `migrations/index.ts`; agent-sdk `di/tokens.ts`, its registration,
  `session-query-executor.service.ts`, `post-tool-use-callback-registry.ts`,
  `post-tool-use-hook-handler.ts`; lane-outcomes `di/{tokens,register,start}.ts`, `index.ts`;
  `protocol-dispatcher.ts`, `agent-tool.dispatcher.ts`, `route-namespace.builder.ts`; lane-routing
  `di/{tokens,register}.ts`, `routing-constants.ts`, `evidence/routing-evidence.service.ts`;
  `shared/.../rpc-routing-evidence.types.ts`; `apps/ptah-electron/src/di/{phase-2-libraries,expected-resolvable}.ts`;
  `review-lane-gateway.spec.ts`; a cli-engine container spec; renderer fixtures of
  `AgentGetRoutingEvidenceResult`.
- Verification scope (for the team-leader): agent-sdk, lane-outcomes, lane-routing,
  vscode-lm-tools, persistence-sqlite, shared, rpc-handlers, ptah-electron,
  ptah-extension-webview (shared DTO consumer), cli-engine, platform-cli.
- Migration: edit of `migrations/index.ts` serialized after A's 0083; spec covers fresh install
  1..84 and upgrade from 0082 with existing `lane_outcome_records` rows intact.
- Rollback: revert F's code; the additive table stays (no down migration; nothing reads it).
  Assumption: the migration runner tolerates an applied version above the build's highest —
  implementer checks `migration-runner` and adds a test opening a DB already at 0084.

### Schema after round 1

`kind` CHECK unchanged (`pinned|routed|refusal|subagent`); `workspace_root TEXT NOT NULL` (owning
open folder); `event_id` namespaces: `agentId`, `toolUseId`, `refusal:<sha256>`.

### Open question for the orchestrator/user

- A.20 scope (R7/R9): the Electron review gateway spawns a host-selected named lane without
  `ptah_agent_spawn`. Recommended: outside the spawn policy and F counts (the policy is a
  `ptah_agent_spawn` contract; the reviewer choice is host-made). Alternative: route the gateway
  through the policy with a host `pinReason` and count it in F (wider `review-core` change).
