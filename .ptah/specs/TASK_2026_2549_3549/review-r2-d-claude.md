# Code Logic Review: TASK_2026_2549_3549, round 2, lane D

Assessment: NEEDS_REVISION. Score 6/10. 0 blocking, 2 serious, 0 moderate, 2 minor.

Focused specs run: `pi-runtime`, `pi-images`, `pi-inference` (165 passed). The findings below are from
reading the code; neither was reproduced in the renderer or against a model.
Paths are under `apps/ptah-electron/src/di/pi/` unless they start with `libs/`.

## Serious

### 1. Sub-agent steps disappear when the Agent call finishes

- `libs/backend/provider-session-contracts/src/lib/flat-stream-projector.ts:195-215` emits `tool_start`
  with `isTaskTool`, but never `agent_start`.
- `libs/frontend/chat-execution-tree/src/lib/builders/tool-node.fn.ts`: without `agent_start`, a
  dispatch tool gets a placeholder agent node only while it has no result (`tryBuildPlaceholderAgent`
  returns `fallthrough` once a result exists). The fallback `buildToolNode` takes children from
  `agent_start` only (`buildToolChildren`). Child messages carry `parentToolUseId`, so they are not roots.
- Scenario: the card shows the sub-agent's text and tools while it runs. When it completes, they all
  vanish and a plain `Agent` tool row remains. The running card also shows the default type and
  description, because the placeholder reads them from streamed input that Pi does not send.
- Fix: in the projector, after a `tool_start` with `isTaskTool`, also emit `agent_start`
  (`toolCallId` and `parentToolUseId` = the tool id, `agentType`, description, prompt). Add a test that
  builds the tree after `tool_result`.

### 2. Two screenshots in one step can break the chat

- `pi-inference.ts:148-180` (`imageBudget`) applies `validImages` (4 images, 512 KiB) to each
  Anthropic user message. `pi-images.ts` `fitToolImages` applies the same limit to each tool result.
- The Pi SDK puts all consecutive tool results into one user message
  (`pi-ai` `anthropic-messages.js`, "Collect all consecutive toolResult messages").
- Scenario: the model takes two screenshots in parallel, 300 KiB each. Both pass `fitToolImages`.
  The next request has 600 KiB in one message and fails as `invalid-request`. The images stay in the
  worker's context, so each later request fails too until the chat is reopened or compacted.
- Related: old tool images are never dropped from the live context. About eight large screenshots also
  pass the 4 MiB request limit; `checkedImages` cannot see them, because the journal stores text only.
- Fix: validate the images of each `tool_result` separately, and replace tool images older than the
  latest step with the existing omission text before the request is sent.

## Minor

- `pi-runtime.ts:885-908`: each sub-agent call emits `usageProgress` for the parent.
  `provider-session-turn-stream.ts:260` stores it as `lastRequestTokens`, the parent's context size.
  The next parent request corrects it, but a stop during the Agent call leaves the sub-agent's value.
  Fix: record the tokens in `turn.usage` without emitting `usageProgress`.
- `pi-subagent.ts:145-151`: the child's instructions (parent text plus the agent definition) are not
  checked against the window. On a small model a long definition ends only as
  "Sub-agent failed to complete its task." Fix: pass the over-capacity reason through.

## Areas checked and found correct

1. Rights: the child uses the parent's `PiGate`, live mode, consent check, turn and workspace. The
   catalog is filtered and `canInvoke` checks each call again on the host, including a forced name.
   `tool_search` in the child only sees the child's catalog. Cron writes and task close-out are not in
   the Pi catalog. Plan mode refuses `Agent`.
2. Ending: mode change, stop, close, model removal, quit and parent worker exit all abort the gate
   signal, which stops the child. The child has the same kill timer as the parent, also on Windows.
3. Queue: no deadlock or leaked slot found. A parent does not infer while its tools run, abort
   releases the slot, and pending receipts are settled before that release.
4. Usage and journal: child tokens enter the parent's receipts and turn total once. No child entry,
   turn row or compaction entry reaches the parent's journal.
5. Deadlines: the Agent call deadline is cleared and no chat turn timeout is set. A stuck child still
   ends through its own heartbeat, idle and call deadlines. `isLongTool` is reasonable.
6. Display state: the renderer ignores a child's `TodoWrite` for the parent's todo list. Parallel
   sub-agents get separate messages and ids. Without `parentToolUseId`, projector output is unchanged.
7. Images: the text-only note, the worker relay and the text-only journal marker are correct.
8. First request: `Agent` is in the catalog before the size check, so it is counted. Only a window
   that was already at the limit can now fail to open.

## Check of the fixes

Assessment after the fixes: APPROVED. Score 8/10. 0 blocking, 0 serious, 1 moderate, 2 minor.
Specs run one at a time, all passed: `pi-subagent`, `pi-images`, `pi-inference`, `pi-worker`, `pi-runtime`,
`pi-history`, `flat-stream-projector`. No app, renderer test or model was run.

1. Sub-agent steps disappear: fixed. `flat-stream-projector.ts:216-226` emits `agent_start`; `pi-runtime.ts:621`
   and `pi-history.ts:590` set `isTaskTool`. Live keeps the child transcript; reload shows the journaled result.
2. Two screenshots break the chat: fixed. `pi-inference.ts:171-175` applies the limit per tool result.
   `pi-protocol.ts:21` replaces tool images oldest first, only until the request fits (`pi-inference.ts:303`,
   `pi-worker.ts:410`), so the newest image stays while anything older can go. OpenAI format takes no images,
   so the trim does nothing there.
3. Sub-agent tokens as parent context size: fixed. `pi-runtime.ts:947` records without an event, and the
   child's `usageProgress` is dropped by `PiSubagent.forward`.
4. Window error hidden: fixed. `pi-runtime.ts:1162-1163` and `pi-subagent.ts` pass the reason through.

Other providers: projector output is unchanged. Only Pi sets `isTaskTool` or `parentToolUseId` on
provider-session events, and every new row or field depends on one of them. The rest is formatting.

### New findings

- Moderate: a denied or cancelled `Agent` call shows no reason live. `pi-runtime.ts` `toolEnd` sends `denied`
  as `cancelled` with `errorText` "Permission denied" and empty output. `flat-stream-projector.ts:259` uses
  the error text only for `failed`. Scenario: the user denies the card; it shows an empty, completed agent with
  a "load history" button that has nothing to load. After reload the journaled reason appears, so live and
  reload differ. Smallest fix: for task tools, `const failed = event.status !== 'completed'`; add a spec.
- Minor: tool images are now dropped only at 4 MiB or the window, not by count. Anthropic has per-request
  limits for many images (stricter dimensions above 20, a hard cap at 100); not verified against a model.
  Smallest fix: keep at most 20 tool images in `trimPiToolImages`.
- Minor: no test builds the renderer tree for finding 1; the specs check event links only. Smallest fix: one
  `chat-execution-tree` spec with `agent_start`, child message and `tool_result`.

Residual uncertainty: the renderer holds child events in `SubagentExecutionStore`. I did not check that Pi
entries are ever finalized; if not, a very long session could evict a transcript that Pi cannot reload.

## Coordinator response

- **Denied or stopped `Agent` call:** fixed in `flat-stream-projector.ts`. The live card shows the reason for every result that is not `completed`. Test added for each status.
- **Number of tool images:** no change. The byte limits already drop older images, and the provider limit was not verified.
- **Renderer test:** not added. The card still needs a check in the app window.
