# Plan review: G28

**Verdict: REVISE.** Causes 1-4 hold. PR 1 cannot reach its send target as written. 3 blockers, 7 major, 1 minor.

Paths: `E/` = `libs/frontend/live-voice/src/lib/engine/`, `loop` = `E/voice-session-loop.ts`, `app-state` = `libs/frontend/core/src/lib/services/app-state.service.ts`.

## Causes

1-4 are consistent with the code. Cause 5 has one error (finding 11).

## Findings

1. **Blocker: a 450 ms endpoint is clamped to 1000 ms.** `app-state:148-160` (minimum 1000); `E/vad.ts` `setSilenceHangoverMs` applies the clamp. The send wait has a 2000 ms minimum (`app-state:181-190`), and `command-center-voice.service.ts:260-268` derives the continue window from both.
   Change: add new early-endpoint bounds and replace that effect. The class wait must be measured from capture end and evaluated after STT, not set as a fixed timer (`loop:1353`). `OPEN_CLAUSE_HOLD_MAX_MS = 2500` (`loop:122`) must follow the preset.

2. **Blocker: the budget does not add up.** STT starts only after the clip ends (`loop` `onCaptureClip`), so 450 + 400 = 850 ms, already over the 800 ms target.
   Change: use a 300-350 ms speculative point, or set the target to 1.0 s. Budget each stage in the timeline spec.

3. **Blocker: punctuation from a fragment does not mean "complete".** Each clip is transcribed alone, so STT often adds a full stop to a cut fragment. `E/open-clause.ts` documents this. A 450 ms mid-thought pause then sends half a request. The rest becomes a follow-up, after the agent may already have delegated.
   Short clips also hurt Arabic and language detection.
   Change: keep the clip open (hangover about 1000 ms) and transcribe a snapshot speculatively at the short pause. Use the result only if silence persists; otherwise discard it. Early closing costs as many STT calls. Require terminal punctuation plus a longer minimum wait (about 700 ms) before "complete", and test recorded fragments.

4. **Major: short clips defeat the echo filter and change other modes.**
   - `E/speech-echo.ts` never matches fewer than 3 words. Short echoes of streamed replies, or of the new "تمام" status, would cancel speech and be sent.
   - The VAD endpoint also drives tap and push-to-talk. A separate clip containing only "خلاص" or "send it" fires the end phrase (`splitNarrationEndPhrase`).
   - Chat live voice runs the same loop (`chat-voice-session.ts:45`).

   Change: gate early turn end to Command Center hands-free, add short-echo handling, and add tap, push-to-talk and chat specs.

5. **Major: per-sentence streaming does not fit #2195.**
   - Each `speakOpening` call takes a new attempt. Skip or barge-in invalidates only up to the current attempt (`E/tts-playback-queue.ts` `invalidate`), so later sentences still play.
   - `OpeningLedger` and `onTurnBoundary(…, alreadySpoken)` compare whole blocks. A partly spoken block is replayed.
   - `spokenBlocks` excludes open blocks.
   - A reply without tools has one block, and `liveOpenings` requires a `tool_start`. "The closing block still waits" leaves quick answers at turn end.
   - Command Center arms the turn only after the send RPC resolves (`command-center-voice.service.ts:682`).

   Change: specify one group per block with a sticky cut flag, per-block ledger offsets, an open-block parser, no-tool streaming and pre-arm delta replay.

6. **Major: caching consent is safe only with invalidation.** The host refuses a mismatched `expectedProviderId` (`voice-rpc.handlers.ts:487-497`, `891-899`), so a stale cache does not send to another provider ID. But `sendSpeech` retries by calling `ask` again, which would return the same stale cache three times and fail. I found no provider-changed push event.
   Change: drop the cache on `VOICE_PROVIDER_CHANGED`, on in-app settings saves and at voice start. Never cache failures or refusals. The fence checks only the ID, so cover same-ID endpoint changes too, or keep the read and only add the retry.

7. **Major: "send the rest of the draft" sends a damaged instruction.** A missing middle clip can remove a "not". The current rule holds the draft (`loop` `runFinish`, `auto && failedNow.size > 0`).
   Change: keep it. Retry once, then speak "I missed part of that". Never retry a declined consent.

8. **Major: the follow-up rule is unspecified.** A `user` arm bumps the epoch and invalidates queued audio at once, so "speak the older closing block" contradicts "keep the supersede rule".
   Change: defer the bump until the newer turn first speaks, and cover queued arms. Verify that a queued follow-up gets its own terminal pulse.

9. **Major: short words and spoken stop will not work as described.** `minUtteranceMs` 250 discards before any transcript exists, and playback onset needs 300 ms, so a short "stop" never starts a clip. Lowering both adds noise clips and STT hallucinations that fast send would submit.
   Change: lower the VAD minimum to 150 ms, drop unknown sub-250 ms transcripts, and treat stop words as commands only when they are the whole draft. State the playback-onset choice.

10. **Major: step 7 contradicts "the voice loop must not abort agent work".** A coordinator stop after a follow-up can abort the earlier running turn.
    Change: drop step 7 from PR 1; the existing Stop control remains.

11. **Minor:** "اه" is already kept (`ARABIC_FILLER` in `E/transcript-noise.ts` does not match it). Echo dropping needs 5+ words or 70% of a sentence, not just 3+.

## Other states

Faster sends park more clips during submit, and `releaseParkedClips` uses the old fixed window. Speech resuming after dispatch needs a spoken outcome. The new timers and speculative requests must be cleared in `exit`, `cancelDraft` and handover.

## PR split

PR 2 and PR 3 are sound. Split PR 1, after #2195 merges:
- **1a:** turn end, preset, consent retry, timeline spec.
- **1b:** streaming speech and follow-up audio.

Move step 7 later and reduce step 6 to short answers. PR 2 should build on #2195's opening-block prompt and reconcile "two lookups" with the existing "about 5" rule (`libs/frontend/chat-state/src/lib/command-center-persona.ts:12`). 

## Re-check of revision 2

**Verdict: REVISE.** `loop` = `E/voice-session-loop.ts`.

1. Partly: new bounds and waits; "from capture end" is undefined with the clip still open (N1).
2. Resolved: max(700, 350+400) = 750 ms, if counted from speech end.
3. Resolved: clip stays open, full stop waits 0.9 s, recorded fragments tested.
4. Partly: scope gate and short-echo rule added; a late echo of "تمام" (also a known answer) is uncovered.
5. Resolved: PR 1b covers every listed gap.
6. Resolved: no cache; one retry.
7. Resolved: hold kept.
8. Resolved: bump deferred, queued arms covered.
9. Partly: playback onset (300 ms) unaddressed; a short "stop/وقف" is dropped silently.
10. Resolved: step dropped.
11. Partly: cause 5 still omits the 70% echo rule.

**Snapshot feasibility: yes.** `PcmCapture.chunks` holds the open utterance. Extract the WAV encoding from `finishClip` without clearing; no worklet change. **≤ 0.8 s: yes, about 50 ms spare**, only if timed from the last speech frame.

### New defects
- **N1 Blocker: "capture end" today is VAD `end`** (`loop:1286-1290`), at 1000 ms: a question would send at 1.7 s. Define it as silence start; `vad.ts` must expose it.
- **N2 Blocker: sending at 0.7/0.9 s closes an open utterance.** `closeUtterance` (`loop:1631-1648`) calls `endUtterance`, so the final clip is transcribed again and appended: duplicate text, second call. `autoFinishCheck` also refuses while `utteranceOpen`. Adopt the snapshot and discard the capture.
- **N3 Blocker: speech lost after an early close.** The VAD is not reset, so speech resuming before 1000 ms emits no `start`, and its later `end` is ignored (`loop:1287`). Reset the VAD.
- **N4 Major: no resume signal.** Inside an utterance `vad.ts` emits nothing and `isOnsetPending` is false. "Speech onset cancels the send" cannot work. Add pause/resume transitions; hold the send while resume is unconfirmed, without letting one noise frame discard the snapshot.
- **N5 Major: snapshot bypasses echo handling.** `clipOverGroup` is set only for final clips (`loop:1313`). Apply echo, short-echo, noise filter and speech cancel to snapshots.
- **N6 Moderate: unspecified races.** STT slower than 1000 ms (VAD `end` must adopt the in-flight request), stale snapshots after several pauses, snapshot failure or `discard`, consent dialog opening mid-utterance.
- **N7 Moderate:** question-word and known-answer classes (0.7 s) must yield to the open-clause check; only the full-stop line says so.

## PR 1 review

**Verdict: REVISE.** The shorter wait is sound. The continuation merge is not implementable as written. Static only. `loop` = `voice-session-loop.ts`, `service` = `command-center-voice.service.ts`.

1. **Blocker: a generation is not a draft.** A successful send calls `clearAccepted` (`loop:1791-1793`), which changes only `revision`; only `reset` starts a generation (`narration-draft.ts`). A per-generation mark would prefix later, unrelated messages. Change: keep a loop flag set at clip-add, consumed at every send, and cleared when the draft empties, and in `cancelDraft`, `exit`, `setMicMode` and pause.

2. **Blocker: a Codex follow-up can silence replies.** A busy Codex session steers the text into the running turn (`codex-chat-adapter.ts:1429-1431`; Command Center sends no `queueIntent`). One terminal pulse then serves two armed turns. The first arm takes it and is stale (`loop:928`), so nothing is spoken. The second arm never gets `graceEligible` (`service:399-429`) and takes the next turn's pulse, so later replies stay off by one. The path exists today; PR 1 makes it routine. Change: collapse the arms when a send joins the running turn, with a test. Claude holds one message per turn (`session-stream-pump.service.ts:234-237`) and is fine. Other runtimes unchecked.

3. **Major: the "sent" moment misses speech.** `sentAt` exists only after `submitDraft` resolves (`loop:1763`). Speech that starts during the send and closes after it is neither parked nor after a mark. VAD also confirms 120/300 ms late. Change: record dispatch time; continuation = onset between dispatch and resolve + 2500 ms. Apply it to parked clips only when the result is `sent` (`releaseParkedClips` also runs for failed, refused and answered, `loop:1803`).

4. **Major: noise leaves the mark behind.** A cough or echo inside the window that filters to empty (`loop:1413`, `removeClip`) must not mark the next real message. Covered by item 1 only if the flag follows surviving text.

5. **Major: the prefix can answer a question.** If the first turn has asked a question meanwhile, `submitDraft` sends the text as the answer (`service:575-577`), "… " included. Change: pass a `continuation` flag to the port and prefix only on the `sendCommand` path. This also keeps the draft clean, so retry cannot double-prefix.

6. **Major (verify): new conversation.** Until `claudeSessionId` is bound, a second send calls `chat:start` again (`message-sender.service.ts`, `send`; `isStartPending` covers only timed-out starts). Reachable now. Test it, or hold the continuation until the id exists.

7. **Major: the timing table is wrong for open clauses.** The hold starts after the window and after STT settles (`loop:1406`, `1419`). The formula is max(endpoint+window, endpoint+STT)+2000: 3.7 s local and 4.5 s cloud at default (not 3.5), 3.4 s at minimum with local STT (not 3.0). Fix the table and the "at most wait + 2000" test. The 1.7 s figure is right.

8. **Minor: drop the migration.** Only the slider writes the key (`voice-config.component.ts:331-333`; `app-state.service.ts:1425`). A default user has nothing stored, so a stored 4000 was chosen or restored by Undo. Keep it; no marker.

9. **Minor: claims.** "One answer to the whole thought" is two turns, and the first may already have run tools. The user arm does drop the first reply (`loop:862-872`, `925-930`), playing audio included.

**Scope facts:** true. Only Command Center calls `setMicMode`; `min(endpoint, wait)` makes 1.0 s literal (`service:263-266`); tap, PTT and chat are unaffected.

**Missing tests:** second send has no prefix; onset during the send; noise-only continuation; pending question; `answered`/`refused` with parked clips; `setMicMode` and handover clear the flag; Codex steer; new session. Update the old 4000/2000/2700 assertions.

**Ship advice:** items 1-3 block the merge feature. The wait change alone, without the merge, splits messages more often, so fix both or keep a higher default.
