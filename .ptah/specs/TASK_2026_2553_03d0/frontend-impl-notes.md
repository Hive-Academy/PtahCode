# Frontend implementation notes (TASK_2026_2553_03d0) — COMPLETE

This supersedes the earlier "PARTIAL, blocked" framing in this file: all 6 remaining test
failures from that handoff are root-caused and fixed (3 were stale assertions describing the
old, now-incorrect timing; 3 were real production bugs this task's own refactor introduced).
All counts below are from the actual run, not carried over from an earlier note.

## Files changed
- `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts`
- `libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts`
- `libs/frontend/command-center/src/lib/model/command-center.store.ts` (added `voiceJoinPending`
  signal + setter, mirroring the existing `voiceOutputState` pattern)
- `libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts`
- `libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts` (new gap-(c)
  test)

`tts-playback-queue.ts` and `command-session-controls.component.ts` needed NO code changes:
`invalidate` already drops active+pending+future-stale sentences, and the component already uses
one `turnAbortable()` predicate for both render and click — the real fix for gap (c) was
broadening the *source* signal in `command-center-voice.service.ts`, not the component.

## What works (verified by tests, all passing)
- Gap (b): `onTurnBoundary` uses a stable `'reply'` key; `nextGroup` no longer special-cases it.
  `sendNow` bumps that epoch on every confirmed send (buffered flush or immediate), invalidating
  an older unplayed/still-playing reply, on both the buffered and the immediate-send path.
- Gap (c): `turnAbortable` in `command-center-voice.service.ts` also reads
  `this.voice.hasPendingSpeechWork` (store's `voiceOutputState`/`voiceJoinPending` signals), so
  Stop shows and works from pending speech or a buffered join alone, with no backend turn
  streaming. New test: `command-center-voice.service.spec.ts` › "keeps Stop abortable from
  pending speech alone, with no backend turn streaming (gap c)" — confirmed to fail against the
  pre-fix `turnAbortable` (stash-verified) and pass after.
- Gap (d): `DEFAULT_IDLE_JOIN_WINDOW_MS = 900` (overridable via `VoiceLoopOptions.idleJoinWindowMs`,
  the join window in ms the task asked to be reported). Three quick **auto** (silence-triggered)
  hands-free drafts merge into one `submitDraft` call; one isolated one flushes after the window;
  a manual/explicit finish (Done, Enter, PTT release, end phrase, Retry) is `auto === false` and
  bypasses the window entirely, so a single typed or explicit send is never delayed.
- Stop (`abandonAllTurns`) also calls `cancelPendingJoin()`, restoring buffered text as an
  editable draft via `this.draft.edit(...)`, never sending it late.
- Gap (a): resolved by not diverting — see `fix-notes.md`. No backend file changed.

## Real production bugs found and fixed while closing out the remaining test failures
These were introduced by this task's own buffering refactor (the fix for the R1 regression
described in `decisions.md`), not pre-existing:

1. **Dead `deferWindowClose` writes.** An earlier, abandoned fix attempt left two writes
   (`dispatchOrJoin`, `exit`) to a field that was never declared — a real `tsc` compile error
   (`TS2339`), invisible to `ts-jest`'s transpile-only test run. Removed both; nothing read the
   field, so there is no behavior change.
2. **`pendingSendOrigin` cleared before the deferred real send read it.** `runFinish` set
   `pendingSendOrigin` from `captureEndedAt`, then immediately cleared it after `dispatchOrJoin`'s
   *synthetic* resolve for the buffered path — well before the real, timer-deferred `sendNow` call
   (and the `armTypedTurn` it triggers) ever read it. Latency marks silently went missing
   (`turns and exit › records cold-worker then warm latency from the capture end`). Fixed by
   carrying the first message's origin on `pendingJoin.origin` and restoring it in `flushJoin`
   right before the real send.
3. **`submitWindow.close()` (and so `sendSettled()`) resolved before the draft was cleared on a
   successful manual send.** Moving `releaseParkedClips` into `flushJoinThenSend`'s own `finally`
   (to fix the earlier NR-02 text-reordering bug) made the window close — and `sendSettled()`
   resolve — one microtask hop before `runFinish`'s own `clearAccepted`/`publishDraft` ran.
   `CommandCenterPageController.endVoice()` relies on `sendSettled()` to know the draft has
   already reached its final state before deciding whether to restore a snapshot, so this raced
   and incorrectly restored the just-sent text
   (`command-center-page.controller.spec.ts` › "never restores a draft whose send is already in
   flight and later succeeds..."). Fixed by moving the window-close call for the immediate-send
   path back into `runFinish`, after `clearAccepted`, leaving it a safe no-op for the buffered
   path (whose own, later `flushJoin` call still owns closing its own window).
4. A pre-existing dead variable (`startFinish`'s `result`, no longer read since the
   `releaseParkedClips` call that used to read it moved out of `startFinish`) — removed
   (`@typescript-eslint/no-unused-vars`).
5. One of this task's own new tests (`reply coalescing › merges a hands-free follow-up that
   arrives while a turn is in flight`) was missing the `h.loop.armTypedTurn()` call needed to put
   the loop into "a turn is in flight" (`awaitingBoundary`) in the first place — without it every
   buffered follow-up started its own idle-window timer instead of joining the one turn already in
   flight. Added the missing call with a comment explaining why it is needed.
6. One pre-existing test (`output control (R-P1b-4)`) asserted the *old*, pre-fix behavior: a
   reply held during narration used to resume and play once the narrated draft finished sending.
   Gap (b) now intentionally invalidates it instead (a confirmed newer message always supersedes
   an unplayed reply, even one the user never heard before sending). Renamed and updated the test
   to assert the new, correct behavior, with a comment explaining the intentional change.

## Verify run (final)
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false
  --runTestsByPath <the 3 spec files above>` → **201 passed, 201 total**.
- `npm run verify -- --related -p @ptah-extension/command-center` → clean (480 passed project-wide
  on the first pass that caught bug 3 above; re-run after the fix is clean).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/command-center` → 2 tasks succeeded.
- `npx eslint` on every changed file → 0 errors (1 pre-existing `max-lines` warning on
  `command-voice-loop.ts`, unrelated to this change).

## Not started (disclosed, out of this task's required scope)
- R3's frontend-only signal-priority classification (`peer`-origin turn exemption from the shared
  `'reply'` key) — see `fix-notes.md`'s own follow-up section. Not required by the user's 4-gap
  checklist; left as a named follow-up.
- A dedicated `CommandSessionControlsComponent`-level click test for gap (c): the component needed
  no code change (it already used one shared predicate for both render and click), and the new
  service-level test above exercises the one place that predicate's correctness actually changed.
