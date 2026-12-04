# Research review: TASK_2026_2400_bdea (Shape A phantom cancellations)

## Verdict: REVISE (minor)

The conclusions hold: the log hit is not a real Shape A, and "need more logs, keep batch 3 deferred" is defensible. Two things need fixing before the report is used as the basis for decisions:

- It misses one automatic interrupt path.
- It does not state the code-provable yield-gate gap plainly.

## Verified claims

1. **The single log hit is slash-command request text, not an SDK tool result.**
   - `.ptah/tmp/shapeA-1.log` has 86 lines.
   - Its only match for the Shape A phrase is line 61: `[RPC] chat:continue - SDK slash command intercepted, starting new query: {"command":"/orchestrate ...`.
   - There is no `tool_result` or `task_notification` entry in the excerpt.
   - Lines 2-58 are only `canUseTool invoked` and auto-approve entries.
   - The lane's timeline (13:23:22.098Z hit, `control.end-record` interrupt at .099Z, `control.deregister` abort at .156Z) is consistent with the file.
2. **Interrupt call sites in agent-sdk.**
   - A grep of non-spec code finds `rec.query.interrupt()` only in `session-control.service.ts` at :150 (`interruptCurrentTurn`), :258 (`interruptForQueuedFollowUp`), :477 (`endRecord`) and :608 (`disposeAllSessions`).
   - The report's cited :143/:248/:470 are the enclosing blocks, which is fine.
3. **Streaming the parent budget notice.**
   - `pushParentMessage` (`subagent-message-dispatcher.ts:190`) checks only that the session and its query exist.
   - `pushUserMessage` calls `query.streamInput(single())` at :228 with `origin: {kind:'human'}`.
   - It never consults `turnInFlight` or the pump queue.
   - The only other `streamInput` callers are the resume idle-connect at `session-query-executor.service.ts:1984` and the dispatcher's subagent steer.
4. **Yield gate and turn claim.**
   - The pump drains the queue only while `!session.turnInFlight` (`session-stream-pump.service.ts:233`, and the park fast path at :383-384).
   - `turnInFlight` is set only by `registry.markTurnStarted` (`session-registry.service.ts:764`), called from the pump at :291, and cleared by `markTurnEnded` (:796).
   - The one `markTurnStarted` caller I found is the pump's yield (:291).
   - A native `task_notification` turn is not claimed in `turnInFlight`. `false-cancellation-guard.ts:272-275` tracks it separately as `turn.trigger = 'task-notification'`.
5. **Hard-deny interrupt.** Only the originless plain deny returns `interrupt: true` (`sdk-permission-handler.ts:1659-1663`). `deny_with_message` (:1608-1622) and the host-origin path (:1625-1649) return `interrupt: false`. This is the only `interrupt: true` in non-spec backend code, so the trigger 4 description is right.
6. **Parent-steer.** `session-spawner.service.ts:1650-1653` calls `interruptTurn(..., 'parent-steer')` from `deliverMessage`, as the report says.

## Wrong or unsupported claims

- **Missing path (not wrong, but incomplete).** Trigger 2 describes `interruptCurrentTurn` with `parent-steer` and "Send Now" as the interrupt sources, but there are more (see "Missed paths").
- **Trigger 2 wording.** "Native `task_notification` ... can lead to a native follow-on before the pump owns a turn" is correct as code reading (see item 4 above). The report then calls it only a candidate to test. It should also say plainly that this is a code-proven gap in the gate. Two things are not proven: that streaming input mid-turn cancels tools, and that the SDK treats it as an interrupt. The gap is "yield not gated on native turns", not "collision proven".
- **Existing mitigation not mentioned.** `session-stream-pump.service.ts:262-269` (a native-notification continuation is re-labelled `origin: task-notification` "without preempting a running turn") and :644 (`unshift` for native continuations) show that a partial answer to the native-turn collision already exists for the guard's own continuation. The report's conditional design should reference this rather than treat native ownership as absent.
- **Citation spot-checks not repeated.** I did not re-verify these report citations: `chat-slash-command-router.service.ts:296`, `session-lifecycle-manager.ts:1010`, `session-registry.service.ts:602/:973`, `no-activity-watchdog.ts:406` and `session-spawner.service.ts:1642`. The log timeline for the first two matches the lines I did read.
- **The "prior binary inspection" claims.** The reports that the SDK has an interrupt latch and the same fallback text in two branches come from `../TASK_2026_2394_6a2a/research-report.md`. I did not check them here. They are the pivot for rank 1 and are second-hand.

## Missed paths

- **Stop-intent auto interrupt.** `chat-session.service.ts:2277` calls `sdkAdapter.interruptCurrentTurn(sessionId)` from `chat:continue`.
  - It fires when the typed prompt matches `hasStopIntent` and autopilot is enabled with `yolo` or `auto-edit` (:2254-2271).
  - It sends no `cause` (default), unlike the explicit Stop.
  - It is user-initiated, but it is a text heuristic: a message such as "stop and ..." or a pasted/forwarded text can interrupt a running root tool.
  - A pasted slash command is excluded only by `!justResumed`, `!followUp` and `!requireIdle`; it is not excluded for slash commands.
  - The live check ran in YOLO mode, so this path is active in the environment used for the repro. The report should list it, record `cause` for it, and note that it would be classified human.
- **Slash command replacement while a tool runs.** The excerpt itself shows the last Bash allow at 13:23:16.98Z and a slash command at 13:23:22.098Z that ends the record (`control.end-record` interrupt). If the Bash tool was still running, that is a user-driven interrupt of a running root tool whose result can be the canned text. The report notes the interrupt but not this possibility, and does not say whether post-#1655 it would classify as `human-stop`.
- **Other `endRecord` and `disposeAllSessions` callers.**
  - `endSession` / `endSessionIfTokenMatches` (:348, :376), `disposeSessionsForWorkspace` (:692) and `disposeAllSessions`, with causes such as `config-reinit` (`sdk-agent-adapter.ts:457`) and host shutdown, all interrupt via `endRecord`.
  - A config change (for example an `auth:saveSettings` write) during a tool turn is an automatic host path to `Query.interrupt()` on every live session.
  - Trigger 3 mentions end-record and registry displacement only generally. It should name `requestConfigReinit` explicitly.
- **Spawner paths.** `verifyAndHardStop` (`session-spawner.service.ts:1925/:1942`, `host-stop`) and the `interruptInBackground` path (:3484) are automatic or timer-driven interrupts for child sessions. They are relevant if the incident was in a child (the log excerpt includes a spawned SDK agent).
- **Non-Claude adapters.** The Codex and provider-session interrupt paths are out of scope for Claude `Query` and are fine to skip.
- I found no other automatic `streamInput` caller, and no additional `interrupt: true` source.

## Recommendation: batch 3

Keep batch 3 deferred. The strongest code evidence is that the pump gate ignores native turns. I could not prove from code that this causes cancellation. The SDK's own handling of input arriving mid-turn is not visible in this repo, and a queued message is normally buffered, not an interrupt. A fix now would change delivery semantics (including the budget notice) without a confirmed cause.

A narrow low-risk step would be justified now: make the budget `pushParentMessage` path log at info (it is `debug` at `subagent-message-dispatcher.ts:198`), not move it.

If a #1655 capture shows `task-notification` turn trigger followed by an enqueue or direct dispatch and then Shape A, batch 3 should proceed, scoped to the implicated path.

## Recommendation: logging

The proposed set is close to minimal but not complete. Most guard events already exist in `false-cancellation-guard.ts`. The missing items are:

1. **Native turn boundaries.** Log `task_notification` observation and the resulting `turn.trigger` (:272-278), the native turn's first root event and its result. These are the only way to prove the "no pump claim" interval.
2. **Host input dispatch.** Add one lifecycle line per host-originated input with:
   - the route (enqueue, yield, direct `streamInput`);
   - `turnInFlight`;
   - the guard's `turn.active` and `activeToolIds` count at that moment.
   Info level, not debug, for `pushParentMessage` and the pump yield (:328 is debug).
3. **Interrupt causes.** Make sure the stop-intent path (:2277) and `config-reinit` / host-shutdown paths carry an origin in `Host interrupt or abort`.
4. **Slash-command query replacement.** Log whether a root tool was active (`activeToolIds`) at `control.end-record`.

Also use `MSYS_NO_PATHCONV=1` for the driver, as the live check already notes.
