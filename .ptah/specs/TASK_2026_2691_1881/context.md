# TASK_2026_2691_1881 — G28 PR 1b: speak while the model writes

Program: TASK_2026_2685_0aac (plan: `implementation-plan.md` "PR 1b", review: `plan-review.md`).
Branch `feat/voice-streaming-speech`, from PR 1a head f8fe1d037d (`feat/voice-turn-end`, which
contains #2195 head ac1ce5640e). Local only until the parent says so; stop before the first push.

## Problem

- Speech reaches text-to-speech only at an opening block (first tool start, #2195) and at the
  terminal pulse. Text is not spoken while the model writes; a reply without tools waits for
  the whole turn; a block written mid-turn (for example a read-back before a costly delegation,
  G22) is not spoken before that delegation.
- A spoken message while a turn runs is queued; its `user` arm bumps the epoch at once and drops
  the spoken answer of the running turn (`armTypedTurn`, `replyGroupForTurn`).
- Utterances under 250 ms ("لا", "no") are discarded by `minUtteranceMs` before STT, and
  playback onset needs 300 ms, so a short "stop / وقف" is dropped silently (review finding 9,
  moved here from PR 1a).
- Review finding 2 (PR 1 review): a busy Codex session steers a follow-up into the running turn
  (`codex-chat-adapter.ts`, Command Center sends no `queueIntent`). One terminal pulse then
  serves two armed turns: the first arm takes it and is stale, nothing is spoken; the second
  arm takes the next turn's pulse, so later replies stay off by one.
- Review finding 6: until `claudeSessionId` is bound, a second send calls `chat:start` again
  (`message-sender.service.ts` `send`; `isStartPending` covers only timed-out starts).

## Spec

1. **Speak while the model writes.** An open-block parser feeds the spoken block's streaming
   text into one persistent `SentenceChunker` per block. One speech group per block, with a
   sticky cut flag, so barge-in, Skip or a new send stop all later sentences of the block. The
   ledger stores per-block spoken offsets, so a reconnect or the turn-end call speaks only the
   rest. Replies without tools stream too; a mid-turn block is spoken when it closes. Command
   Center replays deltas that arrive before the turn is armed. Use the authored-block rule
   (`authoredSpokenDirectives`, spoken-text.ts) for every block decision.
2. **Follow-up while a turn runs.** The `user` bump is deferred until the newer turn first
   speaks; the older turn's result is spoken if it ends first. Queued arms are covered; a spec
   proves that each queued follow-up gets its own terminal pulse.
3. **Codex steer (finding 2).** When a send joins the running turn (steer), collapse the arms so
   one pulse serves one arm and nothing goes off by one. Claude holds one message per turn and
   is unchanged; check other runtimes and record the result.
4. **Second `chat:start` (finding 6).** A send while a new conversation's start is pending and
   no session id is bound must not start a second conversation: hold it as a follow-up of the
   pending start (or refuse with a visible notice), never lose it.
5. **Short words.** A short utterance ("no", "stop", "لا", "وقف") is not dropped silently.
   Lower the bars only where the echo and noise guards still hold (review finding 4/9): a short
   clip during agent speech must not cut audio on an echo; a dropped clip is shown.

## Rules

- Failing tests first: each batch starts with specs that fail on f8fe1d037d, then the fix.
- Scope gate from PR 1a stays: tap, push-to-talk and chat live voice keep their paths unless a
  spec proves the change for them.
- Lanes: at most 2 at a time, `permission: 'yolo'`, antigravity (never an API-key lane), a named
  write set, no git/nx/PR commands, focused jest under `node scripts/verify.mjs --exec`.

## Batches

| Batch | Scope                               | Write set (main files)                                                                                | State    |
| ----- | ----------------------------------- | ----------------------------------------------------------------------------------------------------- | -------- |
| B1    | finding 6 (second chat:start)       | chat `message-sender.service.ts` + spec                                                               | planned  |
| B2    | finding 2 (Codex steer arms)        | command-center `command-center-voice.service.ts`, live-voice `voice-session-loop.ts` arm code + specs | planned  |
| B3    | follow-up bump deferral (spec 2)    | live-voice loop arms + specs                                                                          | after B2 |
| B4    | streaming speech per block (spec 1) | live-voice `spoken-text.ts`, `live-opening.ts`, loop, chat-voice registry + specs                     | after B2 |
| B5    | short words (spec 5)                | live-voice `vad.ts`, loop + specs                                                                     | after B4 |

## Status

- 2026-12-29: worktree and task created; spec written.
- B2 run 1 (uncommitted): runtime check corrected finding 2. A plain Command Center
  `chat:continue` to a busy Codex, Pi or Antigravity session is refused (CODEX_BUSY /
  PROVIDER_SESSION_BUSY); the spoken message stays a failed draft, so voice never steers and the
  user cannot talk to a busy agent on those runtimes. Steering happens only via
  `chat:queued-steer` (stream: `promptBoundary: 'steered'`). Claude and Ptah CLI enqueue one
  message per turn. Review REQUEST CHANGES; revision brief: queue a voice send as a next-turn
  follow-up while the turn runs, tie the steer collapse to the arm's own message id, fix the
  epoch with several queued turns. Pre-existing, to check after B1: on a busy refusal the sender
  calls markLoaded/markTabIdle while the backend turn still runs (12 s grace may drop A's reply).
- B1 revision: one owner (FollowUpQueueService); PendingStartQueue deleted. Re-review: blocker
  gone; minors (duplicate restored image ids, null bridge → second chat:start) in round 3.
  Two coordinator findings go to B2's next round (session-coordinator.ts is B2's file):
  (a) the coordinator calls submitQueuedFollowUp directly on a bound running tab and can overtake
  held items: use send/enqueue whenever hasPendingForView; (b) `send` now returns
  `{ success: true, queued }` on a bound tab with pending follow-ups even when idle: the
  coordinator must read `result.queued.clientMessageId` (queuedIdHolder) instead of treating it
  as a plain running send.
- B2 revision delivered (`lane-b2-rev.md`, uncommitted): voice follow-ups on a busy runtime no
  longer fail (before-fix test failed 'failed' vs 'sent'); steer collapse is tied to the arm's
  clientMessageId; epoch fixed for several queued turns; late steer retires the promoted turn;
  incremental cursor. BUT session-coordinator.ts builds QueuedFollowUpStore entries by hand and
  calls `submitQueuedFollowUp` itself: a second queue owner, against B1's single-owner design
  (and the B1 re-review major 1). Written against the deleted PendingStartQueue.

## Decision D1 (coordinator, 2026-12-29): one queue owner for every follow-up

`FollowUpQueueService` owns every queued or held message, composer and Command Center alike.

- Chat (B1 lane, next round): `FollowUpQueueService.enqueue` accepts the Command Center
  `ownerToken` (so the Command Center send lock does not hold the entry) and
  `commandCenterStatusContext`; `MessageSenderService.send` on a bound tab whose turn is running
  (or with pending follow-ups) enqueues and returns `{ success: true, queued }` promptly.
- Command Center (B2 lane, after the chat round): `session-coordinator.ts` drops its manual
  QueuedFollowUpStore entries and direct `submitQueuedFollowUp`; it calls `sender.send` and reads
  `result.queued.clientMessageId` for the voice arm (queuedIdHolder / `queuedMessageIdFor`).
  Keep B2's loop changes (clientMessageId-tied collapse, epoch fix, late steer, cursor) and the
  busy-refusal fallback only if a busy race can still reach a plain `chat:continue`.
- Then one independent review of B1+B2 together, the inner loop, cheap-checks
  (`/home/<user>/projects/PtahCode/.ptah/tmp/front-desk/cheap-checks.sh <worktree>`), and two
  commits. Merge W2 a493702f84 (ui-class fix) into this branch when no lane runs.

## Review of B1+B2 (REQUEST CHANGES) and fix round

- Findings: Major 1 (failed/withdrawn queued voice follow-up keeps its arm), Major 2 (Command
  Center message that fails after queueing vanishes), minors 3-7, plus one failing
  command-center integration test (`delegation-and-status.spec.ts:23`).
- Fix lanes (2026-12-29): chat lane (minors 4, 5, 6, Major 2 queue side, minor 7) writes
  `lane-chat-fix.md`; command-center lane (Majors 1, 2, minor 3, integration test) writes
  `lane-cc-fix.md`. Then a re-review of the fix diff.
- Coordinator: ComposerAttachmentsService.restoreSent (snapshotForSend returns it).
- Re-review 2: REQUEST CHANGES (second busy refusal fails A and lets B pass; withdrawn or
  off-tab Command Center message vanishes; B overtakes A before markResuming). Round 2 fixed
  these (`lane-chat-fix-2.md`, `lane-cc-fix-2.md`); coordinator: the busy backoff waits for the
  turn end while the tab runs (test red first). Inner loop and lint/typecheck green.
- Re-review 3: REQUEST CHANGES (Stop / chat:error does not cancel a submitting busy retry;
  Command Center attachments bound to a destroyed dock; restore into a closing tab; pending
  restores leak on workspace removal). Round 3 lanes: `lane-chat-fix-3.md`, `lane-cc-fix-3.md`.
- Merge `feat/voice-turn-end` c1f279797d (tap/ptt endpoint fix from #2207) after the B1+B2
  commits.
- Round 4 (chat, `lane-chat-fix-4.md`): cancelled slash command restored once, endStop pumps
  released tabs, cancel mark cleared on every settle, timed-out cancelled send checks the receipt
  with abandonPending. Re-review 4: APPROVE. Follow-ups (not fixed in B1/B2):
  (a) `recheckUncertain` (follow-up-queue.service.ts ~2132) ignores a Stop or error during its
  backoff, so a pending message could still start a turn after Stop: check cancelledSubmits
  there; (b) the sender reports draftAlreadyRestored for owner entries although nothing is
  restored (no reader today); (c) the cancelled steered, pending+committed and failed-lookup
  branches have no test.
- To do in PR 1b (bot Minor on #2207, voice-session-loop.ts:1703): remove the dead 'declined'
  branch of the snapshot transcription (`runSnapshotTranscribe`, `utteranceSnapshotDeclined`,
  the `snapOutcome.consent === 'declined'` path in `transcribe`) and fix the specs that fake a
  'declined' snapshot answer (turn-end-timing.spec.ts ~814). Reason: the documented rule
  (cloud-speech-consent.service.ts:133-134) is that `askUser: false` never asks and answers
  `cancelled`; the VAD-end clip asks once. Do it after the B1+B2 commits and the W2 merge.
  Done in 2d79597402: fresh review APPROVE (both production hooks go through
  CloudSpeechConsentService.check; askUser false never answers declined); one coverage minor
  fixed in the same commit (a snapshot still pending at VAD end that then answers cancelled).
  Lint/typecheck and --related for live-voice passed.
- B3 and B4a lanes (2026-12-29): B3 defers the queued user bump (loop arm code, `lane-b3.md`);
  B4a builds `SpeechStreamLedger` in `state/live-speech.ts` (pure, no wiring, `lane-b4a.md`).
  B4b (wiring into the loop, chat-voice registry and Command Center) follows both.
  Routing note: a plain antigravity pin was ignored and both first spawns started on codex-api;
  both exited with code 1 at once and changed no file. Respawned through `ptah_route_decide`
  (gate-0.1 with pins), which routed both to antigravity. Use a route for every lane here.
- B3 delivered (red 8 specs first; loop 275/275, Command Center 78/78). Review APPROVE with 3
  minors (backend reply behind a pending user bump lost; caption-only B does not bump; Retry
  test gap); fix round `lane-b3-fix.md`. Tap and push-to-talk keep the immediate bump.
- B4a delivered (161/161). Review CHANGES: Blocker (whitespace cut after the holds speaks code
  or tool output), Majors (divergence loses the rest; same-length replacement ignored), 4
  minors; fix round `lane-b4a-fix.md`. Lint/typecheck for live-voice and command-center 4/4.
- B4a fix lane PAUSED at 21:19 for #2208 priority work (lane limit 2). Its edits in the B4a
  write set may be partial. Resume with antigravity `resume_session_id`
  d0843fca-308c-4554-860e-cb3c89a114ca and the task "Continue the B4a fix round".

- B3 committed 7ee6221e4a after the fix round (re-review APPROVE; 278/278 loop and timing,
  78/78 Command Center). Optional minor: a spec for "backend arm, then a newer immediate user
  send keeps the backend reply silent" (Math.min) - add in B4b.
- B4a committed 4021940b26 after two fix rounds (re-review APPROVE, 172 tests, fuzz clean).
  Follow-up minor: skipCurrent right after a period with no whitespace yet replays that one
  sentence (live-speech.ts ~696/708; record a trailing token ending in sentence punctuation as
  consumed in silent mode). Lane risks for B4b: emit/close a block group on closesBlock; check
  spokenBlocks(assistantText) when heardAny is false after skipCurrent.
- Next: B4b wiring (loop, chat-voice registry, Command Center voice service; first streamed
  block of a promoted turn goes through applyPendingBump), then B5.

- B4b delivered (`lane-b4b.md`: speakStreamChunk, remainder at turn end, both hosts on
  SpeechStreamLedger, OpeningLedger deleted; 318 + 171 + 61 tests; lint/typecheck 6/6). Fresh
  review CHANGES: Major (a cut block's tail can play at turn end) + 6 minors; fix round
  `lane-b4b-fix.md`.

- B4b fix round 1: 7 findings fixed (re-review: hold). Re-review found a Major (a TTS failure
  discard cut the block and lost its Retry) and a minor (reused state skipped the next reply);
  fix round 2 `lane-b4b-fix-2.md` (354 + 176 + 64 tests).

- B4b committed 2f35d2b104 after two fix rounds (final re-review APPROVE; lint/typecheck 6/6,
  --related 3/3). Follow-up minor: two failed streamed blocks keep Retry only for the newest
  (superseded-failure rule in onSpeechFailure).
- B5 lane started (`lane-b5.md`): short words through VAD, barge-in onset, noise and echo
  filters; a dropped speech-level clip is shown.

## Decision D6 (coordinator, 2026-12-30): a failed sentence does not stop its block

Question: one streamed sentence fails to synthesize or play. Options: (1) hold later sentences
of the block behind Retry; (2) keep later sentences playing and keep Retry for the failed one.
Chosen: (2); a short failure must not stall a live reply, and the playback queue already
continues after a failure. To change: cut the block in onSpeechFailure.

## Decision D5 (coordinator, 2026-12-30): chat voice keeps the older answer playing

Question: the chat live voice arms turns as 'backend', so a newer send does not cut the older
turn's stream. Options: (1) cut the older stream at a new send; (2) keep it and let the newer
answer follow. Chosen: (2), the same rule as B3 (the running answer is spoken); barge-in still
cuts at once. To change: arm chat sends as 'user' turns in chat-voice-session.ts.

## Decision D3 (coordinator, 2026-12-29): a caption-only reply supersedes older audio

Question: B's reply is shown as a caption only (speak false) while A's audio still plays.
Options: (1) keep A playing, bump only on audible speech; (2) apply B's pending bump at its
caption. Chosen: (2), so the user never hears A under B's caption. To change: drop the
applyPendingBump call in the speak-false branch of onTurnBoundary.

## Decision D4 (coordinator, 2026-12-29): hold the newest sentence of an open block

Question: a complete event can rewrite the last streamed sentence. Options: (1) speak each
sentence at its boundary; (2) hold the newest sentence until the next one starts. Chosen: (2);
it costs a few tokens of delay and removes most rewrites. A diverged block keeps the sentences
after the last matching one. To change: the hold in SpeechStreamLedger.

## Decision D2 (coordinator, 2026-12-29): owner entries pass a held composer entry

Question: a composer entry held by the Command Center send lock during voice capture blocks every
later voice follow-up (FIFO). Options: (1) keep strict FIFO and show that voice messages wait;
(2) let Command Center owner entries pass held non-owner entries. Chosen: (2), because the
voice talk is the active input and must not stall behind a typed draft the lock holds on purpose.
FIFO stays within owner entries and within composer entries. To change: restore strict FIFO in
`FollowUpQueueService` dispatch.

## Decision D7 (coordinator, 2026-12-30): short words, noise and echo over playback

- A control word ("stop", "no", "لا", "وقف" and similar) always cuts the audio. When it matches
  recent speech it is not sent, and a notice asks the user to say it again.
- The onset over playback is 200 ms and the noise list covers each clip that starts over
  playback. A shorter word is not heard; this limit is accepted.
- The echo tail is 200 ms after the audio ends and never applies to a question. "Okay" counts as
  an answer while a question plays and up to 3 s after it.
- An interrupt cuts only the replies that were queued when the user began to speak.

Follow-ups: a chat turn that ends without being armed shares its number with the next turn;
the attachments tray belongs to the dock, not to the tab.
