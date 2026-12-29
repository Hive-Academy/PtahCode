# Batch A: agent-sdk and cli-agent-runtime (findings 3, 4, 5, 6)

Read first: fix-common.md, code-review-pr1.md (same folder).

Write set
- libs/backend/agent-sdk/src/lib/delegate-first/{delegate-first.types,delegate-first.service,delegate-first-hooks}.ts and their specs
- libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts
- libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-terminal-event.spec.ts

## Finding 6
`DelegateFirstHookSession.onPreToolUse`: after the last await (`freshSnapshot`) and before any notice or `requestEdit`, check `service.isActive(ref)` again. Return `{}` when it is inactive.

## Finding 4: spawn failure of a subagent
A Claude subagent calls `ptah_agent_spawn` with the MCP session of its chat. The MCP server cannot see the difference, but the SDK hooks can: `input.agent_id` is set for a subagent.
- `onPreToolUse` for a spawn tool (`isSpawnTool`) of the main thread (no `agent_id`) in an active session records the `tool_use_id` as a pending spawn in the service record of the session.
- `onPostToolUse` and `onPostToolUseFailure` of that `tool_use_id` remove it. `onStop` and a user message must not leave stale entries that grow without a limit; clear them on `Stop`.
- `service.noteSpawnFailure` opens the gate only if the record has a pending main-thread spawn. Otherwise it changes nothing in the gate state. It logs at debug.
- The `permission-denied` path uses `apply` and already checks `agentID`. Keep it.
- Known limit, state it in one comment: a subagent spawn that fails while a main-thread spawn is also pending still counts.
Update service specs that call `noteSpawnFailure` without a pending spawn.

## Finding 5: acknowledged completion waits for extra work
`signal()` in the notifier awaits `noteAcknowledgedEnding` before `consumeAcknowledged`. With the setting off this adds a deliverable check to a path that had none.
- Add `isGated(parentId: string): boolean` to `LaneTerminalPort`. `DelegateFirstService` implements it: resolve by any id, true only if the record is active now.
- Start `noteAcknowledgedEnding` without an await. It handles its own errors. It resolves the parent first, and returns before `buildSignal` when there is no port or the parent is not gated.
- `consumeAcknowledged` must run at once, also if a file `stat` never settles. Test this with a pending promise.
- Two calls with the same key must report the ending once. The port already ignores a repeated run key, but do not start the work two times either if a small guard can prevent it.

## Finding 3: acknowledged paths lose the changed-file count
Both acknowledged returns skip `enqueueLaneCompletionOutcome`, so `onChanges` never runs.
- When the parent is gated, call `enqueueLaneCompletionOutcome` with the `onChanges` callback on both paths: in `noteAcknowledgedEnding`, and in `signalOnce` before the second `skipAcknowledged` return.
- When the parent is not gated, both paths keep the behavior of `main`: no outcome is recorded. Do not change the outcome statistics of users who have the setting off.
- Put the call in one private method so that the three places share its arguments. One outcome per run key.
- Test: an unverified lane with tool calls and 0 changed files, acknowledged before the signal and acknowledged while the signal is built, both send `noteLaneChanges` with 0.
