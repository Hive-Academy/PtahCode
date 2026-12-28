# TASK_2026_2545_2224: Cap child session reports in code and finish stale-signal follow-ups

Origin: TASK_2026_2542_267b (stale and duplicate child completion signals). That task left these items
open on purpose. The first attempt (TASK_2026_2377) lost its follow-up in `followup-dropped-work.md`
and nobody created a task. This file is the task, so it is not lost a second time.

Read first: `.ptah/specs/TASK_2026_2542_267b/context.md` (hazards H1 to H8 and the design) and
`review-code-logic.md` in the same folder. Keep the rule from that design: no cancel, no withdraw, no
tombstone set, no check-then-enqueue. Decide staleness at delivery from the live registry.

## Item 0 (HIGH PRIORITY, found live on 2026-12-19, not covered by PR #1942): a stop of a busy child does not take effect, and `send`/`status` disagree about it

Real evidence from the installed build (no PR #1942 code running): `ptah_session_stop` timed out three
times on a busy child session. The child kept running (it controls the
user's browser) for several minutes while `ptah_session_send` answered `session-ended` and
`ptah_session_status` showed `working` for the SAME child at the SAME time. The stop only actually took
effect at `2026-12-19T20:58:24Z`. The coordinating session told the user the child had stopped before
that time, which was wrong. The user must be able to rely on `ptah_session_stop` to actually stop an
agent that controls their browser; this is a safety issue, not a cosmetic one.

Root cause, from the code on `main` (`session-spawner.service.ts`, confirmed unchanged by PR #1942 —
see below):

- `stop()` sets `runtime.stopping = true` (near line 2114 on `main`) before it awaits
  `verifyAndHardStop()` (`main:2135`), and resets it to `false` only when that await returns with a
  failure or throws. `verifyAndHardStop` calls `adapter.interruptCurrentTurn` / `interruptSession` /
  `endSession` and simply awaits them; it has no internal timeout of its own. If the live tool call the
  child is running (e.g. a browser-automation tool) does not honor the abort signal, that await can hang
  for as long as the tool call itself runs — minutes, in this case — and `stopping` stays `true` for the
  whole time.
- `send()` (`main:1740`) refuses with reason `'session-ended'` whenever `child.terminalStatus ||
  runtime?.stopping || ...` is true, and its detail text says the child "is not running". `stopping`
  really means "a stop attempt is in progress", not "ended"; reusing the `session-ended` label and
  wording is actively misleading while the child is demonstrably still busy.
- `statusOf()` (`main:3640`) returns `child.terminalStatus` first, then falls through to the adapter's
  live turn phase (`'generating'` → `'working'`). It never reads `runtime.stopping` at all. So while a
  stop is stuck in-flight, `status` correctly (if confusingly, with no indication a stop is pending)
  reports `working`, while `send` incorrectly reports `session-ended` — hence the contradiction.
- Nothing prevents calling `stop()` again while a previous call on the same child is still in flight
  (there is no re-entrancy guard keyed on `runtime.stopping`), so three near-simultaneous "timed out"
  stop calls most likely mean three overlapping `verifyAndHardStop` attempts racing the same
  unresponsive tool call, not three independent retries of a quick operation.

Confirmed NOT fixed by PR #1942: that PR's diff touches `stop()` only at two small points (the
`target.terminalStatus === 'stopped'` early-return branch, and removing one premature
`clearDeferredSettle` call next to where `stopping` is set) — both unrelated to this. It does not touch
`send()`, `statusOf()`, or `verifyAndHardStop()` at all (checked every diff hunk's base line range
against each method's line span on `main`; none overlap). PR #1942 is about parent-facing completion
*signals* (duplicate/stale turn-completion notices); it does not change how `stop()` interrupts a busy
child, how long that can take, or how `send`/`status` describe a child mid-stop.

Possible directions for a future fix (not sized or committed to here): give `verifyAndHardStop` its own
bounded timeout so a stuck interrupt returns `still-active` instead of hanging forever; give `stop()` a
re-entrancy guard so a second concurrent call on the same child does not race the first; and stop
reusing the `session-ended` label for an in-flight stop in `send()` (a distinct reason, e.g.
`stopping-in-progress`, would tell the caller the truth instead of implying the child already stopped).

## Item 1 (main item): hard cap on child reports in code

- Today the cap is prompt-only. The code allows 30 reports per 60 s and blocks only an exact repeat in
  the last 8 bodies (`agent-report-router.service.ts:106-124`).
- Add an optional `maxReports` to `ptah_session_start`. Store it on the child record. Refuse
  `ptah_agent_report` beyond it in `AgentReportRouter.deliverSessionChildReport`, with a clear refusal
  text to the child. Opt-in, so existing children do not change.
- Risk: low. Add tests for the refusal text, the opt-in default and the count after a succession.

## Item 2: stale note for the other child-to-parent paths

- `<agent-report>` messages queued in the parent have no stale note after the child stopped. Use the same
  `renderAtDelivery` hook and the same `endState` closure.
- `takeHeldCompletions` returns envelopes built at signal time, so a held completion has no stale note.
- `claimHeldPeerMessages` returns the original text, so a held stale signal re-sent after a handoff has no
  stale note.

## Item 3: other adapters

- `queuedInputCount` and `renderAtDelivery` exist only for the Claude SDK adapter. Codex and provider
  session adapters have their own peer queue. Without them, a Codex or provider child keeps the old
  one-signal-per-turn behaviour.

## Item 4: noise that remains

- Coalesce queued lane notices into one message at yield time (root-cause item 3). Each lane delivery
  has its own receipt, so every receipt must still be marked delivered.
- Same-source duplicate settle gets a new turn number (`settle`, root-cause item 6).
- `deliverSettle` reprints an old `lastRecap` when a turn has no new text (item 7).
- `onTurnFailed` still signals once per failed turn.

## Item 5: residual limits of the resume guard

- A child pruned from the ended history has no record, so the drainer guard does not apply and its
  signals have no stale note.
- After an app restart the registry is empty. A durable lane notice for a stopped child can then reach the
  activation host. Check whether a durable stop marker is needed, and keep it free of in-memory sets.
- A `stopped` record never un-stops except through `revertSuccession`. If the child goes inactive again
  after a manual resume from its tab, new lane completions can no longer auto-resume it (moderate defect
  6a in `review-code-logic.md`, in `TASK_2026_2542_267b`). Confirm this is intended, or document it under
  "Known limits".
- Gap 1 (stopping lanes after the registry is ended) can itself produce a stopped-child lane notice that a
  durable store survives across a host restart, reaching the same Gap 2 defect through a different route
  (moderate defect 6b in `review-code-logic.md`).

## Item 6 (from a second independent review of the PR, in `TASK_2026_2542_267b`)

- `transferHeldPeerMessages` also drops `renderAtDelivery` (minor defect 7 in `review-code-logic.md`): a
  held stale signal transferred at a handoff loses its stale note, the same gap as item 2's
  `claimHeldPeerMessages`. **Fixed in PR #1942** (`session-held-message-transfer.ts`, `ai-provider.types.ts`,
  `session-stream-pump.service.ts`, with a regression test in `session-held-message-transfer.spec.ts`).
  `claimHeldPeerMessages` itself is unchanged; that part of item 2 still stands.
- After the 30s fallback fires, a session already ended still gets a "completed" signal (minor defect 8 in
  `review-code-logic.md`). **Fixed in PR #1942**: `onSessionEnd` now settles any pending deferred completion
  immediately, so the fallback timer no longer fires after the session has ended.

## Item 7 (Moderate, from the all-lenses manual review of PR #1942's final head, not blocking)

`unresolvedLaneStops` (`session-spawner.service.ts:4052-4093`, `:4260`, `:2160-2166`) is never cleaned up
and a failed lane stop is never automatically retried. `stop()` clears the map entry for a child in
`releaseResources` (`:2161`) before `stopChildLanes` (`:2166`) can add a failed id to it, so once a lane's
`agents.stop()` rejects the id sits in the map for the life of the host process: nothing sweeps it, and
the underlying CLI process is retried only if a caller explicitly calls `ptah_session_stop` again on that
exact already-ended child, which no normal flow does. Fix options from the review: sweep the map on the
existing ended-history prune path, surface unresolved lane ids in `stop()`'s result, or add one bounded
background retry after `LANE_STOP_WAIT_MS`.
