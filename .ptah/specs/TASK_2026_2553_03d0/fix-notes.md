# Fix notes — four acceptance gaps (TASK_2026_2553_03d0)

Each gap below is an acceptance criterion. Each gets a test that fails before the fix and
passes after. Gap (a) is the most important: a lost completion is worse than an extra spoken
reply. If (a) cannot close cleanly, the signal path ships unchanged and only the reply-coalescing
part (b, c, d) ships, reported as such.

## (a) A diverted completion must not be lost — RESOLVED BY NOT DIVERTING

**Correction after implementation investigation (backend-impl-notes.md):** the premise behind
this gap was wrong. `parent-delivery-drainer.service.ts`'s completion delivery does not bypass
the pump through `AgentNoticeCallbackRegistry` or any side channel — it calls
`adapter.sendMessageToSession` → `SdkAgentAdapter.sendMessageToSession` →
`SessionStreamPump.sendMessage`, which pushes onto the exact same `session.messageQueue` a human
message uses (`origin.kind: 'peer'`), and PR #1942's existing delivery/retry/staleness tracking
already covers it, untouched. `AgentNoticeCallbackRegistry` is an unrelated feature (subagent
ask/pause + overdue-session watchdog, TASK_2026_2310) broadcasting to the Agent Monitor panel,
not chat; reusing it would have been a new, wrong path, not a safer one.

**Disposition:** no backend diversion is built. Nothing changes in
`subagent-message-dispatcher.ts`, `parent-delivery-drainer.service.ts`, `sdk-agent-adapter.ts`,
`session-lifecycle-manager.ts`, `agent-notice-callback-registry.ts`, or `sdk-callbacks.ts`. This
satisfies condition 3 by construction: the signal delivery/completion-tracking path ships
completely unchanged; only the reply side changes, per gap (b)'s fix. Since completions already
share the human-message queue, they already share the one-turn-per-message gate (cause 1) and,
once gap (b) lands, the same stable-`'reply'`-key invalidation. What still needs a (frontend-only)
decision is R3's *speaking* priority for a `peer`-origin turn's reply — see the follow-up note at
the end of this file.

## (b) No audio of a superseded reply starts, on either send path

- **Cause:** the `'reply'` group's epoch (see design.md Option A step 2) was only bumped when
  the *next reply* was enqueued, not when the *next user message* was confirmed sent — and a
  message sent immediately (idle, no buffering) skipped the buffer-flush branch entirely, so
  neither trigger fired for that path.
- **Call site:** the single function both the buffered-flush path and the immediate-send path
  call to actually submit a user message (`command-voice-loop.ts`'s `runFinish` → `submitDraft`
  chain).
- **Fix:** move the `'reply'` group epoch-bump/invalidate call into that one shared send
  function, so it runs on every confirmed user message regardless of which path sent it.
- **Test:** message A's turn finishes and its reply is enqueued (not yet played); message B is
  sent immediately after (idle path, not buffered); no sentence of A's reply plays; A's text
  stays in the chat transcript.

## (c) Stop works whenever it is shown, including idle

- **Cause:** the visibility condition for the Stop control was broadened to show it while idle
  (only speech or a pending update, no backend turn), but the click handler kept its own,
  separate `turnAbortable()` guard — so a visible button could still do nothing when clicked.
- **Call site:** `command-session-controls.component.ts`, the render condition and the click
  handler (two separate predicates today).
- **Fix:** factor one combined "can stop now" predicate (active/queued speech OR a pending
  join-window buffer OR a pending signal timer OR an abortable backend turn) and use that same
  function for both the render condition and the click guard.
- **Test:** idle with only queued speech or a pending update, Stop is visible and a click
  actually silences/cancels it (component test, click simulated).

## (d) Three quick idle messages give one reply, with a small, disclosed delay

- **Cause:** round 2 of the design simplified buffering to only engage while a backend turn is
  in flight, which removes merging entirely for the case where all three messages arrive while
  otherwise idle — exactly the task's first, primary acceptance test.
- **Call site:** `command-voice-loop.ts`'s `runFinish`, just before its `submitDraft` call.
- **Fix:** a hands-free (voice-originated) draft that finishes while idle waits in a named,
  short window — **`DEFAULT_IDLE_JOIN_WINDOW_MS = 900`** (a new, explicit constant, distinct
  from the existing capture/continuation windows) — before flushing. A further hands-free draft
  that finishes inside that window appends to the same pending buffer and restarts the window
  (debounced), so three drafts arriving within ~900 ms of each other merge into one
  `submitDraft` call. Manual (typed, explicit send) input bypasses this window entirely and
  sends immediately — it has unambiguous intent and no silence-based segmentation to wait on.
  **Disclosed trade-off:** a single, isolated voice message is delayed by up to 900 ms before
  the backend call even starts. This is additive to whatever the backend/LLM turn itself then
  takes (typically several seconds for a working agent reply), so the relative increase is
  modest; 900 ms was chosen over a larger window (e.g. 1500-2000 ms, which would more reliably
  catch a slower-paced "few short messages") specifically to keep the single-message case from
  being a noticeable pause. This single named constant is the one place to retune if real usage
  shows 900 ms is too short to catch typical multi-second pauses between short phrases, or too
  long for comfort on a single message — it is not hidden inside unrelated existing constants.
- **Test:** three hands-free drafts finishing 300 ms apart while idle produce exactly one
  `submitDraft` call with all three texts; one isolated hands-free draft flushes within
  `DEFAULT_IDLE_JOIN_WINDOW_MS` of finishing, not later; a manual typed send flushes with no
  wait at all.

## Follow-up: R3 signal priority is frontend-only (no backend change)

The backend fork traced the real completion-delivery call chain and found lane/child
completions already flow through `SessionStreamPump.sendMessage` into the same
`session.messageQueue` a human message uses (`origin.kind: 'peer'`) — they do not bypass the
pump, and `AgentNoticeCallbackRegistry` is an unrelated feature. Gap (a) above is resolved by
*not* diverting anything (see its updated section). This leaves one real risk gap (b)'s shared
`'reply'` key invalidation would otherwise create: a `peer`-origin turn's reply (a lane result, a
child's failure) could get silently invalidated the moment a newer human reply bumps the shared
epoch — correct for a stale human reply (R2), wrong for a mandatory signal reply (R3: "a question,
a failure, or a finished result must still reach the user").

**Fix, frontend-only, no backend change:**
- `TerminalTurnPulse` (`tab-manager.service.ts:150-163`) gains the triggering message's
  `origin.kind` (`'peer' | 'human'`) — already known to whatever already builds the pulse, just
  not forwarded today.
- In the voice bridge, classify a `peer`-origin turn's reply: `TerminalTurnClassification ===
  'error'` → `now` (speak at the next free audio slot via `enqueuePriority`, independent of the
  shared `'reply'` key — give it its own group so gap (b)'s invalidation never reaches it);
  `'success'` → `next-quiet-moment` (coalesce with any other pending `next-quiet-moment` entries;
  speak once as one update the next time no turn is in flight and no join-window buffer is open;
  also exempt from the shared `'reply'` key's invalidation, same reasoning).
- A `human`-origin turn's reply is unaffected: it keeps using the shared `'reply'` key from gap
  (b), fully subject to staleness as before.
- This is deliberately the minimal classification this task's required tests need (a signal
  during speech stays quiet/coalesced; an urgent failure/question-class signal during speech is
  still spoken). A finer three-way split (adding `list-only` for routine progress) is not needed
  to pass the required tests and is left as a named follow-up, not built now, to avoid
  under-evidenced scope growth after the revise cap.
