# Code Logic Review — Phase 6 (`TASK_2026_2487_01f9`)

Verdict: APPROVED
Review family: antigravity (reviewer) / codex (implementer)

## Summary

| Metric              | Value                      |
| ------------------- | -------------------------- |
| Overall score       | 5/10                       |
| Assessment          | NEEDS_REVISION (`REVISE`)  |
| Blocking issues     | 0                          |
| Serious issues      | 4                          |
| Moderate issues     | 1                          |
| Minor issues        | 1                          |
| Failure modes found | 5                          |

**Score rationale (5/10):** The implemented changes in `agent-tool-text.ts`, `agent-output-frame.ts`, `agent-monitor.store.ts`, and `chat-message-handler.service.ts` are locally sound: string reuse requires exact equality, immutability and signal identity are preserved, lookup cost is bounded by existing retention caps, and the `WeakRef` memo invalidation is correct—which keeps the score above 3–4. However, the change **misses the main chat session paths** where large `ptah_inspect` tool outputs, history text blocks, and old tab/compaction-summary snapshots remain duplicated or strongly retained (`finalizeSessionHistory` tree-cache retention, `PersistedContentFilter` post-retirement retention, and `_lastPersisted` tab snapshots), and on CLI lanes it skips `command` segments and general `tool-call.toolInput` fields—keeping it below 7–8.

---

## Numbered Findings

### 1. [Serious] Main chat session history load retains full uncapped `StreamingState` and pre-cap tree in `ExecutionTreeBuilderService.treeCache` alongside capped `tab.messages`

- **File:** `libs/frontend/chat-streaming/src/lib/message-finalization.service.ts:459-481` (and early-return paths in `finalizeCurrentMessage` at `:213`, `:254-297`, `:336-350`), `libs/frontend/chat-streaming/src/lib/execution-tree-builder.service.ts:178-181,502-515`
- **Problem:**
  - When a normal chat session is opened, resumed, or reloaded after compaction, `SessionHistoryReplayer.replay` (`libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.ts:381`) calls `MessageFinalizationService.finalizeSessionHistory(tabId, resumableSubagents)`.
  - `finalizeSessionHistory` deep-copies `streamingState` into `stateCopy` (`:471`), calls `historyBuilder.build(stateCopy, { cacheKey: \`tab-${tabId}\`, releaseCacheAfterBuild: false, ... })` (`:472-477`), and installs the capped `ExecutionChatMessage[]` via `tabManager.applyFinalizedHistory(tabId, finalMessages)` (`:478`), which nulls `tab.streamingState`.
  - Unlike `finalizeCurrentMessage` (`:395`, which explicitly calls `this.treeBuilder.clearForTab(targetTabId)` to release the pre-cap uncapped nodes) and `SessionHistoryReplayer.replayOlderPage` (`session-history-replayer.service.ts:741`, which calls `historyMessageBuilder.clearCache(cacheKey)` in `finally`), `finalizeSessionHistory` passes `releaseCacheAfterBuild: false` and **never calls `this.treeBuilder.clearForTab(tabId)`**.
  - As a result, `ExecutionTreeBuilderService.treeCache.get(\`tab-${tabId}\`)` (LRU cap `MAX_CACHE_SIZE = 50` at `:181`) stays populated indefinitely with:
    - `indexIdentity.events` (`:512`) holding the entire `stateCopy.events` Map — every **uncapped** `ToolResultEvent.output` (e.g., ~52 KB `ptah_inspect` outputs), `ToolStartEvent.toolInput`, and `TextDeltaEvent.delta` (e.g., ~104 KB compaction summary);
    - `indexes.toolResultByCallId` (`:511`) holding references to every `ToolResultEvent`;
    - `tree`, `nodeByRoot`, and `nodesById` (`:505-508`) holding the entire **pre-cap** `ExecutionNode` tree.
  - Meanwhile, `tab.messages` holds the finalized `ExecutionChatMessage[]` where `capFinalizedTree` (`history-message-builder.service.ts:270`, `execution-tree-retention.ts:74,84`) allocated **separate** head+tail truncated strings (~24 KB for `toolOutput`, ~16 KB for `toolInput`) and `extractHistoryTextForMessage` (`history-message-builder.service.ts:88,106`) built user `rawContent` strings. Both the uncapped event/tree copy and the capped message copy remain live in heap until the tab closes, is LRU-evicted, or finishes a subsequent turn.
  - Additionally, in `finalizeCurrentMessage`, `this.treeBuilder.buildTree(stateCopy, cacheKey)` populates `treeCache` at `:213`, but the early-return branches when `finalTree.length === 0` (`:254-297`) or `newMessages.length === 0` (`:336-350`) exit without calling `this.treeBuilder.clearForTab(targetTabId)`.
- **Suggested fix:**
  - In `MessageFinalizationService.finalizeSessionHistory` (`:472-478`), pass `releaseCacheAfterBuild: true` (or call `this.treeBuilder.clearForTab(tabId)` in a `finally` block / right after `applyFinalizedHistory`, matching `finalizeCurrentMessage:395` and `replayOlderPage:741`).
  - In `MessageFinalizationService.finalizeCurrentMessage`, also call `this.treeBuilder.clearForTab(targetTabId)` on the early-return branches after `:213` once `streamingState` is cleared (e.g., before returning at `:264`, `:294`, `:297`, `:346`, `:349`).

### 2. [Serious] `PersistedContentFilter` retains uncapped history tool outputs and text blocks in `SessionHistoryReplayer.persistedFilters` for the entire tab lifetime after compaction/resync

- **File:** `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.ts:653-686,1141-1160,1255-1287`; `libs/frontend/chat/src/lib/services/chat-store/persisted-content-filter.ts:15-16,93,103-107,152-160`; `libs/frontend/chat/src/lib/services/chat-store/history-tool-result-patch.ts:124-140`
- **Problem:**
  - On every resync or compaction reload (`session-loader.service.ts:1251-1258`), `SessionHistoryReplayer.replay` indexes every history `text_delta`/`thinking_delta` string into `index.history` (`:662-672`) and every **uncapped** `tool_result.output` into `index.toolResults` (`:676-685`), then registers a `PersistedContentFilter` in `this.persistedFilters.set(tabId, filter)` (`:1160`).
  - When the active turn completes (`turn_state` terminal) or compacts (`compaction_complete`), `PersistedContentFilter.retire()` (`persisted-content-filter.ts:152-160`) clears only `this.states`. It **never** clears `this.options.history` (which is never read again after retirement) and keeps both `this.options.historyToolResults` and `this.toolResults` pinned in `SessionHistoryReplayer.persistedFilters` for as long as the tab remains bound to that session.
  - Consequently, every resynced or compaction-reloaded main chat tab holds a **second live copy** of every >24 KB tool output (uncapped in `PersistedContentFilter.toolResults` and `options.historyToolResults`, vs. capped in `tab.messages[].streamingState`) plus all history prose blocks in `options.history`.
  - Related: `patchHistoryToolResult` (`history-tool-result-patch.ts:135`) writes reconciled `event.output` directly into finalized `tab.messages` without applying `capFinalizedTree`, allowing uncapped outputs to enter finalized message state and coexist with `this.toolResults`.
- **Suggested fix:**
  - On `PersistedContentFilter.retire()`, release `history` (never consulted after retirement) and drop `options.historyToolResults` (already copied into `this.toolResults` at `:106`; or better, compare retired late tool results by compact fingerprint/hash or capped representation rather than pinning every full uncapped `output` string for the session's lifetime).
  - Cap patched outputs in `reconcileHistoryToolResult` (`session-history-replayer.service.ts:1163-1188` / `history-tool-result-patch.ts:135`) via `capFinalizedTree` so finalized message state obeys `execution-tree-retention.ts`.

### 3. [Serious] Stale `TabState[]` snapshots (including compaction summaries and finalized messages) remain strongly retained in `TabWorkspacePartitionService._lastPersisted` and `TabManagerService._lastPersisted`

- **File:** `libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts:164,531,680-698`; `libs/frontend/chat-state/src/lib/tab-manager.service.ts:417,3386-3406`
- **Problem:**
  - Phase 6 converted `ChatMessageHandler._workspaceMemoTabs` to `WeakRef` (`chat-message-handler.service.ts:444-450`) specifically so an old tab array (and its ~104 KB compaction summaries) is not pinned after a history reload.
  - However, two other services hold strong references to stale `TabState[]` arrays with the exact same retention mechanism:
    1. `TabWorkspacePartitionService._lastPersisted` (`:164,694-698`) stores `{ key, tabs: tabSet.tabs, activeTabId }` on background workspace saves and is only deleted on `removeWorkspaceState` (`:531`). When the user switches back to that workspace, active saves update `TabManagerService._lastPersisted`, never `TabWorkspacePartitionService._lastPersisted`. After a compaction or history reload in that active workspace, `TabWorkspacePartitionService._lastPersisted` keeps strongly pinning the old pre-reload `TabState[]` generation (including old compaction summaries and messages) indefinitely until that workspace next saves in the background.
    2. `TabManagerService._lastPersisted` (`:417,3405`) is only replaced on a *successful* `localStorage.setItem`. When a large session hits `localStorage` quota (a routine path documented in `tab-persistence.ts:504-508`), `_doSaveTabState` throws before `:3405` and enters exponential backoff (`persistBackedOff` up to 5 minutes at `:3388`), leaving `_lastPersisted` pinning the pre-quota `TabState[]` generation across subsequent reloads and compactions.
- **Suggested fix:**
  - Clear or weaken (`WeakRef` / lightweight projection of persisted scalars + message-array version/WeakRef) `_lastPersisted` in `TabWorkspacePartitionService` when a workspace becomes active (or share one persistence snapshot slot per workspace), and clear `this._lastPersisted = null` when a `localStorage.setItem` write fails in `TabManagerService._doSaveTabState` (`:3407-3426`) so quota backoff cannot pin obsolete tab generations.

### 4. [Serious] CLI agent monitor: `shareToolText` skips `command` segments and general `tool-call.toolInput` fields (leaving duplicates for ACP/provider-session lanes)

- **File:** `libs/frontend/chat-streaming/src/lib/agent-tool-text.ts:27-49,71-88`; `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts:39-66`; `libs/backend/provider-session-contracts/src/lib/flat-stream-projector.ts:175-213`
- **Problem:**
  - **Missed `command` segments:** `projectToCliSegments` (`cli-segment-projector.ts:49-65`) emits completed shell tool executions (`kind === 'execute'`, `status === 'completed'`) as `{ type: 'command', content: event.output, toolCallId: event.toolId }`, while `createFlatStreamProjector` (`flat-stream-projector.ts:206-212`) emits `{ eventType: 'tool_result', toolCallId: event.toolId, output: event.output }`. `shareToolText` at `agent-tool-text.ts:71-74` checks only `segment.type === 'tool-result' || segment.type === 'tool-result-error'`, so large command outputs (`>= 4096` chars) remain duplicated as two distinct strings in `segments[].content` and `streamEvents[].output`. (Meanwhile, lines `34-40` add `command` segments' `toolCallId` to `calls` because they don't filter by `segment.type`, triggering a wasted scan that never replaces the segment.)
  - **Narrow `tool-call.toolInput` match:** `agent-tool-text.ts:27-34,80-87` only matches `segment.toolInput['Content']` against `tool_start.toolInput.changes[0].diff` (single-change `FileChange`). When a CLI lane runs `Write` (`content`), `Edit` (`old_string`/`new_string`), `write_to_file` (`CodeContent`), multi-change `FileChange`, or any MCP tool whose raw `event.input` is placed in both `segment.toolInput` (`cli-segment-projector.ts:45`) and `tool_start.toolInput` (`flat-stream-projector.ts:177`), every large string property remains duplicated across the two separately deserialized objects.
  - *(Context note: `cli-segment-projector.ts:43-44` also serializes `toolArgs: safeStringify(event.input)` onto `tool-call` segments alongside `toolInput`, retaining a JSON-escaped copy of large review/file contents even though `agent-monitor-tree-builder.service.ts:413-416` ignores `toolArgs` whenever `toolInput` is present.)*
- **Suggested fix:**
  - Include `segment.type === 'command'` in the output-sharing branch at `agent-tool-text.ts:72-73` (and align the candidate filter at `:34-40` to eligible segment types).
  - For `tool-call` vs `tool_start`, generalize string sharing to compare matching large string keys between `segment.toolInput` and `tool_start.toolInput` (e.g., same-named top-level string fields such as `content`, `Content`, `new_string`, `old_string`, `CodeContent`, plus the normalized `changes[0].diff` ↔ `Content` mapping), replacing only keys whose values are strictly `===` and `>= MIN_SHARED_CHARS`.

### 5. [Moderate] `shareToolText` scans all `segments` even when no matching `events` were found, and accepts empty `toolCallId` in `incomingEvents`

- **File:** `libs/frontend/chat-streaming/src/lib/agent-tool-text.ts:42-49,53-94`
- **Problem:**
  - When a large `tool-result` or `tool-call` segment arrives in a frame/page before its matching `tool_result`/`tool_start` stream event (or for a segment-only adapter such as Codex/Copilot that has unrelated `streamEvents`), `calls` is populated (`:34-40`), the `events` scan (`:55-63`) yields empty `outputs` and `diffs` maps, and the function still iterates all `segments` (up to `MAX_AGENT_SEGMENTS = 500`) performing two `Map.get` lookups per segment before returning `segments`.
  - Line `:48` calls `calls.add(event.toolCallId)` without checking `event.toolCallId` is non-empty (unlike `:36` and `:56`), so a malformed IPC event with `toolCallId: ''` triggers both loops unnecessarily.
- **Suggested fix:**
  - Guard `if (event.toolCallId && ...)` at `:43-48`.
  - Add `if (!outputs.size && !diffs.size) return segments;` at `:64` before the `segments` loop.

### 6. [Minor] Unit test gaps for `shareToolText` edge cases and non-mutation / identity guarantees

- **File:** `libs/frontend/chat-streaming/src/lib/agent-monitor.store.spec.ts:988-1098`; `libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.service.spec.ts:467-478`; `libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts:214-236`
- **Problem:**
  - There is no direct unit test suite for `agent-tool-text.ts`. Untested behaviors include: the `MIN_SHARED_CHARS` threshold (4095 unchanged vs 4096 shared), matching `tool-result-error` (only a *differing* error preview is tested at `:1049-1060`), `command` segments, multi-change `changes.length > 1` not rewriting, non-string `event.output` (object/`null`), cross-page/frame arrival of `tool_start` vs `tool-call`, and confirming `shareToolText` returns the exact same `segments` array reference when nothing matches.
  - Tests at `agent-monitor.store.spec.ts:1049,1062` pass the same `output` variable to both sides rather than distinct decoded strings (`JSON.parse(JSON.stringify(output))` as in `:1006`).
  - `agent-monitor-tree-builder.service.spec.ts:467-478` only asserts `buildTreeFromSegments` passes a single large string through unchanged; it does not test `shareToolText` or cache invalidation after segment replacement.
- **Suggested fix:**
  - Add `libs/frontend/chat-streaming/src/lib/agent-tool-text.spec.ts` covering the boundary cases above and distinct-string inputs, plus a `finalizeSessionHistory` retention test verifying `treeBuilder.clearForTab(tabId)` is called.

---

## Five Logic Questions

### 1. How does this fail silently — where does a failure produce a success-looking result?

- **Main chat session history replay (`message-finalization.service.ts:472-478`):** `finalizeSessionHistory` succeeds and displays the capped transcript cleanly, while `ExecutionTreeBuilderService.treeCache.get('tab-' + tabId)` silently retains the entire uncapped `stateCopy.events` Map and pre-cap `ExecutionNode` tree. No error or warning is raised, yet two copies of every >24 KB tool result remain in memory.
- **Post-compaction/resync `PersistedContentFilter` (`persisted-content-filter.ts:152-160`, `session-history-replayer.service.ts:1160`):** `retire()` succeeds without error while leaving `options.history`, `options.historyToolResults`, and `this.toolResults` strongly referenced in `persistedFilters`.
- **Stale background/quota `_lastPersisted` (`tab-workspace-partition.service.ts:694`, `tab-manager.service.ts:3405`):** Tab saves appear healthy (or quietly back off on quota), while pinning an old `TabState[]` generation containing obsolete compaction summaries.
- **CLI `command` and general `toolInput` (`agent-tool-text.ts:71-88`):** `shareToolText` returns normally without throwing, silently leaving large `command` outputs and non-`FileChange` tool inputs duplicated.

### 2. What user action produces unexpected behaviour?

- **Opening/resuming a normal chat session with large `ptah_inspect` tool outputs, or triggering compaction:** Memory retains both the uncapped history events/tree (`treeCache` + `PersistedContentFilter`) and the capped `tab.messages` trees, and if the workspace previously saved in the background (`TabWorkspacePartitionService._lastPersisted`) or hit `localStorage` quota (`TabManagerService._lastPersisted`), the prior tab array (including old compaction summaries) remains rooted in memory.
- **No UI regressions observed on the implemented changes:** On CLI agent cards, `shareToolText` only replaces strings under strict `===` equality and preserves immutable snapshots (`agent-tool-text.ts:75,81,91-92`), so rendered output and previews remain identical.

### 3. What input data produces a wrong answer rather than an error?

- **Inside `shareToolText` (`agent-tool-text.ts`):** None found that produces wrong display text—exact string equality (`output === segment.content` and `diff === segment.toolInput?.['Content']`) prevents substituting a different preview, error string, or structured payload.
- **On `ChatMessageHandler.workspaceFor` (`chat-message-handler.service.ts:446-463`):** If `tabManager.tabs()` ever returned a non-object (e.g., `undefined` from a defective mock), `new WeakRef(tabs)` at `:449` would throw `TypeError: Invalid target` instead of handling it; in production `tabs()` always returns `TabState[]`.
- **On `patchHistoryToolResult` (`history-tool-result-patch.ts:135`):** A late reconciled `tool_result` with a >24 KB string bypasses `capFinalizedTree`, violating the finalized retention contract (`execution-tree-retention.ts:74`).

### 4. What happens when a dependency fails, times out, or returns a shape it should not?

- **Malformed IPC payloads to `shareToolText` (`agent-tool-text.ts:11-22,34-63`):** `largeText` checks `typeof value === 'string'`, and `reviewDiff` checks `Array.isArray(changes)`, `change && typeof change === 'object' && 'diff' in change`. Non-string `event.output` (object, array, `null`, `undefined`) or non-object `toolInput` are safely ignored. Only an empty-string `event.toolCallId` causes an unnecessary scan (`:48`).
- **`localStorage.setItem` quota failure (`tab-manager.service.ts:3401-3426`):** Caught and backed off, but `_lastPersisted` is not cleared, so it pins the last pre-failure `TabState[]` snapshot.
- **GC collects old tabs array before next `workspaceFor` call (`chat-message-handler.service.ts:448`):** `_workspaceMemoTabs?.deref()` returns `undefined`; since `tabs !== undefined`, the memo cleanly resets `_workspaceBySession` and records `new WeakRef(tabs)`.

### 5. What is missing that the requirements never mentioned?

- **Main chat session coverage:** The goal explicitly called out `ptah_inspect` results (~52 KB each) in normal chat sessions, review text, and compaction summaries (~104 KB each) held in stream events and message state. While the implementer's heap snapshot trace happened to focus on CLI agent cards and `_workspaceMemoTabs`, the codebase still retains duplicate/uncapped large payloads in normal chat sessions via `finalizeSessionHistory` (`treeCache`), `PersistedContentFilter`, and `_lastPersisted`.
- **Same-reference preservation for `tool-call.toolInput` across all tool shapes and `command` segments** on CLI agent lanes.
- **Physical heap verification:** As `phase6-report.md:44` notes, JS `===` tests cannot prove V8 pointer sharing; a follow-up Electron heap snapshot check is still needed after fixes land.

---

## Failure Modes

### 1. Unreleased `treeCache` entry after `finalizeSessionHistory`
- **Trigger:** Opening, resuming, or compaction-reloading any normal chat session with large tool outputs (`ptah_inspect`) or compaction summaries.
- **Symptom:** Renderer retains both the uncapped `StreamingState.events` + pre-cap `ExecutionNode` tree in `ExecutionTreeBuilderService.treeCache` and the capped `ExecutionChatMessage[]` in `tab.messages`.
- **Evidence:** `libs/frontend/chat-streaming/src/lib/message-finalization.service.ts:471-478`, `libs/frontend/chat-streaming/src/lib/execution-tree-builder.service.ts:502-515`.
- **Current handling:** `releaseCacheAfterBuild: false` with no `clearForTab(tabId)` call.
- **Recommendation:** Set `releaseCacheAfterBuild: true` in `finalizeSessionHistory` and call `clearForTab` on `finalizeCurrentMessage` early exits.

### 2. Post-retirement retention in `PersistedContentFilter`
- **Trigger:** Compaction reload or live resync of a normal chat tab (`session-loader.service.ts:1251-1258`).
- **Symptom:** Even after the turn completes and `filter.retire()` runs, every uncapped history `tool_result.output` and every history `text_delta`/`thinking_delta` remains strongly retained in `SessionHistoryReplayer.persistedFilters` alongside `tab.messages`.
- **Evidence:** `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.ts:653-686,1141-1160`, `libs/frontend/chat/src/lib/services/chat-store/persisted-content-filter.ts:152-160`.
- **Current handling:** `retire()` only clears `this.states`.
- **Recommendation:** Release `options.history` and avoid holding raw uncapped `tool_result.output` strings after retirement; cap reconciled tool results.

### 3. Stale tab-generation retention in `_lastPersisted`
- **Trigger:** Background workspace save followed by switching back and compacting/reloading, OR `localStorage` quota failure on a large session.
- **Symptom:** An obsolete `TabState[]` array (and all its finalized `messages` / compaction summaries) stays strongly referenced.
- **Evidence:** `libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts:164,694-698`, `libs/frontend/chat-state/src/lib/tab-manager.service.ts:417,3386-3426`.
- **Current handling:** Strong object references kept across workspace activation and quota backoff.
- **Recommendation:** Invalidate/weaken `TabWorkspacePartitionService._lastPersisted` on workspace activation and clear `TabManagerService._lastPersisted` on persist failure.

### 4. Unshared `command` outputs and general `toolInput` on CLI lanes
- **Trigger:** An ACP/provider-session CLI lane executes a command returning `>= 4096` chars or calls a non-`FileChange` tool (`Write`/`Edit`/MCP) with a `>= 4096`-char string argument.
- **Symptom:** Two distinct V8 strings remain across `agent.segments` and `agent.streamEvents`.
- **Evidence:** `libs/frontend/chat-streaming/src/lib/agent-tool-text.ts:71-88`, `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts:39-66`, `libs/backend/provider-session-contracts/src/lib/flat-stream-projector.ts:175-213`.
- **Current handling:** Only `tool-result` / `tool-result-error` and `tool-call.toolInput.Content` ↔ `changes[0].diff` are shared.
- **Recommendation:** Include `command` segments and match identical large string fields across `tool-call.toolInput` and `tool_start.toolInput`.

### 5. Wasted segment scan on unmatched incoming candidates
- **Trigger:** Segment arrives on an earlier frame/page than its matching stream event (or on segment-only lanes with unrelated events).
- **Symptom:** Scans up to 500 segments doing map lookups against two empty maps.
- **Evidence:** `libs/frontend/chat-streaming/src/lib/agent-tool-text.ts:53-94`.
- **Current handling:** No early return when `outputs.size === 0 && diffs.size === 0`.
- **Recommendation:** Short-circuit before the `segments` loop when both maps are empty.

---

## Data Flow

### Path A — CLI Agent Monitor (reviewed diff)
1. **Live frames:** `AgentMonitorStore.onAgentOutput` (`agent-monitor.store.ts:2072-2130`) queues `segments` and `streamEvents` → `applyPendingOutput` (`agent-output-frame.ts:76-141`) caps both and calls `shareToolText(updated.segments, updated.streamEvents, pending.segments, pending.streamEvents)` (`:134-139`) — **OK for `tool-result`/`tool-result-error` and single-change `FileChange` `Content`↔`diff`; GAP for `command` segments and general `tool-call.toolInput` fields.**
2. **Inline restore:** `AgentMonitorStore.loadCliSessions` (`agent-monitor.store.ts:2583-2615`) caps `restoredEvents` and `restoredSegments`, then calls `shareToolText(restoredSegments, restoredEvents)` (`:2614`) — **OK (same gaps as above).**
3. **Paged restore:** `AgentMonitorStore.appendCliOutputPage` (`agent-monitor.store.ts:2697-2714`) merges and caps `nextSegments` and `nextEvents`, then calls `shareToolText(nextSegments, nextEvents, segments, streamEvents)` (`:2708-2713`) — **OK (same gaps as above).**
4. **Tree rendering:** `CliAgentOutputComponent.executionNodes` (`cli-agent-output.component.ts:229-264`) calls `AgentMonitorTreeBuilderService.buildTree` (assigning `resultEvent?.output` by reference at `agent-monitor-tree-builder.service.ts:828`) and `buildTreeFromSegments` (assigning `segment.content` by reference at `:469,485`, and replacing `segmentCacheMap` with filtered non-tool segments once `events.length > 0`) — **OK.**

### Path B — Main Chat Session (coverage audit)
1. **Live turn streaming:** Events accumulate in `tab.streamingState.events` (`accumulator-core.service.ts:367,451`); `ExecutionTreeBuilderService` builds nodes referencing `resultEvent?.output` directly (`tool-node.fn.ts:226`) — **OK (shared reference during active turn).**
2. **Live turn finalization:** `MessageFinalizationService.finalizeCurrentMessage` (`message-finalization.service.ts:211-396`) builds tree (`:213`), runs `capFinalizedTree` (`:223`), commits `tab.messages` and clears `tab.streamingState` via microtask (`tab-manager.service.ts:2598-2633`), and calls `treeBuilder.clearForTab(targetTabId)` (`:395`) — **OK on normal path; GAP on early-return branches (`:254-297`, `:336-350`) which skip `clearForTab`.**
3. **Subagent execution finalization:** `SubagentExecutionStore.finalize` (`subagent-execution.store.ts:490-538`) caps finalized trees, nulls `entry.state`, and calls `this.builder.clearCache(\`subagent-${key}\`)` (`:532-533`) — **OK.**
4. **Session history load / compaction reload:** `SessionHistoryReplayer.replay` (`session-history-replayer.service.ts:301-381`) → `finalizeSessionHistory` (`message-finalization.service.ts:459-481`) → `HistoryMessageBuilder.build` (`releaseCacheAfterBuild: false`) → `applyFinalizedHistory` — **GAP (Finding 1: `treeCache` never cleared, pinning uncapped `stateCopy.events` + pre-cap tree alongside capped `tab.messages`).**
5. **Post-resync/compaction live deduplication:** `SessionHistoryReplayer.registerPersistedFilter` (`session-history-replayer.service.ts:1141-1160`) → `PersistedContentFilter` — **GAP (Finding 2: uncapped `toolResults` and `history` retained after `retire()`).**
6. **Workspace memo & persistence snapshots:** `ChatMessageHandler.workspaceFor` (`chat-message-handler.service.ts:444-451`) uses `WeakRef` — **OK**; `TabWorkspacePartitionService._lastPersisted` (`:694`) and `TabManagerService._lastPersisted` (`:3405`) hold strong `TabState[]` references — **GAP (Finding 3).**

---

## Requirements Fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Share large tool outputs (`ptah_inspect` ~52 KB) once across CLI monitor `streamEvents` and `segments` | PARTIAL | Works for `tool-result`/`tool-result-error`; misses `command` segments (`agent-tool-text.ts:72-73`). |
| Share large tool outputs (`ptah_inspect` ~52 KB) once in normal main chat sessions | MISSING | `finalizeSessionHistory` leaves uncapped `stateCopy.events` + pre-cap tree in `treeCache`; `PersistedContentFilter` retains uncapped `toolResults` post-retirement. |
| Share large review text once (no duplicate copies) | PARTIAL | Handles `FileChange` `changes[0].diff` ↔ `Content`; misses general `tool-call.toolInput` fields (`Write`/`Edit`/MCP) and `toolArgs` JSON copy. |
| Eliminate duplicate compaction summaries (~104 KB) | PARTIAL | Fixed `ChatMessageHandler._workspaceMemoTabs` via `WeakRef`; missed `finalizeSessionHistory` `treeCache`, `PersistedContentFilter.options.history`, and `_lastPersisted` in `chat-state`. |
| No UI change; exact equality only; bounded scan; no new retention path | COMPLETE | All met by the implemented diff. |

Implicit requirements not addressed: Clearing `treeCache` on `finalizeCurrentMessage` early-return paths; capping outputs patched by `patchHistoryToolResult`.

---

## Edge Cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Segment arrives before streamEvent (cross-page / cross-frame) | YES | `shareToolText` receives full `segments` & `events` plus `incoming*` triggers | Scans `segments` unnecessarily on the first frame/page before match arrives (Finding 5). |
| StreamEvent arrives before segment | YES | `incomingSegments` adds `toolCallId` to `calls`; finds existing event in `events` | None for `tool-result`/`tool-result-error`. |
| Error preview differs from `tool_result.output` | YES | Strict `output === segment.content` check at `agent-tool-text.ts:75` | None. |
| Structured (object) or null `tool_result.output` | YES | `largeText` requires `typeof value === 'string'` | Not unit-tested. |
| Multi-change `FileChange` (`changes.length > 1`) | YES | `reviewDiff` returns `undefined` when `changes.length !== 1` | Not unit-tested; general `toolInput` fields unshared. |
| `command` segment with `>= 4096`-char output | NO | Filtered out at `agent-tool-text.ts:72-73` | Remains duplicated (Finding 4). |
| `WeakRef` collected before next `workspaceFor` call | YES | `deref()` returns `undefined !== tabs`, clears map and re-arms `WeakRef` | None. |
| Normal chat session opened / compaction-reloaded | NO | Not touched by Phase 6 | Uncapped duplicates remain in `treeCache`, `PersistedContentFilter`, and `_lastPersisted` (Findings 1–3). |

---

## Verification & Skill Notes

- **Skill check:** `angular-developer` was not listed in the host's built-in skill catalog (`ptah_harness_search_skills` showed 0 local plugin installs), so the repository's `.claude/skills/angular-developer/SKILL.md` was read in full. No Angular templates, components, or DI bindings were modified by this phase.
- **Focused Jest:**
  - `libs/frontend/chat-streaming/src/lib/agent-monitor.store.spec.ts`: **PASS** (234/234 tests).
  - `libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts` + `libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.service.spec.ts`: **PASS** (132/132 tests).
- **TypeScript diagnostics (`ptah_get_diagnostics` on all 7 changed files):** 0 errors in any changed production file or edited spec lines (all 543 reported project errors are pre-existing in untouched spec lines/files).

---

## Verdict

- **Recommendation:** `REVISE`
- **Confidence:** `HIGH`
- **Top risk:** Shipping Phase 6 as-is leaves the primary main-chat-session duplication and retention paths (`finalizeSessionHistory` `treeCache`, `PersistedContentFilter`, and `_lastPersisted`) and CLI `command`/general `toolInput` paths unaddressed.
- **What a robust implementation would add:**
  1. Release `ExecutionTreeBuilderService.treeCache` in `MessageFinalizationService.finalizeSessionHistory` (`releaseCacheAfterBuild: true`) and in `finalizeCurrentMessage`'s early-return branches.
  2. Drop `options.history` and uncapped `tool_result.output` retention on `PersistedContentFilter.retire()`, and cap patched results in `patchHistoryToolResult`.
  3. Clear/weaken stale `TabState[]` references in `TabWorkspacePartitionService._lastPersisted` (on workspace activation) and `TabManagerService._lastPersisted` (on persist failure).
  4. Extend `shareToolText` to include `command` segments, generalize matching large string fields on `tool-call.toolInput` ↔ `tool_start.toolInput`, short-circuit when `outputs` and `diffs` are empty, and add direct unit tests in `agent-tool-text.spec.ts`.

---

## Re-review (fix round 1)

- **Finding 1 (Serious) — Resolved** (`libs/frontend/chat-streaming/src/lib/message-finalization.service.ts:213-216,469-479`, `libs/frontend/chat-streaming/src/lib/execution-tree-retention.ts:499-513`): `finalizeCurrentMessage` releases `tab-${tabId}` via `treeBuilder.clearForTab(targetTabId)` immediately after `buildTree` (covering all early returns), `finalizeSessionHistory` releases `tab-${tabId}` in a `try/finally` around `historyBuilder.build` without disturbing `history-page-${tabId}`, and `foldText`/`copyRange` copies retained UTF-16 code units (bounded to `<= 22,528` / `<= 2,048`) so V8 slices/ropes cannot pin the source string; finalized trees in `tab.messages` keep complete summaries and under-budget outputs intact and live re-renders rebuild cleanly on demand.
- **Finding 2 (Serious) — Resolved** (`libs/frontend/chat/src/lib/services/chat-store/persisted-content-filter.ts:90-108,125-130,178-202,229-235`, `libs/frontend/chat/src/lib/services/chat-store/history-tool-result-patch.ts:25-39,59`): `PersistedContentFilter` omits `historyToolResults` from `this.options`, clears `states`, `toolResults`, and `options.history` (without mutating caller-owned maps) in `retire()`'s `finally`, clears `retiredResults` on post-retirement `retire(true)`, and reconciles late changed history tool results via compact dual-32-bit-hash `resultSignature` (with `degradation-audit: optional-capability` fallback to `undefined` for unserializable outputs so live delivery is never suppressed); `patchHistoryToolResult` drops any prior `toolOutput` cap while preserving `toolInput` notices and applies `capFinalizedTree`, keeping under-budget full text intact (minor non-blocking note: when a node previously had both `toolInput` and `toolOutput` capped, `prior.droppedChars` retains the earlier aggregate count because `NodeRetentionNotice` stores one combined counter).
- **Finding 3 (Serious) — Resolved** (`libs/frontend/chat-state/src/lib/tab-persistence.ts:489-494,560-571`, `libs/frontend/chat-state/src/lib/tab-manager.service.ts:3405-3408`, `libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts:694-698`): `PersistedSnapshot.tabs` is now `WeakRef<readonly TabState[]>` in both `TabManagerService` and `TabWorkspacePartitionService`, `TabManagerService._doSaveTabState` clears `_lastPersisted = null` on write/quota failure, and `persistNeeded` treats a collected `WeakRef` (`deref() === undefined`) as requiring a write—preventing stale tab-generation retention without risking skipped saves across tab restore, workspace switch, or quota backoff.
- **Finding 4 (Serious) — Resolved** (`libs/frontend/chat-streaming/src/lib/agent-tool-text.ts:24-55,69-125`): `isOutput` covers `command`, `tool-result`, and `tool-result-error` consistently across candidate collection and replacement, and `sharedInput` shares all matching large (`>= 4096` chars) top-level `tool-call.toolInput` fields on strict `===` equality alongside the single-change `FileChange` `changes[0].diff` ↔ `Content` normalization while leaving differing previews and immutable sources untouched.
- **Finding 5 (Moderate) — Resolved** (`libs/frontend/chat-streaming/src/lib/agent-tool-text.ts:67-87,103`): Candidate collection filters to eligible segment types and guards non-empty `toolCallId` on both `incomingSegments` and `incomingEvents`, and `:103` short-circuits `if (!outputs.size && !inputs.size) return segments;` before scanning `segments`.
- **Finding 6 (Minor) — Resolved** (`libs/frontend/chat-streaming/src/lib/agent-tool-text.spec.ts:1-111`, `libs/frontend/chat-streaming/src/lib/message-finalization.retention.spec.ts:142-150,326-360`, `libs/frontend/chat/src/lib/services/chat-store/persisted-content-filter.spec.ts:524-548`, `libs/frontend/chat/src/lib/services/chat-store/history-tool-result-patch.spec.ts:44-55`, `libs/frontend/chat-state/src/lib/tab-manager.persistence.spec.ts:613-632`, `libs/frontend/chat-state/src/lib/tab-workspace-partition.service.spec.ts:405`): Added direct `agent-tool-text.spec.ts` covering 4095/4096 boundaries, `command`/`tool-result`/`tool-result-error`, `Edit` multi-field sharing in both arrival orders with separately decoded frozen inputs, multi-change diff rejection, null/structured outputs, and spy-verified fast paths, plus ownership/release tests across `chat-state`, `chat-streaming`, and `chat`.

**Re-review verification:** Focused Jest ran serially across all 3 libraries (`chat-state`: 66/66 in 2 suites; `chat-streaming`: 343/343 in 6 suites; `chat`: 254/254 in 5 suites — 663/663 passing). No new Blocking or Serious defects introduced. **Verdict: APPROVED.**

