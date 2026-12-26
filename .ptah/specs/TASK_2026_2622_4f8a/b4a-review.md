REVISE

# B4a logic review

Counts: 1 Blocking, 2 Serious, 4 Moderate, 2 Minor. Reviewed: the uncommitted diff against HEAD in this
worktree, with the surrounding code of each changed path. Amendment numbers refer to `b4-review.md`, section B4a.

Paths: `ASR` = `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`,
`APR` = `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts`,
`PLH` = `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-live-history.ts`.

## Blocking

### B1. Closing a chat during a turn no longer stops the agy process

- Where: `ASR:1392-1396` (`onAbort`) and `ASR:2929-2931` (`interruptAntigravity`).
- Before this change, an abort always ended in `stopAfterGrace` -> `stopProcess` (`ASR:1404-1406`, `1547`).
  Now, if a `steerTurn` exists, `onAbort` runs `void interrupt(); return;`. If agy answers the cancel
  (measured: 7 ms), `interruptAntigravity` returns true at line 2931 and nothing calls `stopProcess`.
  The abort listener fires only once, so no later step stops the process.
- `steerTurn` exists for every chat turn on agy 1.6.4 or newer, so no steer is necessary to get this fault.
- Scenario: a turn runs and the user closes the tab. `controls.close` -> pool `closeEntry` ->
  `session.close()` -> `lifetime.abort()` (`APR:419`). agy answers `cancelled` and stays alive.
  `close()` waits for the full close bound, logs "did not exit", and assumes that "the kill was already sent"
  (`APR:435-436`), which is false. The process stays, also after the application quits. A reopened chat starts
  a second agy process on the same native session. With `waitForProcessExit`, `close()` never settles (`APR:422-424`).
- The tests lock the fault in: `acp-provider-session-runtime.spec.ts`, "B4a %s cancels once across promoted
  prompts and reuses a healthy process" (case `abort`), calls `session.close()`, expects `killCount` 0, and then
  ends the fake process by hand. "B4a rolls back a synchronous dispatch throw ... handles legacy abort" in
  `acp-session-runtime.spec.ts` does the same.
- Correction: a session abort must always stop the process, within the old grace. In `onAbort`, for a `steerTurn`:
  capture `target = steerTurn.target` and `settled = promptSettled`, start the shared `interrupt()` (one cancel),
  and then run `stopAfterGrace(target, ACP_CANCEL_GRACE_MS, settled)`. Keep `true` / no kill only for an explicit
  Stop. This must also work if an explicit Stop is already in progress when the abort arrives. Change both tests:
  after an abort with an answered cancel, `killCount` is 1 and `close()` settles without a manual exit.

## Serious

### S1. The live journal loses the start of the reply after a steer, so a reload shows no reply text

- Where: `PLH:235-262` (`trimTurn`).
- The trim keeps only the first assistant `message_start` as an anchor. When it reaches the steer group it removes
  the group correctly. The next candidate is the `message_start` of the root after the steer, and line 262 removes
  it as an ordinary row. All text rows of that root then have no start.
- Reproduced with a temporary probe: 10 deltas, one steer, 5,100 deltas. The snapshot had the starts
  `provider-history-gap:s`, `provider-session-user:s:t`, `t:assistant`, and 4,996 `text_delta` rows for
  `t:steer-root:11` without a `message_start`.
- Scenario: a long steered turn passes 5,000 rows or 2,000,000 characters, and the user reloads or opens a second
  tab before it ends. `buildMessageNode` returns null without a start (`message-node.fn.ts`), so the reply is not
  visible. The later live chunks have the same root ID and no new start, so they stay invisible to the end of the
  turn. Only a gap notice and an empty first assistant root show. Long turns are the purpose of this task.
- Correction: keep the start of the root whose rows are retained. When the rows of the old root and the steer group
  are gone, remove the old, empty root start and make the next root `message_start` the new anchor (never remove a
  root `message_start` while rows with its `messageId` remain). Do the same accounting for `count` and `chars`.
- Test: the existing eviction test emits 1,800 steers and no agent output, so it cannot find this. Add
  output -> steer -> more than 5,000 deltas, and assert that each retained assistant `messageId` has a start.
  Assert also that a replay followed by one live delta shows the text.

### S2. The guard against double totals never matches real data (amendment 6)

- Where: `libs/frontend/chat/src/lib/services/stream-presentation-store.service.ts:272` and
  `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.ts:536`.
- Both test `tree.id.includes(':steer-root:')`. `tree.id` is the **event** ID of the `message_start`
  (`message-node.fn.ts:44`, `id: startEvent.id`), which the projector builds as
  `<turn>:<generation>:<sequence>:start` (`flat-stream-projector.ts:122-123`). Only the **message** ID contains
  `steer-root` (`flat-stream-projector.ts:155`). Thus `splitSteer` is always false.
- Scenario: the probe turn (12,001 + 25,866). While `pendingStats` is set and the turn is not finalized, both roots
  show 37,867 tokens and the same cost and duration. This is the fault that the amendment names.
- The two specs pass because they use invented trees: `makeTree('turn:steer-root:1')`. No real tree has this ID.
- Correction: decide from the message IDs of the streaming state, for example
  `state.messageEventIds.some((id) => id.includes(':steer-root:'))`, in one shared helper for both renderers.
  Build the test input with the real projector, accumulator and tree builder, or at least with real event IDs
  (`turn:1:5:start`).

## Moderate

### M1. Stop during the grace changes a completed turn to interrupted

- Where: `ASR:2889-2890` with `ASR:2760` and `2770`.
- `interruptAntigravity` sets `turnCancelledByPtah = true` before it examines whether the active call has settled.
  Amendment 3 says "Lock active outcome" at settlement and "Join settlement" for Stop during the grace.
- Scenario: the promoted prompt ends with `end_turn`, the older reply is late, and the user clicks Stop in those
  five seconds. The full reply is marked interrupted, `exitCode` is 1 and no `usage` event is sent.
- Correction: if `state.calls[state.active].settled` is true, do not set `turnCancelledByPtah` and do not abort
  approvals. Await `promptSettled` within the bound and return `isLive(target)`. Add a test for Stop in the grace.

### M2. A process exit can discard a reply in the pipe, and the exit cause is lost

- Where: `ASR:2484-2508`.
- `transport.exited` sets `closed` and aborts `gone`. The wait then ends at once, before the remaining stdout is
  read. This is the race that `decisions.md` ("B4b: no separate race with the process exit") removed, and it now
  applies to every chat turn on agy 1.6.4 or newer, also without a steer. Amendment 3 demands a wake on exit, so
  the wake must stay, but it does not demand the loss of a reply that already arrived.
- Also, the thrown `AcpTurnFailure` skips the exit branch of `reportFailure` (`ASR:2349-2371`). The user sees
  "The agent connection ended." instead of "<name> exited (code 137) during the turn". A rejected API key on an
  older call can be hidden in the same way, because `rejectKey` stops the process.
- Correction: on `gone`, give `conn.closed` a short bounded time to deliver the pending reply, and then fail. If the
  active call did not settle, throw a plain `Error` (or build the message from `target.exit`), so that
  `reportFailure` gives the exit code. If `keyRejected` is set, report `auth-required`. Assert the message in the
  exit test.

### M3. A steer that arrives while its workspace is in the background loses its bubble

- Where: `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:1013-1014`.
- The entry is settled first, and then only `tabManager.tabs()` is searched. That signal contains the active
  workspace only (`tab-manager.service.ts:239`). The old path uses `findTabByIdAcrossWorkspaces` (`:1902`).
- Scenario: the user clicks Send now and changes the workspace before the boundary arrives. The queue entry is
  gone, no bubble is added, and the later receipt finds no entry. The message is missing until a reload.
- Correction: add the owner tab with `findTab(owned.tabId)` and the background tabs of the session
  (`findBackgroundTabsBySessionId`) to the loop, with the same exclusion and deduplication rules.

### M4. Tests that do not prove the claim in the report

- Report items 1 and 3 claim all race stages. There is no test for a real runtime steer with a pending approval,
  for Stop in the grace (M1), or for an abort that must kill (B1).
- Report item 6 claims "one displayed total". See S2: the assertion holds only for invented IDs.
- Report item 5 claims atomic eviction. See S1: the test has no assistant output.
- Correction: add the tests named in B1, S1, S2 and M1, and correct the report.

## Minor

- N1. `APR:478-497`: the `catch` marks every error as `preSend`, also an error thrown by `emit(boundary)` after
  `conn.prompt` returned (`ASR:2550-2569`). The queue would then keep the item and send it twice. `onEvent` is
  documented not to throw, so this needs a second fault. Correction: mark `preSend` only for guard refusals and for
  a throw of `conn.prompt` itself.
- N2. `flat-stream-projector.ts:267` now stores each tool start, not only those with a presentation or a task flag.
  A tool that starts without a presentation and gets one later now emits an updated `tool_start` on every ACP
  provider. This is probably an improvement, but brief point 5 says that other providers keep their behavior.
  Correction: keep the owner message ID in a separate map, or record the change and test it.

## Examined, no fault found

- Dispatch (`ASR:2518-2569`): guard, promotion, raw call and boundary have no await between them. A synchronous
  throw restores the sequence. Reply handlers are attached before the boundary and cannot run before it.
- Reordered replies, late rejection, promotion that wakes the waiter, five-second bound, one terminal, fenced late
  replies. No unhandled rejection found: the raced promises all have handlers.
- Queue: FIFO, cancellable serial slot, withdrawal, Stop, refusal, turn change, one drain after the last
  reservation. An accepted item is not reclaimed. `steerHeld` (Codex, Pi) is not changed.
- `session.busy` and `canSendFollowUp` follow the outer turn (`provider-session-session-controls.ts:140-143`).
- Billing: one contribution for each call, one `recordProviderUsage` for the turn, also on failure or interruption.
- B4b: a committed steer clears the stall notice and the closed reply, keeps shell tiles, and starts the timer again.
- Version gate: 1.6.4 or newer, false for a missing or unknown version and for lanes. Pool source not changed.
- Wire fields are optional. The CLI projector ignores the new event.

## Checks and limits

- Run: the B4a tests of the two `acp-runtime` specs (`-t B4a`): exit 0, 24 passed. A passing result includes the two
  tests that B1 says are wrong.
- Run: a temporary probe for S1 against `ProviderLiveHistory`, exit 0, output given above. The probe is deleted.
- Not run: the other specs in the report, type checks, lint, and any test with a live agy or the rendered UI.
  B1, S2, M1, M2 and M3 come from the code and the existing tests, not from a new reproduction.
