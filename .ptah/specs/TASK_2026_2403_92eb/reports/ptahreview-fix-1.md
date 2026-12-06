# PtahReview fix round 1 — PR #1682 (head 554b017ad3)

Source: `.ptah/tmp/pr1-ptahreview.md` (10 findings; 4813966816 and 4813966825 are one defect).
All 9 distinct findings were verified against the current code and found **valid**. None disputed.

## Findings

| Id | Valid? | Change | Regression spec |
| --- | --- | --- | --- |
| 4813966800 filler filter eats "ER"/"ERM"/"mm" | Valid: `FILLER` is `/iu`, so `ER`, `ERM`, `mm` matched whole tokens. | `transcript-noise.ts`: new `isFiller(core, previous)`. A token matching `FILLER` is kept when it is all caps (`\p{Lu}{2,}`) or is `mm` directly after a token that ends in a digit. Lowercase/title-case hesitations (um, uh, erm, hmm, mhm, "Erm,") are still dropped. | `transcript-noise.spec.ts` › "filterTranscriptNoise real words (PtahReview 4813966800)": keeps "ER diagram", "ERM schema", "4 mm", "12 MM"; still drops lowercase hesitations, "Erm,", "mm," not after a number, "4, mm,". |
| 4813966810 pending completion survives exit() | Valid: `completion ??=` was never cleared by `exit()`, so the next session's finish returned the retired promise. | `command-voice-loop.ts`: `startFinish` returns an existing completion, else builds one and its `finally` acts only if `this.completion === completion`. `exit()` and `cancelDraft()` set `completion = null`. `pendingSendOrigin` is nulled only after the generation check, so a stale send cannot clear the new draft's origin. | `command-voice-loop.spec.ts` › "exit retires a pending finish so the next session can send": pending submit → exit → new draft → finishDraft calls submitDraft again; a stale promise settling later does not null the newer completion or settle its mic state. |
| 4813966816 / 4813966825 keyboard PTT keyup lost | Valid: only the host keyup ended a keyboard hold. | `command-center-page.component.ts`: host listeners `(window:blur)`, `(document:visibilitychange)` (hidden) and `(focusout)` with `relatedTarget` outside the host call `abandonKeyHold()`. While `heldTalkKey` is set this runs `cancelDraft()` (no send, the same as the mic button blur; a pending capture start is cancelled through the capture epoch). Angular removes host listeners on destroy. | `command-center-page.component.spec.ts`: Space hold and Ctrl+Shift+Space hold, then window blur / hidden document → cancelDraft once, the later keyup sends nothing; a focusout to an element inside the host does nothing, one to an element outside cancels. |
| 4813966819 Retry mic in PTT opens a held mic | Valid: Retry emits `start` → `voice.start()` → `ptt-held` with nothing held. | `command-voice-loop.ts` `start()`: in PTT with no press (`pttPressedAt === null`) it only clears the voice error and settles `idle`; it opens no device. `startPtt()` still opens the mic. Covers every caller, not only the button. | `command-voice-loop.spec.ts` › "Retry microphone in PTT clears the error without opening a held mic". |
| 4813966830 hands-free cannot pause during send / shown closed | Valid: the click returned early in `sending`, the shortcut resolved to null, and `sending` was not mic-open. | Mic controls: in hands-free mode the primary click emits `pauseListening` in `sending` (the label already said "Pause listening"), and `micOpen` includes hands-free `sending`. Dock: Ctrl+Shift+Space resolves to `pauseListening` in hands-free `sending`. `isMicOpen(state, mode?)` treats hands-free `sending` as open, and the page passes the mode to the caption strip. Loop: `restingMicState()` keeps `hands-free-paused` when the device was released during the send, so the settling send does not restore listening or auto-send. Clips parked before the pause go into the next draft unsent (the existing decision). | Loop spec "pauses hands-free during a send; parked clips land unsent". Mic-controls spec "pauses listening during a send and keeps the meter live". Dock spec: the shortcut in hands-free `sending` gives `pauseListening`. |
| 4813966834 Stop work skips one speech group | Valid: `stopWork` called `interruptSpeech` → `skipCurrent` (head group only). | `TtsPlaybackQueue.skipAll()` invalidates every queued and active group. It keeps invalidations and mute, and ends a pause the way Skip does, so the output is silent and not a hidden pause. `CommandVoiceLoop.silenceSpeech()` calls it, cuts a non-user caption and updates the output state. `stopWork` calls `silenceSpeech()`. | `tts-playback-queue.spec.ts` › "skipAll": three groups with a pause are all dropped, a late sentence of a dropped group is refused, and a new reply plays. Loop spec "stop work silences every queued group and cuts the agent line". The controller spec now asserts `silenceSpeech` and not `interruptSpeech`. |
| 4813966840 Undo overwrites words entered after cancel | Valid: `undoCancel` reset the draft unconditionally. | `undoCancel()` is a no-op while the current draft has text or any clip, so it no longer starts a new generation or drops in-flight transcriptions. The offer is kept (not retired) so the existing NR-01 behaviour still holds: Undo works after the new draft is sent or cleared. | Loop specs "Undo never overwrites words typed after the cancel" (and it works once the draft is cleared) and "Undo never drops a clip narrated after the cancel". The existing NR-01 spec still passes. |
| 4813966846 send error alert persists after edit / narration restart | Valid: only finish/cancel cleared `sendError`. | `editDraft()` and a successful `openCapture()` call `store.setSendError(null)` (design-spec §: "clears on the next send attempt or edit"). | Loop spec "clears the send error on edit and on a new capture". |
| 4813966851 "Skipped" reset by Skip's own state change | Valid: `linkedSignal` reset to false on the immediate move to `silent`. | `command-voice-output-controls.component.ts`: `skipped` is a linkedSignal that stays true across a move to `silent` and resets on any other state (newer speech or mute). A `SKIPPED_LABEL_MS = 2500` timer clears it, is replaced on a re-skip and is cleared on destroy. | Output-controls spec "keeps Skipped through the move to silent for 2.5 s" (fake timers) and "newer speech replaces Skipped at once". The old spec that pinned the buggy "Quiet" was replaced. |

## Decisions

- **Undo vs NR-01** (4813966840). Options: retire the offer when new input arrives (the reviewer's option b), merge, or refuse while the draft is non-empty. Retiring the offer broke the existing NR-01 spec, which deliberately allows Undo after the new draft is sent. I chose to refuse Undo while new words or clips exist and keep the offer. Reversible.
- **Pause and Stop work** (4813966834). `skipAll` ends a user pause, the same as `skipCurrent`, so the output does not show "Quiet" while a hidden pause would hold the next reply. Reversible.
- **PTT Retry** (4813966819). I added the guard in `CommandVoiceLoop.start()` and did not add a new output or route, so no caller can open an unheld PTT mic. Reversible.
- **Lost keyup** (4813966816/25). It cancels (discard, with Undo) and does not pause, following the 4813966825 prompt and the mic button's existing blur behaviour.

## Changed files

- libs/frontend/command-center/src/lib/voice/transcript-noise.ts (+ .spec.ts)
- libs/frontend/command-center/src/lib/voice/command-voice-loop.ts (+ .spec.ts). Now 1017 raw lines, was 988; the max-lines warning was already present.
- libs/frontend/command-center/src/lib/voice/tts-playback-queue.ts (+ .spec.ts)
- libs/frontend/command-center/src/lib/components/command-center-page.component.ts (+ .spec.ts)
- libs/frontend/command-center/src/lib/components/command-center-page.controller.ts (+ .spec.ts)
- libs/frontend/command-center/src/lib/components/command-dock.component.ts (+ .spec.ts)
- libs/frontend/command-center/src/lib/components/command-mic-controls.component.ts (+ .spec.ts)
- libs/frontend/command-center/src/lib/components/command-voice-output-controls.component.ts (+ .spec.ts)

No `.html` template changed. The new host listeners live in decorator metadata.

## Checks (logs in `.ptah/tmp/fix1-*.log`)

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath` voice specs (command-voice-loop, transcript-noise, tts-playback-queue): **3/3 suites, 125/125 tests passed**.
- The same command on component and integration specs (command-center-page.component, command-center-page.controller, command-mic-controls, command-dock, command-voice-output-controls, integration/voice-turn-loop, integration/accessibility-list): **7/7 suites, 188/188 tests passed**.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: **exit 0, 0 errors**.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json` (extra, not required): 25 errors, none in lines added here. They are ResizeObserver casts, es2016-target regex flags (including `WORD_CORE` at HEAD), and shared/worker-protocol files. One error my new spec introduced (`setSendError('refused')`) was fixed.
- `npx eslint <16 changed files>`: **0 errors, 2 warnings**, both already present: `activateDisplaySource` missing accessibility modifier (page component line 118), and `max-lines` on command-voice-loop.ts.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`: **TOTAL 0 unsuppressed site(s)**.
- Not run (forbidden for this lane): `npm run verify`, nx, and `typecheck-templates`. The coordinator should run `npm run verify -- -t typecheck-templates -p ptah-extension-webview` because of the host-listener metadata change.

## Out-of-scope observations

- Hands-free `sending` that started from `hands-free-paused` (Done while paused) has no open device, but the meter and caption now treat it as mic-open for that short send. The store has no capture flag to tell the two cases apart.
