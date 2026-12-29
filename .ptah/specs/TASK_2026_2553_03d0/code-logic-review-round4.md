APPROVE

# Round 4 · TASK_2026_2553_03d0

Reviewed only `git show 4ebb54d296`. Its parent is `9f42c1050b`, so the intervening visual-check commit is excluded. Paths are relative to `libs/frontend/command-center/src/lib/voice/`.

**8/10 · 0 blocking, 0 serious, 0 moderate, 1 minor · 1 failure mode.** Both round 3 Serious traces are closed. The remaining queue ordering can produce a redundant playback attempt. It stops synchronously, and I found no evidence that stale audio continues. That limits the impact and keeps this below an exemplary rating.

## 1. Submit-window ownership — resolved

`startFinish` serializes finishes. Exit and cancel release the slot, reset the draft generation and discard the old window (`command-voice-loop.ts:1095-1118,1241-1251,1351-1361`, `../model/narration-draft.ts:212-218`). B records its new generation synchronously before opening the window and calling the sender. When A resumes, its snapshot cannot match B's owner. A skips the close and its stale finalizer also returns. B alone releases its parked clips after processing its result (`command-voice-loop.ts:1158-1179,1188-1217`). Rejection reaches the same ownership check.

**Mode change still releases.** Pause and mode change reset the draft without replacing the owner or freeing the finish slot (`command-voice-loop.ts:1329-1348`). A's original snapshot still matches the recorded owner. Closing resolves settlement and releases the clip (`submit-window.ts:31-44`). The existing test checks both settlement and the resulting transcript (`command-voice-loop.spec.ts:1481-1514`).

**Test boundary.** The new test really fails if the release becomes unconditional. It manually sets B's owner and opens the window (`command-voice-loop.spec.ts:1527-1548`), so it cannot catch a missing owner update on the second real send. The production assignment at line 1215 closes that gap today. For stronger coverage, assert that `sendSettled()` stays pending in the real exit/reopen test at `command-voice-loop.spec.ts:1425-1453` until the current send settles.

## 2. Retry during synthesis — resolved

The new test fails A with empty audio, retries while eligible, arms B and resolves the retry with valid audio (`command-voice-loop.spec.ts:1551-1584`). Without the added invalidation, the distinct retry key survives and the play spy fires. With it, the queue marks the entry removed and ignores the late blob (`command-voice-loop.ts:463-469,479-499,545-550`, `tts-playback-queue.ts:165-170,208-228,265-281`).

No intervening arm means no cancellation. The existing multi-sentence test verifies every sentence plays again (`command-voice-loop.spec.ts:1040-1075`). A failed send does not arm a turn (`command-center-voice.service.ts:553-573`). Future eligible retries increment their own epoch above the invalidated one (`command-voice-loop.ts:354-360`, `tts-playback-queue.ts:199-202`). A retroactively armed reply follows the same supersession rule as ordinary replies.

**Minor — a ready retry can receive a redundant play call.** Fail A's first sentence while its second plays, then let the retry synthesize behind it. With capture released, arm B before the second sentence ends. Invalidating `reply` pumps the queue immediately, so the ready retry can reach `play()` before the next invalidation stops it in the same stack (`command-voice-loop.ts:486-494`, `tts-playback-queue.ts:39-47,208-228,254-263,284-309`). The first half of this setup is covered at `command-voice-loop.spec.ts:1104-1115`. I would invalidate the retry first or discard both groups before pumping. A test can assert the play count stays unchanged across B's arm. This is a hand trace, with no demonstrated audible leak.

## 3. Peer pulse — C admission proved for the accepted trace

The arm list is empty after B. C must return true and create one arm **before** its pulse exists (`command-center-voice.service.spec.ts:346-360`). A refused C now fails immediately. A successful but unarmed C fails the length check. Retroactive arming on the injected pulse cannot rescue either failure (`command-center-voice.service.ts:293-303,564-573`). The third play and final Stop check cover the service path.

## Five logic questions

| Question | Answer |
| --- | --- |
| How can it fail silently? | The simulated B owner could mask a future missing production assignment (§1). |
| Which user action is surprising? | Retrying a partially failed reply can trigger an extra play/stop pair on supersession (§2). |
| Which input gives a wrong result? | A ready retry behind an active original sentence exposes the ordering gap (§2). |
| What if a dependency fails? | Rejected sends respect window ownership and failed admission leaves retries eligible (§§1–2). |
| What contract is missing? | The queue pumps between the two invalidations (§2). |

## Decisions

Accepted the owner's single documented pulse schedule. A ends before B's pulse at `command-center-voice.service.spec.ts:325-338`. That is reasonable for this incremental proof and leaves no blocking gap. Broader timing guarantees would require separate overlap cases if the scope expands.

## Verification

Scoped Ptah diagnostics reported the same TS2488 at the unchanged spy in `command-voice-loop.spec.ts:855-857` and 11 sibling errors. None points to this commit's changes.

Focused Jest passed **124/124** tests in both changed suites. ESLint on the three changed files reported zero errors and one max-lines warning at `command-voice-loop.ts:865`. Checked the effects of removing the guards by tracing the code. No source edits, Nx, verify wrapper, build or Electron run.
