# B4b-1 Report: Antigravity Long Turns — Runtime & Turn State

## Files Changed

### Source files (B4b-1 write set)
- `libs/backend/provider-session-contracts/src/index.ts` — exported `ProviderBackgroundTask`.
- `libs/backend/provider-session-contracts/src/lib/provider-session-events.ts` — added `ProviderBackgroundTask`, `backgroundActivity`, and `turnStalled` to `ProviderSessionEventBody`.
- `libs/backend/provider-session-contracts/src/lib/flat-stream-projector.ts` — explicitly ignored `backgroundActivity` and `turnStalled` (`return []`).
- `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts` — explicitly ignored `backgroundActivity` and `turnStalled` (`return []`).
- `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts` — added optional `replyEndsWithUsageUpdate` and `isBackgroundTool` (receiving `isTaskTool` and `presentation`) on `AcpVendorProfile`.
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts` — enabled `replyEndsWithUsageUpdate: true` and `isBackgroundTool` for `kind === 'execute'` non-MCP, non-task shell calls with known shell/empty input shapes.
- `libs/backend/acp-runtime/src/lib/acp-session-update-mapper.ts` — added `classifyAntigravityTaskTool` option, explicit metadata-based task classification (`classifyAgyTaskTool`), MCP exclusion, and preserved task input in `presentTool` instead of collapsing `kind === 'execute'` task calls into `Bash`.
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts` — added Antigravity-chat-scoped open-tool tracking (`openTools`), `replyClosedByUsage` tracking, 30 s `reply-unsettled` and 15 min `inactive` advisory timers, pause/rearm around open tools and approvals, unconditional cleanup on exit, and `raceWithGenerationExit` so process/transport death fails the turn immediately.
- `libs/backend/agent-sdk/src/lib/helpers/session-turn-state.registry.ts` — added `GeneratingActivityPatch`, optional `generatingTasks` initialization on `markGenerating`, `updateGeneratingActivity`, generating-only serialization of `backgroundWorking`/`stallNotice`/`generatingTasks` in `toTurnStateEvent`, and omission on terminal states.
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts` — widened the `turnState` `Pick` to include `'updateGeneratingActivity'`.
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts` — emitted `markGenerating(session.id, { generatingTasks: [] })` at Antigravity admission, handled `backgroundActivity` (emitting `background_tasks_snapshot` + `updateGeneratingActivity`) and `turnStalled` (`updateGeneratingActivity`), and emitted empty `background_tasks_snapshot` before ordinary terminal settlement without yielding from `finally`.
- `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts` — tracked outstanding Antigravity tiles per stream, published and flushed empty `background_tasks_snapshot` on error or early stream exit before terminal delivery/teardown, and fenced cleanup by stream and turn revision.

### Specs changed
- `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.spec.ts`
- `libs/backend/provider-session-contracts/src/lib/flat-stream-projector.spec.ts`
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts`
- `libs/backend/acp-runtime/src/lib/acp-session-update-mapper.spec.ts`
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-turn-state.registry.spec.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.spec.ts`

Shared contracts (`libs/shared/src/lib/types/execution/stream-background.ts`, `libs/shared/src/lib/types/sdk-hook.schemas.ts`, `libs/worker-protocol/src/lib/chat-profile.ts`) were left untouched.

## Behavior

- **Scope isolation:** Only `profile.vendor === 'antigravity' && options.consumer === 'chat'` in `acp-session-runtime.ts` and `profile === 'antigravity'` in `provider-session-turn-stream.ts` emit `backgroundActivity`, `turnStalled`, `generatingTasks`, `backgroundWorking`, and `stallNotice`. Antigravity CLI lanes, other ACP providers (`grok`, `copilot`, `kimi`), `claude`, `codex`, `pi`, and benchmark paths remain unchanged.
- **Background shell tiles & reply state:** Shell commands (`kind === 'execute'`, non-MCP, non-task) populate `openTools` tiles (`taskType: 'local_bash'`) and trigger `backgroundActivity` on tile membership or `active` changes (`active = replyClosedByUsage && openTools.size > 0`). Foreground updates (`agent_message_chunk`, `agent_thought_chunk`, `plan`) clear `replyClosedByUsage` while surviving shell tiles stay visible; closing a tool removes its tile, and turn exit empties `openTools`.
- **Advisory stuck notices & transport death:** Inactivity (15 min) arms at `conn.prompt` submission; `usage_update` arms the 30 s `reply-unsettled` timer when no tools or approvals are open. Neither warning cancels a turn or stops a process. Any real ACP activity clears active warnings and resets timers; open tools and pending approvals pause timers until closed. `raceWithGenerationExit` races `conn.prompt` with `target.gone`, `target.transport.exited`, and `conn.closed` so process death fails the turn at once with `process-exited`.
- **Turn state & cleanup:** Antigravity chat emits `turn_state` (`phase: 'generating'`, `generatingTasks: []`) at admission before awaiting the first chunk, keeps admission `timestamp` across `updateGeneratingActivity` updates, and omits `backgroundWorking`/`stallNotice`/`generatingTasks` on terminal states. Empty `background_tasks_snapshot` cleanup happens before ordinary settlement in the generator and via the broadcaster on error/detach, never yielded from `finally`.

## Binding Amendments Compliance

- **Amendment 1 (Separate tile membership from reply state; task classification):**
  - `acp-session-runtime.ts` computes `active = replyClosedByUsage && openTools.size > 0` independently from the current shell tile list `tasks`, emits `backgroundActivity` on any change to `active` or `tasks`, keeps surviving shell tiles visible when foreground text clears `replyClosedByUsage`, removes tiles on `toolCompleted`, empties `openTools` on exit, and tracks all open tools for timer suppression.
  - `acp-session-update-mapper.ts` (`classifyAgyTaskTool`) classifies `isTaskTool` for Antigravity chat from supported metadata (`subagent_type` / `subagentType`, agent dispatch `name`, `kind === 'agent' | 'subagent'`) while excluding MCP calls (`presentAgyMcpTool` / `mcp_` names) and never classifying by `title` alone; `presentTool` preserves `input` when `isTaskTool` is true.
  - `acp-vendor-profile.ts` and `antigravity-acp-profile.ts` pass `isTaskTool` and `presentation` to `isBackgroundTool`, excluding MCP calls, agent calls, non-`execute` tools, and unknown non-shell input shapes.
- **Amendment 2 (Scope timers to the admitted turn; transport death without B4a):**
  - Inactivity timer arms at `conn.prompt` submission; `agent_message_chunk`, `agent_thought_chunk`, and `plan` clear `replyClosedByUsage` and stale warnings; `tool_call`, `tool_call_update`, `usage_update`, and `requestPermission` clear stale warnings; timers pause while `openTools.size > 0 || pendingApprovals.size > 0` and rearm when the last tool/approval closes; replay (`replayCollector` / `isReplayedUpdate`) and stale generations (`dropStale` / `target !== gen`) are ignored; all timers dispose in `finally`.
  - `raceWithGenerationExit` handles `transport.exited` / `conn.closed` independently without B4a, failing the turn immediately with `process-exited` even if the byte stream stays open.
  - Because B4a (steer) is absent, steer-specific activity resets are omitted; normal `runPromptTurn` lifecycle handles each turn cleanly.
- **Amendment 3 (Cleanup independent of generator consumption; broadcaster fencing):**
  - `streamProviderSessionTurn` yields empty `background_tasks_snapshot` before `settle(...)` on ordinary settlement and never yields from `finally`; `finally` unconditionally runs `forceIdle`, `approvals.cancelAll`, `busy = false`, and `onIdle`.
  - `ChatStreamBroadcaster` tracks `isAntigravityGeneratingStream` and `hasOutstandingTiles` per stream and publishes + flushes empty `background_tasks_snapshot` on `catch` (before `CHAT_ERROR`) and `finally` (before `batch?.dispose()` / `settle()`).
  - `activeTileStreamBySession`, `streamingSessionIds`, `recordToken` comparison, and `streamTurnRevision` fence `clearOutstandingAntigravityTiles`, `forceIdle`, and teardown so an old stream exiting late cannot clear tiles or state of a successor turn.
- **Amendment 4 (Restore tiles on reload and guard shared state — backend part):**
  - `SessionTurnStateRegistry.markGenerating` initializes `generatingTasks: []` at Antigravity chat admission; `updateGeneratingActivity` updates `backgroundWorking`, `stallNotice`, and `generatingTasks` in the same revision while preserving the admitted `timestamp` and keeping `backgroundTasks: []` untouched for SDK settlement. `toTurnStateEvent` serializes the three fields only while `phase === 'generating'`.
- **Amendment 6 (Extended write set & B5 compatibility):**
  - Includes `acp-session-update-mapper.ts` and `chat-stream-broadcaster.service.ts` with focused specs, tested on B5 without steer events.

## Tests & Checks Run

All focused checks ran after the final code/spec edits:

- `node scripts/verify.mjs --exec --task b4b1-contracts-final -- npx jest --config libs/backend/provider-session-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/provider-session-contracts/src/lib/cli-segment-projector.spec.ts libs/backend/provider-session-contracts/src/lib/flat-stream-projector.spec.ts`
  - Result: 2 suites passed, 39/39 tests passed (unchanged since `task-259`).
- `node scripts/verify.mjs --exec --task b4b1-acp-final -- npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts libs/backend/acp-runtime/src/lib/acp-session-update-mapper.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime-hardening.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts`
  - Result: 5 suites passed, 332/332 tests passed (unchanged since `task-259`).
- `node scripts/verify.mjs --exec --task b4b1-sdk-final -- npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-turn-state.registry.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.queued-input.spec.ts`
  - Result: 4 suites passed, 283/283 tests passed (unchanged since `task-259`).
- `node scripts/verify.mjs --exec --task b4b1-rpc-final2 -- npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.spec.ts`
  - Result: 1 suite passed, 64/64 tests passed (`task-266`).
- `npx tsc --noEmit --project` on `tsconfig.lib.json` and `tsconfig.spec.json` for `provider-session-contracts`, `acp-runtime`, `agent-sdk`, and `rpc-handlers`
  - Result: all 8 type-checks passed with 0 errors (`task-266`).
- `npx eslint` on all 20 changed files
  - Result: passed with 0 errors (3 pre-existing `max-lines` warnings on `acp-session-runtime.ts`, `provider-session-chat-adapter.ts`, and `provider-session-turn-stream.ts`) (`task-266`).

## Open Risks

- Antigravity's native subagent tool metadata in future CLI versions is inferred from supported ACP/SDK fields (`subagent_type`, `subagentType`, dispatch tool `name`, `kind: 'agent' | 'subagent'`); if a future `agy` release uses a new non-standard subagent metadata shape, `classifyAgyTaskTool` will fall back safely to treating it as an ordinary tool rather than misclassifying by title alone.
- Integration with B4a (steer) is out of scope for this batch; when B4a lands later, `acp-session-runtime.ts` will need committed-steer handling to clear `replyClosedByUsage` and stale warnings on committed steer.
- Combined backend + renderer integration (B4b-1 + B4b-2) and live Electron end-to-end verification remain for the coordinator after both lanes finish.
