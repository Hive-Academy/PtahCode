# Implementation Plan, part C - TASK_2026_2379_60cb (host-run Gate 0.1 + dogfood finding 29)

Scope: requirement 3 (C, criteria 3.1-3.18, T1-T3, "Run and spend budget") and dogfood finding
29. Binding: `decisions.md` row 20 (in-flight pre-flight keeps its dispatch; gate ranks only; T2 on
the MCP path only), row 9 (T2 definition). Other parts live in other plan files.
All paths are under `D:\projects\PtahCode\.claude-worktrees\host-routing-hooks\`.

## Codebase evidence (verified this pass unless marked "prior table")

| Evidence | Location | Implication |
| --- | --- | --- |
| Coordinator state is per **tab**; `aliases` maps SDK session id -> tab; `latestSessionKey` is the queue key | `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:93-109,130-132,662-664` | Triggers carry an SDK session id; the runner resolves `aliases.get(sessionId) ?? sessionId` exactly like `onTurnEnded` (`:271`). |
| Session-end handler clears route records, discards `host-routing` entries per alias, deletes tab | `host-routing.coordinator.ts:185-205` | 3.14 teardown hooks in here (one handler, not a second registration). |
| `resetAll` / `disableReset` on setting change; `discardOwned(REMINDER_OWNER)` | `host-routing.coordinator.ts:581-589,601-613` | Runner must also reset on these paths (3.11). |
| Pre-flight: one per scope revision, `state.inFlight` set at start, `decide({stage:'pre-flight'})` | `host-routing.coordinator.ts:400-445` | `state.inFlight !== null` at trigger time is the row-20 "pre-flight already in flight" test. |
| Per-turn roster: `queueReminder` -> `rankReminderRoster` -> `queue.put(..., 'host-routing', gen)` | `host-routing.coordinator.ts:507-558` | Finding 29 suppression point. |
| `formatRoutingReminder` budgets to 600 chars with ` +N more`; lane label cut to 32 | `routing-reminder.format.ts:10,46-65` | Gate reminder formatter is a sibling function with the same budget technique. |
| Queue: one entry per key, `put` replaces any owner; 600-char slice; `gateOwner` per owner; `takeEntry` drains once | `libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.ts:9,38-56,59-69,91-99` | No priority today (3.10 needs one); no drain notification. |
| Only drain site: main-thread `UserPromptSubmit` hook; re-checks `stillAllowed` after an await | `libs/backend/agent-sdk/src/lib/helpers/user-prompt-submit-hook-handler.ts:99-119` | "Delivered" = drained here for the session. |
| `decide(args, source, {sessionKey, deadlineAtMs})`; gate path `decideGate` opens the caller with `openCaller(ioDeadline)` | `libs/backend/lane-routing/src/lib/route-decide.service.ts:166-230,384-394` | Host gate entry reuses `decideGate`. |
| `decideGate` stores records **without** `sessionId`; `rankReminderRoster` stores with it | `route-decide.service.ts:397-404,262` | Host gate must store with `sessionId` so `clearRouteRecords(session)` at teardown removes it. |
| Two passes, each `runPass` -> at most one `requestWithinDeadline` dispatch | `route-decide.service.ts:479-481,500-502,662-711,569-628` | Budget must be shared across the two `runPass` calls. |
| `dispatchMode`: `unset` -> `ranking`; `runPass` sends nothing in `ranking` mode | `libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts:366-370`; `route-decide.service.ts:673` | Budget 0 = pass `Promise.resolve({kind:'unset'})` as the opened caller (same as `rankReminderRoster` `:250`); no `openCaller`, so a cold load makes no probe or dispatch. |
| No retry in the model request path | `libs/backend/lane-routing/src/lib/pipeline/model-refine.ts:132` | Timed-out dispatch is not repeated (3.17 timeout fixture). |
| Gate args: `request` 1..8000, `taskType` enum, `depth` enum, `phases` 1..100, phase `id` 1..64 unique, `kind` in `PHASE_KINDS` | `libs/backend/lane-routing/src/lib/contracts/route-decide-args.schema.ts:20-31,75-109` | Phase extraction must produce unique ids <= 64 chars, <= 100 phases. |
| Roster row: `chosen` with `executor {kind: lane\|subagent\|child-session, id, role?, phaseKind?}`; `unavailable` | `libs/backend/lane-routing/src/lib/contracts/route-decide-result.schema.ts:162-195,201-245,333-349` | Reminder row label source (resolves the prior "GateResultSchema fields" gap). |
| `REMINDER_PHASES` six fixed phases; `RouteRef` shape | `libs/backend/lane-routing/src/lib/route-spawn.types.ts:33-40,51-59` | Fallback phase list. |
| Counting fake provider: gate spec harness records every decision dispatch in `calls` via `seams.systemOne`, probes throw via `fetchImpl` | `libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts:208-292` | 3.17/3.18 count `calls.length` (and `structured.complete` mock calls for the structured caller). No separate counting-provider spec exists. |
| ExitPlanMode approval posts only `PLAN_MODE_CHANGED`; `handleExitPlanMode(input, toolUseId, sessionId?, signal?, tabId?)` | prior table: `agent-sdk/src/lib/permission/exit-plan-mode.service.ts:27-91` | T1 source. |
| `CallbackRegistryBase`; `SDK_POST_TOOL_USE_CALLBACK_REGISTRY`; payload has `sessionId`, `workspaceRoot`, `agentId?`, `success`, no `toolUseId` | prior table: `agent-sdk/src/lib/helpers/callback-registry.base.ts:12-54`, `di/tokens.ts:211`, `post-tool-use-callback-registry.ts:8-28` | T1 registry pattern; T3 subscriber. T3 does not need `toolUseId`. |
| `ptah_task_update` -> `tasks.update` -> `writer.updateMetadata` (no previous status); caller session `getCallerSessionId()` | prior table: `vscode-lm-tools/.../protocol-dispatcher.ts:3279-3286`, `tasks-namespace.builder.ts:1052-1090`, `task-specs/src/lib/task-writer.service.ts:258-318` | Superseded (Gate 2 r1): T2 takes the prior status from the writer's own read, see next row. |
| Writer funnel: reads `raw` (`:1151`), parses it (`:1163`), re-reads and byte-compares (`:1230,1242`), writes (`:1256`), reparses the committed text (`:1271-1273`) | `task-specs/src/lib/task-writer.service.ts:1130-1274` | The status in `raw` is the status actually replaced (byte-equal to the pre-write re-read); the reparsed `nextRaw` status is the committed one. Residual gap between re-read and write is documented at `:1224-1227` and accepted. |
| `PtahAPIBuilder` injects task-specs services optionally and hands getters to `buildTasksNamespace` | `vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts:518-522,996-999`; `tasks-namespace.builder.ts:169-182` | T2 registry reaches the namespace the same way (optional inject + getter). |
| `registerTaskSpecsServices` registers task-specs singletons; Electron calls it in phase 2; coordinator registered in phase 4 | `task-specs/src/lib/di/register.ts:40-52`; `apps/ptah-electron/src/di/phase-2-libraries.ts:755`; `phase-4-handlers.ts:115` | One root singleton for the T2 registry, resolved by both consumers. |
| `SdkPermissionHandler` constructs `ExitPlanModeService` with `new` (not DI) | `agent-sdk/src/lib/sdk-permission-handler.ts:320-353,369-373`; spec factory `exit-plan-mode.service.spec.ts:45` | T1 registry must be injected into the handler (optional) and passed to the constructor. |
| Queue removals bypass any listener: `put` overwrite (`:45`), MAX_ENTRIES eviction (`:52-55`), `discard` (`:79-84`), `discardOwned` (`:108-112`), `rekey` drops non-latest by `order` only (`:121-143`) | `agent-sdk/src/lib/helpers/next-turn-reminder.queue.ts` | Window settlement needs a per-entry ticket and a removal listener on every path; rekey needs owner priority. |
| Hook drains then re-checks `stillAllowed` after an await | `user-prompt-submit-hook-handler.ts:102-119` | A drained entry can still be withheld; settlement is on removal (see Decisions). |
| Session-end handler: non-latest key only clears that key's records (`:189-193`); latest key tears the tab down (`:194-203`) | `host-routing.coordinator.ts:185-204` | Runner teardown only on the latest-key branch. |
| `decideGate` stores records (`:397`) and queues the rotation write (`:412`) **before** returning | `route-decide.service.ts:384-415` | A result that the runner later rejects has already published records and rotation; needs a deferred commit. |
| `spawnFacts` searches every session map, then the global map | `lane-routing/src/lib/route/route-record.registry.ts:52-58` | A route record is reachable by id from any session until cleared; invalidation must clear the specific route. |
| `SessionOrganizationService.queryWorkspace(root)` is synchronous; rpc-handlers already imports `@ptah-extension/session-organization` | `session-organization/src/lib/session-organization.service.ts:595-599`; `rpc-handlers/src/lib/handlers/session-list-query.ts:28` | Linked-task lookup lives in the coordinator (rpc-handlers), not agent-sdk. Service is registered only with SQLite (`session-organization/src/lib/di/register.ts:41-46`), so it is optional. |
| Tab state is an LRU (`touch(..., MAX_TABS)`) | `host-routing.coordinator.ts:642-660` | Runner state lives on `TabRoutingState`, so eviction drops it and the commit guard fails. |

## Architecture decision

- Chosen approach: one per-tab **Gate 0.1 runner** owned by `HostRoutingCoordinator` (same
  folder, same Nx project `rpc-handlers`), fed by three trigger subscriptions the coordinator
  registers in its constructor next to the existing `sessionEnds`/`sessionIds` ones
  (`host-routing.coordinator.ts:165-210`). The runner calls a new host-only
  `RouteDecideService.decideHostGate` that takes a model budget of 0 or 1 shared across both
  passes. The public MCP `route_decide` schema is not widened.
- Rationale: the coordinator already owns tab/alias resolution, the reminder owner gate, the
  pre-flight in-flight state that row 20 depends on, and session teardown. A second service
  would have to duplicate all four.
- Rejected: (a) a standalone DI service in `lane-routing` - it cannot see `state.inFlight`
  or the alias map without a new port back into rpc-handlers; (b) running the gate through
  `rankReminderRoster` - it hard-codes `REMINDER_PHASES` and never dispatches the model (`:245,250`).
- Effect on existing code: pre-flight/roster flow unchanged when no Gate 0.1 route exists for
  the tab and no admission/window is open. `decideGate` gains an optional budget and a deferred
  commit; existing callers pass none (unbounded, commit immediately = today's behaviour, golden
  fixture unchanged).
- Gate 2 r1: all three triggers enter through one synchronous admission call that captures the
  trigger-time pre-flight state and blocks new pre-flight dispatch until the revision settles;
  results commit (records, rotation, reminder) in one synchronous guarded block.

## Component specifications

### 1. Gate01Runner (new)

- Files: CREATE `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.ts`,
  CREATE `gate01.runner.spec.ts`. Plain class constructed by the coordinator (not a DI token).
- Per-tab state `Gate01TabState`, stored as a field `gate` on the coordinator's `TabRoutingState`
  (so LRU eviction at `host-routing.coordinator.ts:658` drops it): `reserved: Set<string>` (plan
  hashes, kept for the session's life), `holds: Set<number>` (unresolved admissions),
  `chain: Promise<void>`, `window: GateWindow | null`, `pending: PendingRevision | null`,
  `route: ActiveGateRoute | null` (finding 29), `gateSeq: number`, `expired: boolean`,
  `nextAdmission: number`.
- **Single admission path (Gate 2 r1 blocker 1).** `admit(tabId, trigger)` is the only entry
  for T1, T2 and T3; each trigger callback calls it synchronously in the tick the trigger is
  observed, with no prior `await`. `trigger = {kind: 'T1'|'T2'|'T3', sessionId, workspaceRoot,
  taskId?, planText? (T1), path? (T3)}`. Synchronous steps: (1) `isEnabled()` false -> return
  (3.11); (2) capture `Admission {id, kind, preflightInFlight: state.inFlight !== null, epoch,
  configGeneration}` — this is the row-20 snapshot, taken before any I/O; (3) `holds.add(id)`
  — while `holds.size > 0 || window !== null`, `startPreflight` defers (returns before
  `attemptedRevision` is set, `host-routing.coordinator.ts:408-410`), so no pre-flight can
  start between trigger and settlement; (4) `chain = chain.then(() => this.resolveAndEnqueue(
  admission, trigger)).catch(log).finally(() => holds.delete(id))`; (5) return void (3.13).
  The chain is the per-tab arrival order for all three trigger kinds (T1 included).
- `resolveAndEnqueue` (inside the chain, off every originating result path): T1 linked-task
  lookup (component 3); T2/T3 canonical containment and plan read (component 2); missing plan
  -> `plan-missing`, no reservation (3.4); hash; labels (`labels-missing` -> stop, 3.16);
  phases. Then the enqueue guard: tab state still the same object, not `expired`, epoch and
  configuration generation equal to the admission's, enabled; else log `cancelled`. Then
  `reserved.has(hash)` -> `duplicate` (3.6, concurrent duplicates serialised by the chain);
  else reserve, and `budget = admission.preflightInFlight ? 0 : 1` (carried into the job).
  If a window is `running` -> `pending = {job, budget, admissionId}`, replacing an older
  pending (logged `superseded`, 0 dispatch, 3.7/3.18); else `start(job)`.
- `start(job)`: if the current window is `queued` (an older revision's reminder not yet
  delivered), settle it `superseded`: `queue.discardTicket(ticket)`, clear the old active
  route and `routeDecide.clearRoute(oldRouteId)` (only that route). Open `window = {id,
  admissionId, hash, budget, state: 'running', ticket: null, routeId: null}`. Call
  `decideHostGate(args, source, {modelBudget: budget})`.
- **Commit guard (major 4).** On resolve, one synchronous block with no `await`: guard = tab
  state identity, `!expired`, epoch and configuration generation unchanged, `window.id` still
  current, no `pending`, enabled. Guard false -> do not call `publish`; nothing is stored and
  no rotation write is queued; settle `superseded`/`expired`/`reset`. Guard true and empty
  roster -> settle `empty`. Else `key = state.latestSessionKey` (read now, so a rekey during
  the await is honoured); `handle.publish(key)` (records under the live key + rotation write,
  component 5); `ticket = queue.put(key, text, GATE_OWNER, configGeneration)`; `window.state =
  'queued'`, `window.ticket = ticket`, `route = {routeId, scope}` (component 6); `gateSeq++`.
  Session end, reset and rekey are synchronous events, so none can interleave inside this block.
- **Settlement (major 3).** `settle(windowId, reason)` runs at most once per window, keyed by
  window id: reasons `delivered` (ticket removed with `drained`), `discarded`, `overwritten`,
  `evicted`, `rekey-dropped`, `failed`, `timeout`, `empty`, `superseded`, `expired`, `reset`.
  It clears `window` (releasing the pre-flight hold) and, unless `expired`/`reset`, starts
  `pending`. The queue removal listener (component 4) passes the ticket; a ticket that is not
  the current window's ticket is ignored, so an old drain or an alias-keyed drain of a stale
  entry never closes a newer window. Alias resolution is irrelevant because identity is the
  ticket, not the key. Error/timeout/empty with no reminder settle directly from the result
  handler; there is nothing to drain.
- `endSession(tabId)` (called only from the latest-key branch, `host-routing.coordinator.ts:194`):
  `expired = true`; settle `expired`; drop pending and reservations (3.14); clear `route`; the
  handler's existing `clearRouteRecords` loop removes any published record.
- `reset()` from `disableReset`/`resetAll` (`:581-589,608-613`): epoch already bumps, so the
  in-flight guard fails; settle `reset`; drop pending; `discardOwned(GATE_OWNER)`; clear
  `route`. **Reservations are kept** (3.5 "stays for the life of the session"; replay of the
  same approved plan after a setting toggle does nothing).
- Failure: every chain step and result handler catches and logs through `reportFailure` with
  stage `gate-0.1` and `loggableErrorName`, never plan text (3.12); nothing throws into a hook,
  the permission flow or a tool result.
- Verification seam: runner spec with a fake `decideHostGate` (deferred promises, a fake
  `publish` spy) and the real `NextTurnReminderQueue`; coordinator spec for the pre-flight
  interleavings.

### 2. Plan identity and phase extraction (new, pure)

- Files: CREATE `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.ts` + spec.
- `planHash(text)`: strip leading U+FEFF, `\r\n|\r` -> `\n`, `trimEnd()`, SHA-256 hex
  (`node:crypto` `createHash`). Identity key = resolved tab id + hash (decision below).
- `extractPhases(text)` (Gate 2 r1 major 6). Fenced code blocks are skipped. Three supported
  Markdown forms; the parser uses the **first form in this priority order that yields at least
  one phase**, never mixing forms:
  1. **Header-anchored table**: a GFM table whose header's first cell is `Batch`, `Phase`,
     `ID`, `Step` or `#` (case-insensitive). Each body row's first cell (bold/backticks
     stripped) is the id token. This covers `| B5 | ... |` rows in `implementation-plan.md:132-140`.
  2. **Headings**: ATX `#{1,6}` lines of the form `[Phase|Batch|Step|Stage] <token>[:.)-] title`
     or `<token>[:.)] title` where token matches the id grammar below.
  3. **List items**: `-`/`*`/`1.` items at list depth 0 that begin with an optional
     `Phase|Batch|Step|Stage` keyword and an id token, optionally in `**...**`.
  Id grammar: `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` after stripping. **Stable id** = the token as
  written, prefixed by the keyword when a bare number (`Phase 2` -> `phase-2`, `2.` ->
  `phase-2`), lower-cased only for that keyword prefix; `B5` stays `B5`. Malformed tokens skip
  the row; a duplicate id keeps the first and logs `duplicate-phase-id`; cap 100 (schema
  `route-decide-args.schema.ts:20-31` id 1..64, 1..100 phases).
  **Kind mapping** (contextual): first keyword hit over title + remaining row cells:
  plan/design/architect/spec -> `plan`; review/audit -> `review`; research/investigate/spike ->
  `research`; test/qa/verify -> `tests`; doc/docs/readme -> `docs`; implement/build/code/fix ->
  `implement`. No hit: under a `Batch` anchor (table header, heading or list keyword) ->
  `implement` (a batch is implementation work by definition in this repo's batches); under a
  `Phase`/`Step`/`ID`/`#` anchor -> row skipped. Zero phases -> `REMINDER_PHASES` (3.16).
  Returns `{phases, source: 'plan' | 'fallback', form: 'table'|'heading'|'list'|null}`.
- `resolveSpecFile(workspaceRoot, candidate)` (shared by T2 and T3, async): lexical check
  first (`path.resolve`, `path.relative` from `<root>/.ptah/specs`, no `..`, not absolute,
  exactly `<TASK_ID>/<name>`), then **canonical** check: `fs.promises.realpath` of the specs
  directory and of the file (resolves symlinks and Windows junctions); the real file must be
  inside the real specs directory with the same two-segment shape, else `path-rejected` and no
  reservation. The plan read uses the real path. For T3 the trigger file and the sibling
  `implementation-plan.md` are both checked. A missing file -> `plan-missing`.
- Request text = normalised plan text sliced to 8000 (3.1); empty after trim -> treated as
  `plan-missing`.

### 3. Trigger subscriptions (T1-T3)

- **T1 (agent-sdk)**: CREATE `libs/backend/agent-sdk/src/lib/helpers/plan-approved-callback-registry.ts`
  extending `CallbackRegistryBase` with payload `{sessionId, tabId?, plan}`; new
  `SDK_TOKENS.SDK_PLAN_APPROVED_CALLBACK_REGISTRY` (`Symbol.for`) in `agent-sdk/src/lib/di/tokens.ts`;
  register it as a singleton next to the post-tool-use registry (`agent-sdk/src/lib/di/register.ts:455-459`);
  export from the agent-sdk barrel. **Factory call site (major 7):** MODIFY
  `sdk-permission-handler.ts` constructor (`:320-353`) to add
  `@inject(SDK_TOKENS.SDK_PLAN_APPROVED_CALLBACK_REGISTRY, { isOptional: true })` and pass it
  as a new optional last argument to `new ExitPlanModeService(...)` (`:369-373`); update the
  spec factory (`exit-plan-mode.service.spec.ts:45`). MODIFY `exit-plan-mode.service.ts` to
  call `registry?.notify(...)` after the `allow` branch (59-90), inside `try/catch` (warn,
  continue), never awaiting a subscriber. Payload carries no task: the **linked-task lookup
  moves to the coordinator** (agent-sdk cannot import session-organization), inside the
  admission chain: `SessionOrganizationService.queryWorkspace(root).get(sessionId)?.tasks`
  (`session-organization.service.ts:595-599`, synchronous), injected optionally; absent,
  throwing or empty -> no task (logged `task-lookup-failed` on throw, never propagated).
  Direction: rpc-handlers -> agent-sdk and rpc-handlers -> session-organization already exist.
- **T3 (agent-sdk -> rpc-handlers)**: coordinator registers on
  `SDK_POST_TOOL_USE_CALLBACK_REGISTRY`. Synchronous pre-filter before `admit`: `toolName`
  `Write`|`Edit`, `success`, lexical match of `file_path` to `.ptah/specs/<TASK_ID>/<name>`,
  `TASK_ID` matching `^TASK_\d{4}_\d{3,}(?:_[0-9a-z]{4})?$`; the canonical (realpath) check of
  component 2 runs inside the chain. `batches.md`/`tasks.md` -> trigger;
  `implementation-plan.md` -> no gate (3.3; the plan is read at the next trigger anyway, so no
  pending store is needed). Session = payload `sessionId` (parent for subagent payloads, 3.5);
  unresolvable -> ignore.
- **T2 (vscode-lm-tools -> rpc-handlers)**: vscode-lm-tools must not import rpc-handlers. Put a
  `TaskStatusTransitionRegistry` (`CallbackRegistryBase`-style, payload `{sessionId, taskId,
  workspaceRoot, from, to}`) and its `Symbol.for('TaskStatusTransitionRegistry')` token in
  `libs/backend/task-specs` (both sides already depend on task-specs, see Assumptions).
  **Writer-returned statuses (Gate 2 r1 blocker 2; replaces the index read):** MODIFY
  `task-writer.service.ts` `applyFrontmatterPatch` (`:1130-1274`) so the success branch of
  `UpdateMetadataResult`/`UpdateStatusResult` (`:258-318`) also carries `previousStatus` (the
  carrier status parsed from `raw`, `:1163`, which the byte-compare at `:1242` proves is what
  the write replaced) and `committedStatus` (from `reparsed`, `:1271`). Additive fields; no
  existing caller changes. MODIFY `tasks-namespace.builder.ts` `update` (1052-1090): after a
  successful `updateMetadata`, emit only when `previousStatus in {backlog, blocked}`,
  `committedStatus === 'in_progress'` and a caller session id exists. Conflict/failure emit
  nothing. No `getDetail` read. The residual re-read/write gap (`:1224-1227`) is accepted: a
  concurrent external writer there is already a documented lost-update case for the carrier.
  Emission is only in the namespace `update` (the HTTP MCP `ptah_task_update` path,
  `protocol-dispatcher.ts:3279-3286`, which gains the caller session argument, A2); the
  `tasks:updateStatus` RPC and the index watcher never reach it (row 20, decisions row 9).
- **T2 token wiring (major 7):** add `TASK_STATUS_TRANSITION_REGISTRY:
  Symbol.for('TaskSpecsStatusTransitionRegistry')` to `TASK_SPECS_TOKENS`
  (`task-specs/src/lib/di/tokens.ts:13-30`); export the class and payload type from the
  task-specs barrel; `registerTaskSpecsServices` (`register.ts:40`) registers it as a root
  singleton. Consumers, both optional injections: `PtahAPIBuilder` (pattern of
  `ptah-api-builder.service.ts:518-522`) passes `getStatusTransitions` into
  `TasksNamespaceDependencies` (`tasks-namespace.builder.ts:169-182`); `HostRoutingCoordinator`
  subscribes in its constructor. Not added to `REQUIRED_TOKENS`
  (`register-host-routing.ts:31-54`): hosts without the binding keep working.
- Each trigger callback: resolve tab (`aliases.get(sessionId) ?? sessionId`), then `admit`
  synchronously; plan path resolution/read happens in the chain (components 1, 2).

### 4. Reminder formatting and queue priority

- MODIFY `routing-reminder.format.ts`: add `formatGateReminder(routeId, rows)`. Mandatory text:
  `Routing: Gate 0.1 route for the approved plan. Pass route {routeId:"<id>", phaseId} to
  ptah_agent_spawn.` then ` Roster: ` rows `<phaseId> <kind>=<label>` joined by `; `. Label:
  lane -> `executor.id.slice(0, 32)`; subagent -> `subagent:<role ?? phaseKind>`; child-session
  -> `child-session`; unavailable -> `unavailable`. Add rows in plan order while the text plus
  a reserved ` +N more` tail stays <= 600; on the first misfit drop it and the rest, append
  ` +N more` (3.9). The mandatory part is at most ~160 chars (routeId <= 64), so it always fits.
- MODIFY `next-turn-reminder.queue.ts` (Gate 2 r1 major 3):
  (a) each entry gets a unique `ticket` (the existing monotonic `order`, `:48`) and an optional
  stored `yieldTo: readonly string[]`; `put(key, text, owner, generation, options?: {yieldTo?})`
  returns `ReminderTicket | null` (null = kept the existing entry because its owner is in
  `yieldTo`). Existing callers ignore the return.
  (b) `onRemoved(owner, listener)` returning a release. The listener receives `{ticket, key,
  reason}` for **every** removal of that owner's entry: `drained` (`takeEntry`, `:59-69`,
  allowed or gate-withheld), `overwritten` (`put` replacing, `:45`), `evicted` (MAX_ENTRIES,
  `:52-55`), `discarded` (`discard`, `discardOwned`, new `discardTicket`), `rekey-dropped`
  (`:133-139`) and `disposed`. Listener errors are caught inside the queue.
  (c) `discardTicket(ticket)`: removes the entry with that ticket under any key.
  (d) `rekey` (`:121-157`) picks the survivor by priority first (an entry whose `yieldTo`
  contains the other entry's owner loses), then by `order`; the loser is reported
  `rekey-dropped`. So a pre-flight entry under the tab key never displaces a gate entry under
  the SDK id (or vice versa) during alias merge.
- Delivery vs the hook's late check: the hook drains (`user-prompt-submit-hook-handler.ts:104-106`)
  then re-checks `stillAllowed` after an await (`:119`). The runner settles on `drained` either
  way: the entry has left the queue, so there is nothing left to deliver, and the only way the
  late check fails is the owner predicate turning false, which happens only through the
  enable/configuration change that already runs `reset()`. The window cannot stay open with no
  entry to drain.
- Older queued gate reminder when a newer approval arrives: discarded by ticket when the newer
  revision **starts** (component 1 `start`), not when it finishes, so a superseded plan's
  route is never delivered (3.7) and its record is cleared by id.
- Coordinator: gate reminders use owner `host-routing-gate`, registered with `gateOwner` using
  the same predicate as `host-routing` (`:172-178`); pre-flight `put` calls pass
  `{yieldTo: ['host-routing-gate']}`. A gate `put` replaces any pre-flight entry. So the Gate
  0.1 reminder wins regardless of order and at most one `Routing:` entry exists per key (3.10).
  `startPreflight` captures `state`'s runner `gateSeq`; `queueReminder` drops its reminder
  (`discarded(..., 'superseded-by-gate')`) when `gateSeq` changed (3.10, late pre-flight).
- Teardown and reset also `discard(alias, 'host-routing-gate')` / `discardOwned('host-routing-gate')`
  (`:198,612`); the resulting `discarded` removal events settle the window idempotently
  (already settled by `endSession`/`reset` -> ignored by window id).
- First eligible turn (major 8): delivery is proven at the hook, not the queue: a hook spec
  with the real queue (see Tests) checks that a subagent prompt (`agent_id`, `:99-101`) does
  not drain and the next main-thread prompt returns the gate text in `additionalContext`.

### 5. RouteDecideService host gate entry (lane-routing)

- MODIFY `route-decide.service.ts`: add `decideHostGate(args: unknown, source, context:
  {modelBudget: 0 | 1}): Promise<{result: GateResult; routeId: string; publish(sessionKey:
  string): void}>`. Parses with `RouteDecideArgsSchema` (gate stage only), then runs the gate
  pipeline with `{remaining: modelBudget}`. Budget 0 -> opened caller `Promise.resolve({kind:
  'unset'})` (no `openCaller`, ranking for every phase). Budget 1 -> `openCaller(ioDeadline)`;
  `runPass` takes the budget object: when `mode === 'model'` and `remaining === 0`, the pass runs
  with **effective** mode `ranking`; otherwise decrement **before** `requestWithinDeadline`
  (a timeout still consumes it).
- **Deferred commit (major 4).** `decideGate` (`:384-415`) is split: the computation returns
  the result plus a `commit(options)` that performs the record store (`:397-404`) and the
  rotation write (`:405-413`, including GHI H2's option cursor which rides the same serialized
  write). The existing `decide` path calls `commit` immediately (behaviour and golden unchanged).
  `decideHostGate` returns `publish(sessionKey)` = `commit({sessionId: sessionKey})`. An
  unpublished result stores no record and writes no rotation: a superseded/expired/reset gate
  leaves no trace (the "stale rotation write" fate is: dropped).
- Add `clearRoute(routeId)` on `RouteDecideService` -> `RouteRecordRegistry.clearRoute`
  (removes that id from every session map and the global map,
  `route/route-record.registry.ts:39-58`). Used for supersession only.
- **Composition (major 8):** the budget applies to the post-B3/B4 pipeline: both `runPass`
  calls (`:479-481,500-502`) and H4's ordered review finalisation/revalidation, which must read
  the pass's effective mode (ranking after exhaustion) so a revalidation re-rank never
  dispatches; H2 width/rotation and A's enriched route facts (phase kind, exclusions,
  `routedEffort`) are stored by `commit` exactly as for `decide`. See Cross-part requirements.
- Expose via the existing `RouteDecide` Pick in the coordinator (`:112`).
- Failure: throws as `decide` does; runner logs and queues nothing.

### 6. Finding 29: no per-turn roster while a Gate 0.1 route is active

- MODIFY `host-routing.coordinator.ts` `queueReminder` (507-558): when `runner.activeRoute(tabId)`
  suppresses for the current turn, compute and keep labels (still the depth/taskType source for
  later gates) but skip `rankReminderRoster` and queue nothing.
  **Scope (Gate 2 r1 major 5):** `ActiveGateRoute = {routeId, taskId | null, scopeRevision}`
  (`scopeRevision` = `state.revision` at admission). `suppresses(tabId)` is true when
  `taskId !== null` and the session's current linked task (same synchronous
  `queryWorkspace` lookup, component 3) equals `taskId`; or `taskId === null` and
  `state.revision === scopeRevision`. A different linked task, or a new scope revision for a
  task-less route, **deactivates** the route (suppression cleared, record kept so a delivered
  routeId stays spawnable). Lookup throws/absent -> fall back to the scope-revision rule.
  Cleared also by session end, reset, or a newer gate route.
  **Post-await guard:** `queueReminder` re-checks `suppresses(tabId)` after the
  `rank(sessionId)` await (`host-routing.coordinator.ts:540`) and before `queue.put` (`:551`);
  if a gate activated meanwhile it drops the roster and clears that roster's records
  (`clearRouteRecords` is per session; use `clearRoute(routeId)` for the ranked route).
  Pre-flight start is **deferred** while an admission hold or window exists (component 1), so
  a pre-flight that would start after a trigger and before settlement spends no dispatch (3.17).
- Labels source: add `lastLabels: ReminderLabels | null` to `TabRoutingState`, set in
  `queueReminder` after `reminderLabels(...)` (`:517`). Task type for the gate = task.md `type`
  (attributed task) else `lastLabels.taskType`; depth = `lastLabels.depth`; missing -> log
  `labels-missing`, no gate, no reservation (3.16).

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Identity key uses the resolved **tab id**, not the raw SDK session id | raw session id / tab id | Session id changes on resolution (`coordinator.ts:623-640`); the queue rekeys (`next-turn-reminder.queue.ts:121-140`) | yes |
| Priority by owner `host-routing-gate` + `yieldTo`, not a numeric priority | numeric priority on `put` / owner yield | Queue already models owners and gates (`:37-105`) | yes |
| Budget 0/1 per revision as an explicit parameter; no MCP schema change | internal flag / public arg | `RouteDecideArgsSchema` is `.strict()` public contract (`route-decide-args.schema.ts:75-94`) | yes |
| Pre-flight deferred while a gate window is open | defer / let it spend and set gate to 0 | Deferral keeps the gate's dispatch and satisfies "at most one" for both fixtures in 3.17 | yes |
| Gate route suppression keyed to linked task, else scope revision (finding 29; replaces "life of session") | per task / per session | `routing-dogfood.md:35` says "a task with an active Gate 0.1 route"; linked-task lookup is synchronous (`session-organization.service.ts:595-599`) | yes |
| One synchronous `admit` for T1/T2/T3 with trigger-time pre-flight snapshot and a pre-flight hold | chained submit after read / sync admission | Pre-flight can settle or start during file I/O (`host-routing.coordinator.ts:408-433,468`) | yes |
| T2 prior/committed status from the writer mutation | index read / writer return | `task-writer.service.ts:1151,1242,1271` | yes |
| Window settles on queue removal by ticket, including `drained` then withheld | settle on hook confirmation / on removal | Withhold only on owner-gate false, which coincides with reset (`user-prompt-submit-hook-handler.ts:119`) | yes |
| Deferred commit (`publish`) for records and rotation | store-then-reject / deferred commit | `route-decide.service.ts:397,412` store before return | yes |
| Reservations survive setting reset; dropped only at session end | drop on reset / keep | task-description "stays for the life of the session" (`task-description.md:405-408`), 3.14 | yes |

## Assumptions — verified by the orchestrator (2026-12-01 ~19:40Z)

- A1 VERIFIED: `rpc-handlers`, `vscode-lm-tools`, `task-specs`, `agent-sdk`, `lane-routing` all carry
  `scope:extension,type:feature`; `eslint.config.mjs:294-295` (extension → shared|extension) and
  `:381-388` (feature → feature|data-access|ui|util|core) allow every dependency C needs. Keep the
  T2 transition registry in `task-specs`; no move to `platform-core`.
- A2 FALSE: `protocol-dispatcher.ts:3279-3286` calls `ptahAPI.tasks.update(args)` with no session.
  Add the caller session (`request._callerSessionId`, the same value the spawn path reads at
  `:1370`) as a second argument to `tasks.update` and through `tasks-namespace.builder.ts`.
- A3 VERIFIED with a change: `getDetail` (`task-index.service.ts:436`) returns `status` as the
  *effective* status and `carrierStatus` as the stored one (`:501`). Use `carrierStatus` for the
  previous status of the T2 transition.
- A4 VERIFIED: `exit-plan-mode.service.ts:55` reads `input.plan`; the plan text is on the input.
- A5 VERIFIED: subagent candidate ids are already `subagent:<role>` (`route-decide-args.schema.ts:46`,
  `route-off-golden.json:75`); use them as is.
- A6 VERIFIED: C does not need `tool_use_id`.

## Assumptions (original text, kept for audit)

1. `rpc-handlers` and `vscode-lm-tools` may both depend on `task-specs` under `eslint.config.mjs`
   depConstraints - check both `project.json` tags (`libs/backend/{rpc-handlers,vscode-lm-tools,
   task-specs,agent-sdk,lane-routing}/project.json`) against the constraints. If `vscode-lm-tools`
   may not, move the registry and token to `platform-core` (`libs/backend/platform-core/src/di/tokens.ts`).
2. `tasks.update` in `tasks-namespace.builder.ts:1052-1090` can receive the caller session id
   from `protocol-dispatcher.ts:3279-3286`; otherwise add it as an argument there.
3. `TaskIndexService.getDetail` (`task-index.service.ts:436`) returns `status` and `type`.
4. `ExitPlanModeService` has the plan text in `input.plan` at the `allow` branch (59-90).
5. A subagent's `executor.id` for subagent rows may already be `subagent:<role>`; if so use it
   as is (check `assemble-gate.ts:85-175`).
6. PostToolUse `tool_use_id` is not needed by C (F only).

## Tests mapped to criteria

| Criterion | Spec (seam) | Assertion |
| --- | --- | --- |
| 3.1, 3.16 | `gate01.runner.spec.ts` + coordinator spec | T1 -> one `decideHostGate`; request <= 8000; phases exact ids/kinds in plan order; fallback `REMINDER_PHASES`; taskType/depth and source asserted; no source -> no call, `labels-missing` |
| 3.2 | `tasks-namespace.builder.spec.ts` | emits only for backlog/blocked -> in_progress with session; same-status/in_review/done/no session/RPC path emit nothing |
| 3.3, 3.4, 3.5 | coordinator T3 spec | batches.md/tasks.md trigger; implementation-plan.md, other names, `..`/outside root, Bash tool, `success:false` do not; plan missing -> `plan-missing`, no reservation; `agentId` payload routes to `sessionId`; unresolved session ignored |
| 3.6 | `gate01-plan.spec.ts` + runner spec | CRLF/BOM/trailing-newline variants same hash; overlapping and post-failure replays -> 1 call |
| 3.7, 3.18 | runner spec (deferred fakes) | newer revision replaces pending; superseded result (also arriving last) queues nothing; replaced pending makes 0 dispatches |
| 3.8, 3.9 | `routing-reminder.format.spec.ts` | starts `Routing:`, contains `routeId:"..."`; fits-all fixture; 12 phases x 32-char labels -> `+N more` correct, length <= 600 |
| 3.10 | `next-turn-reminder.queue.spec.ts` + coordinator spec | gate wins both enqueue orders; one entry per turn; pre-flight finishing after gate delivery is dropped |
| 3.11, 3.12, 3.13 | runner spec | disabled -> no call; reject/timeout/empty roster -> warn with stage + error class, no plan text, no reminder; `submit` returns before the gate settles |
| 3.14 | coordinator session-end spec | session ends mid-run -> nothing queued, pending and reservations dropped, route records cleared |
| 3.15 | `spawn-route-resolver.spec.ts` | spawn with queued routeId + listed phaseId resolves via route path, no bypass |
| 3.17 | `route-decide.gate.spec.ts` harness `calls` | mixed impl/review roster: budget 1 -> `calls.length <= 1`, other pass ranked; budget 0 -> 0 calls, no probe; cold load; timed-out dispatch not retried; coordinator-level: pre-flight after trigger (deferred) and pre-flight in flight at trigger (gate budget 0) each total <= 1 |
| Finding 29 | coordinator spec | with an active gate route, a later settled pre-flight calls no `rankReminderRoster` and queues no roster |
| 3.1, 3.7, 3.17 (r1 blocker 1) | coordinator spec, real runner, gate-spec counting harness | deferred plan read: (a) pre-flight in flight at trigger settles during the read -> gate budget 0, total 1; (b) turn ends during the read -> no pre-flight starts; mixed T1/T2/T3 arrival order -> gates run in arrival order; concurrent duplicate triggers -> 1 reservation, <= 1 dispatch |
| 3.2 (r1 blocker 2) | `task-writer.service.spec.ts` + `tasks-namespace.builder.spec.ts` | writer returns previous/committed status; concurrent update -> `TASK_CONFLICT`, no emit; same-status, conflict, blocked->in_progress and backlog->in_progress emit as specified; RPC `tasks:updateStatus` and watcher never emit |
| 3.7, 3.12, 3.14 (r1 major 3) | runner spec + `next-turn-reminder.queue.spec.ts` | failed/timeout/empty gate releases pre-flight hold; discarded/evicted/overwritten/rekey-dropped tickets settle; an old ticket's drain leaves a newer window open; rekey keeps gate over pre-flight both directions; newer approval discards older undelivered gate reminder |
| 3.14 (r1 major 4) | coordinator spec | end, reset, supersession and rekey while gate in flight: `publish` not called; `spawnFacts(routeId)` null and queue empty; rekey -> record under live key; replay after setting reset -> 0 calls |
| Finding 29 (r1 major 5) | coordinator spec | same-task suppression; task switch in one session reactivates the roster; roster ranking in flight when the gate activates queues nothing |
| 3.4, 3.16 (r1 major 6) | `gate01-plan.spec.ts` | table with `B5`/`B6` ids, phase headings, list items, malformed and duplicate ids, fenced code ignored, fallback; symlink/junction under `.ptah/specs` pointing outside -> `path-rejected` |
| 3.1-3.5 (r1 major 7) | `exit-plan-mode.service.spec.ts`, `sdk-permission-handler` spec, `container.smoke.spec.ts` | handler passes the registry; notify throws -> approval still allowed; T2 token resolves to one instance from `PtahAPIBuilder` and coordinator; lookup failures not propagated; gate promise never awaited by the trigger |
| 3.8, 3.15 (r1 major 8) | `user-prompt-submit-hook-handler.spec.ts` (real queue); Electron hook-to-spawn fixture (see Cross-part) | subagent prompt does not drain; next main prompt delivers; spawn with delivered routeId + listed phaseId resolves via route path, routed audit event, no bypass |

## Team-leader handoff

- Executors: backend-developer for all components (no renderer change).
- Complexity: HIGH (concurrency, budget across two libraries, three trigger paths).
- Ordering: component 5 and the queue change in 4 before 1/6; 2 is independent; 3 after 1.
- Parallel-safe: 2 (pure module) and 5 (lane-routing) and the T2 builder change are file-disjoint.
- Files: CREATE `gate01.runner.ts`, `gate01-plan.ts` (+ specs) in
  `libs/backend/rpc-handlers/src/lib/chat/host-routing/`; `plan-approved-callback-registry.ts` in
  `libs/backend/agent-sdk/src/lib/helpers/`; task-status transition registry in `libs/backend/task-specs/src/lib/`.
  MODIFY `host-routing.coordinator.ts`, `routing-reminder.format.ts`, `register-host-routing.ts`
  (if wiring changes), `next-turn-reminder.queue.ts`, `exit-plan-mode.service.ts`,
  `agent-sdk/src/lib/di/tokens.ts` + registration + barrel, `route-decide.service.ts`,
  `tasks-namespace.builder.ts`, Electron DI registration and `apps/ptah-electron/src/di/expected-resolvable.ts`
  for the two new tokens.
- Gate 2 r1 additions (MODIFY unless noted): `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts`,
  `libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.spec.ts`,
  `libs/backend/agent-sdk/src/lib/helpers/user-prompt-submit-hook-handler.spec.ts`,
  `libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.spec.ts`,
  `libs/backend/task-specs/src/lib/task-writer.service.ts` (+ spec), `task-specs/src/lib/di/tokens.ts`,
  `task-specs/src/lib/di/register.ts`, task-specs barrel,
  `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts`,
  `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-handlers/protocol-dispatcher.ts` (`:3279-3286`
  caller session, A2; path per prior table),
  `libs/backend/lane-routing/src/lib/route/route-record.registry.ts` (+ spec, `clearRoute`),
  `apps/ptah-electron/src/di/container.smoke.spec.ts` (same-instance assertion).
  Shared ownership: `route-decide.service.ts` is also edited by B3 (H2/H4) and B4a (A); B6 lands
  after both and edits the post-B4 file. `protocol-dispatcher.ts` is edited by B4b and B5 first.
- Verification: `npm run verify -- --related -p rpc-handlers,agent-sdk,lane-routing,vscode-lm-tools,task-specs,ptah-electron,cli-engine`
  then `-t lint,typecheck` for the same; `route-off-golden.spec.ts` must match the **post-B3**
  baseline (H1 delta), unchanged by C. No renderer or `libs/shared` change in C, so no
  `typecheck-templates`; `cli-engine` is included because it calls `registerSdkServices`.

## Cross-part requirements

- **GHI (H2/H4, B3):** the per-pass effective mode (ranking after budget exhaustion) must be an
  input to H4's ordered review finalisation and revalidation, so a local re-rank never opens a
  provider call; H2's option-cursor commit must go through the same `queueRotationWrite` that
  C defers into `commit`/`publish`.
- **A (B4a/B4b):** A's enriched route facts (phase kind, exclusions, `routedEffort`) must be
  written inside the record store that C moves into `commit`, not in a separate store call.
- **F (B5):** the routed audit event must be emitted for a route-only spawn whose routeId was
  published under a session key; C's Electron hook-to-spawn fixture (location chosen by the
  team-leader beside the existing Electron DI specs) asserts that event and no bypass row.

## Gate 2 round 1 resolution

| Finding (short) | Verdict | Change made (section) | Evidence |
| --- | --- | --- | --- |
| B1: one sync admission; trigger-time pre-flight capture; T1 outside chain | accepted | Comp 1 "Single admission path", `resolveAndEnqueue`; Comp 6 deferral; Decisions; Tests r1 blocker 1 | `host-routing.coordinator.ts:408-433,468` |
| B2: T2 must use writer-returned prior/committed status | accepted | Comp 3 "Writer-returned statuses"; Decisions; Tests | `task-writer.service.ts:1151,1163,1242,1271`; `tasks-namespace.builder.ts:1069-1086` |
| M3: window settlement on failure/evict/overwrite/rekey/alias | accepted | Comp 1 "Settlement"; Comp 4 queue tickets + `onRemoved` + rekey priority | `next-turn-reminder.queue.ts:45,52-55,79-84,108-112,121-143`; hook `:102-119` |
| M4: commit guard vs end/reset/rekey; route lookup; reservations | accepted | Comp 1 "Commit guard", `reset()` keeps reservations; Comp 5 deferred commit + `clearRoute` | `route-decide.service.ts:397,412`; `route-record.registry.ts:52-58`; coordinator `:185-204,623-635` |
| M5: finding 29 task-scoped + post-await guard | accepted | Comp 6 "Scope" and "Post-await guard"; Decisions | `routing-dogfood.md:35`; coordinator `:540-551` |
| M6: parser forms (B5 tables) + symlink/junction escape | accepted | Comp 2 forms, ids, kind mapping, `resolveSpecFile` realpath | `implementation-plan.md:132-140`; schema `:20-31` |
| M7: T1 factory site; T2 single instance; off result path | accepted | Comp 3 T1 factory, T2 token wiring; linked-task lookup moved to coordinator | `sdk-permission-handler.ts:369-373`; `ptah-api-builder.service.ts:518-522`; `task-specs/di/register.ts:40` |
| M8: compose with H2/H4/A; first-eligible-turn and hook-to-spawn tests | accepted | Comp 5 "Composition"; Comp 4 first eligible turn; Cross-part; Tests r1 major 8 | `route-decide.service.ts:479-503`; `plan-part-GHI.md:55,67` |
| B5/B6 file ownership and verification scope (C half) | accepted | Handoff r1 additions, shared ownership, verify list adds ptah-electron, cli-engine | `implementation-plan.md:139-140` |

Disputed: none. Assumptions left for the implementer: (1) T1 payload has no workspace root
from `ExitPlanModeService`; the coordinator uses the tab's last known `workspaceRoot` (from
PostToolUse/turn events) for `queryWorkspace`, else no task — check whether
`SessionOrganizationService` offers a root-free session lookup and prefer it; (2) confirm no
MCP request path builds `PtahAPIBuilder` in a child container that re-registers task-specs
(grep `createChildContainer` under `vscode-lm-tools`); (3) exact path of `protocol-dispatcher.ts`
is from the prior table.
