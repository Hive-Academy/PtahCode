# Round 1 review: chat lane (snapshot chat.diff against HEAD 78bc0c06bb)

Method: read the snapshot diff in full for the files named in the brief. Read the live tree only for surrounding code. No test was run. No source was edited. Everything below is from code reading. "Confirmed" means the control flow was traced end to end in the live tree. It does not mean the failure was run.

Verdict: REVISE. Blockers 0, majors 2, minors 9 (the last section lists what I did not check).

## Majors

### M1. Stop during `/compact` is accepted but does nothing, and it poisons the next turn
- File: `libs/backend/agent-sdk/src/lib/provider-session/provider-session-session-controls.ts` (`executeSlashCommand` compact branch, about lines 199-224), with `interruptCurrentTurn` (about lines 137-152, same file) and `provider-session-turn-stream.ts` lines 236-239 and 318-322.
- Confirmed. The compact branch sets `session.busy = true` but never sets `session.turnId`. A Stop calls `interruptSession`, which sets `session.stopRequested = true`. `interruptCurrentTurn` then finds no `turnId`, sets `session.pendingInterrupt = session.busy` (true) and returns true.
  - `interruptSession` counts that as an accepted interrupt, and nothing cancels the compaction. `PiLiveSession.interrupt(turnId)` is never called, because the compact turn id is never kept.
  - The compact `finally` resets only `busy`. `pendingInterrupt` and `stopRequested` are reset only in the turn stream's `finally`.
- Scenario: the user starts `/compact`, presses Stop, and the compaction still runs to the end (a paid call, uncancellable). Then the user sends the next prompt. At receipt, `streamProviderSessionTurn` sees `pendingInterrupt` and calls `interruptQuietly`, so the new turn is cancelled right after it starts. `stopRequested` stays true, so a later Stop on that turn is ignored (`session.busy && !session.stopRequested` is false).
- Smallest fix: keep the compact turn id on the session so Stop reaches `live.interrupt`, or make the compact branch refuse or ignore a Stop. In the compact `finally`, also reset `pendingInterrupt`, `stopRequested` and `turnId`. Add a test: Stop during compaction, then a normal turn that is not cancelled.

### M2. A new Pi chat whose first message starts with `/` but is not a command is refused
- File: `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` (the `userTypedSlash` line in `chat:start`, about line 1566), `apps/ptah-electron/src/di/pi/pi-command.ts` lines 12-27, `pi-runtime.ts` `prompt()`.
- Confirmed by reading. `chat:start` sets `userTypedSlash` for every prompt whose trimmed start is `/`. For Pi, `prompt()` then always calls `expandCommand`.
  - `expandPiCommand` throws "Invalid Pi slash command" when the regex does not match, for example `/home/me/proj/a.ts crashes` or `/etc/hosts?`. It throws "Unknown Pi command" for an unknown name.
  - The first message is therefore never sent, with no way to send it as plain text. (The `chat:continue` path only marks messages that the router classified as a command, so it is less exposed.)
- Smallest fix: in `chat:start`, mark the message only if the first token passes the same name pattern. Better, when the name is neither a discovered command nor a skill, send the text as a plain prompt instead of failing. Add a test for a path-like first message.

## Minors and moderate items

1. **Compaction failure leaves a started card with no end.** `provider-session-session-controls.ts` about lines 203-216. `compaction_start` is published before `live.compact()`. A failure throws with no closing event, so the UI can stay in "compacting". Plausible, not checked in the frontend. Fix: publish a terminal or error notice in the `catch`.
2. **The worker's "completed" is trusted for compaction.** `pi-runtime.ts` `settled` handling (about lines 402-420) and `compact()` (lines 1012-1015). A compact turn that ends `completed` without any compaction inference (`turn.inferred` false) resolves, and the UI then says "compaction complete". A hostile or buggy worker can lie. Fix: require `turn.inferred` and a stored compaction entry for `kind === 'compact'`, else fail.
3. **Compaction usage is probably missing from the live ledger.** A compact turn has no turn-stream subscriber, so its `usage` events are dropped (plausible, not run). The journal receipt exists, so a restored session counts it and a live one does not. The numbers differ before and after a restart. Fix: record the usage from the compact turn into the ledger.
4. **Guard covers only the first frame.** `pi-protocol.ts` flush, about lines 369-381. For a prompt larger than one chunk, the route and permission check runs before frame 0 only. Frames 1 to n go out later, after ACK credits, with no recheck. The window is small but real for large file attachments. Confirmed by reading that no check runs after frame 0. The rest of the guard is sound: the item is removed before any frame is sent, and no ACK state is left behind.
5. **`actual` is never supplied.** `chat-session.service.ts` guard (about lines 2283-2297) compares an `actual` route, but `pi-runtime.ts` calls `checkBeforeDispatch()` with no argument. The "differs from the prepared route" check is dead code for Pi, and `effectiveRoute()` is separate. `effectiveRoute()` returns constants for `target` and `network` (`'ptah-pi'`, `'allow'`). `model` is `request.model`, which is fixed per open, so it matches what is used. `permission` is live.
6. **Skill list is a snapshot.** `pi-composition.ts` `skills(root)` is read at open. A plugin disabled later stays invocable by a typed `/skill` until the session reopens. Command discovery is live per call.
7. **Question cards have no timeout and no recovery after a window reload.** By design ("continues waiting past the idle timeout"). The pending promise is resolved only by an answer or an abort. After a reload the card is gone from the view but the call and the turn stay blocked until the user presses Stop. Not run; the reload path was not traced. Also, up to four calls can run at once, so up to four cards.
8. **Cancelled card disappears silently.** The auto-resolved event is sent on abort, and the frontend handler (`chat-message-handler.service.ts` `handleAskUserQuestionAutoResolved`) drops the card. It logs "(idle timeout)" and shows nothing to the user. Confirmed for stop, close and restart, since all abort the call signal. A late answer is refused (`handleQuestionResponse` returns false), and a test covers it.
9. **Billing within one turn: last receipt wins.** `pi-restored-stats.ts` `usage.billingBasis` is overwritten by each receipt of a turn, so tokens of two receipts with different bases are priced under the last one. It is only reachable if one journal mixes bases in one turn (not shown to be possible). Pending or unobserved receipts correctly give `partial` and keep the host basis. A turn with no receipt omits the basis, so an unknown or paid turn cannot show as "local, no fee" from this path. Corrupt journals (`warning`) omit the basis too.
10. **Defense in depth for non-Pi compact.** `provider-session-native-controls.ts` now routes `/compact` for every provider-session profile. Only the router's `profile !== 'pi'` refusal stops ACP and others. Without it, `executeSlashCommand` would set `busy` and call `acquire(session)` (reopening a process) before refusing. Today the router is the only caller. Fix: check `profile` (or live `compact` presence) before `acquire`.
11. **Typed command while busy fails instead of queueing.** A typed `/x` during a turn returns "busy" from `turn()` (the router has no queue for it), while plain text queues. Explicit failure, not silent.

## Question-by-question

1. **Regression for ACP, Claude, Codex.** No regression found.
   - Question cards: the default idle timeout and the recommended-answer auto pick are unchanged when `requireUserAnswer` is unset. The delivery-failure `.catch` only adds a flag.
   - Router: non-Pi provider-session `/compact` is still refused before any reservation. Codex branch behaviour is unchanged. The Pi branch only runs for `seed.profile === 'pi'`.
   - Turn stream: `lastRequestTokens` is written for every profile (harmless). `userTypedSlash` is read only if `profile === 'pi'`.
   - Queue and history port: the history port still accepts the old array shape.
   - Item 10 is the only shared-code exposure.
2. **Hostile worker.**
   - Billing: `billingBasis` is set host-side from the bound source in `recordUsage` (`pi-isolation.ts`), never from worker data. No path to forge it.
   - Todo and question: both are parsed with strict zod schemas in `pi-todo.ts` and `pi-question.ts`, with size limits. The todo tool has no host state. Question answers are user data returned to the model.
   - Command marker: the marker is set only by `chat:start` and the router from the user's own prompt. It is not set on `sendMessageToSession`, child start, peers or lanes, and `typedSlash` requires profile `pi`. A model, peer or lane cannot trigger an expansion. Expansion reads only discovered command templates and plugin skills through the native reader, with `$ARGUMENTS` replaced literally via a function (no `$&` expansion). Shell or `@file` text is not interpreted, and a test covers it.
   - Display text: it is attached to the first user-role entry the worker sends. A hostile worker can choose which entry carries it, but it cannot change what the host shows as the typed text.
   - Residual: the worker can start a stream of questions, one at a time, each needing a human click (bounded to four at once). The host-side turn timers are paused only while a question is open.
3. **Question cards.** See items 7 and 8. Close, stop, disable and restart abort the signal, so the host dismisses the card and denies. Two at once work (distinct ids). A late answer is refused. A tab closed while waiting: the tab comes from `currentTab` at ask time. The abort path was not traced for a tab close that does not stop the session.
4. **Commands.**
   - Precedence is discovery order, then plugin skills. A builtin is refused. Size is checked after expansion with `piCommandFits` (window and bytes).
   - Visible text against sent text: the display is the typed text (redacted), the model gets the expansion, and the replay shows the typed text. A test covers replay.
   - After compaction: the display of earlier turns follows the journal rows, so it is not affected.
   - Disabled plugin skills: see item 6.
   - The `chat:start` problem is M2.
5. **/compact.** See M1 and items 1 to 3. A busy session is refused with "busy". A follow-up queued during compaction drains in `finally` through `onIdle`.
6. **Guarded dispatch.** See items 4 and 5. The sequence is right: the guard runs when the item is at the head of the queue, before frame 0. A refusal removes the item with no ACK state left, and it rejects admission and finishes the turn as failed. Close while waiting: `check()` refuses when `closing`, the turn changed or the turn was aborted. An item stuck behind an unacked item stays pending until the idle watch (300 s) or worker loss.
7. **Restored billing.** See item 9. Partial, corrupt and mixed journals fail safe (basis omitted or `mixed`). I did not check journals written before `billingBasis` existed on a receipt (the field is read from the existing receipt type) or compacted journals beyond reading `turnCount`.
8. **Tests.** The tests named for questions, commands and restored stats do test what they name, with mocks for discovery, the webview and the journal.
   - Nothing covers Stop during compaction, so M1 passes unseen.
   - Nothing covers a path-like first message (M2).
   - Guarded dispatch in `PiChannel` has a spec, but the multi-frame case after frame 0 is not tested.
   - The question flow from the Pi tool through `askPiQuestion` to the real service is only tested with mocks at each end.
   - No test exercises a window reload with a pending question.

## Not checked
- No test run. The frontend rendering of `compaction_start` without an end event. `session-runtime-router`. The shared types for `piBillingBasis` on the stats entry. The child adapter and the usage ledger (covered by other reviews). Whether the worker watchdog has a host-side liveness timer that fires during a long question.
