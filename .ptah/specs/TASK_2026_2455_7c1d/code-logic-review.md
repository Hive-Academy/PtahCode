# Code Logic Review - TASK_2026_2455_7c1d

Verdict: **REVISE** (no Blocking defect, two Moderate microphone defects with small fixes). Score: 6/10.

`CC` = `libs/frontend/command-center/src/lib`.

## Defects

### 1. Moderate - The indicator shows "microphone closed" while the capture device is open

`CC/voice/command-center-voice.service.ts:322` (`isMicOpen(micState, micMode)`), `CC/components/command-dock.component.ts:36-43`, `CC/voice/command-voice-loop.ts` (`runFinish`).

- In `tap` and `ptt` mode, `runFinish` sets `micState` to `sending` first.
- It releases the device only after `closeUtterance()` and `settleInFlight()`.
- `settleInFlight()` waits for `voice:transcribe`, which has a timeout of 30 s.
- During this time, `isMicOpen('sending', 'tap' | 'ptt')` is `false`. The media tracks are still live.
- Off the Command Center page, the indicator is the only signal. It has no red dot and its `aria-label` says "microphone closed".

Minimal fix: publish `micOpen` from the capture itself. For example, set a store signal where the loop assigns and clears `this.capture`. An alternative is to release the device in `runFinish` directly after `closeUtterance()` for modes other than `hands-free`.

### 2. Moderate - A push-to-talk start that is pending at page destroy can open the microphone after the page is gone

`CC/components/command-center-page.component.ts:662-663`.

- A pointer or orb hold calls `startPtt()`. `pttPressedAt` is set, and `openCapture` waits for `voice:getProviderConfig` (up to 10 s) and `getUserMedia`.
- `micState` stays `idle` during this wait.
- At page destroy, `abandonKeyHold()` handles only `heldTalkKey`. The `ptt-held` test is `false`.
- No code increments `captureEpoch`. The capture then opens with `micState` = `ptt-held`, and no release event can arrive.
- The microphone stays open until the user clicks Stop. The indicator is visible.
- A `blur` event from the removed orb can cancel the hold in Chromium. I did not verify this in Electron, and the page code must not depend on it.

Minimal fix: in the destroy callback, keep `cancelDraft()` for `ptt-held`. In the other case, call `void this.page.voice.releasePtt()`. It cancels a pending start and does nothing to the draft. Add a spec for destroy during a pending start.

### 3. Minor - Voice failures and refused drafts are silent off the page

`CC/voice/command-center-voice.service.ts:313-325`.

- Presence has no error state. Failures from transcription, send, or a pending approval go only to `store.toast`, which only the page shows.
- In `hands-free` mode, one failed clip stops all automatic sends (`auto && failedNow.size > 0`). The indicator continues to show "Listening" while nothing is sent.

Minimal fix: add an error flag to presence from `store.voiceError()` and `store.sendError()`, and show it in the indicator.

### 4. Minor - A stale error toast now stays between page visits

`CC/model/command-center.store.ts` (`setSession`), `CC/voice/command-center-voice.service.ts:47-51`.

- `setSession` clears `toast` only when `markedTabId` changes.
- The workspace binding now operates when the page is closed. If the last folder is removed, `clear()` sets the error toast "Open a workspace to use Command Center."
- After a folder opens again, `markedTabId` is still `null`, so the toast stays. The next visit shows it. Before this change, a new page store removed it.

Minimal fix: in `pageEntered()`, when voice is not active, call `store.setToast(null)`.

### 5. Minor - Output mute now stays after Stop and into the next voice session on a later visit

`CC/voice/command-voice-loop.ts` (`exit`), `CC/voice/command-center-voice.service.ts:486-500`.

`exit()` does not reset `outputMuted`. Before this change, a new page made a new loop that was not muted. A user who selects Mute and then Stop gets silent replies in the next session. If this is not the intended behavior, reset mute in `endVoice()`.

## The five logic questions

1. **How does it fail silently?** Defect 3.
2. **What user action causes unexpected behavior?** Leaving the page during a pending push-to-talk start (defect 2). Mute, then Stop, then a new session (defect 5).
3. **What data gives wrong results?** `micState = 'sending'` with an open device (defect 1).
4. **What occurs when a dependency fails?** A transcription that does not respond keeps the device open behind a "closed" label for up to 30 s. `endVoice()` catches an `exit()` rejection and clears presence. `capture.stop()` errors are caught in `releaseDevice`.
5. **What is missing from the requirements?** The indicator behavior for errors and for a pending input off the page is not specified.

## Checked, no defect found

- **First open and PTT:** `onCaptureOpened` publishes presence synchronously after `setMicState`.
- **Indicator placement:** it is outside the workspace-folder `@if` blocks of `electron-shell.component.ts`. Electron is the only host in `apps/`.
- **End triggers:** Stop, `close`, `forceClose`, `reset`, marked-root change, workspace change, `pagehide`, and destroy all reach `exit()`. `exit()` increments `captureEpoch`, so a pending start is discarded.
- **`endVoice` idempotence:** a second call during a stop returns the same promise.
- **Moved logic:** the turn-boundary, grace-timer, armed-turn, caption, and status-context code agrees with the original.
- **Visibility hold:** `holdTab` is balanced against the reference count, and the page hold stays independent.
- **Re-entry:** `open()` keeps the marked session while voice is active, mic mode is not applied again, and the narrator is reset only when voice is off.
- **Projection gate:** `pageEntered()` runs in the controller constructor, before the first render. `openStart` unmarks the session on a new visit when voice is off.
- **Callers:** `controller.exit()` has no remaining caller. I searched the frontend libraries and app sources with a text search, not with `ptah_lsp_references`. No other provider of the three root classes remains.

## Remaining uncertainty

- I did not run tests, type checks, or the Electron app. The coordinator runs the checks.
- `pageOpen` is a boolean. If two page instances can overlap, the old destroy sets it to `false`. I found no route that causes an overlap.
- A change of session id on the same marked tab now ends voice (`service.ts:192`). I found no normal path that changes a bound id.
