REVISE

# Round 2 · TASK_2026_2553_03d0

Reviewed `b55a75281f..a02ba0f598`. Paths are relative to `libs/frontend/command-center/src/lib/` unless they start with `libs/`. Backend delivery is unchanged.

**5/10 · 0 blocking, 3 serious, 1 moderate, 1 minor · 5 failure modes.** Correctly matched turns and local Stop work, which puts this above a foundational failure. Misattributed pulses, stale retry audio and a hang prevent a sound rating.

## 1. Buffer removal — resolved

All six requested symbols had zero matches in both `libs/frontend/command-center/src` and `apps`.

- Defect 1 is moot. Prompt routing runs at submission (`voice/command-center-voice.service.ts:466-490`).
- Defect 2 is moot. Only sent or answered drafts clear, with no buffered restore (`voice/command-voice-loop.ts:1163-1185`).
- Defect 3 is moot. No joined flush can overwrite the immediate send's origin (`voice/command-voice-loop.ts:479-498,1159-1164`).
- Defect 4 is moot for the two-send flush chain. Each finish makes one submission (`voice/command-voice-loop.ts:1087-1109,1194-1197`). See §7 for a separate cleanup regression.

## 2. Peer isolation — defect 5 still present · Serious

An actual untracked arm gets an independent key and cannot advance the human epoch (`voice/command-voice-loop.ts:486-514`). But the service creates that arm only when no matching tab arm exists. Otherwise the next qualifying pulse consumes the head token (`voice/command-center-voice.service.ts:272-305,311-317`). The pulse carries no human-send identifier or origin (`libs/frontend/chat-state/src/lib/tab-manager.service.ts:150-163`).

**Trace.** A is armed at E. A same-tab peer completion arrives first. It consumes A's token and queues peer audio under E. Confirm B before synthesis finishes. E+1 discards the peer. Now A's real completion takes B's token and speaks under E+1. B's completion finds no arm and speaks independently. The listener can hear stale A followed by B while missing the peer. If B confirms before the peer pulse, the stale A check instead suppresses the peer at the boundary.

Correlate completions with their originating turn before consuming a human arm. Test that interleaving through the service with delayed synthesis. The cases at `voice/command-center-voice.service.spec.ts:250-266` and `voice/command-voice-loop.spec.ts:1656-1665` never overlap a peer with an outstanding send.

## 3. Stop routing — defect 6 RPC resolved, status coupling remains · Moderate

`voice/command-center-voice.service.ts:64-79,448-458` exposes Stop for streaming or speech. Confirmation always abandons turns and silences speech before the streaming check. A false check returns true synchronously. No streaming event can intervene between check and return. The local branch cannot reach the abort failure at `model/session-coordinator.ts:467-480`. This guarantee covers the observed tab state. Visibility and confirmation agree at `components/command-dock.component.ts:178-179` and `components/command-session-controls.component.ts:39-52,90-99`.

**Residual trace.** Pause a peer reply, then let a streaming turn fail and the tab become loaded. Pending audio keeps the combined flag true. Status tracking defers both the error status and pulse advancement until speech clears, potentially indefinitely (`voice/command-center-voice.service.ts:255`, `components/command-center-turn-status.ts:98-134`). An idle send also gets the follow-up label and toast solely because audio remains (`components/command-dock.component.ts:184`, `voice/command-center-voice.service.ts:485-501`). Give those consumers a streaming-only signal.

## 4. Newer send supersedes A — normal ordering resolved, retry still open · Serious

For correctly attributed pulses, A retains E while confirmed B reserves E+1 in the queue. A's late success or failure gets no group. Finish resets the current epoch and installs B's saved epoch synchronously. Abandon-all empties queued turns first and exit resets token and epoch. No reset race emerged (`voice/command-voice-loop.ts:479-514,528-588,1330-1363`). Refusal or failure never arms B (`voice/command-center-voice.service.ts:559-574`). Already queued A is discarded by `voice/command-voice-loop.ts:351-355` and `voice/tts-playback-queue.ts:165-169,208-228`.

**Retry trace.** A's synthesis fails. Click Retry speech, keep the retry synthesizing, then confirm B. The retry uses `reply:retry`, so advancing `reply` leaves A playable. A suppressed late boundary also writes `lastReply` before checking eligibility (`voice/command-voice-loop.ts:315-322,459-463,538-547`, `components/command-center-page.component.html:40-47`). Store retry text with its eligible source group and invalidate human retries on supersession. Preserve isolated peer retries.

## 5. Stop during synthesis — resolved

Enqueue pushes pending entries and publishes occupancy synchronously before synthesis can resume. Held, paused and active entries count. End, failure, mute and discard update occupancy after removal. A late result for removed speech cannot requeue it. No observable false interval emerged on these paths (`voice/tts-playback-queue.ts:102-123,154-158,216-239,265-281,322-330`, `voice/command-voice-loop.ts:255-265,282-298,367-373,442-457`, `model/command-center.store.ts:159-160,287-289`). The loop test covers pre-audio occupancy and silence (`voice/command-voice-loop.spec.ts:1128-1144`). The service helper already waits for play (`voice/command-center-voice.service.spec.ts:67-74`).

## 6. Immediate sends — intended, with limited pile-up risk

Finished drafts dispatch immediately after existing capture checks (`voice/command-voice-loop.ts:911-934,1159-1164,1194-1197`). In-order tracked A/B/C retain only C's eligible epoch. The mixed-pulse and retry traces in §§2 and 4 still permit consecutive stale and current replies. No batching change is needed.

## 7. Additional regressions

**Serious — End voice can hang after a mode change.** Delay a hands-free send after the submit window opens. Pause via the orb, erase all draft text in the composer without pressing Discard, then select tap mode. Paused input is editable and the empty draft unlocks the selector (`components/command-orb-state.ts:104-107`, `components/command-draft-composer.component.ts:100,161,179-182`, `components/command-dock.component.ts:264`, `components/command-mic-controls.component.ts:54-64`). Mode change resets the draft generation (`voice/command-voice-loop.ts:1308-1326`, `model/narration-draft.ts:213-214`).

Resolve or reject the send. Line 1171 returns before line 1189 closes the window. The owner's finally no longer releases it (`voice/command-voice-loop.ts:1093-1117,1163-1196`). End voice now awaits an unresolved promise and new clips park (`components/command-center-page.controller.ts:171-175`, `voice/submit-window.ts:17-43`, `voice/command-voice-loop.ts:938`). Restore ownership-checked cleanup in finally after draft processing. Test settlement and subsequent capture across that mode change.

**Minor — one map entry retained per untracked reply.** Deliver N independent peer pulses, let playback drain, then exit. Each unique token now writes a permanent key into the root service's loop. Reset never removes those N entries (`voice/command-center-voice.service.ts:44,112`, `voice/command-voice-loop.ts:147,351-355,496,511,1354-1363`). Restore the base's constant epoch for single-use keys.

## Five logic questions

| Question | Answer |
| --- | --- |
| How can it fail silently? | A peer is discarded as stale human speech (§2). |
| Which user action is surprising? | Pause, erase and switch mode can strand End voice (§7). |
| Which input gives a wrong result? | A newer same-tab pulse can belong to a different sender (§2). |
| What if a dependency fails? | Failed synthesis offers a retry that survives supersession (§4). |
| What contract is missing? | The service needs a way to distinguish interleaved pulse origins (§2). |

## Decisions

Applied the owner's PR1 scope over the older batching objective. Immediate submission is intentional and reversible in PR2. Counted the remaining status coupling separately from the resolved RPC path because the same computed signal still feeds both consumers.

## Verification

Read the frontend diff, prior review, affected code and specs. Findings are hand traces. No tests, Nx or builds run. Ptah diagnostics reported TS2488 around the unchanged spy assertion at `voice/command-voice-loop.spec.ts:855-857` and additional sibling diagnostics outside this diff. No changed-line diagnostic was identified.
