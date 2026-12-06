# Review fix 1 — code-logic-review.md (CCV-01 … CCV-05)

Worktree: `.claude-worktrees/command-center-live-voice` (branch `feat/command-center-live-voice`).
No git operations were run. Paths below are relative to `libs/frontend/command-center/src/lib/`.

## CCV-01 (serious) — hands-free double-submit

- NEW `voice/submit-window.ts` — `SubmitWindow`: the span in which an accepted snapshot is being
  submitted. Clips that close inside it are parked (in capture order). `settled()` resolves on close.
- `voice/command-voice-loop.ts:754` — `runFinish` opens the window right before `submitDraft`.
- `voice/command-voice-loop.ts:609` — `onClip` parks the clip while the window is open, so no slot is
  reserved in the sent draft and the revision does not move during the submit.
- `voice/command-voice-loop.ts:705-720` — `finishDraft().finally` closes the window and
  `releaseParkedClips()` feeds the parked clips into the next draft; in `hands-free-listening` it
  starts the next finish (the auto-send the parked clip would have triggered).
- `voice/command-voice-loop.ts:638` — `transcribe` waits for the window to close before applying any
  result that lands mid-submit (re-check before applying a transcript).
- `voice/command-voice-loop.ts:802`, `:893` — `cancelDraft` and `exit` discard parked clips.
- `model/narration-draft.ts:188` — `clearAccepted(accepted: NarrationDraftSnapshot)` (defence in
  depth): removes the accepted segments when they are still the draft's prefix (same generation),
  keeps anything appended after them, trims the leading separator (`trimLeading`, `:75`) and keeps
  text typed onto the last accepted user segment. Segment identity via `sameSegment` (`:69`). No exact
  global-revision match is required any more.
- `voice/command-voice-loop.ts:768` — the call site passes the snapshot.

The tap/PTT path is unchanged: the window opens after `releaseDevice`, and `onFrame` already ignored
VAD while `sending`. Clips that arrive during `settleInFlight` (before the snapshot) still join the
send, as before.

## CCV-02 (moderate) — Retry/Remove during a send

- `voice/command-voice-loop.ts:825` `retryClip` and `:834` `removeClip` return while
  `micState() === 'sending'`; `retryClip`'s transcript also goes through the `transcribe` re-check
  above.
- `components/command-draft-composer.component.ts:151-152` — Retry and Remove are
  `[disabled]="sending()"`.

## CCV-03 (minor) — stuck `sending`

- `voice/command-voice-loop.ts:707-708` — `finishDraft().finally` settles to `restingMicState()`
  whenever the mic is still `sending`. It covers the two generation early returns and a throw. The
  failed-clip path settles out of `sending` itself, so tap/PTT failed-clip behaviour is unchanged.

## CCV-04 (minor) — unbounded `groupEpochs`

- `voice/command-voice-loop.ts:266-267` — `reply:<turnToken>` keys are used at most once per token
  (each token is cleared from `awaitingTurnToken` on its first boundary or abandon), so they return
  `{ key, epoch: 1 }` without a map entry. That matches the old result (epoch 1, no invalidation),
  and the map stays bounded by status/prompt/retry keys.

## CCV-05 (minor) — "Speaking" before audio

- `voice/command-voice-loop.ts:208-210` — when sentences are only synthesizing (not playing, held or
  paused), the state stays `speaking` only if it was already `speaking` (the gap between sentences of
  a reply). Otherwise it is `silent`, so "Speaking" first shows on an actual `playing` event, per
  `design-spec.md:103`. No existing spec contradicted the design, so none were changed for this.

## Regression tests

- (a) `voice/command-voice-loop.spec.ts:404` — hands-free clip closes while `submitDraft` is pending:
  it is parked, the sent text is cleared, the next finish sends only the new speech.
- (b) `voice/command-voice-loop.spec.ts:433` — Retry/Remove during `sending`: no transcribe call, no
  revision change, one send; `components/command-draft-composer.component.spec.ts:178` — buttons
  disabled and emit nothing while sending.
- (c) `voice/command-voice-loop.spec.ts:466` — generation reset during `settleInFlight` leaves the mic
  out of `sending`, nothing sent.
- (d) `model/narration-draft.spec.ts:203` — `clearAccepted` keeps a clip settled and a slot reserved
  after the snapshot; `:223` keeps text typed onto accepted user text. The existing parity-31 test
  (`:181`) was moved to the snapshot signature. It still asserts the refusal on an in-place edit and
  on a generation change.
- CCV-05: `voice/command-voice-loop.spec.ts:592` — `silent` while synthesizing, `speaking` once play
  starts.

## Checks run (focused only; no `npm run verify` / nx / build)

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false
  --runTestsByPath <voice-loop, narration-draft, draft-composer specs>`: 3 suites passed, 66 tests
  passed.
- Same runner over `command-center-page.component.spec.ts`, `command-center-page.controller.spec.ts`
  and all 5 `integration/*.spec.ts`: 7 suites passed, 146 tests passed.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json`: exit 2, with 25
  errors. All of them are in files this fix did not touch: `command-center-page.component.spec.ts`,
  `integration/delegation-and-status.spec.ts`, `integration/session-identity-and-lock.spec.ts`,
  `scene/*.spec.ts`, `voice/transcript-noise.ts`, and `libs/shared`/`libs/worker-protocol` sources.
  None are in a changed file.
- `npx eslint` on the 7 changed files: 0 errors, 1 warning. The warning is the existing `max-lines`
  warning on `command-voice-loop.ts`: 801 counted lines against the 700 limit. The file grew from
  890 to 914 physical lines. The parking logic went into `submit-window.ts` to keep that growth small.

## Not changed / observations

- `TtsPlaybackQueue.staleThrough` (`voice/tts-playback-queue.ts:87`) also gains one entry per skipped
  `reply:<token>` group. It is outside this batch, and it is the same kind of slow growth as CCV-04.
- No voice or mic path calls `chat:abort`. The voice-loop spec `afterEach` asserts this for every
  test.
