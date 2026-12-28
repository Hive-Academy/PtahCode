# Backend implementation notes — TASK_2026_2553_03d0

**No backend files were changed.** Tracing the actual call chain shows design.md's cause 5/6 is
wrong about where lane/child signals go, and the correct fix needs no backend change at all.
Recorded here instead of in design.md because design.md's revise cap (2 rounds) is already
exhausted; this is a note for the coordinator to decide whether to amend it.

## What is actually true (verified by reading the real call chain, not assumed)

Lane/child-session completions reach the user's session two ways:

1. **`subagent-message-dispatcher.ts` `pushParentMessage`/`pushUserMessage`** (`:157-239,250-304`)
   — confirmed: this one genuinely bypasses the queue. It calls `query.streamInput(single())`
   directly, in its own serialized-push lock, never touching `session.messageQueue`. But this
   path is used only for `sendToSubagent` (user steering a running subagent) and "the subagent
   budget monitor's handoff" — NOT for lane/child-session completion delivery. Design.md cited
   this function as the mechanism for completions; it is the wrong function for that claim.

2. **The actual completion path**: `parent-delivery-drainer.service.ts` `drainOnce` (`:393-394`)
   calls `this.adapter.sendMessageToSession(id, body, { origin: { kind: 'peer', ... } })` →
   `SdkAgentAdapter.sendMessageToSession` (`sdk-agent-adapter.ts:2283-2307`) → delegates straight
   to `this.sessionLifecycle.sendMessage(...)` → which is **`SessionStreamPump.sendMessage`**
   (`session-stream-pump.service.ts:488-688` — the SAME file that owns the one-message-per-turn
   gate design.md's cause 1 protects). It builds a `queuedTurn` with `heldPeer` set (`:629-647`)
   and pushes it onto `session.messageQueue` (`:664`) — **the identical queue a human message
   uses.** `createUserMessageStream`'s drain loop (`:232-320`) drains a `peer`-origin queued turn
   exactly like a human one: claims `turnInFlight`, yields it to the SDK, which runs a real model
   turn and produces a real reply.

   **Conclusion: lane/child completions do not bypass the pump. They go through the exact same
   queue and turn mechanism as human messages, with `origin.kind: 'peer'`.** Design.md's claim
   that "a priority field added to the message is not sufficient... the call sites must stop
   calling pushParentMessage for every signal" is solving a problem that does not exist at this
   call site — this path was never calling `pushParentMessage` in the first place.

3. **What the user already sees for a completion today**: `drainOnce` also calls
   `this.emitSafely(sending)` at several points (`:353,357,679` etc.), which goes to
   `ParentDeliveryEventSink.emit` → `agent-delivery-push-sinks-registration.ts:86-101` →
   `MESSAGE_TYPES.AGENT_MONITOR_PARENT_DELIVERY` broadcast. This is the **Agent Monitor side
   panel** (delivery state + a 160-char preview via `reportPreview`), a completely different UI
   surface from the main chat transcript. It is not what the voice bridge speaks from and not
   what row 6 of design.md ("the pulse-to-speech bridge") observes.
   The thing that actually becomes a chat message and gets spoken is the **model's own generated
   reply** to the peer-origin turn once the SDK processes it — there is no existing path that
   shows the raw signal text in the main chat transcript without the model producing a turn.

4. **`AgentNoticeCallbackRegistry`/`AgentNoticeEvent`** (`agent-notice-callback-registry.ts`,
   wired in `sdk-callbacks.ts:187-199` as `wireAgentNoticeCallback`) is for a different feature
   entirely (TASK_2026_2310): a subagent ask/pause and an overdue-session watchdog, broadcast as
   `agent-monitor:action-notice`/`session:activity-overdue` — also the Agent Monitor panel, not
   chat, and semantically unrelated to cross-session completions. Design.md's round-2 fix names
   this registry as "the concrete carrier for both voice and the text-only fallback" — that is
   incorrect; reusing it would broadcast a lane completion through a mechanism built for a
   different session's subagent lifecycle event, to the wrong consumers.

## What this means for the fix

Because lane/child completions already go through the SAME queue/turn mechanism as human
messages (point 2), **R3 does not need any backend change to stop a signal from "opening its own
turn"** — it already shares the one-message-per-turn gate with everything else. What actually
needs to change for R3 is only **how the resulting reply is spoken**, which is entirely a
frontend concern:

- The reply to a `peer`-origin turn should go through the same stable `'reply'` key
  epoch-bump/invalidate mechanism (causes 3/4) as any other reply — already true once that fix
  lands, no special-casing needed.
- Whether/when that specific reply is *spoken* (now / next-quiet-moment / list-only) should be
  classified from information the frontend already has: the triggering message's `origin.kind`
  (`'peer'` vs `'human'`) and the signal's own content/tag (`<agent-report>`, `<agent-lane-completed
  status="failed">`, etc. — these render in chat already and are visible to the frontend). This
  needs a frontend-only addition: `TerminalTurnPulse` (`tab-manager.service.ts:150-163`) does not
  currently carry the triggering message's origin — `TerminalTurnClassification` there is
  `'success' | 'error'` (the turn's own outcome, confirmed at `:90,2066-2069`), unrelated to who
  sent the input. Adding an origin/voice-class field to the pulse (or deriving it at the point the
  pulse consumer already has the triggering message) is a frontend change, not a backend one.

**Recommendation: do not implement any backend diversion.** Leave
`subagent-message-dispatcher.ts`, `parent-delivery-drainer.service.ts`, `sdk-agent-adapter.ts`,
`session-lifecycle-manager.ts`, `agent-notice-callback-registry.ts`, and `sdk-callbacks.ts`
untouched. Move all of R3's work into the frontend fork: classify voice priority from the
turn-triggering message's origin and content once it reaches `command-center-voice.service.ts`/
`command-voice-loop.ts`, using data already available there. This also removes PR #1942 overlap
risk entirely, since none of its files are touched.

No tests added, no diagnostics run — no code was written. This file is the full output of this
investigation; verify command: none run (nothing to verify).
