# TASK_2026_2685_0aac — Make hands-free voice a fast two-way conversation (G28)

Program goal G28. Covers G22 (delegate-first voice agent) and G23 (mic modes in the main chat)
as later pull requests. Depends on PR #2195 (G20, opening sentence before tools). G21 (one
notice per lane event) is out of scope.

## User report (2026-12-29)

Hands-free mode "does not work as I expect at all". Wanted: a two-way conversation; the agent
answers quickly, responds first, stays with the user and delegates the work.

## Stage 1 — measured engine timeline

Method: a temporary spec (not committed; kept at `.ptah/tmp/g28-timeline.tmp.spec.ts`) drives
the real `EnergyVad` and `VoiceSessionLoop` on Jest fake timers with 20 ms frames, a fake STT
delay (400 ms or 1200 ms) and a fake TTS delay (300 ms). Times are from the last loud frame.

| History point | Endpoint + window | Complete sentence sent | Open clause sent |
|---|---|---|---|
| Before 2026-12-19 (286d5a467b) | 700 ms + 0 | about 1.1–1.9 s (computed; the current clamp has a 1.0 s minimum, measured 1.4–2.2 s) | +2.5 s hold |
| 2026-12-19 → 2026-12-21 | 1300 + 600 | 1.9 s (STT 400) / 2.5 s (STT 1200) | 4.4 / 5.0 s |
| main since 3b9b7b0ff3 (default 4 s) | 1300 + 2700 | 4.0 s (both STT cases; STT runs inside the window) | 6.5 s |
| main, lowest setting 2 s | 1300 + 700 | 2.0 / 2.5 s | 4.5 / 5.0 s |

Barge-in (measured): the agent's audio stops 300 ms after speech onset (the VAD's playback
onset confirmation, `DEFAULT_PLAYBACK_START_MS`), through `updateCaptureHold` →
`TtsPlaybackQueue.setCaptureHold`. Real words then cancel the reply group after STT.

After the send (not in the engine; from code reading, PR #2195 study):
- main: assistant text reaches TTS only at turn end (`lastTerminalPulseByTab` →
  `onTurnBoundary`). First audio = whole turn (all tools) + one synthesis round trip.
- main + #2195: first audio = first root `tool_start` after a complete opening block + one
  synthesis round trip. Replies without tools are still spoken at turn end. No streaming
  sentence by sentence.

## Stage 1 — lost or late speech (code reading, not run)

| State | Result | Mechanism |
|---|---|---|
| Agent thinking / tools running | late | sent as a follow-up (`chat:continue`), runs after the turn; the user arm drops the running turn's spoken answer (`armTypedTurn`, `replyGroupForTurn`) |
| Agent speaking | heard | barge-in: 300 ms onset, capture hold stops audio, real words cancel the group |
| Utterance < 250 ms | lost | VAD `minUtteranceMs` discard |
| Send in flight | late | clip parks in `SubmitWindow`, next draft |
| Consent dialog open | late | each clip waits; dismiss pauses the mic (`closeRefusedMic`) |
| Provider-config read fails | stalls | clip fails, hands-free auto-send refuses a draft with a failed clip; TTS path mutes the session |
| STT fails | stalls | draft waits for Retry/Remove |
| Marked tab change, workspace switch, `pagehide` | lost | `endVoice()` |
| Route left, window hidden or blurred | heard | no hands-free handling (OS-level not verified) |
| Echo filter | can be lost | 5+ words, or 3–4 words covering 70%, matching a recent agent sentence |
| Filler filter | can be lost | "mhm" removed, repeats collapsed |

Consent grant (63df7da485, 0737320c9d, d86c8971fc, 7c504ede02, 74c6d4a449): with consent
given every clip passes; one host request (`voice:getProviderConfig`) per clip and per sentence.

## Program phases

| Phase | Task | Branch / PR | State |
|---|---|---|---|
| PR 1a: turn end by class, consent retry, preset, D52 cloud snapshots, the two #2195 follow-ups (release) | TASK_2026_2687_edc7 | feat/voice-turn-end (#2195 head ac1ce5640e merged in) | reviewed and verified locally; waits for the parent's scan before the first push |
| PR 2: G22 answer first, then delegate | TASK_2026_2688_0938 | feat/voice-two-way | reviewed and verified locally; waits for the parent's scan before the first push |
| PR 1b: streaming speech, follow-up audio, short words | — | — | planned |
| PR 3: G23 mic modes in the main chat | — | — | planned |

Decision 2026-12-29 (parent): the simple release PR 1 of plan revision 4 (a shorter fixed
wait plus a "…" continuation merge) is replaced by PR 1a. Its review (plan-review.md, "PR 1
review") found that the continuation merge cannot be implemented as written. Findings 2
(a Codex steer can silence replies when two arms share one pulse) and 6 (a second
`chat:start` before the session id is bound) are real today and become more frequent with
faster sends. They are tracked for PR 1b.

## Stage 2

Plan: `implementation-plan.md` (revision 3). Reviews: `plan-review.md`. Report page:
`.ptah/tmp/g28-voice-report.html` (git-ignored).
