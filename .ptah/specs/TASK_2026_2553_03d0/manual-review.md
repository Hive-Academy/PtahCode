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

- `npm run verify -- --related -p @ptah-extension/command-center`: green, 464/464 tests
  (460 prior + 4 new: the mode-change window-release test, the retry-epoch test, the
  turnStreaming/trackTurnStatus test, and the pulse-misattribution proof test).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/command-center`: green.

## Verdict

READY for a third independent review, pending the rebase onto current `origin/main`, the mandatory
Electron visual check (Stop scenario, both themes), and the per-commit privacy scan — all still to
run before the PR opens.
