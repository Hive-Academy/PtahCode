# Manual review — commit 5acef3dcff (coalesce voice replies, stop reply pile-up)

Covers correctness, contracts, security/privacy, and host/DI/config, for the exact head
`5acef3dcff37ee8674429b3b646f623154338426` on top of `feat/voice-two-way-layer`'s
`b55a75281f`. Written because the PtahCode Review tool is unavailable tonight. Files in
scope: `command-voice-loop.ts`, `command-center-voice.service.ts`, `command-center.store.ts`.

## Correctness

- **Gap (a), signal path unchanged.** No file under
  `apps/ptah-electron/src/activation/parent-delivery-drainer.service.ts`,
  `sdk-agent-adapter.ts`, `session-lifecycle-manager.ts`,
  `agent-notice-callback-registry.ts`, or `sdk-callbacks.ts` appears in the diff. Confirmed
  by `git show --stat`: only frontend command-center files and task-spec docs changed.
- **Gap (b), stable `'reply'` key.** `nextGroup` no longer special-cases a `reply:\d+`
  pattern; both call sites that used to build `reply:${turnToken}` now pass the literal
  `'reply'` (`command-voice-loop.ts`). A repository-wide search for the old pattern
  (`reply:\$\{`, `reply:\d`) found no leftover reference, so no caller still depends on a
  per-turn key. `sendNow` bumps this group's epoch before every dispatch, and is the one
  function both `flushJoin` (buffered) and `flushJoinThenSend` (immediate) call, so both
  paths invalidate an older, unplayed reply the same way.
- **Gap (c), one shared predicate.** `command-session-controls.component.ts` already used
  one `turnAbortable()` input for both its `@if` render guard (line 39) and its click guard
  (line 91) before this change; it needed no edit. The fix is entirely upstream, in
  `CommandCenterVoiceService.turnAbortable`, which now reads
  `turnStreaming || this.voice.hasPendingSpeechWork`. `hasPendingSpeechWork` reads the
  store's signals (`voiceOutputState`, the new `voiceJoinPending`), so the `computed` stays
  reactive. Render and click now share the exact same boolean, closing the dead-click gap.
- **Gap (d), idle join window.** `DEFAULT_IDLE_JOIN_WINDOW_MS = 900`, overridable via
  `VoiceLoopOptions.idleJoinWindowMs`. `dispatchOrJoin` only applies it when `auto === true`
  (hands-free, silence-triggered finish); a manual/explicit finish calls
  `flushJoinThenSend` directly, bypassing the window. A second `auto` draft inside the
  window pushes onto `pendingJoin.texts` and restarts the timer (debounce), so a burst
  merges into one `submitDraft` call.
- **`SubmitWindow.close()` is a safe no-op when never opened.** The buffered path's
  synthetic `Promise.resolve('sent')` in `dispatchOrJoin` lets `runFinish` reach
  `releaseParkedClips(result)` without `sendNow` ever having opened the window for that
  call. `SubmitWindow.close()` (`submit-window.ts:37-44`) returns `[]` and clears already-
  null state when `closed` is `null`, so this is correctly inert, not a double-close bug.
- **Ordering fix for the NR-02 reorder bug confirmed in place.** `runFinish` calls
  `this.releaseParkedClips(result)` after its own `clearAccepted`/draft-publish work, and
  `sendNow` itself no longer opens the window at the top of `runFinish` (the old, removed
  `this.submitWindow.open()` call at the former top of the function is gone). This is the
  exact ordering `frontend-impl-notes.md` describes as the fix for
  `CommandCenterPageController.endVoice()` wrongly restoring an already-sent draft.
- **Timer/state cleanup on exit.** `exit()` clears `joinTimer` and nulls `pendingJoin`
  (plus `setVoiceJoinPending(false)`) before discarding the submit window, so a pending
  merge buffer cannot fire and send after the loop has exited.
- **Stop cancels the join buffer without losing text.** `abandonAllTurns` calls the new
  `cancelPendingJoin()`, which clears the timer, clears `pendingJoin`, and restores the
  buffered text as an editable draft via `this.draft.edit(...)` — mirrors the existing
  failed-send recovery path in `flushJoin`'s `finally` branch.

## Contracts

- `VoiceLoopOptions.idleJoinWindowMs` is a new **optional** field with a documented default
  (900 ms) — additive, not a breaking change for existing constructors/tests that omit it.
- `CommandCenterStore` gains `voiceJoinPending` (readonly signal) and `setVoiceJoinPending`
  (setter), following the exact existing `voiceOutputState`/`setVoiceOutputState` pattern.
  No existing public member changed signature or was removed.
- `CommandCenterVoiceService.turnAbortable`'s public type is unchanged (`Signal<boolean>`
  via `computed`); only its internal formula changed, so no consumer needs an update.
- `CommandVoiceLoop.hasPendingSpeechWork` is a new public getter, read-only, additive.

## Security / privacy

- No new persistence, logging, or network call. Merged text
  (`pending.texts.join('\n')`) flows through the existing `submitDraft(text, source)`
  path, the same one a single, unbuffered message already used — no new place user speech
  text is written to disk or sent elsewhere.
- No new DI token, IPC channel, or permission is introduced. The change is confined to
  the renderer's `@ptah-extension/command-center` library; no Electron main-process or
  host-boundary file is touched.

## Host / DI / config

- No `NgModule`, `providers` array, or Electron host wiring changed in this diff. The two
  new constants (`DEFAULT_IDLE_JOIN_WINDOW_MS`) and the new store signal are both local to
  `@ptah-extension/command-center`; no cross-library import was added or removed.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/command-center` passed, so the
  additive store/service/loop surface type-checks against existing consumers.

## Verdict

No correctness, contract, security/privacy, or host/DI/config defect found in this manual
pass. This is independent of, and in addition to, the automated code-logic review lane
covering the same head.
