# Manual review — TASK_2026_2553_03d0, PR 1 (coalescing without the join buffer)

Covers correctness, contracts, security/privacy, and host/DI/config for the final PR 1 diff on
`feat/voice-reply-coalescing` against `main`. Files in scope: `command-voice-loop.ts`,
`command-voice-loop.spec.ts`, `command-center-voice.service.ts`,
`command-center-voice.service.spec.ts`, `command-center-page.controller.spec.ts`, and the new
visual-check shot spec.

This supersedes the two earlier rounds in this folder. Round 1 covered the idle join-window
buffer (gap d), which the owner later rescoped out of this release entirely (kept on local
branch `feat/voice-reply-join-window` for PR 2). Round 2
(`code-logic-review-round2.md`, independent `codex` review) found the join-buffer removal itself
clean, but flagged three Serious/Moderate defects plus one new regression this task's own refactor
introduced; this round confirms each is now fixed or, for one, accepted as a documented limit.

## Correctness

- **Hang after a mode change during a send — fixed.** `runFinish`
  (`command-voice-loop.ts`, around line 1163) only released the submit window
  (`releaseParkedClips`) on its happy-path exit. The early return that fires when the draft's
  `generation` changes while `sendNow`'s network call is still in flight skipped it. Confirmed via
  `git diff origin/main...HEAD` that this is this task's own refactor, not pre-existing on `main`:
  baseline always released the window from `startFinish`'s own `.finally()`, covering every exit
  path. A generation change is reachable mid-send because `pauseListening()` does not check
  `CAPTURING_STATES` and moves the mic off `'sending'`, which then lets `setMicMode()` run and
  bump the draft generation while `sendNow` is still awaited. Fixed by releasing the window on
  that early-return path too (`command-voice-loop.ts:1163-1169`); `SubmitWindow.close()` is a safe
  no-op when nothing parked. Proved with a new test,
  `command-voice-loop.spec.ts`: "releases the submit window when a mode change retires the draft
  mid-send" — fails without the fix (the window never closes, `sendSettled()` hangs forever) and
  passes with it, including a parked clip actually landing in the next draft afterward.
- **`retrySpeech()` could replay a superseded reply — fixed (round 2 §4).** A new
  `lastReplyEpoch` field (`command-voice-loop.ts:162`) records the `'reply'` epoch a failed reply
  was valid under, set in `onTurnBoundary` (`command-voice-loop.ts:537`) right alongside
  `lastReply`. `retrySpeech()` (`command-voice-loop.ts:461-467`) now refuses to replay once a
  newer confirmed send has moved the shared `'reply'` epoch past that point. Proved with a new
  test: "ignores Retry once a newer message has superseded the failed reply" — a failed reply is
  superseded by a later confirmed send, Retry is clicked, and no new synthesis or playback
  happens.
- **`trackTurnStatus`/`turnAbortable` coupling deferred error status — fixed (round 2 §3).**
  `CommandCenterVoiceService` now exposes `turnStreaming` (`command-center-voice.service.ts:81`,
  pure "backend turn is streaming", matching `#1940` baseline's `turnAbortable` semantics) and
  wires it into `trackTurnStatus` (`command-center-voice.service.ts:257`) instead of the combined
  `turnAbortable` (streaming OR speech-pending). `turnAbortable` itself is unchanged and still
  drives Stop visibility and `stopWork`'s guard — gap (c) stays correct. `submitDraft()`'s
  cosmetic `followUp` toast/label still reads `turnAbortable()`; left as-is, a known
  lower-severity trade-off, not part of this fix round. Proved with a new test in
  `command-center-page.controller.spec.ts`: "settles status at the terminal pulse even while a
  reply is still speaking" — the backend turn ends while speech is still queued; session status
  settles to `idle` immediately, while `turnAbortable()` (Stop) stays `true` until the speech
  itself finishes.
- **Peer-signal pulse misattribution (round 2 §2) — confirmed, accepted as a documented PR 1
  limit, not fixed.** `TerminalTurnPulse` carries no field identifying which send, if any,
  produced it (`libs/frontend/chat-state/src/lib/tab-manager.service.ts:150-163`). The service's
  pulse correlation (`command-center-voice.service.ts:276-298`) can therefore misattribute an
  unrelated same-tab peer/lane completion to an armed human turn's slot. This logic is unchanged
  from `main`; what changed is that this task's new shared `'reply'` epoch (gap b) can now
  silently drop such a misattributed reply if it is still unplayed when a later human send is
  confirmed, whereas on `main` nothing is ever invalidated (confirmed via
  `git show origin/main:.../command-voice-loop.ts`: each turn reserves its own
  `reply:${turnToken}` key there, so a misattributed reply still plays, only mislabeled). No safe
  fix exists inside PR 1's frontend-only scope: there is no identifying data to tighten the
  correlation check against, and re-adding the separate tracked/untracked epoch-key mechanism was
  explicitly ruled out by the owner. Accepted on the condition — proved with a new test in
  `command-center-voice.service.spec.ts`, "keeps the user's own two replies after a same-tab peer
  reply is misattributed and dropped, and leaves a clean state after" — that: (1) the user's own
  two sends around the misattributed pulse both still get their own reply spoken under the normal
  rules; (2) the written reply always still reaches the user through the durable chat write,
  independent of voice (architectural separation, not re-tested here); (3) state is fully clean
  afterward — no leftover armed turn, Stop clears, and a further voice send still works normally.
  Filed as a backend follow-up, `TASK_2026_2567_7d73` (add an origin/turn id to
  `TerminalTurnPulse`), related to `TASK_2026_2565_7d85` (live voice in chat) with the explicit
  ordering requirement that it land first, since that feature makes mixed completions more
  frequent.
- **Everything round 2 found already resolved, still resolved.** Buffer removal (round 2 §1),
  normal-ordering supersession (round 2 §4 main case), Stop-during-synthesis occupancy (round 2
  §5), and immediate-send batching intent (round 2 §6) are all unchanged by this round's fixes;
  re-ran the full related suite below to confirm no regression.

### Round 3 (independent review of the above) — two Serious findings, both fixed

- **A retired send could close a later send's window (round 3 §1) — fixed.** The owner-generation
  guard above closes a gap in its own first version: `exit()`/`cancelDraft()` discard the submit
  window directly and clear `this.completion` the moment they retire a draft, without waiting for
  that draft's own dangling `sendNow` promise to settle. A later send can reopen the same
  `SubmitWindow` instance for its own, newer generation before the retired send's early return
  runs. Without an ownership check, that early return would close the later send's window,
  resolving its `sendSettled()` early and draining its parked clips before it actually finished —
  risking a duplicate submission if something (e.g. End voice) reads the draft as unsent in that
  window. Fixed with `submitWindowOwnerGeneration` (`command-voice-loop.ts`, set in `sendNow`),
  checked before releasing. Proved with a new test, "does not close a later send's submit window
  from a retired send's own release" — fails without the guard (window closes, clip drains
  immediately) and passes with it (window and clip stay the later send's own until it finishes).
- **A retry could escape supersession (round 3 §2) — fixed.** `retrySpeech()`'s click-time epoch
  guard (first fix round) only blocks a retry clicked *after* supersession. A retry clicked while
  still eligible enqueues under its own `'reply:retry'` key; a newer confirmed send's epoch bump
  on the shared `'reply'` key never reaches that key, so the retry could still play after all if
  its synthesis was still in flight when the newer send was confirmed. Fixed: `armTypedTurn` now
  also invalidates the current `'reply:retry'` group when it bumps `'reply'`, whenever a last
  reply exists to supersede. Proved with a new test, "invalidates an in-flight retry once a newer
  message is confirmed" — fails without the fix (the stale retry's audio plays) and passes with
  it.
- **Pulse-misattribution proof tightened (round 3 §3, Moderate) — partially addressed, remaining
  scope accepted.** The proof test now also asserts the third send actually succeeds
  (`sendCommand` resolves `true`, one armed turn) before counting its reply, closing the
  reviewer's "ignores C's send result" gap. The reviewer's broader point — that the test proves
  fact 1 for one specific pulse-timing schedule, not every possible interleaving — is accepted as
  intentionally out of scope: the owner's three conditions were stated against the one documented
  trace this test reproduces (matching round 2 §2's own trace), not a general timing proof, and
  the real fix for the underlying ambiguity is the filed backend follow-up (`TASK_2026_2567_7d73`),
  not a frontend test that tries to cover every schedule of an admittedly unfixable correlation
  gap.
- **Round 3 §4 and §5 — no code change required.** §4 confirms the `turnStreaming` fix (first
  round) is correct and distinguishes the two settlement paths. §5 (Moderate: local Stop can
  promise to stop running delegated agents while speech is pending in `awaiting-background`; Minor:
  idle speech still labels a send as a follow-up) are both pre-existing `turnAbortable`/`stopWork`
  trade-offs from the prior commit (`a02ba0f598`) that this task's fixes do not touch or worsen;
  the Minor one is the same cosmetic `followUp` trade-off round 2 §3 already deferred. Left as
  known, out-of-scope-for-PR-1 items, not blocking (0 Blocking in round 3).
- A fourth, narrowly-scoped review (`code-logic-review-round4.md`) re-reviewed only this
  incremental fix commit against round 3's own two Serious findings: **APPROVE, 0 Blocking, 0
  Serious, 0 Moderate, 1 Minor.** Both Serious findings confirmed resolved. The one Minor finding
  — invalidating `'reply'` pumps the queue before the separate `'reply:retry'` invalidation runs,
  so a ready retry could in theory slip in a redundant `play()` call in the same stack — is fixed
  too: `armTypedTurn` now invalidates `'reply:retry'` before bumping `'reply'`, so both
  invalidations land before either one pumps the queue.

### Round 5c (independent review of the coordinator's own post-round-4 fixes) — two findings, both fixed

The coordinator found two more defects after round 4's approval (a widened Stop signal
misreading backend completions as user sends, and a backend completion able to cut the user's
own reply short) and committed the fix as `6a438e6cc4`. Two further independent review rounds
(5 and 5b, `code-logic-review-round5.md` and `code-logic-review-round5b-delta.md`) found and the
coordinator fixed several defects in that commit's own Skip/Stop/Retry handling, folded into
`6a438e6cc4`. A third, narrower round (`code-logic-review-round5c-retry-fix.md`) then re-reviewed
only the Retry path and found two more real bugs in that same fix, both now fixed:

- **Serious — Retry could speak the wrong reply after an interleaved failure order.**
  `onSpeechFailure()` deleted the `pendingReplyText` map entry immediately after copying it into
  `failedReply`. A multi-sentence reply shares one `attempt` id across all its sentences. If
  reply A's first sentence failed (consuming/deleting its entry), then an unrelated reply B
  legitimately failed next (correctly overwriting `failedReply` with B's own text, since the most
  recent failure owns Retry), and then A's second sentence later also failed, A's entry was
  already gone, so `failedReply` stayed stuck on B's text instead of snapping back to A. Fixed by
  leaving the map entry in place on failure-consume; `onPlaybackState()`'s existing
  `hasAttempt()`-driven cleanup (already in place from round 5b) is now the sole place that
  deletes an entry, which happens only once every sentence of that attempt has settled. Proved
  with a new test, "a second, later sentence of the same reply can still re-pin Retry after an
  unrelated reply failed in between" (`command-voice-loop.spec.ts:1573-1664`) — fails without the
  fix (Retry targets the wrong reply) and passes with it.
- **Moderate — a muted or inactive reply leaked a `pendingReplyText` entry forever.**
  `onTurnBoundary()` and `abandonTurn()`'s failed/timed-out branch both called
  `rememberReplyText()` unconditionally, even when the immediately-following `enqueueSpoken()`
  call was about to silently no-op (muted output, or inactive) and so would never enqueue
  anything, meaning the queue would never reach a terminal event, meaning the `hasAttempt()`-based
  cleanup above could never fire. Fixed by guarding both call sites with `this.active &&
  !this.outputMuted`, the same condition `enqueueSpoken()` itself checks, so an entry is only
  created when something will actually be enqueued. Proved with a new test, "a muted or inactive
  turn never leaks a pendingReplyText entry" (`command-voice-loop.spec.ts:1675-1700`) — fails
  without the fix (the entry leaks) and passes with it.

### Round 6 (independent review of the full reply state machine at `0c0328b3f0`) — REVISE, not yet fixed

At the peer coordinator's request, a fourth independent review (`code-logic-review-round6-state-
machine.md`) reviewed the complete life cycle of a reply as one state machine — arrival,
synthesis, queue, play, skip, stop, failure, retry, mute, inactive, and end — instead of only the
round-5c diff. Verdict: **REVISE, 0 Blocking, 1 Serious, 4 Moderate, 1 Minor.** Both requested
out-of-arrival-order failure traces (B fails then A; A's first sentence fails, then B fails, then
A's second sentence fails) select the correct reply on the first Retry click, confirming round
5c's fix holds for those two traces. The new findings are in different corners of the same
Retry/`pendingReplyText` design: a second Retry click before the first click's retry resolves can
discard that retry and speak a different, stale reply instead (Serious); a reply whose text
sanitizes to zero sentences never gets a terminal queue event and leaks its map entry until
`exit()`; `exit()` does not clear `lastReply`/`lastReplyEpoch`, so a restarted session can still
offer Retry for a reply from the previous session; a failed prompt with no reply payload can still
show a Retry action that fires on an unrelated reply; and a confirmed send's two invalidations are
not atomic with the queue pump between them, so a stale reply can start playing for one tick
before the second invalidation stops it.

**Decision: redesign, built into this PR.** Four independent rounds in a row (5, 5b, 5c, 6) had
each found a real, different defect in this same hand-rolled combination of a per-attempt map, a
single-value failure pin, and a separate last-reply fallback. That pattern was evidence the data
model itself, not any one bug, was the problem. Sent the peer coordinator a short proposal to
replace the scattered `pendingReplyText`/`failedReply`/`lastReply`/`lastReplyEpoch`/
`synthFailedIds` state with one record per reply. The peer approved it, with three corrections to
the proposal, and asked for it to be built into this PR rather than deferred, because PR 1 was not
yet merged and had a known Serious defect. See round 7 below for the implementation.

### Round 7 (redesign: one `ReplyRecord` per attempt, replacing the scattered reply fields)

Built per the peer's three corrections to the proposal: (1) while any record at the current
`'reply'` epoch is `'retrying'`, Retry has no target at all — no fallback to another record; (2)
traced the UI's only path to the `retry-speech` toast action
(`command-center-page.component.html`'s `@if (toast.action === 'retry-speech')` gate, set only by
`reportSpeechFailure()`, called only from `onSpeechFailure()`) and found no reachable case where
`failedReply` is null when the button is clickable, so the old `lastReply` fallback was dead code
from the UI's own standpoint; removed it entirely, with no replacement; (3) a `'done'` or
`'discarded'` record leaves the map immediately, and a `'failed'` record leaves only when retried
to success, superseded by a newer user message, or at exit — the map does not grow across a long
session. The state table was written first (`design-reply-record.md`), then the four new tests
below, then the code, per the coordinator's own work plan.

`lastReply`, `lastReplyEpoch`, `failedReply`, `pendingReplyText`, and `synthFailedIds` are all
removed, with no renamed or re-exported remnant. A single `replies: Map<number, ReplyRecord>`
(keyed by attempt id) replaces them, where `ReplyRecord` is `{ text, epoch, status: 'active' |
'failed' | 'retrying', failedAt }`. `TtsPlaybackQueue`'s `PlaybackFailure` callback gained a fourth
`stage: 'synthesis' | 'playback'` parameter, so the queue tells the caller directly which stage
failed instead of the caller tracking it itself in `synthFailedIds` (round 6 finding 6). A new
`invalidateMany()` on the queue raises every given group's stale-through threshold before pumping
the discard check once, so two groups invalidated together (a confirmed send's own `'reply'` key
and any live `'reply:retry'` key) cannot have a stale sentence slip a `play()` in between the two
thresholds being raised (round 6 finding 5).

A design bug was found and fixed while writing the tests, not during review: Retry must select
the `'failed'` record of the **most recently failed** reply, but "most recent" means the most
recent failure *event*, not the highest attempt id — `MAX_IN_FLIGHT` lets two sentences from
different replies fail out of their own creation order. Fixed with a new monotonic `failedAt`
counter, bumped each time a record becomes `'failed'`, and selection now compares `failedAt`
instead of `attempt`. A test written against the attempt-id version of the selection rule caught
this directly (it expected the reply that failed later in time to win, and failed until the
counter was added).

Four new tests, one per round-6 finding with an independent, observable effect (finding 3 is
covered by an added assertion in the existing `armTypedTurn` sweep test; finding 6 is structural,
with no separate observable effect of its own):

- "a second Retry click before the first click's own retry resolves does nothing, even with
  another failed reply waiting" (finding 1) — fails B then A (so A is the correct first target),
  retries A, then retries again while A's own retry is still in flight. The first version of this
  test used only one reply and passed even with the fix disabled, because with nothing else
  `'failed'` in the map a broken selection rule and a correct one both land on no target; rewritten
  to add a second, still-`'failed'` reply B so a broken rule's actual failure mode (falling through
  to B) has something to fall onto. Confirmed red without the fix (one extra `voice:synthesize`
  call, for B) and green with it restored.
- "a reply whose sentences never actually enqueue never creates a retryable record" (finding 2) —
  stubs `enqueueSpoken` to return `0` and confirms `replies.size` stays `0`. Confirmed red without
  the fix (a record is created unconditionally) and green with it restored.
- "a failed prompt never offers a Retry action for an unrelated reply" (finding 4) — a reply fails
  and shows its own `retry-speech` toast, then an unrelated prompt also fails; the prompt's own
  toast must report the failure with no `action`. Confirmed red without the fix (the prompt's toast
  borrows the unrelated reply's action) and green with it restored.
- "raises both the retry's and the reply's thresholds before pumping once, so a ready backend
  reply cannot slip in a stale play" (finding 5) — spies on `invalidateMany`, confirms it is called
  once with both groups, and that the stale backend reply never reaches `play()`. Confirmed red
  without the fix (two separate, single-group invalidations instead of one batched call) and green
  with it restored.

All four tests were independently confirmed to fail without their own fix (hand-reverted and
rerun) before being left in their final, passing state, per this task's standing verification
practice. One more independent review of the complete state machine, covering the new
implementation rather than only the findings, is still outstanding before this round closes — the
peer coordinator's own condition for approving the redesign.

### Round 7 attack review (`code-logic-review-round7-attack.md`: 2 Serious + 1 Moderate, all addressed)

A fresh, peer-requested "attack" review of the round-7 redesign — asked to find defects in the new
`ReplyRecord` implementation itself, not only confirm the round-6 findings it replaced — found
three new defects, now fixed:

1. **Finding 1 (Serious)** — `onSpeechFailure` marked a record `'failed'` and reopened the
   `retry-speech` toast for any attempt, including one whose record had already been replaced by
   its own retry. Fixed with a single early-exit guard, `if (!record) return;` right after the
   lookup, so a late failure for an already-replaced attempt reports nothing.
   - The reviewer's finding 1 text also described a second item, "a sibling sentence must not keep
     playing after an earlier sibling of the same reply fails," as a bug. Investigation found the
     opposite: `command-voice-loop.spec.ts`'s already-committed, pre-round-6 test "reports empty
     synthesis and advances to the next sentence" explicitly requires that continued playback. A
     silencing mechanism was built for this item, found to contradict that test, and fully
     reverted (`tts-playback-queue.ts` has no net change this round). Only the
     `if (!record) return;` guard is a real fix.
2. **Finding 3 (Moderate)** — a long backend-only session with no user sends never swept a
   `'failed'` record once it became unreachable, so `replies` grew without bound. Fixed with a new
   `isSupersededFailure(record)` helper (true when some other `'failed'` record at the same epoch
   has a higher `failedAt`), used in two places: `onSpeechFailure` now sweeps every other drained,
   superseded `'failed'` record right after marking the new one failed, and `onPlaybackState`'s
   terminal branch now also deletes a `'failed'` record once superseded, not only once retried to
   success.
3. **Finding 2 (Serious)** — the `retry-speech` toast never cleared itself once consumed,
   superseded, or at exit, so it could stay clickable with nothing behind it, or silently retry a
   different reply than the one it visually referred to. Fixed with three explicit clears:
   `retrySpeech()` clears its own toast on dispatch; `armTypedTurn`'s `'user'`-origin sweep clears
   it if the sweep removed any `'failed'` record; `exit()` clears it too (mirrors the existing
   `'undo'`-toast clear already there). The reviewer's fuller suggestion of one reactive
   eligibility signal would touch `command-center-page.component.ts/html` and
   `command-center.store.ts`, files outside this round's scope; judged out of scope for this pass.

Four new assertions, one per finding above (finding 2 gets two, one per clear site that had an
existing test to extend or a cheap one to add):

- "a stale failure for an already-replaced reply does not resurrect its Retry action" (finding 1).
- "a failed reply that is fully superseded by a newer one is swept, keeping the map bounded over a
  long backend-only session" (finding 3) — five backend replies all fail; asserts
  `replies.size === 1`.
- "retrySpeech consumes its own toast action on dispatch, not leaving it clickable while the retry
  plays" (finding 2, `retrySpeech()` half).
- Extended the existing "ignores Retry once a newer message has superseded the failed reply" test
  with one new assertion that the toast's `action` is cleared too (finding 2, `armTypedTurn` half).

All three fixes were independently confirmed to fail without their own fix (hand-reverted and
rerun), then confirmed green again with the fix restored, per this task's standing verification
practice. The `exit()` clear has no dedicated test of its own; it mirrors the already-trusted
`'undo'`-clear pattern immediately above it, and there was no existing `exit()`-calling test in
this spec file to extend cheaply — a known, accepted gap, not an oversight.

## Contracts

- `CommandVoiceLoop.retrySpeech()`'s public signature (`(): void`) is unchanged; only its internal
  guard changed, additive.
- `CommandCenterVoiceService.turnStreaming` is a new public `Signal<boolean>`, additive.
  `turnAbortable`'s public type and formula are both unchanged.
- No other public member of either class changed signature or was removed.

## Security / privacy

- No new persistence, logging, or network call in any of the three fixes. The peer-signal
  investigation added no code change, only a test and a filed follow-up task.
- No new DI token, IPC channel, or permission. The change stays confined to
  `@ptah-extension/command-center`; no Electron main-process or host-boundary file is touched.

## Host / DI / config

- No change to any host, DI token, or config file in this round; unchanged from round 2.

## Verification

- `npm run verify -- --related -p @ptah-extension/command-center`: green after the first fix
  round (464/464 tests) and green again after the round-3 fixes (466/466: 2 more new tests).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/command-center`: green both times.
- All five new tests (three from round 1's fixes, two from round 3's) were independently
  confirmed to fail without their fix: each corresponding source change was reverted in place
  (test file left untouched), the single test was re-run to confirm the failure, then the source
  change was restored and the full related suite re-run clean (Nx cache hit, confirming the
  restored source is byte-identical to the committed state).
- Round 5c's two fixes were each independently confirmed to fail without the fix (hand-reverted
  and rerun), then confirmed green with the fix restored, and the full focused suite stood at
  362/362 (360 prior plus the 2 new round-5c tests).
- `npm run verify -- --related -p @ptah-extension/command-center`: 1/1 task succeeded, fresh run
  (0/1 cache hit), after the round-5c fixes and their tests.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/command-center`: 2/2 tasks succeeded,
  fresh run (0/2 cache hit), same state. No `.html` file changed this round, so
  `typecheck-templates` was not re-run.
- Round 7's redesign: the focused suite across the three touched spec files
  (`command-voice-loop.spec.ts`, `tts-playback-queue.spec.ts`,
  `command-center-page.controller.spec.ts`) stood at 230/230, including the four new tests above.
  All four were independently confirmed to fail without their own fix (hand-reverted and rerun),
  then confirmed green again with the fix restored.
- `npm run verify -- --related -p @ptah-extension/command-center`: 1/1 task succeeded, fresh run,
  after the round-7 redesign and its tests.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/command-center`: 2/2 tasks succeeded,
  fresh run, same state.
- `ptah_get_diagnostics` on all five touched files: 0 new errors; the pre-existing unrelated
  errors in sibling files (`command-voice-loop.spec.ts`'s own `never[]` inference at line 856,
  `command-scene-pulses.spec.ts`, `transcript-noise.ts`, and three BigInt/regex-flag target
  errors elsewhere in the workspace) are all unchanged from before this round.
- Round 7-attack's three fixes: the focused suite across the same three spec files stood at
  233/233 (230 prior plus 3 new; the extended assertion added no new test count).
- All three round-7-attack fixes were independently confirmed to fail without their own fix
  (hand-reverted and rerun), then confirmed green again with the fix restored.
- `npm run verify -- --related -p @ptah-extension/command-center`: 1/1 task succeeded, fresh run,
  after the round-7-attack fixes and their tests.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/command-center`: 2/2 tasks succeeded,
  fresh run, same state.
- `ptah_get_diagnostics` on the two touched files (`command-voice-loop.ts`,
  `command-voice-loop.spec.ts`): the same pre-existing unrelated errors as every prior round, no
  new ones. `tts-playback-queue.ts` confirmed unchanged (`git diff --stat`, no output).

### Round 7 attack recheck (final independent review, `code-logic-review-round7-attack-recheck.md`)

Per the peer coordinator's own condition, a fresh, independent reviewer (a different model family
from the implementing/coordinating session, read-only, scoped to only the diff
`1c117cc205..6b0b256967` and the methods it touches) rechecked the three round-7-attack fixes
directly, not by re-trusting this session's own verification. **Verdict: CLOSE** — no Serious or
Blocking finding:

- The `if (!record) return;` guard in `onSpeechFailure` cannot hide a failure of a still-live
  reply: insertion happens synchronously on submission, before any await that could resolve to a
  failure, so every attempt that can still fail already has its record by the time it does.
- `isSupersededFailure` cannot evict a record that Retry still needs or that still has sentences
  in progress: both call sites require the record's own queue to have drained first, and Retry's
  own target selection only ever considers the live epoch's highest-ranked `'failed'` record,
  which supersession by definition cannot be.
- None of the three toast-clear sites (`retrySpeech()`, `armTypedTurn`'s `'user'` sweep, `exit()`)
  can clear a toast that belongs to a different, newer failure: toast ownership follows the
  synchronous order of which reply failed most recently, with no await between a failure posting
  its toast and a later failure superseding it.
- The silencing-mechanism revert (round 7 finding 1's second claim) is confirmed correct: the
  queue diff is exactly empty, and reverting it preserves already-committed, tested continuation
  behavior. The reviewer flagged, as a separate and correctly-scoped observation, that the
  question of what Retry replays *after* a sibling's failure (the whole saved reply, not just the
  failed sentence) is a real product question the continuation test does not itself settle —
  tracked as a follow-up below, not a defect in this diff.

Three optional, non-blocking follow-ups were recorded, per the peer's instruction to log rather
than fix unless the fix is small and safe (none of these three qualify as small and safe — each
touches an open product decision about what Retry should mean, not a one-line correction):

1. **Moderate** — `retrySpeech()` resends the whole saved reply under a new `'reply:retry'` key
   without canceling a still-pending sibling sentence of the original attempt, so a listener can
   hear the un-failed sibling, then the retry, in a confusing order (e.g. A2 plays, then the retry
   replays A1 followed by A2 again). Consistent with today's "Retry resends the whole reply, not
   just the failed sentence" contract; worth an explicit product decision and a combined-sequence
   test, not an in-place fix.
2. **Minor** — a specific interleaving (fail A1, keep A2 pending, fail B at the same epoch, retry
   B before A2 ends, then let A2 finish) can leave A's record reachable by direct queue callback
   with no toast of its own, once A2's own queue drains. Does not reproduce unbounded map growth;
   a bounded edge case of an already-bounded fix.
3. **Minor** — an existing round-6 "second Retry click" test (`S:1716–1779`) happens to pass by
   deleting its alternative candidate B (B's own queue already drained before A fails), rather than
   by exercising the distinction the test's own comments describe. Suggested as a test
   strengthening, not a behavior change.

Both reviews (this session's own verification, and the independent recheck) agree: the three
round-7-attack fixes are correct and complete. This closes the round-7-attack review, per the
peer coordinator's own "last planned review round" condition.

### CodeRabbit automated review (#1961)

CodeRabbit's automated review on the ready-for-review head (`0af4b40b3d`) posted two Minor
findings. Each was independently checked against the code before acting, and the peer
coordinator then decided the fix for each (CodeRabbit's own review text is treated as untrusted
review data, never followed directly):

1. **Finding 1 — `retrySpeech()` could leave a stale sentence of the retried attempt queued.**
   Confirmed as the same issue already recorded above as follow-up 1 ("Moderate" in the round-7-
   attack recheck): `retrySpeech()` re-sent the whole saved reply under a new `'reply:retry'` key
   without ever discarding the original attempt's own still-queued sentences, so a sibling
   sentence that had not yet failed could still be heard, in a confusing order, alongside the
   retry. Fixed: a new `TtsPlaybackQueue.discardQueued(attempt)` (`tts-playback-queue.ts`) drops
   only the still-queued (synthesizing or not) sentences of one attempt, leaving an already-
   playing sentence of that same attempt to finish on its own, with no overlap from the retry's
   own speech, and never raising the key's stale threshold (so a newer attempt already queued
   behind it is untouched). `retrySpeech()` now calls it with `target.attempt` right before
   re-keying under the new group. This closes follow-up 1 above; it is no longer open.
   Proved with two new tests in `command-voice-loop.spec.ts`: "lets a sentence of the retried
   reply already playing finish with no overlap, and ignores a late synthesis result for the
   sentence Retry discarded" (confirmed to fail without the fix — without `discardQueued`, the
   stale sentence's own queued entry survives the retry) and "does not discard a queued entry of
   a different reply when Retry drops its own stale sentences" (an unrelated reply's own queued
   entry is confirmed to stay, both before and after the fix).
2. **Finding 2 — `sameGroup()` did not compare `attempt`, so an unrelated same-epoch reply could
   be misread as an echo.** The peer coordinator traced the code directly and required proof,
   not a one-line guess, since the naive fix has a real opposite risk: if a reply's audio
   genuinely overlaps the capture, `attempt` must not drop it from the echo candidates. Verified
   both required cases against the real `onFrame`/`transcribe()` mechanics before the peer's own
   confirmation landed: the sequence test (`entry.seq >= over.spokenFrom`) already covers every
   sentence actually audible during the capture, because `utteranceSpokenFrom` steps back by one
   sentence at utterance onset; `sameGroup`'s own role is only the fallback for a sentence that
   had already finished playing before capture began but belongs to the exact same attempt as
   whatever was live at onset (a multi-sentence reply's own earlier sentence). Fixed:
   `sameGroup()` now also compares `attempt`. Unchanged, as required: the sequence test, the `OR`
   between the two tests, `max(0, spokenSeq - 1)`, and `RECENT_SPOKEN_LIMIT`. Applied at both call
   sites in `transcribe()` (the echo-candidate filter and the spoken-over cancellation guard).
   Proved with three new tests in `command-voice-loop.spec.ts`, each confirmed to fail without the
   fix except where noted:
   - "does not call an older finished reply an echo of a newer one sharing its epoch" — a finished
     backend reply's own words, repeated while a second, unrelated backend reply of the same key
     and epoch plays, are now accepted as a genuine command (red without the fix: the reply was
     wrongly treated as an echo and discarded).
   - "still treats an already-finished sentence of a reply that keeps on playing as an echo
     candidate" — a multi-sentence reply's first sentence, already finished, stays an echo
     candidate while its own second sentence (same attempt) keeps playing. Green both before and
     after the fix: this is the required no-regression guard for test (b).
   - "does not re-cancel a reply once a newer attempt of the same key and epoch takes over" — the
     cancellation call site, exercised directly (red without the fix: it invalidated the wrong,
     already-superseded attempt).

Both findings are fixed in this PR, with their own tests confirmed red without the fix and green
with it, the full focused suite green (`command-voice-loop.spec.ts` 123/123,
`tts-playback-queue.spec.ts` 25/25), and `npm run verify -- --related -p command-center` /
`-t lint,typecheck -p command-center` both green. No template, style or rendered-state file
changed, so no visual check is needed this round.

### Independent review of the CodeRabbit fix (before push)

Before pushing the CodeRabbit finding-1/2 fix above, a narrow, read-only `codex` review lane
checked only the new diff (`0af4b40b3d..HEAD` at the time) for Serious/Blocking defects, per this
task's own standing practice of a fresh, different-model-family review before every push. It
returned two Serious findings, both confirmed by the coordinator's own trace of the real code
before any fix was written:

1. **`retrySpeech()` could stop the active sentence of the very attempt it is retrying.** A
   multi-sentence reply can have an earlier sentence still playing while a later sibling of the
   *same* attempt fails (`onSpeechFailure`'s own comment already says so). `retrySpeech()`'s
   `discardQueued(target.attempt)` call was safe (it only drops queued sentences), but the
   `nextGroup('reply:retry')` call right after it invalidates `{key: 'reply:retry', attempt:
   newAttempt - 1}` — and `newAttempt - 1` can equal `target.attempt` itself once `'reply:retry'`
   is retried a second time (its own `epoch > 1`), stopping the very sentence the comment just
   above it promises keeps playing. Fixed: `nextGroup(key, keepAttempt?)` takes an attempt its own
   invalidation must not reach (nor anything after it); `retrySpeech()` passes `target.attempt`.
   `speakStatus` (the only other caller) passes nothing, so its own behavior is unchanged. Proved
   with three new tests in `command-voice-loop.spec.ts`: a target of key `'reply'` (not yet
   retried) is a no-regression guard, green both ways, since a key mismatch already made it safe
   independently; a target that is itself `'reply:retry'` is the real defect (confirmed red
   without the fix — the active sentence was replaced); and a dedicated `speakStatus` test confirms
   its own invalidation still stops the previous status message as before.
2. **The `attempt` check added to `sameGroup()` reopened a race at a sentence boundary.**
   `rememberSpoken()`/`lastSpokenGroup` only update when a sentence reaches `'playing'`, so if
   sentence A ends and sentence B (a different attempt) starts right at onset, by the time onset
   fires `spokenSeq - 1` and `lastSpokenGroup` already point at B — excluding A from both the
   sequence test and `sameGroup(attempt)`. Yet the worklet's capture pre-roll (350ms,
   `pcm-capture.worklet.js`) and the VAD's own onset confirmation time (300ms playing / 120ms not,
   `vad.ts`) mean the committed clip can still carry A's audio. The peer coordinator's own
   direction: track real time, not another sequence-number trick. Fixed: `recentSpoken` entries
   now carry `startedAt`/`endedAt` (closed on every non-`'playing'` state: held, paused, ended or
   discarded); a new `utteranceClipStart` is computed at onset as `now - onsetMs - preRollMs`,
   using `vad.ts`'s own `DEFAULT_PLAYBACK_START_MS`/`DEFAULT_SPEECH_START_MS` and a new
   `pcm-capture.ts` `CAPTURE_PRE_ROLL_MS` (guarded against drift from the worklet's own literal by
   a dedicated `pcm-capture.spec.ts` test, since the worklet is a plain asset, not a TS module);
   and a third `OR` condition in `transcribe()`'s existing filter — `entry.endedAt === undefined ||
   entry.endedAt >= over.clipStart - ECHO_TAIL_TOLERANCE_MS` (250ms, for the output device, the
   room and the echo-cancellation path's own added delay) — independent of `sameGroup`, and
   recorded even when nothing is playing or pending at onset (a sentence can end immediately
   before it). Proved with four new tests in the `'barge-in'` describe block, each confirmed red
   without its own fix except the cancellation guard (always green, since the cancellation call
   site was never touched):
   - "treats a sentence that ended just before the onset as a possible echo even though it is of a
     different attempt" — the exact race above.
   - "treats two very short sentences that both ended inside the window as combined echo
     candidates" — two four-word sentences, neither alone containing the five-word transcript used,
     only their join; proves both passed the filter, not just one.
   - "a sentence stopped mid-way is an echo candidate only while still inside its own capture
     window" — one scenario, two phases: filtered when recent, kept as real speech once well past
     the window.
   - "does not cancel a different, newer reply just because the spoken-over sentence is still
     within the time window" — the second `sameGroup` call site (cancellation), confirming the new
     time rule was not wired into it.
   Two pre-existing tests needed a real time gap added (`h.advance(...)`, or a manually-pushed
   entry's `endedAt` set far in the past) once elapsed time started to matter: the test harness's
   fake clock does not advance on its own, so a test that never called `h.advance` would otherwise
   make every `recentSpoken` entry look time-fresh regardless of its own narrative.

Both findings fixed, each with its own red-before/green-after test; full focused suite green
(`command-voice-loop.spec.ts` 130/130, `pcm-capture.spec.ts`, `tts-playback-queue.spec.ts`,
`vad.spec.ts` all green — 172/172 across the voice folder), `npm run verify -- --related
-p command-center` and `-t lint,typecheck -p command-center` both green, privacy scan clean. No
template, style or rendered-state file changed, so no visual check is needed this round either.

### Second independent review of the full diff (`0af4b40b3d..a8eb282255`) — one Serious finding, fixed

A second, fresh `codex` review lane, per the peer coordinator's own instruction that only a
regression against `main` or a fault in the new code stops the push, checked the full diff from
before any of this round's fixes to after both of them. It returned one Serious finding, confirmed
by the coordinator's own trace of the real code before any fix was written:

1. **Playback after recording could erase a genuine clip on STT retry.** Finding 2's own fix above
   made `onCaptureClip` store a `clipOverGroup` entry for every clip, including one recorded with
   nothing playing or pending at onset (`group: null`), where the old code had stored nothing at
   all. `transcribe()` only read and deleted that entry on the success path; a failed transcription
   left it in place. A failed clip stays retained for Retry, which resubmits the exact same clip
   object to `transcribe()` — so a later, unrelated reply that happened to speak the same words
   inside the echo window (now widened by finding 2's own `endedAt` tolerance) could pass the
   filter meant for that clip's own onset context and erase the retried clip's genuine transcript.
   This is a new regression from finding 2's own fix, not a pre-existing gap: before it, a
   silent-onset clip never got a `clipOverGroup` entry at all, so the whole filter was always
   skipped for it, safely, on both the original attempt and any retry.

   Fixed: the `clipOverGroup` lookup and delete now run once, unconditionally, at the very top of
   `transcribe()`, before the STT call — restoring "read once per capture context, regardless of
   outcome" instead of "read once per successful attempt." Proved with a new test in the
   `'barge-in'` describe block ("does not erase a retried clip's own genuine transcript just
   because an unrelated reply said the same words around the same time"): a clip recorded with
   nothing playing fails STT, is retained; an unrelated backend reply then speaks the same words
   the clip will eventually transcribe to; retrying the clip must still show its own genuine text,
   not an empty echo-filtered string. Confirmed red without the fix (the retried text came back
   empty) and green with it restored. Fixed in a separate commit (`c2f98382be`), not folded into
   `a40cd6491c`.

Full focused suite green again (`command-voice-loop.spec.ts` 131/131, `pcm-capture.spec.ts`,
`tts-playback-queue.spec.ts`, `vad.spec.ts` — 173/173 across the voice folder), `npm run verify
-- --related -p command-center` and `-t lint,typecheck -p command-center` both green, privacy scan
clean. No template, style or rendered-state file changed, so no visual check is needed this round
either.

### Peer coordinator catch: `c2f98382be` itself traded one regression for another

`c2f98382be` was pushed (head `7695c4c564`) before the peer coordinator's review of it landed. The
peer coordinator then caught a real regression in that very commit: deleting `clipOverGroup`'s
entry unconditionally, at the top of `transcribe()`, fixed finding 3 above but broke the opposite
case — a clip recorded while a reply was genuinely playing, whose own transcription then failed,
no longer kept its onset context for the Retry that follows, since the entry was already gone
after the first (failed) attempt. A retry of such a clip could then accept the agent's own voice,
heard again, as if it were a real command. Confirmed against `main`: there, the lookup and delete
ran only on the success path, so a failed clip's entry survived for its own retry — the property
`c2f98382be` had removed.

Fixed, per the peer coordinator's own direction, by closing the echo window at both ends instead of
deleting early: the lookup and delete move back to the success path only (as on `main`), and a new
`clipEnd` (the real time the utterance's own capture ended, alongside the existing onset-estimated
`clipStart`) is stored with the entry. The `recentSpoken` filter's existing candidacy test now
also requires `entry.startedAt <= over.clipEnd + ECHO_TAIL_TOLERANCE_MS` — closing the window's
upper end so a reply that only starts well after this clip's own recording ended cannot match it,
however long the clip itself later sits retained for Retry. A clip's own real echo (recorded while
a reply was playing, or interrupted by one shortly after) still starts within its own window, so it
is unaffected.

Proved with three tests in the `'barge-in'` describe block, each confirmed red against the specific
defect it covers (the first two against `c2f98382be`'s own code, the third is a standing invariant,
true on both `main` and every fix since):
- "does not erase a retried clip's own genuine transcript just because an unrelated reply said the
  same words around the same time" — finding 3's own scenario, re-verified under the new fix: red
  without the `clipEnd` bound specifically (the deletion-timing fix on its own is not enough, since
  the unrelated reply still matches via the sequence or "still playing" tests without it).
- "a clip recorded while a reply was playing still filters its own echo after a failed
  transcription and Retry" — the peer coordinator's own regression: a clip recorded mid-reply fails,
  is retained, and Retry's own transcript (an echo of that same reply) must still be filtered. Red
  against `c2f98382be` (the entry was already gone by the time Retry ran); green with the fix.
- "removes a clip's onset-context entry once its own transcription succeeds, so the map does not
  keep growing" — a direct `clipOverGroup.has(...)` check before and after a successful
  transcription, guarding the WeakMap's own hygiene regardless of which fix is in place.

Full focused suite green again (`command-voice-loop.spec.ts` 133/133, `pcm-capture.spec.ts`,
`tts-playback-queue.spec.ts`, `vad.spec.ts` — 175/175 across the voice folder), `npm run verify
-- --related -p command-center` and `-t lint,typecheck -p command-center` both green, privacy scan
clean. No template, style or rendered-state file changed, so no visual check is needed this round
either.

### Independent review of `40e85338fc` before push: the tolerance pad reopened the window it closed

Before pushing `40e85338fc` + `e6e6fdb4f3`, a narrow, read-only `codex` review lane (role
`code-logic-reviewer`) checked only that diff (`7695c4c564..e6e6fdb4f3`) for any Serious or
Blocking defect. It returned one Serious finding, confirmed by direct trace of the real code
before any fix was written: the new upper-bound check at `command-voice-loop.ts:1394`
(`entry.startedAt <= over.clipEnd + ECHO_TAIL_TOLERANCE_MS`) reopened finding 3 for an unrelated
reply that starts only shortly (well inside the 250 ms pad) after a clip's own capture ended. Such
a reply could not have contributed audio to that clip, yet the pad still let it through as an echo
candidate via the pre-existing `entry.seq >= over.spokenFrom` branch, which carries no time bound
of its own beyond the shared upper bound. Concrete reproduction: the existing finding-3 regression
test with its 5-second gap replaced by a 100 ms gap, confirmed red.

Fixed by removing the `+ ECHO_TAIL_TOLERANCE_MS` pad from the upper bound only
(`entry.startedAt <= over.clipEnd`, no pad). The pad remains on the pre-existing lower bound
(`entry.endedAt >= over.clipStart - ECHO_TAIL_TOLERANCE_MS`): that one has a real physical
justification (a sentence's own acoustic tail can still be audible briefly after its "ended" event
fires), which has no equivalent on the leading edge — nothing played after capture ended could
have been captured by the mic, so a strict `<=` is correct there, and does not risk excluding a
genuine echo, since in this single, synchronous clock a true overlap's `startedAt` is always at or
before the clip's own `clipEnd` by construction.

Proved with a new test in the `'barge-in'` describe block ("does not erase a retried clip's own
genuine transcript when an unrelated reply starts only shortly after this clip's own capture
ended", finding 1 follow-up #4), confirmed red against `40e85338fc` (the exact 100 ms reproduction
above) and green with the fix. Full voice folder green again (176/176), `npm run verify --
--related -p command-center` and `-t lint,typecheck -p command-center` both green, privacy scan
clean. No template, style or rendered-state file changed, so no visual check is needed this round
either.

## Verdict

Round 7's redesign, and the round-7-attack review's three findings (2 Serious + 1 Moderate) on top
of it, are both implemented, green, independently confirmed to fail without each of their fixes
(four round-7 fixes, three round-7-attack fixes), and independently rechecked by a fresh reviewer
with a CLOSE verdict and no Serious or Blocking finding. Of the three optional follow-ups above,
follow-up 1 is now fixed by CodeRabbit finding 1 above (`retrySpeech()`'s own stale sentences);
follow-ups 2 and 3 remain open, left for a future round or PR, not this one.

The peer coordinator's "release check complete" message has since landed. `origin/main` was
merged in (no conflicts), the inner-loop gates and the mandatory Electron visual check both ran
(see `visual-review.md`: PASS, one additional Minor follow-up below), and the branch was pushed
with the pre-push hook confirmed running. A separate, unrelated finding surfaced during this pass:
every commit made in this worktree had been bypassing lint-staged and commitlint because its
`.husky/_` shim was missing (fixed, and every affected file's formatting backfilled in a dedicated
commit — no behavior change).

A fourth, Minor follow-up from the visual check: the `retry-speech` toast's pre-existing position
(`absolute right-4 top-16`, unchanged by this task) covers the side panel rail header's stat-badge
row (agents/elapsed/tokens) while agents are running. Nothing interactive is covered. Not fixed in
this PR; see `visual-review.md` for detail.

#1961 was marked ready for review at `0af4b40b3d` and CodeRabbit's automated review then posted
the two findings fixed above (commit `cf54dfb939` + docs `a03f162aad`). Before pushing, this
task's own standing practice of one fresh independent review ran again on that exact diff and
returned two further Serious findings, both fixed in a new commit (`a40cd6491c`, see the
"Independent review of the CodeRabbit fix" section above), each with its own red-before/green-
after test. A second, narrower independent review of the full new diff (`0af4b40b3d..a40cd6491c`)
then returned one more Serious finding — a regression introduced by that very round's own fix —
fixed in a further commit (`c2f98382be`, see "Second independent review of the full diff" above),
again with its own red-before/green-after test. `c2f98382be` was pushed (head `7695c4c564`)
before the peer coordinator's own review of it had landed; that review then caught a real
regression traded in by `c2f98382be` itself (see "Peer coordinator catch" above), fixed in a
further commit on top, with its own three red-before/green-after tests. Before that fix
(`40e85338fc` + docs `e6e6fdb4f3`) was pushed, one more fresh independent review caught one more
Serious finding — the new fix's own tolerance pad reopened the exact window it was meant to close,
for a reply starting shortly (not well) after capture ended (see "Independent review of
`40e85338fc` before push" above) — fixed in a further commit, again with its own red-before/
green-after test, before the push went out. Per the peer coordinator's own instruction, only a
regression against `main`, or a fault in the new code, stops the push; every round's finding was
exactly that, and every one is now fixed. PR #1961 is open against `main` (not merged — that stays
the user's own call).
