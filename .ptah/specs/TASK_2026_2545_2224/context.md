# TASK_2026_2545_2224: Cap child session reports in code and finish stale-signal follow-ups

Origin: TASK_2026_2542_267b (stale and duplicate child completion signals). That task left these items
open on purpose. The first attempt (TASK_2026_2377) lost its follow-up in `followup-dropped-work.md`
and nobody created a task. This file is the task, so it is not lost a second time.

Read first: `.ptah/specs/TASK_2026_2542_267b/context.md` (hazards H1 to H8 and the design) and
`review-code-logic.md` in the same folder. Keep the rule from that design: no cancel, no withdraw, no
tombstone set, no check-then-enqueue. Decide staleness at delivery from the live registry.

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
  `claimHeldPeerMessages`. Fix both together.
- After the 30s fallback fires, a session already ended still gets a "completed" signal (minor defect 8 in
  `review-code-logic.md`). Low impact (the registry record is already terminal so the parent can tell), but
  worth a guard alongside item 1's hard report cap.
