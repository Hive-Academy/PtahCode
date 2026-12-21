# Design: fix the voice reply pile-up

Task: TASK_2026_2553_03d0. Branch: `feat/voice-reply-coalescing`, based on
`feat/voice-two-way-layer` (PR #1940, open, owned by another session — do not edit that branch).

Revision 2: incorporates an independent codex review (`design-review.md`, verdict REVISE) that
was re-verified against the source line by line. Every Blocking and Serious finding was
confirmed true; the changes below replace the earlier, too-abstract Option A with the real
call sites. One finding (evidence wording on the spike) is corrected. See "Review disposition"
at the end for the full map of finding -> verified evidence -> fix.

## 1. Root causes (file:line)

1. **One turn per queued user message is a deliberate invariant.**
   `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts:14-19,232-249,271-304`
   (`createUserMessageStream`). The drain loop claims `turnInFlight` before yielding and refuses
   to yield again until the result clears it. The header comment (TASK_2026_294) forbids
   removing this gate. **The fix must not touch this gate.** It already contains one narrow
   text-merge exception (`:237-249,271-287`) that folds a recovery/auto-continuation entry's
   text onto the next queued host-origin message before yielding — useful precedent that
   "merge two queued entries' text into one yielded message" is an accepted pattern inside this
   file, but it is scoped to that one recovery case and is not what the fix below reuses.

2. **The frontend sends to the backend immediately; local turn-tracking happens after.**
   `libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts:528-559`
   (`sendCommand`) calls `await this.coordinator.send(content)` at `:544` — this is the actual
   dispatch to the backend pump above — and only afterward, at `:558`, calls
   `this.voice.armTypedTurn(minPulseSeq)`. `armTypedTurn`
   (`command-voice-loop.ts:437-446`) and its `QueuedTurn` record (`:75-78`, fields
   `minPulseSeq`/`origin` only, no text) exist purely to correlate a later terminal pulse back to
   a spoken reply — they do not gate or merge the send itself. **A fix that only changes
   `armTypedTurn`/`queuedTurns` cannot reduce the number of backend turns**, because the text
   already left for the backend one call earlier, at `sendCommand:544`. The one and only place
   that decides whether/when a finished voice draft is sent at all is
   `command-voice-loop.ts:1024-1087` (`runFinish`), which calls
   `this.options.submitDraft(text, snapshot.source)` at `:1063` after the draft's own
   endpoint/continuation window has already closed (see cause 6 below). **Any join-window merge
   of several quick utterances must sit here, before `:1063`'s call, not after it.**

3. **Every turn's reply gets its own, never-collapsed speech-group key.**
   `command-voice-loop.ts:461-484` (`onTurnBoundary`) enqueues each turn's reply under
   `this.nextGroup(`reply:${turnToken}`)`. `nextGroup` (`:324-332`) has a special case: for any
   key matching `/^reply:\d+$/`, it returns `{ key, epoch: 1 }` **and skips the epoch-bump /
   auto-invalidate step** that every other key (e.g. `speakStatus`'s key, `:352-356`) gets at
   `:328-330`. That auto-invalidate step — "a new epoch of the same key invalidates the previous
   epoch, including sentences already enqueued" — is exactly the "mark stale, don't play"
   primitive R2 needs. It already exists and is already used for status lines; it was
   deliberately *not* used for replies because each reply was assumed independent. **The fix is
   to stop special-casing `reply:*` keys**: give every turn's reply the same stable key (e.g.
   `'reply'`) and let `nextGroup('reply')` bump its epoch per turn, the same way `speakStatus`
   already works. Turn completion is strictly sequential (cause 1's invariant), so epoch order
   equals turn order equals the "originating input" order R2 asks for — no separate sequence
   counter is needed beyond the turn token already in `nextTurnToken`.

4. **Barge-in and Stop already invalidate a whole group, by key — use the same primitive.**
   `tts-playback-queue.ts:165-170` (`invalidate`) drops every sentence of `group.key` at or below
   `group.epoch`, including ones still synthesizing, held, paused, **or not yet enqueued**
   (`:111-115`, `enqueue` checks `isStale` and discards on arrival). `skipCurrent`
   (`:173-179`, real barge-in's `cancelSpeechGroup` at `command-voice-loop.ts:404-408`, and
   `interruptSpeech` at `:411-415`) and `skipAll` (`:185-191`, Stop work via `silenceSpeech`
   at `:418-422`) are both thin wrappers over this same `invalidate`. So "skips the one playing
   utterance" (cause 3's old wording) undersells it: barge-in invalidates **every remaining
   sentence of the current reply group**, not one audio clip — it just cannot reach a *different,
   later* group, because today every turn's reply is a different group (cause 3). Once cause 3's
   fix lands (one stable `'reply'` key), the existing `nextGroup` epoch-bump call that fires when
   the next reply is enqueued will itself invalidate any still-unplayed prior reply automatically
   — R2 falls out of causes 3+4 together, with no new staleness-comparison code required.

5. **Signals reach the pump by TWO separate call chains, not one.**
   - **Chain A — `pushParentMessage`.** `subagent-message-dispatcher.ts:216-239`
     (`pushParentMessage`) and `:250-304` (`pushUserMessage`) call `query.streamInput(single())`
     directly (`:304`) — a second, independent stream from the one `session-stream-pump.service.ts`
     gates; it never goes through `session.messageQueue`/`turnInFlight`. Its only callers are the
     subagent budget monitor's handoff and steering (`:203`, "host-authored user turn to the
     parent session") — i.e. this chain carries messages that must enter the agent's own context,
     not child/lane completion notifications. It stays unchanged.
   - **Chain B — the parent-delivery drainer.** Child/lane completion signals (the ones this task
     is actually about) do **not** go through chain A. `parent-delivery-drainer.service.ts:393-408`
     (`activateParent`/drain loop, entries filtered by `isPendingCompletion` at `:412-414`) calls
     `adapter.sendMessageToSession(..., { origin: { kind: 'peer', ... } })` at `:394`, which calls
     `SdkAgentAdapter.sendMessageToSession` (`sdk-agent-adapter.ts:2283-2307`), which calls
     `SessionLifecycleManager.sendMessage` (`session-lifecycle-manager.ts:1008-1030`), which calls
     `this._streamPump.sendMessage` — i.e. it **does** go through `session-stream-pump.service.ts`,
     correctly respecting `turnInFlight`. It is not a bypass of the pump's gate. The problem is
     that it still unconditionally opens its own turn once the pump yields it, one per completion —
     exactly the "N signals = N turns" pile-up, just reached by a different route than chain A.
   **A priority field on the message is not sufficient for chain B**: the diversion for a
   user-facing-only signal (a lane finished, a child failed, a child asked the user a question —
   not the parent agent) must happen in the drainer, before its `:394` call to
   `adapter.sendMessageToSession`, not in the dispatcher. When the drainer classifies a pending
   completion entry as user-facing-only, it must skip the `sendMessageToSession` call entirely and
   instead: (a) hand the notice to the carrier in cause 6 below, and (b) still call
   `recordDelivered(sending)` (`:675-690` — already decoupled from the send call, it only persists
   `markDelivered` and resolves the `accepted` promise) so the entry leaves the pending-completion
   queue the same way a sent one does. A signal that must enter the agent's own context (today,
   nothing in the drainer's completion path needs to — that need is already served by chain A)
   keeps calling `sendMessageToSession` unchanged, and its eventual reply still goes through
   cause 3/4's fix like any other reply.

6. **The pulse-to-speech bridge has no priority or correlation carrier today — but one already
   exists in the backend for exactly this purpose.**
   `command-center-voice.service.ts:248-315,618-629` reacts to every `TerminalTurnPulse` from the
   marked tab the same way (`captionUnspokenReply`/`onTurnBoundary`), and narrates success but
   drops failure pulses. The pulse type itself (defined and produced around
   `tab-manager.service.ts:150-163`) carries no signal-class field and no id correlating it back
   to the signal that caused it. `AgentNoticeCallbackRegistry`
   (`libs/backend/agent-sdk/src/lib/helpers/agent-notice-callback-registry.ts`, wired through
   `SdkAgentAdapter.setAgentNoticeCallback` and `wireAgentNoticeCallback` in
   `libs/backend/cli-agent-runtime/src/lib/wiring/sdk-callbacks.ts:420-449`) is already exactly
   this: its own comment says it carries "SDK notices that have no other path to the renderer"
   (TASK_2026_2310), already used for a subagent's ask/pause (`AGENT_MONITOR_ACTION_NOTICE`) and
   an overdue session (`SESSION_ACTIVITY_OVERDUE`) — both reach the webview without opening a
   turn. Section 5's priority classes reuse this registry rather than inventing a new channel: add
   a new `AgentNoticeEvent` kind (e.g. `'lane-signal'`) carrying `voiceClass: 'now' |
   'next-quiet-moment' | 'list-only'`, a `correlationId`, and the speakable text, raised at cause
   5's drainer diversion point. `wireAgentNoticeCallback`'s existing switch gains one more case to
   broadcast it to the webview; the voice bridge subscribes to that broadcast for speech, and the
   same broadcast is the text-chat-only fallback (R3's "a direct question, a failure, or a result
   must still reach the user") — it already renders in the webview today for the two existing
   notice kinds, independent of whether voice is on.

7. **A separate, pre-existing join window already exists — for one utterance, not several.**
   `app-state.service.ts:145` defines `DEFAULT_COMMAND_ENDPOINT_MS = 1300` (silence that ends one
   hands-free utterance's capture, consumed by `vad.ts:27-37`); `command-voice-loop.ts:94`
   defines `DEFAULT_CONTINUE_WINDOW_MS = 600` (extra wait after a clip in which more speech joins
   the *same, still-open* draft, used around `:712-834,1030-1063`). Both only decide when ONE
   draft finishes capturing before cause 2's `runFinish` finalizes and sends it. **They are not a
   mechanism for merging several already-finished, already-sent drafts** — that merge does not
   exist today and is what this design adds, immediately before `runFinish`'s `:1063` send.

## 2. What PR #1942 already does (do not repeat)

PR #1942, `fix(cli-agent-runtime): stop stale and duplicate child completion signals` (open),
changes only the backend **chat-signal staleness** layer: it suppresses a parent "turn
complete" signal while the child still has queued input, marks a signal stale at delivery if
the parent session already stopped, and fixes related races. It touches
`session-stream-pump.service.ts`, `session-lifecycle-manager.ts`, `session-registry.service.ts`,
`lane-completion-notifier.service.ts`, `parent-delivery-drainer.service.ts`,
`session-spawner.service.ts`. **It does not touch the voice/TTS layer and does not reduce how
many turns or spoken replies a burst of messages produces.** This design must not re-touch its
signal-staleness logic in those backend files; cause 5's fix only changes which signals call
`pushParentMessage` at all, and adds the voice-side coalescing path in section 5 — it does not
change how a signal that does go through PR #1942's path is marked stale or delivered.

## 3. Prior work

- `research-two-way-conversation` design: confirms the same one-turn-per-message gate. Notes the
  Claude Agent SDK message type exposes `priority?: 'now'|'next'|'later'` and `shouldQuery:false`
  (append without opening a turn; folds into the next querying message). It recommends building
  the voice-layer fix first and keeping true mid-turn preemption (cutting the running turn) as an
  explicit, user-visible action only, because preemption drops partial work.
- `feat-voice-two-way-layer/spike.md` (`:8-36`), precisely: a message sent mid-turn with
  `priority:'next'` is mechanically folded into the running turn **for both** `claude-sonnet-5-5`
  and `claude-haiku-5-5` — `result.user_message_uuids` lists both uuids on both models, proving
  the SDK delivered the text in both cases. The difference is what each model *did* with it on
  the observed run: sonnet obeyed the folded instruction; haiku judged the folded text a prompt
  injection inside tool output and did not obey it. So on this run, fold was not "sometimes
  skipped" — it was model-dependent *compliance*, not model-dependent *delivery*. The spike
  recorded one such run and recommended fold over a tool hook; it did not run enough trials to
  claim haiku *always* refuses a folded instruction. **This design's own inference, not the
  spike's claim**, is the reason to reject fold as a sole mechanism: if a model *can* receive the
  folded text and still choose not to act on it even once, a design depending on fold alone has no
  way to tell a complied-with fold from an ignored one, so it must not be the only mechanism for
  anything load-bearing, regardless of how often the refusal recurs. The spike also records that
  `priority:'now'`
  cuts the running turn and starts a new one (loses partial work, the model fabricates output for
  the cut work), that interrupting mid-tool-call can leave a partial file write or an in-process
  MCP handler still running after a synthetic rejection, and that the spike's own B-track (SDK
  fold) was deliberately left unbuilt this round because it touches `session-stream-pump.service.ts`
  lines owned by the (now-merged into main as PR #1942) stale-completion-signals work.

## 4. Goal, restated as rules

- R1. Several user messages queued in a short burst → one turn, one reply. No message text lost.
- R2. A queued, unplayed spoken reply that a newer user message or newer reply has superseded is
  never played. Its text still appears in the chat transcript.
- R3. A signal from a child session or a lane does not get its own turn and its own spoken
  reply. It joins a short coalesced update, or waits for a quiet moment. A direct question to the
  user, a failure, or a finished result must still reach the user by voice, not only in text.
- R4. The user can always stop the speech (existing Stop action; must keep working).

## 5. Options

### Option A — Buffer-before-send, stable reply key, and a signal priority carrier (recommended)

1. **Buffer only while a turn is in flight — not an extra idle wait.** In `command-voice-loop.ts`,
   before the call to `this.options.submitDraft(text, snapshot.source)` at `:1063`: if the local
   `awaitingBoundary` flag is set (the flag `armTypedTurn` sets and `onTurnBoundary`/`abandonTurn`
   clears — this already tracks "a backend turn is in flight" today), hold `text` in a pending
   buffer keyed to the current draft chain instead of calling `submitDraft`. A further finished
   draft while the buffer is open appends to it (newline-joined, each utterance's own text intact
   — never dropped), **regardless of `snapshot.source`**: a typed/manual send merges the same way
   as a voice draft if a turn is in flight, because R1 ("one turn, one reply") does not depend on
   how the text was produced. Flush the buffer with exactly one `submitDraft` call once the
   awaited turn ends (`onTurnBoundary`/`abandonTurn`). **This buffer is not a new debounce for the
   idle case**: when `awaitingBoundary` is false (idle, no turn running), `runFinish` keeps sending
   immediately, exactly as today — cause 7's existing ~600 ms continuation window already merges
   quick clips into one draft before a turn is even running, and three fully idle, back-to-back
   utterances spaced further apart than that window are three separate, deliberate turns, not a
   pile-up (the pile-up this task reports is specifically "several messages while a turn/reply is
   in flight"). A manual send therefore needs no bypass of this buffer: there is no idle wait to
   bypass, and the in-flight case merges it the same as voice, by design.
   Treat the buffered-not-yet-sent state as a terminal outcome of `runFinish` (like `'sent'`) for
   its own bookkeeping (`releaseDevice`, `settleMic`, draft `generation` reset): the mic and the
   next `startFinish` must not block on the buffer, so hands-free capture keeps listening and a
   further clip can keep appending to the open buffer while it waits — `releaseParkedClips:1012-1022`
   already re-enters `onClip`/`scheduleAutoFinish` on a `'sent'`-like outcome, so this falls out of
   the existing flow once buffering is treated as that outcome.
   Call `armTypedTurn` once per flush, so `queuedTurns` still grows by exactly one per backend
   turn, matching cause 2's existing contract. Net effect: three quick utterances arriving after a
   turn is already running become that turn plus **one** merged follow-up turn, not three; three
   quick utterances while fully idle are unaffected by this step (cause 7 already handles them).
2. **Give every reply a stable, bumping group key, and invalidate on new input too — not only on
   the next reply.** In `onTurnBoundary` (`:461-484`), replace `this.nextGroup(`reply:${turnToken}`)`
   with `this.nextGroup('reply')`, and delete the `/^reply:\d+$/` special case in `nextGroup`
   (`:324-332`) so replies get the same epoch-bump / auto-invalidate behavior `speakStatus`
   already has. Confirmed: `invalidate` (`tts-playback-queue.ts:165-170`) reaches the sentence
   that is actively playing, not only queued ones — `discard` (`:208-229`) checks `this.active`
   first and stops it via `stopAttempt` before filtering `pending`, so a reply already mid-speech
   is cut, not merely prevented from continuing. This closes R2's "newer reply" half. The "newer
   user message" half still needs its own trigger, because a newer message can be confirmed (step
   1's flush) well before its reply exists: at the exact point step 1 calls `submitDraft` for a
   flushed buffer, also invalidate the reply group's *current* epoch directly — read it from the
   same map `nextGroup` uses (`this.groupEpochs.get('reply')`) and call
   `this.playback.invalidate({ key: 'reply', epoch })` if one is set, **without** calling
   `nextGroup('reply')` itself (that would mint a new, empty epoch for a reply that may never
   arrive, e.g. if the new turn is later `abandonTurn`-ed). When the real reply for the new turn
   arrives, `onTurnBoundary` calls `nextGroup('reply')` as normal, bumping to a fresh epoch and
   enqueueing its text — idempotently safe even though the prior epoch was already invalidated.
   Net effect: A's reply, playing or queued, falls silent the moment B's input is confirmed, not
   only once B's reply eventually exists; A's text stays in the chat transcript unchanged (TTS and
   chat are already separate paths; only the TTS enqueue is skipped). No change needed to
   `interruptSpeech`/`silenceSpeech`/`cancelSpeechGroup` — they already call `skipCurrent`/
   `skipAll`/`invalidate` on whatever the current key is; they automatically operate on the one
   shared `'reply'` key now instead of a throwaway per-turn key.
3. **Signal priority carrier + split delivery, diverted at the drainer (cause 5, chain B).** Add
   `voiceClass: 'now' | 'next-quiet-moment' | 'list-only'` and a `correlationId` to the completion
   envelope the drainer already holds (`ParentDeliveryEnvelope`/`ParentCompletionOutboxEntry`),
   set at the point each signal is produced (child-session completion, lane completion, a child's
   pending question, a child's failure). In the drainer's drain loop, before `:394`'s
   `adapter.sendMessageToSession` call, branch on this field:
   - **Must enter context** (today: nothing in this completion path — that need is chain A's,
     unchanged, cause 5): keep calling `sendMessageToSession`, and that turn's eventual reply
     still goes through step 2's shared `'reply'` key like any other reply, so it is subject to
     the same staleness rule. Do not touch PR #1942's staleness logic in these files.
   - **User-facing notification only** (a lane finished, a child failed, a child asked a
     question the user — not the parent agent — must answer): skip `sendMessageToSession`
     entirely; raise the `AgentNoticeEvent` from cause 6 instead, then call
     `recordDelivered(sending)` directly so the entry still leaves the pending queue. The voice
     bridge (`command-center-voice.service.ts`) subscribes to this notice and routes by
     `voiceClass`:
     - `now` (a direct question for the user, a failure): **not gated by step 1's buffer or by
       whether a turn is in flight** — both are backend/turn concerns and this class never opens
       or touches a backend turn. It only needs the *audio* path clear. `TtsPlaybackQueue` is
       strictly FIFO today (`enqueue` always appends to `pending`, "plays sentences in submission
       order," `:74-79`) — a `now` notice must not simply append, or it waits behind whatever a
       reply already queued. This design adds one new queue primitive,
       e.g. `enqueuePriority(sentence)`, that splices the entry at the front of `pending` (ahead of
       any already-queued sentence) without touching `this.active` — i.e. it waits at most for the
       currently *playing* sentence to finish (never cut mid-word), then plays next, bounded and
       independent of turn/buffer state, never via SDK `priority:'now'` (that cuts a running
       *agent* turn, unrelated, and would drop partial work for no reason).
     - `next-quiet-moment` (a finished result, a non-blocking status change): append to a small
       pending list; flush it as one spoken update, coalescing every pending entry into one short
       sentence, the next time there is no turn in flight (`awaitingBoundary` false) and no open
       join-window buffer (step 1).
     - `list-only` (routine progress): never queued for speech. Appended to chat only (the same
       `AgentNoticeEvent` broadcast cause 6 already delivers to the webview); folded into the next
       spoken `next-quiet-moment` update as one summary line if one fires anyway.
     - All three still carry the correlation data cause 6 needs so the UI can always show the
       signal in chat even when it is never spoken, in both voice and text-only (voice-off) mode.
4. **Stop must be reachable whenever anything pending remains, not only while a backend turn is
   abortable.** `command-session-controls.component.ts:39` renders "Stop work" only inside
   `@if (turnAbortable())`, and `turnAbortable` (`command-center-turn-status.ts:78-135`,
   `command-center-page.controller.ts:35`) is tied to whether the *backend* turn/session is
   streaming — so with no turn in flight but audio still playing, or step 1's buffer open, or
   step 3's `next-quiet-moment` timer pending, the control is absent today and nothing can cancel
   that state. Extend the condition the component is shown under to
   `turnAbortable() || voice.hasPendingVoiceWork()`, a new signal combining
   `playback.hasPending` (active or queued audio), step 1's buffer being open, and step 3's
   pending timer/list being non-empty. When clicked in the voice-only case, it must still call
   `stopWork`'s existing `silenceSpeech`/`skipAll` plus the cancellation in step 5 below, even
   though no backend turn is aborted.
5. **Stop and session-change cancel every pending timer, not just active audio.** `stopWork`
   (`command-center-voice.service.ts:437-443`) must additionally: cancel step 1's join-window
   buffer (discard buffered text — it is a voice capture artifact, not a sent message, so nothing
   needs to be retracted on the backend; surface it once as a kept, unsent draft the user can
   retry, the same path `submitDraft`'s existing `failed`/kept-draft handling already uses) and
   cancel step 3's `now`/`next-quiet-moment` pending timers and lists. `silenceSpeech`/`skipAll`
   already stops active and queued audio (`tts-playback-queue.ts:185-191`); it does not touch a
   timer that has not yet fired, so a buffered flush or a coalesced update whose timer is still
   pending must be explicitly cancelled alongside it, not assumed covered by `skipAll`. The same
   cancellation runs on session/tab change (`stoppedTabId`/`voiceGeneration` already invalidate a
   stale send at `sendCommand:550-557`; the buffer and the signal timers need the same guard).

Trade-off: a burst's very first reply is only delayed when a turn is already running, by however
long that turn takes plus step 1's merge — there is no new fixed latency tax on the common
single-utterance, fully-idle case, because step 1 does not engage until `awaitingBoundary` is
true.

### Option B — Lean on SDK `priority:'next'` fold for mid-turn messages

Same R2–R4 mechanics as Option A (stable key, signal classes, Stop/cancel), but for a message
arriving mid-turn, send it immediately with `priority:'next'` so the SDK folds it into the
running turn instead of buffering it client-side, skipping step 1 of Option A for that case.

Rejected: per the corrected spike evidence (section 3), fold *delivers* the text to both models,
but on the observed run `haiku-5-5` did not *obey* it. A design that sends and trusts the fold has
no way to detect that case, so it can silently produce a reply that ignores the user's second
message on exactly the models most likely to be used for a fast/cheap voice path — breaking R1
("no user message is lost" in substance, even though it technically reached the model) for the
users who most need the coalescing. This is true whether the refusal is rare or common: a
mechanism with no detection for "the model ignored this" cannot be the only path. Option A's
buffer-and-flush mechanic gives the same "one turn, one reply" result without depending on model
compliance, so Option B adds risk for no measurable gain over Option A.

**Recommendation: Option A.** It satisfies R1-R4 using primitives that already exist in this
codebase (`nextGroup`/`invalidate` epoch chaining, the existing continuation window, the existing
kept-draft-on-failure path) rather than new mechanism, and does not depend on model-specific fold
behavior. A later task may still add `priority:'next'` as a pure latency optimization on top of
Option A's buffer-and-flush path, for models confirmed to honor it, with Option A as the mandatory
fallback — never as the only path — once PR #1942 has merged and freed up
`session-stream-pump.service.ts` for that unrelated change.

## 6. Test plan (acceptance)

- Three quick user messages queued back to back while idle → one `submitDraft` call, one backend
  turn, one spoken reply covering all three; chat shows all three input messages.
- A fourth message arrives while a turn from an earlier burst is still running → it joins the
  pending buffer and is sent as exactly one follow-up turn once that turn's boundary and the
  draft's own continuation window both clear; the running turn is not cut.
- Two replies end up queued before the first plays (e.g. a slow TTS pipeline) → only the newer
  reply plays; the older reply's audio is dropped mid-synthesis or before enqueue, its text stays
  in the chat transcript unchanged.
- A `next-quiet-moment` signal (lane finished) arrives while the user is mid-utterance or a turn
  is running → no spoken interruption; it is coalesced and spoken once a quiet moment is reached.
- A `now`-class signal (a child's question, or a failure) arrives during playback or during the
  join-window buffer → it is still spoken, at the next free slot, never silently dropped or
  demoted to list-only, and never implemented via SDK `priority:'now'`.
- Stop while the join-window buffer is open, or while a `next-quiet-moment` update is pending →
  both are cancelled; the buffered draft text is kept for the user to retry or discard, nothing is
  spoken late.
- Text chat without voice → unaffected; the buffer, the stable reply key, and signal coalescing
  are voice-pipeline only and do not change chat turn behavior.

## Review disposition

| # | Review finding | Verified? | Disposition |
|---|---|---|---|
| 1 | Blocking, R1: merge target never receives text; send happens before queueing | Confirmed (`command-center-voice.service.ts:544` sends before `:558` arms) | Rewrote Option A step 1 to buffer before `runFinish:1063`'s send |
| 2 | Blocking, R3: a priority tag cannot stop a signal from opening its own query | Confirmed (`subagent-message-dispatcher.ts:304` calls `streamInput` directly, bypassing the pump) | Rewrote cause 5 and Option A step 3 to split "must enter context" from "user notification only", narrowing R3 as the review suggested |
| 3 | Serious, R3: pulse carries no class/id, failures dropped | Confirmed (`tab-manager.service.ts:150-163` pulse shape; bridge narrates success paths only) | Added cause 6 and the carrier field in Option A step 3 |
| 4 | Serious, R2: staleness must use originating-input order, not group-creation time | Confirmed (`onTurnBoundary:480` creates the group only at completion); resolved via the stable-key epoch mechanism (step 2), which is ordered by turn completion, not by any explicit timestamp, so no separate comparison code is introduced | Rewrote cause 3/4 and Option A step 2 |
| 5 | Serious, R4: Stop cannot cancel a not-yet-fired timer | Confirmed (`tts-playback-queue.ts:185-191` only touches `active`/`pending`, never a pending `setTimeout`) | Added Option A step 4 |
| 6 | Moderate, R1: reuse the existing join window, specify manual-send | Confirmed (`app-state.service.ts:145`, `:94`) | Folded into cause 7 and step 1 ("reuses the existing ~600 ms continuation window") |
| 7 | Moderate, R2/R3: reconcile barge-in wording with the "previous reply finishes" test | Confirmed `skipCurrent`/`invalidate` act on a whole group, not one clip; no actual contradiction found once "group" is used precisely | Reworded cause 4; test plan's playback case restated without an inconsistency |
| 8 | Minor: spike evidence — both uuids on both models, only compliance differs | Confirmed (`spike.md:13-14`) | Rewrote section 3's spike summary |
| 8 (cont.) | Minor: pump recovery-merge exception at `:237-249,271-287` | Confirmed; is a narrow, unrelated merge (host recovery text onto the next queued host turn) | Cited as precedent in cause 1, not relied on |
| 8 (cont.) | Minor: import line 31-38, invalidation logic 327-330 | Confirmed | Citations corrected throughout |

### Round 2 (scoped re-review of the round-1 fix)

| # | Review finding | Verified? | Disposition |
|---|---|---|---|
| 1 | Blocking: lane/child completion signals have a second call chain (drainer) that also reaches the pump; diverting only `pushParentMessage` misses it | Confirmed — traced `parent-delivery-drainer.service.ts:394` → `sdk-agent-adapter.ts:2283-2307` → `session-lifecycle-manager.ts:1008-1030` → `_streamPump.sendMessage`, a path distinct from `pushParentMessage`'s direct `streamInput`; `pushParentMessage`'s only callers are the budget-monitor handoff/steering, not completions | Rewrote cause 5 as two named chains; Option A step 3 now diverts in the drainer before `:394`, using `recordDelivered` (`:675-690`) for the acknowledgement contract, and cause 6 names the existing `AgentNoticeCallbackRegistry`/`wireAgentNoticeCallback` broadcast as the concrete carrier and the text-only fallback |
| 2 | Serious: a confirmed newer user message, not only a newer reply, must invalidate a stale unplayed reply | Confirmed `onTurnBoundary` creates the `'reply'` group only at turn completion (`:480`), so a buffer flush (new input) can precede it; also confirmed `invalidate`/`discard` (`tts-playback-queue.ts:208-229`) already stops `this.active`, not only `pending` | Rewrote Option A step 2: invalidate the current `'reply'` epoch directly at buffer-flush time (reading `groupEpochs.get('reply')`), without minting a new epoch via `nextGroup` for a reply that may not arrive |
| 3 | Serious: a `now`-class signal must not wait on an unbounded turn or buffer | Confirmed `TtsPlaybackQueue` is strictly FIFO (`enqueue` always appends, no priority insert exists) | Added a new queue primitive (`enqueuePriority`, splices ahead of `pending` without touching `active`) to Option A step 3; `now` is explicitly decoupled from step 1's buffer and from turn-in-flight state |
| 4 | Serious: Stop is unreachable when idle (only speech or a pending update remains, no backend turn) | Confirmed `command-session-controls.component.ts:39`'s `@if (turnAbortable())` hides the control entirely when no backend turn is streaming (`command-center-turn-status.ts:78-135`) | Added Option A step 4: extend the shown/enabled condition to `turnAbortable() || voice.hasPendingVoiceWork()` |
| 5 | Moderate: idle-draft and manual-send buffering were underspecified | Confirmed `runFinish`/`submitDraft` (`:1024-1070`) is the single send path for both typed and voice sources, gated only by `snapshot.source` for unrelated bookkeeping, not by a join-window; `releaseParkedClips` (`:1012-1022`) already re-enters capture on a `'sent'`-like outcome | Rewrote Option A step 1: buffering engages only on `awaitingBoundary` (turn in flight), not as an added idle debounce; no source-based bypass is needed because there is no idle wait to bypass; buffering is treated as a `runFinish` terminal outcome so the mic/finish slot frees immediately |
| 6 | Minor: soften the spike claim from "haiku reliably refuses" to the one observed run, with rejection-of-fold-alone as this design's own inference | Confirmed `spike.md:13-14,30-36` records one run and recommends fold over a tool hook; it does not claim reliability across runs | Reworded section 3 and the Option B rejection paragraph |
