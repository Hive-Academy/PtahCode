# Code Logic Review — `TASK_2026_2687_edc7`

**Verdict: REVISE** (1 blocker, 4 major, 4 minor). Score 4/10. Confidence: high on 1-3.

`loop` = `libs/frontend/live-voice/src/lib/engine/voice-session-loop.ts`.

## Findings

1. **Blocker: a short word after a pause is silently dropped.** `vad.ts:138-148,172`, `loop:1800-1833`, `loop:1507-1513`.
   - After `pause`, a burst shorter than the onset (120 ms, or 300 ms during playback) emits no `resume`. `pausedSince` stays set, so the next silence emits no new `pause`.
   - The earlier snapshot stays valid. It is adopted at the class wait, or by the clip at VAD `end`, and the audio holding the word is discarded or never transcribed. Main transcribed it.
   - I confirmed this with the real `EnergyVad`: speech, 400 ms silence, a word (100 ms, or 280 ms in playback mode), silence. The only transitions were `start`, `pause`, `end`.
   - "Delete it… no" can send "Delete it". Speech broken into short bursts, or below the threshold, behaves the same, and `ONSET_DEFER_MAX_MS` eventually lets the send through.
   - Fix: on any active frame while paused, mark the pause dirty. When silence returns without a confirmed resume, cancel the snapshot and emit a fresh `pause` with the new start time. While dirty, never adopt at VAD `end`.

2. **Major: handover loses an utterance whose clip adopted a pending snapshot.** `loop:1612-1620, 1665, 1908-1933, 1945-1947`.
   - Sequence: VAD `end`, snapshot still in flight, then `exit({keepDraft:true})`.
   - The snapshot scope fails on `exits` and `captureEpoch`, so its good result is rejected. The fallback scope fails too (`!active`), and `dropUnsentClip` removes the clip.
   - On main, a clip already in transcription fills its slot after handover.
   - Fix: once a snapshot is adopted, validate it like a clip request (retained clip, generation, owner), not by `captureEpoch` or the pause state. Start the transcribe `exits` baseline accordingly.

3. **Major: the class comes from the first word of the whole draft.** `loop:1692-1697`, `turn-end.ts:91-101`.
   - "Can you check the login" + pause + "and also the part about" is held only if the tail is a known open word. Otherwise every later unpunctuated segment is `question` (700 ms) instead of `none` (1400 ms).
   - Fix: classify the last sentence or segment, and apply the question-word rule only when that segment has no earlier segments before it.
   - Related: at `loop:2024` the raw tail of whichever clip settled last is appended, even if it is not last in the draft. This can hide an open ending.

4. **Major (spec-level, needs a parent decision): common openers cut messages early.** `turn-end.ts:34-73`.
   - `من فضلك …` ("please …"), `من الملف ده …`, "Do the refactor…", "When the tests pass…" and "Is…" fragments are all `question`. Arabic STT often gives no punctuation, so they send after 700 ms.
   - The list follows the spec, but the result contradicts its "must not be cut in two" goal.
   - Fix: drop `من`, `do` and `when` from the first-word rule, or require a `?` for them. Add corpus cases.
   - A full stop that STT adds to a fragment gives 900 ms unless the last word is a strong open word. That is accepted by the spec; note it for measurement.

5. **Major (privacy/cost, D2): the snapshot gate reads cached readiness.** `loop:1493, 1580, 1628-1636`.
   - `provider()` is refreshed only at `open()` and loop start. The send itself reads the current config in the consent service.
   - If STT changes to cloud during a session, snapshots go to the cloud, with an extra billed call on each pause.
   - Fix: in the snapshot's `beforeSendClip` wrapper, return `'cancelled'` unless `answer.providerId === 'local'`. Test with stale `local` state and a cloud grant.

6. **Minor: a cough after a trailing comma loses the open-clause hold.** `loop:1718-1720`. `rearmAutoFinish` classifies cleaned text, which has lost the comma. It also passes the draft as both `existing` and tail, which duplicates it. Fix: keep the last raw tail and pass that.

7. **Minor: a successful Retry of a failed clip now auto-sends at once.** `loop:2010-2025`. The anchor is old, so the delay is 0. Fix: do not schedule from `retryClip`, or anchor at the retry time.

8. **Minor: the snapshot path does not check the earlier clips.** `loop:1759-1766`. `startFinish` settles them, so order is kept. The class, however, is computed without their text. Fix: require no in-flight clips before scheduling.

9. **Minor: test gaps.**
   - `turn-end-timing.spec.ts:174-193` mocks `discardUtterance` as a no-op (no `onClip(null)`) and `snapshot` as a constant.
   - No test covers a sub-onset resume, handover with an adopted snapshot, or a stale provider.
   - The old 4 s default and default-window assertions were replaced with class-wait ones. That matches the change, but `DEFAULT_CONTINUE_WINDOW_MS` is now a fallback that no production path or default-value test covers.

## Checked with no defect found

- Consent retry is bounded to two reads, a declined consent is not retried, and only `declined` mutes.
- Tap and push-to-talk are gated off from pause handling. Barge-in `start` still needs 300 ms.
- `exit`, `cancelDraft`, `setMicMode` and `pauseListening` clear the snapshot timer and the active snapshot.
- A late snapshot after a confirmed resume is dropped.
- A refused send sets `sendError`, so it is not re-sent automatically.

## Verification

`turn-end-timing.spec.ts` and `voice-session-loop.spec.ts`: 241 of 241 passed. These tests do not cover findings 1, 2 or 5. Findings 2-8 come from code reading. I did not run lint or typecheck, and did not test on a real microphone.

## Re-review of fixes

**Verdict: APPROVE** (0 blocker, 0 major, 2 moderate, 2 minor). Score 7/10. All 9 findings are resolved. 382 of 382 tests passed in 5 focused specs. I ran no lint or typecheck and no real microphone test.

`loop` = `voice-session-loop.ts`; `timing` = `turn-end-timing.spec.ts`.

| # | Status | Code | Proof |
|---|---|---|---|
| 1 short word after pause | Resolved | `vad.ts` dirty pause; `loop:1432-1438,1523` | `timing:649,681` count the word's samples |
| 2 handover | Resolved | `loop:1632-1640,1697-1705` | `timing:718` |
| 3 last segment | Resolved | `classifyDraftSegments`; `loop:1731-1753` | `timing:747`, `voice-session-loop.spec.ts:1239` |
| 4 question words (D6) | Resolved | `turn-end.ts` word sets match D6 | `turn-end.spec.ts` corpus |
| 5 live provider check | Resolved | `loop:1656-1666` | `timing:774` (no declined case, see N1) |
| 6 trailing comma | Resolved | `loop:1772-1775` | loop spec `:1260` |
| 7 retry auto-send | Resolved | `loop:2012` | loop spec `:1275` |
| 8 earlier clips | Resolved | `loop:1720,1822` | loop spec `:1296` |
| 9 test gaps | Resolved | `timing:212-227` | loop spec `:1346` |

### New findings (from code reading, not reproduced)

- **N1, Moderate: a declined consent on a snapshot drops the open utterance.** `loop:1674-1676,2183-2185`. Cached state says `local`, the live provider is cloud, and the user declines at pause + 350 ms. `closeRefusedMic` discards the open utterance, so no failed clip with Retry remains. The clip path keeps one. Fix: in the snapshot path, treat a non-local answer, including `declined`, as "no snapshot", and let the clip path ask.
- **N2, Moderate: a draft can stay unsent after Retry.** `loop:2012,2018`. While a retried clip is in flight, a newer clip settles first and skips scheduling because another clip is in flight. The retry then skips because `fromRetry` is set. The text stays visible, and the user must send it. Fix: skip only when no newer clip settled during the retry. A narrower form: two parked clips with finished adopted snapshots can resume in adjacent microtasks, and each still sees the other in `inFlight`.
- **N3, Minor: most hands-free loop tests use a path production no longer takes.** The harness defaults to `continueWindowMs: 0` (`voice-session-loop.spec.ts:145`). Command Center sets no continue window now, so the explicit-window branches (`loop:1543,1906-1919,2299`) are legacy. Remove them in a follow-up, or move the tests to class waits.
- **N4, Minor: residual audio risk.** A trailing word below the VAD threshold is discarded when the snapshot is sent (`loop:1888`). `main` kept it in the clip. Check on a real microphone. The timing mocks reply by microtask and have no pre-roll, so they do not cover worklet message delay.

### Checked with no defect found

- **Dirty pause:** a dirty snapshot is never adopted or sent (`loop:1523,1820`), and a new one covers the whole utterance. I found no duplicate send; the `null` clip from the discard arrives while the mic state is `sending`.
- **Out-of-order clips:** classification follows draft order.
- **Tap and push-to-talk:** pause handling and snapshots require `hands-free` (`loop:1434,1492,1589`).
- **#2195 opening speech:** `speakOpening` is unchanged. An `unknown` consent read now offers Retry instead of muting, and `dropFailedOpenings` clears that toast at turn end.

## Review of N1/N2 fixes

**Verdict: APPROVE.** No Blocking, Serious or Moderate defects. N1 and N2 are fixed. The two focused specs pass (255/255). Paths below are in `libs/frontend/live-voice/src/lib/engine/`.

- **Sending mid-transcription: not found.** Open-utterance sends require `pendingClips === 0`; closed-utterance sends and `runFinish` also await `settleInFlight`.
- **Double schedule: not found.** `scheduleAutoFinish` first clears the timer and microtask token; `startFinish` reuses `completion`.
- **Stranding:** snapshot-pending and adjacent-settlement orders schedule correctly. Failed clips and `sendError` deliberately wait for the user.
- **N1:** the utterance is kept, and no audio goes out without a local grant.

**M1 (Minor): a declined question can be asked again.** `voice-session-loop.ts:1656-1672`. When cached state says local but the provider is really cloud, the snapshot can show the consent dialog. After "decline", VAD end asks again (the new tests expect two calls). A resumed utterance can also be asked at its next pause. Consent is never bypassed.
Fix: remember the explicit `'declined'` on the snapshot; when the clip adopts it, apply the declined handling without asking again, and take no further snapshots for that utterance.

**M2 (Minor, not introduced by these fixes): a settled draft can stay unsent.** `voice-session-loop.ts:2004-2025` and the failed-transcript return in `transcribe`. If the last pending clip is dropped (`cancelled`), or was removed by the user and then fails, these early returns schedule nothing. A sibling that settled earlier skipped because `pendingClips` was 1. Manual send still works.
Fix: call `rearmAutoFinish()` after these exits, when no failed clip or `sendError` remains.

**M3 (Minor):** `voice-session-loop.ts:2084-2087`. A newer noise clip that settles empty during a Retry also increments `nonRetrySettledSeq`, so the retried text then auto-sends.
Fix, if unwanted: increment only when `text` is non-empty.

Residual uncertainty: the M1 and M2 paths were traced in code, not reproduced by a test.
