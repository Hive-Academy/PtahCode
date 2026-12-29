# PtahCode Review never reaches a final state on some PRs

## Symptom

"PtahCode Review" (a GitHub commit status posted by an external app) sometimes stays at
"Reviewing… 4/4 lenses" (or similar) forever. Observed on PR #1940 (stuck since ~21:07 UTC,
2026-12-19) and PR #1943 (stuck since ~21:06 UTC). On #1943 the local output looked complete
but was never published; the UI showed "verification unavailable: budget". The user changed
this code in the last release, so the cause may be a regression — compare the review-core code
before and after that release (find the boundary via git history on `libs/backend/review-core`,
do not guess a date).

## Primary suspect — verify first with a reproduction, it is the strongest lead

`libs/backend/review-core/src/lib/review-orchestrator.service.ts`, method `process()`
(around lines 310-441).

Each attempt runs under an `AbortSignal` (`signal`) combining an optional `workerSignal` with a
local `leaseController`. A heartbeat runs every `REVIEW_HEARTBEAT_MS` (20s), calling
`this.queue.heartbeat(attemptId, owner, REVIEW_LEASE_MS)` (lease 60s):
- if it returns `false` (lease lost/stolen), the heartbeat callback calls `leaseController.abort()`
  immediately;
- if the heartbeat call itself throws `REVIEW_HEARTBEAT_MAX_ERRORS` (2) times in a row, it also
  aborts.

The `finally` block (around line 423-440) only calls `this.queue.release(...)` and
`this.statuses?.finished(...)` inside `if (!signal.aborted) { ... }`. When `signal` IS aborted,
NEITHER call happens: the attempt's last-published status (the last `lensCompleted` progress
row, e.g. "4/4 lenses") is never overwritten with a terminal state, and the queue lease/claim is
never released either.

This matches the symptom closely: a heartbeat write failure or a stolen lease silently abandons
the attempt with no terminal report and no automatic recovery short of an app restart. SQLite
write contention is visible elsewhere in the Electron logs around the same timestamps — check
`~/.config/Ptah/logs/Ptah Electron-2026-12-19.log` for `[SQLite] slow statement` warnings near
21:06-21:07 UTC on 2026-12-19.

`ReviewStatusCoordinatorService.recoverOwnPending()` is documented as closing out "the status
rows this machine left pending after the attempt ended" — check exactly when it is called. If
only at startup, that would explain why nothing short of a restart ever clears a stuck "pending"
row, which matters: the user does not want the real Ptah app restarted to test this.

## Secondary, already-separately-confirmed cause — keep in mind, do not re-investigate

`laneCapPerPr` (an operator setting, schema-capped `min(1).max(6).default(6)` in three places:
`libs/backend/review-contracts/src/lib/review-config.schema.ts:111`,
`review-lane-admission.service.ts:33`, `review-artifact.writer.ts:31`) starves the
`host-di-config` lens (always last in lens order) on most attempts: triage + 4 lenses need 5
launches minimum against a cap of 6, and any single retry anywhere in the attempt exhausts it.
Confirmed on 11 of the last 12 merged PRs. This explains "verification unavailable: budget" for
that one lens specifically, but it is distinct from the "never reaches a final state" bug above.
Do not just raise the cap as the fix for the primary bug; the primary target is the
finally-block / abort-signal issue, plus the deadline/retry requirement below. Fix the budget
cap too only if there is clear capacity and it is obviously safe.

## An unconfirmed lead — verify, do not assume

At the exact timestamps PR #1940 stalled, two review lane spawns were refused with reason
`no-parent-recorded` ("the lane was spawned without a parent session") in
`lane-completion-notifier.service.ts` / `agent-events.ts`. A review lane legitimately has no
parent CHAT session by design (it is a headless lens worker), so this refusal may be entirely
normal and unrelated.

The review orchestrator's own lens-completion signal does not obviously come from this
chat-parent-notifier path: `review-orchestrator.service.ts:379-380` calls
`this.lenses.run(claim, context, deadline, lanes, stageSignal, (completed, total) =>
this.statuses?.lensCompleted(...))`. Find the `this.lenses.run` implementation (likely a
"lens-stage.runner" file) and determine exactly how it learns a lens's lane process ended: does
it await the lane's own promise/process-exit directly, independent of the parent-session
notifier? If so, state clearly that `no-parent-recorded` is a red herring here. If the lens
runner actually depends on the same notifier path for completion, it is a real contributing
cause and must be fixed too.

## Required fix (explicit instruction from the user)

1. Require a deadline for each review attempt so that if anything is lost (a lease steal, a
   heartbeat failure, an aborted signal, a crashed lane with no clean signal) the attempt still
   ends in a clear, final state — success, failure, or a clearly labeled partial/unavailable
   outcome — never left at "pending" indefinitely. A lens or a verification stage that did not
   run must be stated clearly in the final result, not silently shown as a pass and not silently
   dropped.
2. Add a supported way to retry review for one specific PR. Today there is none: "PtahCode
   Review" is a legacy GitHub commit status from an external app (not a Checks-API run, so no
   `rerequest` API applies), and there is no in-repo slash-command or RPC handler for it; the
   only way today is pushing a new commit. Design and add a real supported retry (an RPC, a CLI
   command, or a comment-trigger handler — pick whatever fits the existing architecture).

## Methodology (mandatory)

- Reproduce the "never reaches a final state" bug with a failing test first, before writing any
  fix. Do the same for the regression comparison: once the release-boundary commit is found,
  show what changed in that diff and whether it introduced or exposed this bug.
- Only if a unit/integration-level reproduction genuinely cannot exercise the real failure, use
  a live dev-instance check on the user's machine, under these rules: its own user-data and
  state folders, fully separate from the user's real running Ptah; no writes to the user's real
  database or settings; no second review bot posting to real PRs at the same time as the real
  one; run it under the verify lock (`node scripts/verify.mjs --exec --task <name> -- <command>`);
  close it again as soon as the test is done. Never restart or close the user's main Ptah
  application. If any of these rules cannot be honored with confidence, do not do a live check —
  report back and ask first.
- Follow this repository's CLAUDE.md "STRICT: Verification commands" and "Two-level check"
  sections exactly: inner loop only locally (`npm run verify -- --related -p <project>`, then
  `npm run verify -- -t lint,typecheck -p <project>`), never a full gate locally. The full gate
  is PR CI — push, then read `gh pr checks` and fix what it reports.
- Do not restart the real Ptah application, do not edit any database by hand, do not delete any
  folder under `~/.config/Ptah/review/attempts`, and do not simply raise `laneCapPerPr` as the
  fix for the primary bug.

## Also confirmed: budget exhaustion silently drops findings instead of publishing them as unverified

Separately confirmed on PR #1942: even a confirmed, high-confidence (0.99) **Major** finding is
held on local disk and never published when `laneCapPerPr` budget runs out for the verification
stage. The PR shows "0 verified findings" instead of publishing the confirmed finding marked as
"not independently verified". Source: a held attempt's export under
`~/.config/Ptah/review/attempts/Hive-Academy/PtahCode/` (`suppressed[]` holds findings that never
reached the PR). Fix this as part of the same
"never reaches a final state" effort: when the verification stage cannot run because the budget
is exhausted, publish the confirmed finding anyway, labeled "not independently verified", instead
of silently dropping it. Reproduce with a failing test first, per the methodology above.

## Scope boundary

All code changes happen only inside this worktree
(`.claude-worktrees/review-never-final`, branch
`fix/review-never-reaches-final-state`). Do not touch the `fix-stale-completion-signals-pr`
worktree or PR #1942 — that is a different, already in-flight task; do not block or delay it.

## Follow-up tracking

Related task: `TASK_2026_2542_267b` (child session completion signals, PR #1942 — separate,
already in flight, do not touch).
