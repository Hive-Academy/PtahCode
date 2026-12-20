REVISE

# Round 5 · TASK_2026_2553_03d0

Reviewed the uncommitted changes against `1d32ddaacb` after reading the manual review and rounds 3–4. Paths are relative to `libs/frontend/command-center/src/lib/` unless they start with `libs/` or `apps/`.

**5/10 · 0 blocking, 2 serious, 3 moderate, 1 minor · 6 failure modes.** The four UI readers are fixed. Confirmed sends correctly invalidate epoch zero and ordinary backend arms preserve active playback. The same epoch now covers several independent replies, but Skip, echo detection and Retry still assume it identifies one reply. Those user-visible failures rule out approval. The working signal split and normal FIFO path keep this above a foundational failure.

## 1. Skip can silence every subsequent backend completion · Serious

Play backend A at baseline zero, queue B, press Skip during A, then deliver C after the queue empties. The control promises to skip the rest of **this reply** (`components/command-voice-output-controls.component.ts:51`). Skip invalidates the entire group, removing B too. More importantly, the queue remembers `reply ≤ 0` as stale. C reads zero again, passes the loop's equality check, then gets discarded before synthesis. The service has already consumed its pulse. This repeats until a confirmed user send advances the epoch or voice exits and clears the queue (`voice/command-voice-loop.ts:439-442,524-530,553-564,589-600,1410`, `voice/tts-playback-queue.ts:111-122,165-179,193-202,208-228`, `voice/command-center-voice.service.ts:308-325`).

The same failure occurs at positive epochs. Local Stop intentionally drops all current speech, but also leaves that stale threshold for future completions. Real barge-in followed by a refused send can do likewise (`voice/command-center-voice.service.ts:457-467,574-583`, `voice/command-voice-loop.ts:432-449,1050-1055`, `voice/tts-playback-queue.ts:185-191`). Previously each backend arm advanced beyond the threshold.

Keep backend arms read-only. Limit Skip to the current reply and ensure local cancellation cannot mark future arrivals stale. Exercise A/B/Skip/C with B and C audible, then A/B/Stop/C with only C audible after Stop. The current Skip test has no audio and the Stop test ends at an empty queue (`voice/command-voice-loop.spec.ts:1278-1294,1320-1329`).

## 2. Retry can speak the wrong reply · Serious

Delay A's synthesis, deliver backend B and let B synthesize successfully. Now fail A. The queue permits two concurrent syntheses. Because B no longer invalidates A, A's failure is delivered and B can play. But B's boundary already overwrote `lastReply` and `lastReplyEpoch`. Retry passes the equality check and synthesizes B again. A remains unheard (`voice/tts-playback-queue.ts:55,254-289`, `voice/command-voice-loop.ts:200-205,234-238,319-326,463-480,588-598`). This trace needs neither ambiguous pulses nor an intervening user send.

There is also a pre-existing UI gap in the superseded case. The new reason reaches `voiceError` and the orb, while the persistent error toast still offers Retry speech. After a newer successful boundary replaces the saved text, that same button can replay the newer reply (`components/command-center-page.component.html:39-47`, `components/command-center-page.component.ts:699-705`, `components/command-orb-state.ts:88-96`, `voice/command-voice-loop.ts:469-480,586-591`).

Keep the failed reply's text and epoch associated with its Retry action. Retire the stale action when superseded. Assert the actual synthesis texts A, B, A for the delayed failure and no extra B for the superseded case. Test #6 fails the latest reply, so it misses this ordering.

## 3. Echo filtering can discard a genuine instruction · Moderate

Let A say “Run the tests now.” Finish A and start unrelated backend B. While B speaks, say “Run the tests now.” Both replies have the same key and epoch. The filter admits A even though its sequence predates the utterance, because the group matches B. The four words cover the entire old sentence, so echo detection blanks the transcript and removes the clip (`voice/command-voice-loop.ts:105,113-115,271-278,839-845,1042-1049,1061-1067`, `voice/speech-echo.ts:23-39`).

Keep the overlap check specific to the speech actually heard during the clip. Extend `voice/command-voice-loop.spec.ts:965-978` with two real successive replies. Its synthetic older entry uses a different key, which masks this case.

## 4. Two boundaries before the loop · Moderate each

- **A retired send can release a newer send's fence.** Defer A, end voice through the service, restart on the same tab and dispatch B. Settle A while B is pending. Both sends used the same Set entry. A deletes it before the generation check rejects its arm. B's fast pulse can now arm as backend and start playing. Confirm B while it plays and B cuts its own reply, then waits for an already consumed pulse. The existing restart test never dispatches B before A settles (`voice/command-center-voice.service.ts:104-114,282-312,553-583,589-598`, `voice/command-center-voice.service.spec.ts:473-522`, `voice/command-voice-loop.ts:1394-1405`). This is an existing ownership gap. Keep the fence until the corresponding pending sends settle and combine the restart and fast-pulse tests. No peer pulse is required.
- **Multiple completions before one effect run collapse to the last.** The tab manager appends pulses but replaces the map entry for the tab. The service reads only that entry and advances its delivered sequence to it (`libs/frontend/chat-state/src/lib/tab-manager.service.ts:2085-2088`, `voice/command-center-voice.service.ts:273-284,304-312`). Publish three same-tab successes before one tick with no send pending. Only the third reaches the loop. The harness models this directly (`integration/integration-harness.testing.ts:67-77`). Add that service test. The existing input limitation bounds the FIFO guarantee to completions actually armed. It is independent of the accepted peer-origin ambiguity.

## 5. Retry-first invalidation has a reverse ordering · Minor

Fail A, retry it and leave the retry playing. A backend completion B can now synthesize behind it. Confirm a user send with capture released. Invalidating the retry pumps the queue and calls B's `play()` before the next invalidation immediately stops B (`voice/command-voice-loop.ts:511-529`, `voice/tts-playback-queue.ts:208-228,254-263,284-309`). This reverses round 4's trace. No sustained audible leak is established. Check that play count stays unchanged across the arm and suppress pumping between the two removals if needed.

## 6. Signal split and test sensitivity — defect 1 resolved

The old combined flag treated speech occupancy as a streaming turn. The service now uses streaming alone for `turnAbortable`, its `turnStreaming` alias and the toast snapshot. Only Stop needs the wider signal (`voice/command-center-voice.service.ts:63-89,265,494-510`). Status tracking correctly stays narrow (`components/command-center-turn-status.ts:102-127`). The controller and page forward both values separately (`components/command-center-page.controller.ts:34-37`, `components/command-center-page.component.html:183-184`). The dock sends the wide value only to session controls, including their local confirmation guard. Close, composer and orb stay narrow (`components/command-dock.component.ts:162,178-184,220-222,282`, `components/command-session-controls.component.ts:39,74-76,90-98`). No other reader needs widening. The service still gates the backend abort on streaming alone.

| Check | What would fail on reversion |
| --- | --- |
| `voice/command-center-voice.service.spec.ts:67-74,250-266` | Both wait for actual mocked playback with a nonstreaming tab. A streaming-only Stop fails both. Neither detects a re-widened follow-up flag. The no-send case also needs an audible retroactive arm. |
| Same spec, lines 325–360 | Ending the media and checking false catches a stuck Stop. A permanently false or narrow signal also passes those negative assertions. |
| `components/command-center-page.controller.spec.ts:463-505` | The same loaded, queued state must yield true for Stop, false for streaming and idle status. Recombining the signals fails. |
| Same spec, lines 1910–1916, 1981–2001 | A successful idle send with speech queued must leave the toast null. Reading the wide flag at submit creates the follow-up toast. The streaming case checks the opposite. |
| `components/command-dock.component.spec.ts:223-232,234-256` | Both fail if Stop reads the default/explicit false narrow input. The second also catches each wide binding independently. It changes Send and the hint, produces Working with ready providers and silent output, or suppresses the immediate close event (`components/command-draft-composer.component.ts:103-111,173`, `components/command-orb-state.ts:131-151`, `components/command-close-session-control.component.ts:64-70`). The emitted event is stronger evidence than the immediate DOM check. |

The dock tests inject the two inputs directly. Removing the page's wide binding alone need not fail them. The updated Electron preview covers that connection and opens the composer (`apps/ptah-electron-e2e/src/design-preview/command-stop-local-only.shot.ts:90-112`). I did not run it.

## 7. Origin, arithmetic and test sensitivity — defect 2 partially resolved

The old unconditional `nextGroup('reply')` made a retroactive arm invalidate an active reply. The only production callers now pass backend after the pending-send checks and user after successful admission and binding checks (`voice/command-center-voice.service.ts:293-306,563-583`). All direct test arms pass an explicit object. No default, boolean or reversed caller remains. The arm is synchronous. An ordinary bound send settles its fence and arms without an intervening await. The origin describes the arm, leaving the accepted same-tab pulse ambiguity unchanged.

The sole direct reply map read is `replyEpoch()`. Boundary and Retry both use it. For previous epoch N the user branch stores N+1 and invalidates through N inclusive. This covers zero, which `nextGroup` would miss on its first bump. Backend arms leave both groups alone (`voice/command-voice-loop.ts:355-359,469,498-535,553-564`, `voice/tts-playback-queue.ts:165-170,199-202`). The arithmetic is correct. Section 1 concerns invalidation outside that branch.

| Test | Reversion analysis |
| --- | --- |
| #1 · `voice/command-voice-loop.spec.ts:1120-1140` | Restoring the backend bump invalidates A and starts B before A's end callback. Both the spy and play count detect it. |
| #2 · lines 1142–1162 | Three separate arms precede the first end callback. Bumping per arm breaks the first count and caption. Reading an absent map entry directly at the boundary also loses baseline zero. |
| #3 · lines 1164–1184 | Replacing only the manual user bump with `nextGroup` leaves zero active, the new reply waiting and the old caption visible. Pending length, caption and count distinguish that regression. |
| #4 · `voice/command-center-voice.service.spec.ts:494-522` | Defers admission and ticks on both sides. Removing the existing fence permits premature play. **This confirms pre-existing behavior and passes with the old epoch logic.** One play before any end callback cannot exclude a queued duplicate or prove the origin. |
| #5 · `voice/command-voice-loop.spec.ts:1087-1118` | Empty audio really fails. Clearing the error before returning fails the new message assertion. Removing the guard also adds synthesis. This checks store state only. |
| #6 · lines 1186–1226 | Failure of B cannot mask a cut to A because the active attempt must remain identical across both operations. A retry must synthesize once without invalidating reply. It never runs the retry to playback. |

Two useful mutation checks remain. The loop helpers supply their own origins (`voice/command-voice-loop.spec.ts:1031-1046`), so reversing only the service's backend argument can escape these tests. Deliver B through the service while A still plays. Also fail and retry a backend reply **before any user arm**. Restoring the direct map read only in Retry compares zero with undefined. Both #5 and #6 have already initialized the map.

## Five logic questions

| Question | Answer |
| --- | --- |
| How can it fail silently? | A fresh pulse is consumed before the queue rejects its stale epoch (§1). |
| Which action surprises the user? | Retry can repeat a successful completion (§2). |
| Which input gives a wrong result? | Repeating a prior sentence during a different reply can erase a real command (§3). |
| What if a dependency fails or responds late? | Out-of-order synthesis failure targets the wrong reply. A late admission can release another send's fence (§§2, 4). |
| What contract is missing? | A shared supersession epoch does not identify a single utterance or retry target (§§1–3). |

## Decisions

Kept the coordinator's origin rule and shared epoch fixed. The findings concern local cancellation, attribution and delivery. The pre-existing service boundaries in §4 are distinguished from new loop regressions. No change to the accepted peer-correlation decision or PR 2 scope.

## Verification

Focused Jest passed **250/250** tests in the four requested suites. Scoped Ptah diagnostics reported the prior TS2488 at `voice/command-voice-loop.spec.ts:856` and 11 sibling errors. The HTML template was outside diagnostic coverage. Failure traces and reversion checks are static reasoning. No source mutations, Nx, verify wrapper, build or Electron run.

Checked additions across all eleven changed files, including the page mock and preview. No private user text, machine paths, session identifiers, new logging or persistence were introduced.
