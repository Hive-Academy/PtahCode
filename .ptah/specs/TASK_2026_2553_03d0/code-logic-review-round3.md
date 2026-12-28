REVISE

# Round 3 · TASK_2026_2553_03d0

Reviewed the four commits in `origin/main..0e9d4e5764` using `git log origin/main..HEAD --oneline` and `git diff origin/main...HEAD`. Paths are relative to `libs/frontend/command-center/src/lib/` unless they start with `libs/`. Unchanged code is cited only to trace the effects of this branch.

**5/10 · 0 blocking, 2 serious, 2 moderate, 1 minor · 5 failure modes.** Normal turn ordering, mode-change settlement and status tracking work. Two reproducible orderings still let old work affect a newer send. Those gaps rule out a sound rating. The ordinary send and playback paths keep this above a foundational failure.

## 1. A retired send closes the next send's window · Serious

**The mode-change test is discriminating.** It parks a clip during a deferred submission, pauses, changes mode and subscribes to settlement before resolving the send (`voice/command-voice-loop.spec.ts:1481-1513`). Pause removes the sending guard. Mode change resets the generation without retiring the finish (`voice/command-voice-loop.ts:1312-1331`, `model/narration-draft.ts:213-218`). Remove line 1173 and the early return leaves the flag false, the window open and the clip parked. The test exercises the loop directly. It carries text through the switch while the dock normally locks mode selection with a nonempty draft.

**Residual trace.** Delay A. Exit through the service, which can happen on tab close without waiting for A. Exit discards A's window and releases the completion slot. Start B, defer its submission and request End voice while B is pending. Resolve A first. A sees the changed generation and calls `releaseParkedClips` **before** the ownership check in `finally` (`voice/command-center-voice.service.ts:205-207,579-589`, `voice/command-voice-loop.ts:1091-1107,1112-1121,1168-1175,1334-1345`).

`SubmitWindow.close()` resolves whichever promise is current, even with zero clips (`voice/submit-window.ts:17-22,31-48`). That is B's promise. End voice can now snapshot and restore B as unsent even if B succeeds, inviting duplicate submission (`components/command-center-page.controller.ts:171-175`). Any parked B clips also drain against A's result.

Restore the base's ownership-checked release in the finish's `finally` after draft processing, or close only the window opened by that send. Extend `voice/command-voice-loop.spec.ts:1425-1453`. It already resolves stale A while B is sending, but checks only mic state and completion identity. Assert B's settlement stays pending and its clip stays parked until B resolves.

## 2. Retry after B is fixed, Retry before B still escapes · Serious

`voice/command-voice-loop.spec.ts:1078-1102` really fails synthesis with empty audio, confirms B, then clicks Retry. Without the epoch guard a second synthesis uses the harness's valid audio and violates both assertions (`voice/command-voice-loop.spec.ts:78-82,1031-1037`, `voice/command-voice-loop.ts:218-224,461-467,535-544`).

**Round 2 §4 used the reverse order.** Fail A, click Retry while A is current and delay retry synthesis. Confirm B. The guard already passed and the retry belongs to `reply:retry`. B advances only `reply`. Invalidation compares keys, so A's pending retry survives, plays when synthesis resolves and can hold B behind it (`voice/command-voice-loop.ts:353-357,461-467,477-489`, `voice/tts-playback-queue.ts:165-170,199-202,265-289`).

Keep the click-time guard and invalidate outstanding retry audio when advancing the reply epoch. Add a deferred retry test with B confirmed before synthesis resolves. Assert A never starts and B can play. A refused B must leave A eligible.

## 3. Peer pulse — accepted limit, incomplete proof · Moderate

The test at `voice/command-center-voice.service.spec.ts:268-363` genuinely delays peer synthesis. It does not establish all three conditions.

- **A and B — demonstrated for one schedule.** The ordered synthesis texts, zero plays after the late peer result, then one play after each human pulse are meaningful with the mocked media element. Lines 329-334 explicitly end A before delivering B. In this trace A consumes B's arm. B then has no arm, so the service arms it retroactively, advancing the same shared epoch (`voice/command-center-voice.service.ts:274-314`, `voice/command-voice-loop.ts:477-511`). Move B's pulse before A finishes synthesis and A never starts. Move it during playback and A is cut short (`voice/tts-playback-queue.ts:208-228`). Ordinary supersession still applies. The test cannot promise two complete playbacks for arbitrary timing.
- **Written reply — architectural independence holds.** The SDK owns chat persistence. The stop hook takes a bounded recap, the tab manager publishes a terminal pulse and the voice service reads it. Dropping a queue entry cannot undo the chat write (`libs/backend/agent-sdk/src/index.ts:7-10`, `libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts:90-104`, `libs/frontend/chat-state/src/lib/tab-manager.service.ts:2058-2088`, `voice/command-center-voice.service.ts:620-625`). This supports preservation of an otherwise delivered reply. A pulse alone supplies no persistence acknowledgement. The test injects pulses and mocks the sender (`integration/integration-harness.testing.ts:67-76,137-141`).
- **Cleanup — partial.** Lines 348-359 check Stop and the service arm list after B. They ignore C's send result, inject a success pulse anyway and count a third play. Make C return false before arming and the no-arm fallback still speaks C's synthetic pulse. The same gap applies to proving the A/B sends were accepted. The test also bypasses capture and draft submission. Stop reads streaming and speech occupancy, so a false value alone says nothing about outstanding turns (`voice/command-center-voice.service.ts:63-94,277-298,542-573`).

Assert successful sends and the expected arm before each matching pulse. Check the loop's awaited token and queued turns after B and C. Drive C through a voice draft, verify the sender received C and verify its own token was consumed. Add the overlapping playback case with the expected supersession rule. Keep origin correlation in the owner's backend follow-up.

## 4. Terminal status — resolved

`components/command-center-page.controller.spec.ts:463-500` establishes a running stream on the first tick and supplies a loaded tab, success pulse and queued speech on the second. With the old wiring, the combined flag stays true and blocks both the pulse handler and the streaming-to-idle fallback. Status stays running, failing line 499. The new signal lets both paths settle while Stop remains available (`voice/command-center-voice.service.ts:63-81,257`, `components/command-center-turn-status.ts:98-151`). The test distinguishes the wiring. A success assertion alone cannot distinguish the pulse handler from the fallback or prove error-toast delivery.

## 5. Other consumers of Stop availability

**Moderate — local Stop can promise to stop running agents.** Let the root enter `awaiting-background` with a delegated agent running and speech still pending. That state can retain running work (`components/command-center-page.controller.spec.ts:724-749`). Pending speech now exposes “Stop all work?” and the confirmation says the counted agents stop now (`components/command-center-page.component.ts:197-206,464-465`, `components/command-dock.component.ts:178-179`, `components/command-session-controls.component.ts:39-52,78-81`). Confirmation silences audio and returns success without any backend call because the root is not streaming (`voice/command-center-voice.service.ts:64-79,447-457`). Keep the local-only RPC guard. Show a speech-only action and confirmation in this state and test it with a nonzero agent count.

**Minor — idle speech still labels a send as a follow-up.** The documented trade-off remains at `voice/command-center-voice.service.ts:484-500` and `components/command-dock.component.ts:184,280`. During silent synthesis the orb can also show “Working” on an idle session (`components/command-orb-state.ts:143-151`). Use the streaming signal for the follow-up label and toast. Submission itself is unchanged.

## Five logic questions

| Question | Answer |
| --- | --- |
| How can it fail silently? | A retired finish releases B's settlement promise early (§1). |
| Which user action is surprising? | Confirming Stop all work can leave the named agents running (§5). |
| Which input gives a wrong result? | A late retry result for superseded A still plays (§2). |
| What if a dependency fails? | Empty TTS audio reaches Retry. A refused C can be masked by an injected pulse (§§2–3). |
| What contract is missing? | Window cleanup needs send ownership. The peer test needs proof of admission and token consumption (§§1, 3). |

## Decisions

Kept immediate sends and shared reply epochs in PR 1. The owner deferred batching and pulse identity. The moderate peer finding concerns the evidence for acceptance, leaving the correlation decision intact. The shared key also removes round 2's per-peer map growth (`voice/command-voice-loop.ts:353-357,477-511`).

## Verification

Read round 2 first and traced the three tests against the code with each fix mentally removed. The two ordering failures are hand traces. Focused Jest passed all 217 tests in the four changed suites. Command Center library type-check passed. The spec type-check failed on the unchanged spy at `voice/command-voice-loop.spec.ts:855-857` (TS2488) and unrelated BigInt target errors under the ES2016 spec config. ESLint on all seven changed TypeScript files reported zero errors and one max-lines warning at `voice/command-voice-loop.ts:862`. No Nx, verify wrapper, build or Electron run.
