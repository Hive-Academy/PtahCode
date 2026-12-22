# Code logic review: fix/stale-completion-signals (TASK_2026_2542_267b)

Scope: `git diff main...HEAD -- libs` (15 files) plus the surrounding code I traced: `session-spawner.service.ts` (stop, onTurnEnded, onTurnFailed, onSessionEnd, endOutside, succeedChild, settle, deliverSettle, releaseResources), `session-stream-pump.service.ts` (yield loop, sendMessage, claimHeldPeerMessages), `session-child.registry.ts`, `parent-delivery-drainer.service.ts`, `lane-completion-notifier.service.ts`, `agent-process-manager.service.ts` (stop), `stop-hook-handler.ts`. I did not run the specs.

Verdict: NEEDS_REVISION. Defect 1 (fallback timer fires while the queued turn runs) undermines the core fix for any turn longer than 30 s. Everything else is moderate or minor.

## Confirmed defects

### 1. SERIOUS: the 30 s fallback fires while the queued turn is running, so it signals mid-turn

- File: `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2665-2681` (timer), `:2686-2699` (`settleCompletedTurn`), `:3217` (`settle` has no busy check).
- Scenario: turn 1 ends and the child has one queued message. `queuedInputCount` is 1, so the deferral is armed. The pump yields the queued message as soon as the SDK `result` clears `turnInFlight`, and turn 2 starts. Turn 2 takes longer than 30 s, which is normal for model work. Nothing clears `deferredSettle` at turn start. Only `onTurnEnded`, `onTurnFailed`, `stop`, `releaseResources` and `clearTimers` clear it (`:2650`, `:2708`, `:2078`, `:4213-4221`). At t+30 s the timer calls `settleCompletedTurn` with the turn 1 event. The parent receives "settled: completed" for turn 1 while the child is still generating turn 2. Turn 2's own end then sends a second signal. With a queue that stays non-empty and turns longer than 30 s, the parent gets a signal about every 30 s, which is the burst the fix was meant to stop. The guard at `:2676` checks only `terminalStatus` and `stopping`. It does not check phase, lanes, background tasks or the queue.
- Impact: premature, misleading "completed" signals on the main path. The fix only works when every queued turn finishes in under 30 s.
- Fix: when the timer fires, re-check the live state and drop the deferral if the child is busy. Use `this.phaseOf(record) === 'generating'`, `hasRunningLane(record)`, or `queuedInputCount > 0` with a non-idle phase. Do not re-arm in the busy case, because the running turn's own end will settle. If you want to be precise, use `phase === 'generating'` and not `turnRuns()`: `turnRuns()` treats an undefined phase as busy and would suppress the fallback permanently. Also clear the deferral from the turn-started path if one exists.
- Test gap: no test advances 30 s with a generating phase (the harness has `h.phases`).

### 2. MODERATE: continuous input starves the signal (the timer is reset on every replacement)

- File: `session-spawner.service.ts:2650` then `:2670-2680`. Every turn end clears the old timer and arms a new 30 s timer.
- Scenario: a child that is itself a parent receives grandchild signals or lane notices continuously. Each turn is under 30 s and the queue never reaches 0. Each turn end replaces the deferred event and restarts the timer, so the fallback never fires. The parent hears nothing until the queue drains. A permanent gate is therefore possible as starvation, not as a stuck entry. A vetoed, withdrawn or dropped entry does not cause it, because each turn end re-evaluates `queuedInputCount`.
- Fix: keep the original deadline. Swap the stored event but keep the first timer, so the maximum wait is 30 s from the first deferral. Combine this with the busy re-check from defect 1 so it does not fire mid-turn.

### 3. MODERATE: a failed or refused `stop()` loses the pending completion signal

- File: `session-spawner.service.ts:2076-2080` clears the deferral and sets `stopping`. The failure paths at `:2091` and `:2100` restore only `runtime.stopping = false`.
- Scenario: turn 1 completed and its signal is deferred. `ptah_session_stop` runs but the adapter session stays active (`still-active`), or `verifyAndHardStop` throws. The child lives on with no timer. If the queued item never runs (vetoed, withdrawn, the stop interrupted it), no turn end follows and turn 1 is never signalled.
- Fix: clear the deferral only after the stop is confirmed, at `markEnded` (`releaseResources` already clears it). `stopping` already blocks new deferrals during the await.

### 4. MODERATE: `stop()` awaits the lane stops inline, after `markEnded`, and reports `ok` whatever happens

- File: `session-spawner.service.ts:2119-2135`, `:3945-3961`, `:3962-3977`.
- (a) Hang. `await this.stopChildLanes(target)` runs before `releaseBudget(id)` (`:2125`) and before the return. If `agents.stop` hangs, `ptah_session_stop` hangs and the budget entry for the child is never released. `AgentProcessManager.stop` awaits `killProcess` and `removeInstructionFiles` (`agent-process-manager.service.ts:3885-3888`). I did not verify a timeout bound on them.
- (b) Throw. `liveLaneIds` calls `this.agents.listTrackedAgents()` at `:3947`, outside the try block. A synchronous throw escapes `stop()` after the registry was already ended. The caller sees an error for a stop that happened, and `releaseBudget` is skipped.
- (c) No retry and no signal. A rejected lane stop is only logged (`:3955`), and `stop()` returns `ok: true` with no field showing that lanes may still be running. A second `stop()` returns `alreadyEnded: true` early (`:2060-2068`) and never retries the lanes. The lanes keep running with a stopped parent.
- Fix: call `releaseBudget` before the lane stop. Wrap `liveLaneIds` in the try. Bound the lane stops with a timeout, or run them in the background (as `interruptInBackground` does). Report lane-stop failures at warn level and in the result, or make the `alreadyEnded` branch retry any live lanes.

### 5. MODERATE: held completions of a stopped child reach the parent without the stale note

- File: `session-spawner.service.ts:2572-2596` (`takeHeldCompletions`), `:3584-3590` (held envelope stored when the notifier refuses). `lane-completion-notifier.service.ts:1160-1175` builds the envelope at signal time.
- Scenario: a child settles while its parent session is not active, so the envelope is held. The parent is stopped or the child is stopped, and the parent later calls a `ptah_session_*` tool. `takeHeldCompletions` returns the stored envelope text without the "from before the child was stopped" note. The read-time staleness only covers the direct `sendMessageToSession` path.
- Fix: apply `endState`/the stale rendering in `takeHeldCompletions`, or document it as out of scope (it is not listed under "Known limits" in `context.md`).

### 6. MODERATE (residual): the drainer guard and the stop-created lane notices

- File: `parent-delivery-drainer.service.ts:441`; `session-child.registry.ts:677` (`terminalStatus` is never cleared except by `revertSuccession`); `registry.ts:792-798` (`pruneEnded`).
- (a) A `stopped` record never un-stops. If the user resumes a stopped child from its tab, it becomes active and delivery works (the guard only runs when `!isSessionActive`). If it goes inactive again later, new lane completions can never auto-resume it, because the stale `stopped` status stays. This is acceptable only if intended. It is not mentioned in the design.
- (b) Gap 1 stops lanes after the registry is ended. `agents.stop` emits lane notices (`agent-process-manager.service.ts:3884`) addressed to the stopped child. If they are stored in the durable parent-delivery store, they survive a host restart. After a restart the registry is empty (only startup rows are restored), so `sessionChildren.get()` returns undefined and the guard does not apply. The host activation could then resume the stopped child, which is the Gap 2 defect through a different route. This is the "pruned / not known" residual from `context.md` extended to restarts. The doc should name restart explicitly.
- Fix: also check `endCause === 'parent-stop'` or a durable marker if a persistent guard is wanted. At minimum document it.

### 7. MINOR: `transferHeldPeerMessages` drops `renderAtDelivery`

- File: `session-stream-pump.service.ts:64` (`claimHeldPeerMessages` returns `turn.heldPeer`, which carries the original queue-time text) and `:651-663`.
- Scenario: a stale signal is queued in a parent that hands off. The held message is re-sent to the successor with the original text and no `renderAtDelivery`, so it carries no stale note. This is an edge of the Claude-only limit.
- Fix: carry `renderAtDelivery` on `HeldPeerMessage`, or note it as a known limit.

### 8. MINOR: after the fallback fires, a session already ended still gets a "completed" signal

- File: `session-spawner.service.ts:2814-2864` (`onSessionEnd` arms grace but does not touch `deferredSettle`), `:2676`.
- The fallback fires about 30 s after turn 1's end, which is earlier than the grace expiry, so it signals a real completed turn while the session is ending. This is accurate for the turn but arrives after the end. It then suppresses the `wasWorking` failure push at `endOutside` (`:3063`) because `turnsSettled` has moved. I judged this acceptable. Mentioned for completeness, no fix required.

## Test defects and gaps (question E)

- `session-spawner.service.spec.ts` "cancels the deferred settle when the child stops": passes for a weaker reason than it names. The fallback would also be blocked by `terminalStatus` at `:2676`. It does not prove `clearDeferredSettle` ran.
- No spec asserts the spawner's `endState` closure (`session-spawner.service.ts:3391-3398`). The notifier spec passes a hand-built `endState`. Nothing proves that `stop()` followed by the pump's yield produces a stale-tagged signal end to end.
- Missing: fallback while the child is generating (defect 1); turn re-arm starvation (defect 2); `onTurnFailed` clears the deferral (`:2708`); a second turn end that hits the lane or background guard clears the deferral (`:2650` before `:2651-2662`); failed or refused stop (defect 3); `agents.stop` hanging or `listTrackedAgents` throwing (defect 4); a second `stop()` retrying lanes.
- `session-stream-pump.service.spec.ts` "renders once at yield": uses string content only. It does not cover array content (an attachment turn skips the replacement silently at `session-stream-pump.service.ts:275-278`), ordering against `mergedContinuation`, or a `recordToken` mismatch `continue`.
- `parent-delivery-drainer.service.spec.ts` mocks `registry.get` with the tab id only, so the SDK-id lookup of `get()` is not exercised there. The real `get()` does resolve through `bySdkId` (`registry.ts:382-389`), so the code is right but untested at this level.
- `queuedInputCount` spec: counts three origins. It does not cover entries that the pump later skips (vetoed continuation, stale `recordToken`) or a withdrawn follow-up.

## Answers to the questions

### A. Does read-time staleness add an ordering or race hazard?

No blocking hazard found. Details:

- `renderAtDelivery` runs synchronously inside the yield loop at `session-stream-pump.service.ts:271-289`, after the `recordToken` check and the `automaticContinuation.admit()` check and before `mergedContinuation.admit` (`:290`) and `markTurnStarted` (`:323`). It cannot interleave with a stop: stop and the yield both run on the single JS thread, so the registry is read at one instant. A stop either landed before the yield (annotated) or after (not annotated and cannot be). A throw is caught at `:283-287` and the queued text is kept. A string-content check guards array content.
- The closure does not mutate shared state beyond reassigning the local `envelope` variable in `signalSessionChild` (`admitText`, `lane-completion-notifier.service.ts:1181-1187`), which has the same effect as the existing `resolveContent` call.
- The merged-continuation path appends to the (possibly replaced) string, so the order works. The dedupe fingerprint and receipts are keyed on the original content (`sendMessage` `:540`) and are not touched. `awaitingEcho` stores the rewritten `turn`, which is consistent.
- Record replacement: `endState` calls `registry.get(childSessionId)` at yield time. A succession gives `handed-off` (not `stopped`), so no note, which is correct. A pruned record returns `undefined`, so no note (documented). The `stopped` status is terminal and never replaced.
- Correction re-signal after a stop: `buildSessionChildCompletionEnvelope` keeps the `Correction:` line and adds the stale lines above it. Reasonable.
- A signal delivered after the child stopped that should not be annotated: I found none. `liveChildForEvent` (`:3682`) returns undefined for a terminal child, so no new settle starts after a stop. Only `stopped` status annotates. The `endOutside`, `failed` and `handed-off` endings do not.
- Gaps: held completions (defect 5) and held peer re-sends (defect 7).

### B. Can the 30 s fallback fire at the wrong time?

- Mid-turn: yes (defect 1). New turn in flight, queue just drained, long second turn.
- Late after stop, succession, hand-off, close: no. `stop` clears it (`:2078`). `releaseResources` clears it through `clearTimers` (`:4127`, `:4220`) and is called from `stop`, `finalizeEndedChild`, `dispose`, `failFirstTurn`, `endOutside`, `succeedChild` (session-ended branch `:4672`). For a `child-handoff` predecessor the registry is `handed-off` before any timer fires, so the guard at `:2676` returns. For `dispose`, the timer is also `unref`'d.
- Double signal for the same turn: no. A correction path exists only for a `result`-source flip, and `onTurnFailed` clears the deferral first (`:2708`). The only doubling is defect 1 (the timer for turn 1 plus a real settle for turn 2).
- First-turn watchdog: `firstTurnNotStarted` needs no SDK id (`session-child-first-turn.watchdog.ts:26-28`), so a deferred first turn does not trigger a start failure. `observedTurnResult` is set before the gate (`:2649`).
- sdk id rebind: the timer captures `childSessionId` (tab id), not the SDK id.
- Lane and background-task returns: `clearDeferredSettle` is called at `:2650` before both returns at `:2651-2662`. A deferred earlier turn is dropped when a later turn hits the lane or background guard. That matches the existing "waiting, no push" behaviour: the later settle comes from the next turn end.
- Stop-hook ordering: the Stop hook fires before the stream `result` clears `turnInFlight` (`stop-hook-handler.ts:90-91` comment, `session-registry.service.ts:815-822`), so the queue is still held when the gate reads it. I verified this by reading, not by running.

### C. Can `queuedInputCount` keep the gate shut?

Not permanently, by stuck entries: every turn end re-reads the count and every deferral arms a timer. Cases:

- Vetoed or stale-token continuation (`session-stream-pump.service.ts:260-262` `continue`): the entry drains at the next loop iteration and no turn results, so no further turn end occurs. The 30 s fallback is the only signal path. That is the designed behaviour, with a 30 s delay (and defect 1 means it can fire early only if another turn is running).
- Withdrawn follow-up: the count drops and nothing notifies. Same 30 s fallback.
- Continuous inflow with short turns: the gate can starve (defect 2).
- `queuedInputCount` reads `registry.find(id)?.messageQueue.length` (`:711-713`), which is per `SessionRecord`, so entries of another record token are not mixed in (the stale-token entries are inside the same queue until skipped).

### D. Safety-gap commits

- Order in `stop()`: `markEnded` and `releaseResources` precede the lane stop (`:2119-2122`). That ordering is right for the lane notices, which meet `stopped`. A lane completion that reaches the child before the registry ends can only happen during the earlier `verifyAndHardStop` await, which is the pre-existing behaviour.
- Hang, throw, no retry: defect 4.
- Drainer guard: `registry.get()` resolves a tab id or an SDK id (`registry.ts:382-389`), so both id forms work. Pruned history is not covered (documented). A resumed child with a new record is not possible: the same record is reused and stays `stopped`. A `succeededBy` chain: `succeed()` requires a live predecessor and marks it `handed-off` (`registry.ts:696-737`), so a `stopped` predecessor never has a successor, and the guard cannot block a lineage-forwarded delivery. Residuals: defect 6.

## Checked and found sound

- `renderAtDelivery` plumbing: `AIMessageOptions` → `SdkAgentAdapter.sendMessageToSession` (`sdk-agent-adapter.ts:2309`) → `SessionLifecycleManager.sendMessage` → `SessionStreamPump.sendMessage` (`:519`, `:651`) → yield loop. `RoutingAgentAdapter` forwards all arguments and delegates `queuedInputCount` with a `?? 0` default (`routing-agent-adapter.ts:183-185`). Only two classes implement `IAgentAdapter`, and both are updated.
- `createUserMessage` returns string content when there are no attachments (`sdk-message-factory.ts:94-135`), so signals take the replacement path.
- Stale text rendering wraps the lines inside `<agent-lane-completed>`, so the XML frame is intact (`lane-completion-notifier.service.ts:334-349`).
- `onTurnFailed` is deliberately not gated and clears the deferral (`:2708`).
- The stale-note path cannot throw out of the pump (try/catch) and cannot corrupt the queue.
- Timer disposal in `dispose`, `releaseResources`, `clearTimers`, with `unref`.
- Gate position after the lane and background guards (`:2651-2663`), matching the design.
- Drainer guard returns before the host is resolved, and `'stopped'` is already non-retryable (`parent-delivery-drainer.service.ts:458-459`), so no polling loop starts.
- Lane filter in `liveLaneIds` uses both ids and only `starting`/`running` statuses (`isLiveAgentStatus`, `agent-process-manager` `stop` handles a `starting` lane).
