# Code-Logic Review — Command Center live voice / TTS (TASK_2026_2403_92eb)

- **Branch:** `feat/command-center-live-voice` (uncommitted working tree) against `main`
- **Reviewer role:** read-only code-logic review (behavioural correctness, failure paths, races)
- **Host priority:** Electron renderer (`apps/ptah-extension-webview`, `libs/frontend/*`)
- **Scope:** `libs/frontend/command-center/**`, `libs/frontend/chat/**`,
  `libs/frontend/core/**` changed by `git status --short` / `git diff main`; `.ptah/**`
  excluded from review except as the contract source.
- **Contract source:** `.ptah/specs/TASK_2026_2403_92eb/design-spec.md`,
  `implementation-plan.md`, `task-description.md`.
- **Files reviewed (full or targeted):** `command-voice-loop.ts` (all 890 lines),
  `tts-playback-queue.ts`, `narration-draft.ts`, `transcript-noise.ts`, `spoken-text.ts`,
  `sentence-chunker.ts`, `status-narrator.ts`, `session-coordinator.ts`,
  `command-center.store.ts`, `command-center-page.controller.ts`,
  `command-center-page.component.ts/.html`, `command-dock.component.ts`,
  `command-mic-controls.component.ts`, `command-voice-output-controls.component.ts`,
  `command-draft-composer.component.ts`, `command-caption-strip.component.ts`,
  `command-session-controls.component.ts`, `command-center-turn-status.ts`,
  `status-context.ts`, `command-center-workspace-binding.ts`,
  `message-sender.service.ts` diff, `app-state.service.ts` diff, and the changed specs.

## Verdict: **REVISE**

The hold/resume model, abort isolation and session-switch reset are sound, and no voice/mic
control besides a confirmed Work stop calls `chat:abort`. However, the draft is not actually
read-only while `micState === 'sending'`: hands-free keeps the capture device open
(`command-voice-loop.ts:724`), late clips are still appended during the `submitDraft` await
(`:587-609`), and `NarrationDraft.clearAccepted` refuses to clear unless the revision is
byte-for-byte unchanged (`narration-draft.ts:170-176`). The result is a sent draft that is
retained and re-sent on the next finish — a real double-submit. The Retry/Remove controls
expose the same revision-bump path during a send. This should be fixed before merge.

## Findings

| id | severity | file:line | problem | concrete fix |
|---|---|---|---|---|
| CCV-01 | serious | `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts:704-756` (esp. `:710`, `:724`, `:737`, `:749`), `:587-609`; `libs/frontend/command-center/src/lib/model/narration-draft.ts:115-119`, `:126-148`, `:170-176` | **Hands-free double-submit race.** `runFinish()` sets `micState='sending'` (`:710`) but for hands-free it deliberately does not release the device (`:724`). While it `await`s `submitDraft` (`:737`), VAD/worklet clips still reach `onCaptureClip`→`onClip`, which has no mic-state check (`:587-609`) and calls `draft.reserveClip()` (`narration-draft.ts:115-119`) and later `settleClip()` (`:126-148`); both increment `revision`. When the send is accepted, `clearAccepted(snapshot.generation, snapshot.revision)` (`:749`) fails the exact-revision check (`narration-draft.ts:170-176`), so the already-sent text stays in the draft. The next hands-free finish re-sends that text plus the new utterance. This also contradicts the design contract that `sending` is read-only and the draft is cleared only on acceptance (`design-spec.md:40`, `:58`). No test covers a clip arriving during the submit await. | Make the submit window genuinely non-capturing: ignore VAD `start`/`end` and `onCaptureClip`/`onClip` while `micState() === 'sending'` (pause VAD for hands-free and resume after the send resolves), or buffer such clips into a **new** generation applied only after the send settles. As defence in depth, make `clearAccepted` remove only the accepted segments/prefix captured at send time rather than requiring an exact global `revision`, so later appends cannot suppress the clear. Add a regression test that fires a clip while `submitDraft` is pending and asserts the sent text is cleared and not re-sent. |
| CCV-02 | moderate | `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts:803-815`; `libs/frontend/command-center/src/lib/components/command-draft-composer.component.ts:148-152`, `:215` | **Retry/Remove mutate the draft during a send.** `retryClip()` (`:803-809`) and `removeClip()` (`:811-815`) have no `micState()==='sending'` guard, and the composer keeps both buttons enabled because only the Send button is gated by `canSend` (`composer:215`). `runFinish` can legitimately send while a failed clip is already present (`hadFailedClip` captured at `:708` bypasses the failed-clip stop at `:714`). Clicking Retry or Remove during the `submitDraft` await bumps `revision`, so `clearAccepted` fails exactly as in CCV-01: the sent text is retained and re-sent, and a Retry's async `settleClip` can additionally append transcript text after the send was already accepted. | Guard both methods with `if (this.store.micState() === 'sending') return;` (and have `retryClip` re-check before `transcribe` applies) and disable the Retry/Remove buttons while `sending()` in the composer. Optionally route any retained failed clip into the next generation rather than the accepted one. |
| CCV-03 | minor | `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts:713`, `:726` | **Latent stuck `sending`.** Both generation re-checks return `null` before the final `settleMic(this.restingMicState())` at `:754`, so a draft reset that changes `generation` mid-finish would leave the mic in `'sending'` (read-only composer, held playback) with no exit. Today the only generation changers reachable here (`cancelDraft` `:765-792`, `exit` `:864-879`) settle the mic themselves, so this is not currently observable, but it is fragile. | Move the mic settlement into a `finally` (or settle explicitly on each early return) so every finish path exits `'sending'`. A focused test that resets the draft during `settleInFlight` would pin it. |
| CCV-04 | minor | `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts:114`, `:262-267`, `:392`, `:398` | **Unbounded `groupEpochs` growth.** `nextGroup(key)` stores an epoch per key and only ever increments; never deletes. Reply speech uses `reply:${turnToken}` (`:392`, `:398`) with a fresh token per turn (`:372`), so the map gains one entry per spoken reply for the lifetime of the page (status groups add one per distinct `workId`). Functionally harmless today (old reply groups are never re-invalidated) but a slow leak in a long-lived Electron session. | Delete finished group keys (e.g. when the group's last sentence settles) or use a bounded/constant key for replies (`'reply'`) and prefer explicit invalidation over epoch accumulation. |
| CCV-05 | minor | `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts:200-208` (`:207`) | **Output label says "Speaking" before audio plays.** `updateOutputState()` falls through to `'speaking'` whenever there is pending work that is neither paused nor held — including sentences still synthesizing. The design defines `speaking` as "playing synthesized speech" (`design-spec.md:102-106`), so the dock can report "Speaking" while nothing audible has started (and during a synth failure window). | Distinguish a synthesizing/pending case from active playback (keep the previous state, report `silent`, or add a dedicated pending label) so `speaking` is only emitted on an actual `playing` event. |

## Areas checked and found sound

- **Abort isolation:** `chat:abort` is reachable only through `coordinator.stop()` from
  `command-center-page.controller.ts:425-432` (`stopWork`, a confirmed Work stop). Mic,
  output, draft-cancel, mute, pause, skip and mode controls never abort.
- **Hold/resume:** `updateCaptureHold()` (`command-voice-loop.ts:211-220`) includes `sending`
  in the capturing set; playback `setCaptureHold` holds and resumes on every non-capturing
  exit. `TtsPlaybackQueue` re-queues a parked entry with its blob (`:220-228`), keeps
  `MAX_IN_FLIGHT=2`, and `setPaused(true)` intentionally no-ops when nothing is pending.
- **Draft generation guards:** `reset()` increments `generation`; late STT results are dropped
  when `slot.generation !== draft.snapshot().generation` (`command-voice-loop.ts:632-633`).
  Cancel/undo/exit clear `retainedClips` and reset the draft.
- **Session switch:** the controller effect on `markedTabId` (`command-center-page.controller.ts:251-266`)
  calls `voice.exit()`, which resets draft, playback, narrator, turns and mic state
  (`command-voice-loop.ts:864-879`). No stale-state defect found.
- **Cleanup:** caption timers are cleared via `DestroyRef` (`command-caption-strip.component.ts:201-204`);
  voice-loop caption timer cleared in `clearCaptionTimer`; coordinator/workspace timers cleared
  on destroy.
- **Status-context routing:** `commandCenterStatusContext` rides on `systemPrompt` after the
  persona and only for Command Center tabs (`message-sender.service.ts:979-985`,
  `:1152-1160`); it never enters the message text or bubble.
- **Tests:** no vacuous `expect(true)` / skipped specs were found in the changed voice,
  draft, queue, sender and page specs. The gap is not a fake test but a missing case for the
  CCV-01/CCV-02 submit-window race.

## Verification

No workspace-wide gate was run (per task constraints). This review is static/read-only; the
findings above are derived from code paths and the design contract. No commit, push or PR was
performed. Only this report file was written.
