# Code-Logic Re-Review — fix batch 1 (CCV-01 … CCV-05)

- **Task:** TASK_2026_2403_92eb, branch `feat/command-center-live-voice` (uncommitted working tree)
- **Scope of this pass:** only the fix described in `reports/review-fix-1.md` —
  `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts`,
  `voice/submit-window.ts` (new), `model/narration-draft.ts`,
  `components/command-draft-composer.component.ts` and their specs.
- **Contract:** the fix must make the accepted draft genuinely read-only during `submitDraft`,
  must not abort work, must keep hold/resume + session-switch behaviour, and must not lose or
  double-submit a draft.
- **Method:** read-only static review of the current files plus focused tests (see Verification).

## Verdict: **APPROVE**

CCV-01 (serious) and CCV-02 (moderate) are fixed at the right layer with real regression tests:
clips are parked while the accepted snapshot is being submitted, late transcripts wait for the
submit, `clearAccepted` clears by accepted segment prefix, and Retry/Remove are blocked in both
the loop and the composer. CCV-03 and CCV-05 are fixed as described; CCV-04 is fixed for the
per-turn leak that the finding measured.

No remaining path makes a mic/voice control abort work, and I found no way to re-open the
double-submit through the submit window itself. Four **new, non-blocking** defects are listed
below (NR-01 … NR-04); NR-01 is a narrower hole in the same "read-only while sending" invariant
that CCV-01/02 established.

## Finding status

| id | severity | status | evidence |
|---|---|---|---|
| CCV-01 | serious | **RESOLVED** | `voice/submit-window.ts:8-49` — `park()` returns true and buffers the clip while the window is open; `open()`/`close()` own the span. `voice/command-voice-loop.ts:609` — `onClip` returns before `reserveClip` when parked, so no slot and no revision move inside the sent snapshot. `:638` — a transcript that lands during the submit waits for `settled()`. `:715-720` — `releaseParkedClips` closes the window and feeds parked clips into the *next* draft, then restarts the hands-free finish. `model/narration-draft.ts:188-210` — `clearAccepted(snapshot)` removes the accepted prefix and keeps later segments, so the old exact-revision failure is gone; `trimLeading` (`:75-81`) drops the separator left behind. `:768` passes the snapshot. Regression test `voice/command-voice-loop.spec.ts:404-431` parks clip `b` while `submitDraft` is pending, asserts `draft.pendingClips === 0` and text still `'Run the tests'`, then asserts exactly two sends (`'Run the tests'`, `'then lint the lib'`) and an empty draft. `narration-draft.spec.ts:203-231` covers kept clips and kept typed suffix. |
| CCV-02 | moderate | **RESOLVED** | `command-voice-loop.ts:825` (`retryClip`) and `:834` (`removeClip`) return while `micState === 'sending'`; `retryClip`'s transcript also passes the `:638` window wait. `command-draft-composer.component.ts:151-152` disables both buttons via `sending()`, `:122` makes the textarea `readOnly`, `:249` guards `onInput`, `:215` keeps Send gated. Specs `command-voice-loop.spec.ts:433-464` (no transcribe call, no revision change, one send) and `command-draft-composer.component.spec.ts:178-200` (both buttons `disabled`, clicks emit nothing) assert behaviour, not just markup. |
| CCV-03 | minor | **RESOLVED** (with NR-03 residual) | `command-voice-loop.ts:705-711` — the `.finally` of `finishDraft` settles the mic whenever it is still `'sending'`, which covers both generation early returns (`:731`, `:744`) and a throw. Spec `command-voice-loop.spec.ts:466-477` resets the generation mid-finish and asserts `micState !== 'sending'` and no submit. The failed-clip branch still settles itself (`:734-739`). |
| CCV-04 | minor | **RESOLVED** for the reported leak | `command-voice-loop.ts:265-272` — `nextGroup` returns `{ epoch: 1 }` for `reply:<token>` without a map entry, and `awaitingTurnToken` is single-use (`:377`, `:391`, `:414`), so the per-turn growth is gone. Residual (non-blocking): `status:<workId>` keys (`:354`) and `staleThrough` entries from `skipCurrent` (`tts-playback-queue.ts:165-179`, `:187-190`) still accumulate as before. |
| CCV-05 | minor | **RESOLVED** | `command-voice-loop.ts:202-212` — when sentences are only synthesizing, the state is `speaking` only if it already was (inter-sentence gap); otherwise `silent`. Spec `command-voice-loop.spec.ts:592-604` asserts `silent` before `audio.play` and `speaking` after, and `:579-590` still asserts `held` while narrating. |

## New findings introduced / left by this fix

| id | severity | file:line | problem | concrete fix |
|---|---|---|---|---|
| NR-01 | minor | `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts:814-821` | **`undoCancel` is still an unguarded draft mutation during `'sending'`.** The CCV-01/02 contract is "the accepted draft is read-only while submitting", and `editDraft`/`retryClip`/`removeClip` were guarded, but the Undo action of the "Draft discarded." toast is live during a send: the page renders the toast's `Undo` button and calls `voice.undoCancel()` unconditionally (`components/command-center-page.component.spec.ts:691-701` proves the wiring). `undoCancel` calls `draft.reset(text, source)` and bumps `generation` (`narration-draft.ts:213-218`), so the send that resolves afterwards hits `accepted.generation !== this.generation` (`narration-draft.ts:189`) and clears nothing. If the restored cancelled text is the same words that were just sent, the draft keeps them and the next hands-free pause sends them again — a narrow, user-triggered duplicate. | Guard it like the other mutators: `if (this.store.micState() === 'sending') return;` in `undoCancel` (keep `cancelled` so the user can retry the undo after the send settles), or defer the restore until `finishDraft()` resolves. Add a spec that clicks Undo during a pending send and asserts the generation/revision did not move. |
| NR-02 | minor | `command-voice-loop.ts:715-720`, `:745-750` | **The hands-free auto-finish is started before the parked clips' transcripts settle.** `releaseParkedClips` calls `void this.onClip(clip)` and immediately `void this.finishDraft()`; the new `runFinish` then waits in `settleInFlight`. Consequences: (a) a parked clip that transcribes to noise/empty burns a whole finish and ends at `:746-749` with `'Nothing to send yet.'` toast the user never asked for; (b) if the *completed* send returned `'failed'`/`'refused'`, that kept draft is re-attempted immediately with the parked clip appended (no page-level `finishDraft` result handling — only the loop's own toasts). No data loss and no duplicate of the already-sent text, but it is user-visible churn on a noisy mic. | Make the auto-finish conditional on the parked result: set a `pendingAutoFinish` flag in `releaseParkedClips`, and after `settleInFlight()` in `runFinish` send only when the draft text is non-empty and the previous result was `'sent'`/`'empty'`; suppress the `'Nothing to send yet.'` toast for auto-started finishes. |
| NR-03 | minor (latent) | `command-voice-loop.ts:705-710`, `:731`, `:742`; `:437-439`, `:691-695` | **CCV-03's `.finally` can settle `'idle'` while the capture device is still open.** Both generation early returns (`:731`, `:744`) happen *before* `releaseDevice()` at `:742`, so the finally sets `restingMicState()` — `'idle'` in tap/PTT even though `this.capture` is non-null. `start()` then returns `true` without changing state (`:438`), so the primary control reads "Narrate" but does nothing until the next sound flips VAD or the page exits. Reachable only by a draft reset inside the finish's `settleInFlight()` window (Undo from a previous cancel, timing-dependent); previously this path was visibly stuck in `'sending'`. | Release the device on the early returns (or move `releaseDevice()` above the generation check / into the finally for non-hands-free modes) so state and device agree. The CCV-03 spec asserts only `micState`, which is why this slipped through — add an assertion that the capture was released (`coordinator.stopVoiceLocally` / `capture === null`). |
| NR-04 | minor (latent) | `voice/submit-window.ts:46-49`; `command-voice-loop.ts:709-718` | **`SubmitWindow.discard()` clears the buffer but leaves the window open.** If `cancelDraft`/`exit` runs while a submit is still pending (today blocked in the UI: composer `readOnly`, mic Cancel `disabled` and `onCancel` guarded at `components/command-mic-controls.component.ts:268-272`, Esc not mapped for `'sending'` at `components/command-dock.component.ts:280-284`), a clip arriving after the discard is parked again and then released by the finishing submit's `finally` into the reset draft. `discard()` should end the span, not just empty it, to make "discarded" and "closed" mean the same thing for a late clip. | Have `discard()` also null `closed`/`release` (or add `abandon()`), and keep `exit`'s `!this.active` guard as the last line of defence. |

## Checked and found sound after the fix

- **Submit window cannot be re-entered or deadlocked:** `finishDraft` dedupes through
  `this.completion ??=` and clears it before `releaseParkedClips`, so the auto-finish starts a
  genuinely new completion. `runFinish` opens the window only after `settleInFlight()` and with
  no `await` between the final snapshot (`:743`) and `open()` (`:754`), so no clip and no
  transcript can slip into the accepted snapshot; `transcribe`'s `settled()` wait (`:638`) is
  therefore only defence in depth (also not covered by any spec).
- **Clear path:** `clearAccepted` compares the accepted prefix by segment identity/value
  (`narration-draft.ts:69-72`, `:192-205`); nothing can change segments during the window
  (edits/retry/remove guarded, clips parked), so the prefix still matches on success and the
  clear is no longer revision-fragile. The typed-suffix branch (`:199-201`) and `trimLeading`
  produce the expected `"now"` in `narration-draft.spec.ts:223-231`.
- **Hands-free re-send after settle:** after a `'sent'`, the draft is cleared, the parked clip
  is transcribed into a new draft and the follow-up send carries only the new speech
  (`command-voice-loop.spec.ts:404-431`); a failed transcription of a parked clip is caught by
  the `hadFailedClip` re-check (`:726`, `:732-741`) because `hadFailedClip` is sampled before
  `settleInFlight`, so the clip is kept with Retry instead of being cleared.
- **Abort isolation unchanged:** the fix touches no control path; `chat:abort` still comes only
  from the shared stop (`command-center-page.controller.ts:425-432`), and the voice-loop
  `afterEach` asserts no `chat:abort`/`coordinator.stop` for every spec (`:167-185`).
- **Hold/resume:** `'sending'` stays in `CAPTURING_STATES` (`:82-87`), so TTS stays held across
  the submit and resumes on the settled mic state; the parked-clips path re-holds through
  `pendingClips > 0` (`:214-223`).

## Verification (focused only — no `npm run verify`, no `nx`, no build/serve/e2e)

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false
  --runTestsByPath voice/command-voice-loop.spec.ts model/narration-draft.spec.ts
  components/command-draft-composer.component.spec.ts` → **3 suites, 66 tests passed**.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` → **exit 0**.
- `npx eslint` on the four changed sources → **0 errors, 1 warning** (pre-existing `max-lines`
  on `command-voice-loop.ts`: 801 counted vs 700). Matches `review-fix-1.md`.

## Observations / follow-ups (not defects of this fix)

- `staleThrough` (`voice/tts-playback-queue.ts:87`) still grows one entry per skipped group, and
  `status:<workId>` keys still grow per distinct work item — same class as CCV-04, left open.
- `submit-window.ts` is a small, purely synchronous state holder with no spec of its own; the
  loop spec covers its behaviour indirectly. A direct spec (park → settled → close ordering,
  discard) would make NR-04 cheap to pin.
- No vacuous or behaviour-mocking tests were found in the changed specs; the new assertions
  fail if the park/clear/guard logic is removed.

No commit, push, PR or workspace-wide check was performed. Only this report file was written.
