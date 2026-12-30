# G28 plan — hands-free voice as a two-way conversation

Status: revision 4 (2026-12-29). The parent asked for a split. **PR 1 ships in the coming
release:** a shorter wait, with no new UI. Everything below "Next release" stays planned for the
release after it. Stage 1 evidence is in `context.md`. Reviews are in `plan-review.md`.

---

# PR 1 — coming release: send sooner, merge a late continuation

Edits start only after the parent says that #2195 is merged. #2195 also changes
`voice-session-loop.ts`.

## Why 3b9b7b0ff3 raised the pauses (from TASK_2026_2578_bb3c/context.md)

- The reported bug: "أنا شايف إن الـ" was sent with a dangling Arabic article.
- **The confirmed cause was the detection, not the wait.** `endsInOpenClause` knew no Arabic
  joiners, no dangling "ال", no tatweel and no Arabic punctuation. So the phrase got no hold and
  was sent after the normal 1.9 s (1300 endpoint + 600 window).
- The same commit fixed the detection (Arabic joiners, "ال", tatweel, `، ؛`, a trailing full stop
  does not count). **Then the user of that time decided** on a total wait of about 4 s, a slider
  from 2 to 8 s, and an open-clause hold clearly longer than that wait. So the 4 s wait is an
  extra safety margin on top of the real fix.
- The benefit to keep: a sentence that goes on after a pause must not be split into two
  messages. The Arabic-aware open-clause hold already covers a pause after a dangling word. The
  4 s wait added cover for a pause after a phrase that looks complete. PR 1 keeps that cover
  with a late-continuation merge after the send, instead of a long wait before every send.

## Scope facts (checked)

- Hands-free exists only in the Command Center. Chat sets no mic mode, so its store stays in
  `tap`. The continue window and the open-clause hold therefore change nothing in chat or tap.
- `CommandCenterVoiceService` (`:259-268`) sets the endpoint to min(saved endpoint, send wait),
  clamped to at least 1000 ms, and the window to send wait − endpoint. A 1.0 s send wait is
  therefore literal: endpoint 1000 ms, window 0. **The VAD endpoint default (1300) and its
  clamp stay unchanged**, so tap mode, push-to-talk and chat live voice are not touched.
- The transcription of a clip runs during the window. The send happens at max(wait, endpoint +
  STT).

## Changes

1. **Shorter wait** (`libs/frontend/core/src/lib/services/app-state.service.ts`):
   `DEFAULT_COMMAND_SEND_WAIT_MS` 4000 → 1500, `MIN_COMMAND_SEND_WAIT_MS` 2000 → 1000; the maximum
   stays 8000. Migration, done once on read: a stored value of exactly `4000` (the old default)
   becomes the new default, and a marker key keeps a later explicit choice of 4 s. Any other
   stored value stays as the user chose it.
2. **Fallback constants** (`libs/frontend/live-voice/src/lib/engine/voice-session-loop.ts`):
   `DEFAULT_CONTINUE_WINDOW_MS` 2700 → 200 (= 1500 − 1300, the same total as the setting), and
   `OPEN_CLAUSE_HOLD_MAX_MS` 2500 → 2000. An open clause then waits at most 3.5 s, down from 6.5 s.
   It is still clearly longer than a complete sentence, as the 2026-12-21 decision requires.
3. **Late-continuation merge** (same file):
   - After a hands-free auto-send that ended `sent`, the loop records
     `continuationUntil = sentAt + CONTINUATION_WINDOW_MS` (2500 ms).
   - A new draft becomes a **continuation** when its first speech onset comes before
     `continuationUntil`, or when clips parked during that send start it (`releaseParkedClips`).
   - When an auto-send of a continuation draft runs, it prepends "… " (U+2026 and a space) to
     the text. The agent then reads it as the rest of the last message, in Arabic, English or
     mixed speech. It goes out the normal way: as a follow-up while a turn runs, never as an
     abort.
   - The existing user arm already drops the not-yet-spoken reply to the first half, so the user
     hears one answer to the whole thought. Barge-in already cuts a reply that started.
   - The mark is per draft generation. It is cleared by a manual send, `cancelDraft`, `exit`, a
     voice-owner handover and a failed or refused send. A manual send never gets the prefix and
     never opens the continuation window.
   - Coverage: a pause of 1.5 s to about 4 s after a complete-looking phrase. This matches what
     the 4 s wait covered.
4. **Slider in half seconds** (`libs/frontend/chat/src/lib/settings/ptah-ai/voice-config.component.ts`):
   the existing "Wait before sending" control keeps its label, gets `step` 0.5 and shows "1.5 s"
   (no rounding to whole seconds), so the shown value stays the literal wait. This changes one
   attribute and the value format, and adds no control. Fallback if a template change is unwanted
   for the release: default 2000, whole seconds, no template edit.

## Timing after PR 1 (computed with the Stage 1 harness method; PR 1 asserts them in a spec)

| From the moment the user stops | main | PR 1 default (1.5 s) | PR 1 minimum (1.0 s) |
|---|---|---|---|
| Complete sentence, local STT 0.4 s | 4.0 s | 1.7 s (1.3 + 0.4) | 1.4 s |
| Complete sentence, cloud STT 1.2 s | 4.0 s | 2.5 s | 2.2 s |
| Open clause, no more speech | 6.5 s | 3.5 s | 3.0 s |
| Pause 1.0–1.5 s, then more speech | one message | one message (window) | one message, if the pause is under 1.0 s |
| Pause 1.5–4 s after a complete-looking phrase | one message | two messages; the second is marked "…" and answered as one thought | same |

The first audio of the answer still comes at the turn end, or at the first tool with #2195. The
next release speeds that up.

## Tests (PR 1)

- `voice-session-loop.spec.ts`, fake timers with the real `EnergyVad` (promote the Stage 1
  harness from `.ptah/tmp/g28-timeline.tmp.spec.ts`):
  - With the default and minimum settings, a complete sentence sends at endpoint + window. When
    STT is slower than the window, it sends right after STT.
  - An open clause, English and Arabic ("أنا شايف إن الـ"), holds and sends at most at wait +
    2000 ms. Speech inside the hold joins the same message.
  - A continuation inside the window joins the draft before the send (existing test, new
    values).
  - Speech that starts 0.5 s and 2.4 s after an auto-send produces a second send with "… ".
    Speech that starts at 2.6 s produces no prefix.
  - A clip parked during the send produces "… ".
  - A manual send produces no prefix and no window.
  - `cancelDraft`, `exit` and a failed send clear the mark.
  - The spoken reply of the first half is dropped when the continuation arms (existing epoch
    rule; assert it).
- `app-state.service.spec.ts`: new default, minimum and clamp, the migration of a stored 4000,
  and an explicit 4 s kept after the marker.
- `command-center-voice.service.spec.ts`: the derived window for 1500 (200) and 1000 (endpoint
  1000, window 0).
- `voice-config.component.spec.ts`: half-second display and save.
- Checks: `npm run verify -- --related -p live-voice,core,command-center,chat`, lint and
  typecheck for the same projects, and `typecheck-templates` for the webview. An Electron visual
  check of the slider in both themes is required (template change).

## Risks (PR 1)

- The first half of a split thought can start work before its continuation arrives. Guards:
  the open-clause hold, the dropped first reply, and the "…" mark that the agent reads. The full
  fix is in the next release: turn end from the words, and answer-first-then-delegate.
- A user who saved exactly 4 s keeps it only by choosing it again after the update.
- The ellipsis is visible in the chat message (intended: it shows the merge).

---

# Next release (unchanged plan, renumbered)

PR 2 = G22 answer first, then delegate · PR 3a/3b = the former PR 1a/1b (turn end from words and
pause, speed preset, streaming speech) · PR 4 = G23 mic modes in the main chat. Details below.

## Causes (plain words)

1. **Fixed 4 s wait before every send (regression, 3b9b7b0ff3, 2026-12-21).** The continue window
   went from 600 ms to 2700 ms on top of the 1300 ms endpoint. Every message, even a short
   complete sentence, now waits 4.0 s after the user stops (measured). The lowest setting is 2 s.
   An open clause waits 6.5 s. Before 2026-12-19 the wait was about 1.1–1.9 s.
2. **Speech is spoken only at the end of the turn (never built).** The reply reaches text-to-speech
   at the terminal pulse. A turn with tools is silent until all tools finish. PR #2195 adds one
   opening block at the first tool start; text is still not spoken while the model writes, and a
   reply without tools still waits for the turn end.
3. **The agent does the work itself in its turn (never built as a rule).** The orchestrator rules
   say "delegate", not "answer, delegate, end the turn". While a turn runs, a new spoken message
   is queued behind it (a follow-up with only a toast), and its arrival drops the spoken answer of
   the running turn (`armTypedTurn` user bump; `replyGroupForTurn` returns null). The user talks,
   hears nothing, and the first answer is never spoken.
4. **Consent checks add failure points (side effect of 74c6d4a449, d86c8971fc, 7c504ede02).** With
   consent given, every clip passes. But each clip and each sentence makes one host request
   (`voice:getProviderConfig`). A failed read fails the clip, which stops hands-free auto-send;
   a failed read for speech output mutes replies for the session. A dismissed consent dialog
   pauses the microphone.
5. **Smaller losses.** Utterances under 250 ms ("لا", "no") are discarded; onset while the agent
   speaks needs 300 ms; the filler filter removes "mhm" (a yes); the echo filter can drop real
   words that repeat 5+ words (or 3–4 words covering 70%) of a recent agent sentence; a marked-tab change or `pagehide`
   ends voice.

Works today: barge-in. Audio stops 300 ms after speech onset (measured); real words cancel the
reply; the microphone keeps listening while a send runs.

## Targets (changed with reasons)

| Target | Now (main) | Plan | Reason for change |
|---|---|---|---|
| Question or known short answer sent | 4.0 s | ≤ 0.8 s (STT 400 ms) | as asked |
| Complete statement sent | 4.0 s | ≤ 1.0 s | STT puts a full stop on cut fragments, so a full stop alone needs 0.7 s of silence |
| No end mark (common in Arabic STT) | 4.0 s | ≤ 1.5 s | not provably complete |
| Unfinished clause | 6.5 s | waits for more speech, up to the preset hold | as asked |
| First audio, quick answer | about 7 s | ≤ 2.5 s | as asked |
| First audio, work turn | end of turn; 5.8 s with #2195 | ≤ 2.5 s | as asked |
| Barge-in, audio stops | 0.3 s | ≤ 0.3 s | keep |
| Speech lost | causes 4–5 | none silent: each loss is shown and spoken | as asked |

With a 1.2 s cloud STT every send target grows by about 0.8 s.

## PR 1a — G28 turn end, preset, consent (after #2195 is on main)

Write set: `libs/frontend/live-voice/src/lib/engine/*` (voice-session-loop, vad, pcm-capture,
open-clause, speech-echo, new `turn-end.ts`), `libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts`,
`libs/frontend/chat/src/lib/services/chat-voice/cloud-speech-consent.service.ts`,
`libs/frontend/core/src/lib/services/app-state.service.ts`,
`libs/frontend/chat/src/lib/settings/ptah-ai/voice-config.component.ts`, specs.

Scope gate: only Command Center hands-free uses the new turn end. Tap, push-to-talk and chat
live voice keep today's VAD path; specs prove that.

1. **Snapshot transcription at a short pause.** The clip stays open (hangover about 1000 ms).
   At 350 ms of silence `PcmCapture` hands out a snapshot of the utterance so far and STT runs
   on it. If speech resumes, the snapshot result is discarded and the clip continues. If silence
   holds, the snapshot transcript is the clip transcript (no second call). New bounds for this
   early point replace the 1000 ms endpoint clamp and the 2000 ms send-wait clamp for this mode.
   Required mechanics (re-check N1–N7 in `plan-review.md`):
   - `vad.ts` exposes `pause` (start of silence, with its time) and `resume` transitions inside
     an utterance. All class waits count from the pause time, not from VAD `end`.
   - `PcmCapture.snapshot()` encodes the open chunks without clearing them (split the WAV
     encoding out of `finishClip`; no worklet change).
   - A send adopts the snapshot: the open utterance is discarded, not ended, so no second clip
     or call; `autoFinishCheck` accepts an open utterance that holds an adopted snapshot; the
     VAD is reset so speech after the send starts a fresh utterance (no lost words).
   - A resume holds the send until it is confirmed (onset rule) and only then drops the
     snapshot; one noise frame does not drop it.
   - Snapshots pass the same echo, short-echo, noise and speech-cancel steps as clips
     (`clipOverGroup` recorded at the snapshot).
   - Races, each with a spec: STT slower than the hangover (VAD `end` adopts the request in
     flight), a newer snapshot supersedes an older one, snapshot failure falls back to the clip,
     VAD `discard`, a consent dialog opening mid-utterance.
2. **Turn end from words and pause** (`turn-end.ts`, pure, table-tested). Class wait, measured
   from capture end and checked after the transcript:
   - question mark, question word or known short answer: 0.7 s;
   - full stop / Arabic full stop, no open clause: 0.9 s;
   - no end mark: 1.4 s;
   - open clause (existing Arabic-aware `endsInOpenClause`): hold up to the preset maximum.
   The open-clause check runs first and overrides every faster class. Any confirmed resume
   cancels the send. Corpus spec: 60+ English, Arabic (Egyptian and MSA) and
   mixed transcripts, plus recorded cut fragments with an added full stop.
3. **Preset instead of seconds.** "Fast / Normal / Patient" scales the class waits (×0.8, ×1,
   ×1.6) and the open-clause hold (1.5 s, 2.5 s, 4.0 s). Migrate `commandCenterSendWaitMs`:
   ≤ 3 s → Fast, ≤ 5 s → Normal, else Patient. `releaseParkedClips` uses the class wait, not the
   old window.
4. **Short clips safe.** A 1–2 word clip captured while the agent speaks is dropped when its words
   all occur in the sentence being spoken (short-echo rule); otherwise it barges in. VAD minimum
   goes to 150 ms only in this mode; a transcript under 250 ms of audio is kept only when it is a
   known short answer (yes/no/لا/أيوه/تمام/خلاص), and then only as the whole draft. A short
   answer that also occurs in a sentence spoken in the last 2 s is treated as echo. The 300 ms
   playback onset stays (it is the barge-in target and the echo guard); a dropped short word
   while the agent speaks shows "Didn't catch that" instead of vanishing.
5. **Consent path never stalls listening.** Keep the provider-config read per clip (the privacy
   fence stays as it is). Add one retry on a transient read failure. Never mute the session on a
   transient failure: mute only on a real refusal. Never retry a declined consent.
6. **A failed clip.** Keep today's hold (no partial send: a missing clip can remove a "not").
   Retry STT once automatically; if it fails again, say "I missed part of that, please say it
   again" and keep the draft with Retry and Remove.
7. **Speech right after a send.** A clip that parks during the send is sent as the next draft;
   when the agent is still working the user hears "Noted." / "تمام." once.
8. **Cleanup.** New timers and snapshot requests are cleared in `exit`, `cancelDraft` and the
   voice-owner handover; specs for each.
9. **Timeline spec.** The Stage 1 measurement becomes a real spec with asserted budgets.

## PR 1b — G28 streaming speech and follow-up audio

1. **Speak while the model writes.** An open-block parser feeds the spoken block's streaming text
   into one persistent `SentenceChunker` per block. One speech group per block, with a sticky cut
   flag, so barge-in, Skip or a new send stop all later sentences of the block. The ledger stores
   per-block spoken offsets, so a reconnect or a turn-end call speaks only the rest. Replies
   without tools stream too. Command Center replays deltas that arrive before the turn is armed.
2. **Follow-up while a turn runs.** The user bump is deferred until the newer turn first speaks;
   the older turn's result is spoken if it ends first. Queued arms are covered; a spec proves that
   each queued follow-up gets its own terminal pulse.

## PR 2 — G22 answer first, then delegate (can start now; no voice engine files)

- `COMMAND_CENTER_ORCHESTRATOR_RULES`, built on #2195's opening-block prompt: the first output is
  one short spoken sentence (the answer, or what will happen). Work beyond the existing "about
  5" read-only lookups goes to `ptah_session_start` or `ptah_agent_spawn`; then end the turn.
  Never wait for a lane in the turn; report when its notice arrives (G21 owns single delivery).
  Before a costly delegation started from voice, read back the request in one sentence. This
  read-back is the guard against a misheard message.
- Main chat: a "Delegate first" switch per tab that applies the same rules and the backend
  delegate-first mode of TASK_2026_2604_e0c2 (in review; dependency).
- Measure voice turn length in the Command Center (target: median ≤ 8 s).

## PR 3 — G23 microphone modes in the main chat

Tap / push-to-talk / hands-free selector in the chat voice stage, the same `VoiceSessionLoop`,
the PR 1a preset and scope gate widened to chat. One voice owner app-wide stays (bd3c431675).

## Not built (judged)

- Taking back a message after send, and a spoken "cancel": both would abort agent work, which the
  voice loop must never do. PR 2 keeps turns short and adds the read-back; the Stop control stays.
- A cached consent read: the host fence checks only the provider ID; a same-ID endpoint change
  would be missed. The read stays per clip (a few ms locally).

## Verification

- Unit: `turn-end` corpus, timeline spec with budgets, scope-gate specs for tap, push-to-talk and
  chat live voice, cleanup specs.
- Electron visual check of the preset control, both themes.
- Final check by the user, by voice, in Arabic and English.

## Risks

- Faster sends cut more unfinished thoughts. Guards: snapshot use only after silence, class
  waits, corpus, the Patient preset.
- Arabic STT punctuation varies by provider; "no end mark" is never treated as complete.
- Snapshot STT adds calls when the user pauses and goes on (about 1.3–2× calls; cost with a cloud
  STT provider; decision Q1).
- Streaming speech adds synthesis calls per turn (same total characters).
