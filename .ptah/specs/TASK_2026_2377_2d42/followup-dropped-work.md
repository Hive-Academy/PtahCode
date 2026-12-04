# Follow-up: work dropped from PR #1591

User decision (after the second Codex re-review of fix commit `1555c5c25b`
returned REVISE 6/10, and the review-fix cycle on this PR had already run
twice): drop the `retire` feature and the POSIX/win32 path-prefix detection
rework from this PR entirely, on new commits on top (no history rewrite).
Ship only the `ptah_agent_wait` deletion (Item 1) and the lane-notification
noise fixes that do not depend on `retire` (Item 2.1's plan-permission
refusal, and the Item 2.2 noise-suppression half for a pre-turn Codex
resume-identity refusal).

A later task can pick this back up. It should start from the Codex re-review
report already in this folder
(`code-logic-review-commit-1555c5c25b.md`) and the one before it
(`code-logic-review-fix-commits.md`), not from scratch.

## Dropped: the `retire` flag on `ptah_agent_stop` (Item 2.3)

What it was: `options.retire` on `AgentProcessManager.stop`, surfaced as a
`retire: boolean` argument on both the HTTP `ptah_agent_stop` and stdio
`agent_stop` tools, backed by `LaneCompletionNotifier.retire()` /
`retiredAgents` / `consumeRetiredCompletion()`. Intent: let a coordinator
that abandoned or superseded a lane stop its queued `<agent-report>` and
`<agent-lane-completed>` notifications from still arriving later.

Why it was dropped, not just re-fixed again: two re-review rounds on the
same retirement-durability logic each found a new race or gap the previous
round's fix had not closed. The user capped further revise rounds on this
PR rather than open a third.

Open defects at drop time (from `code-logic-review-commit-1555c5c25b.md`,
both Serious):

1. **Retirement can still lose to an enqueue already in flight.** The late
   re-check in `signalOnce()`/`replay()` happens before the envelope store's
   own restore/prune/body-write sequence resolves
   (`parent-envelope-store.service.ts` around its `restore`/prune/body-write
   order). If that write is paused mid-flight when `retire()` runs,
   retirement's in-memory snapshot misses the row, and the drainer still
   delivers it once the write resolves.
2. **An outbox-only completion (never yet replayed) can still survive
   retirement across a restart.** `retire()` only clears memory and cancels
   rows already indexed; it never persists the retirement itself. A restart
   or a 256-entry `retiredAgents` eviction before the first retried replay
   reopens the original gap. A failed cancellation-key write during replay
   also logs and returns without removing the entry, and the notifier
   swallows that failure as `already-signalled` instead of surfacing it to
   the retry scheduler.

A real fix needs the retirement decision to be durable (written to the same
store the outbox entry lives in, not kept in an in-memory `Set`) and needs
retirement to be coordinated with — not just re-checked against — the
envelope store's own in-flight writes, not layered on top of them with
re-checks at each await point.

## Dropped: the POSIX/win32 path-prefix detection rework (Item 2.4's later revision)

What it was: `resolveDeliverablePathFor` / `resolveDeliverablePathOn` in
`lane-completion-notifier.service.ts`, which replaced the original
`isAbsolute`/`resolve` double-join fix with an explicit `path.win32` /
`path.posix` selection, to stop a foreign-platform absolute spelling (a
Windows UNC or drive-absolute path read on POSIX, or vice versa) from being
silently promoted to absolute or split on the wrong separator.

This PR reverts `resolveDeliverablePath` and `checkLaneDeliverable` in
`lane-completion-notifier.service.ts` to the `main` implementation (plain
`isAbsolute`/`resolve` from `node:path`, no `startsWithFolder` prefix
collapsing). The original double-join bug this task's Item 2.4 was filed
for — `<worktree>/.ptah/specs/TASK_X/.ptah/specs/TASK_X/file.md` and a false
MISSING verdict when a lane's declared deliverable already names the task
folder — is UNFIXED again on this branch; it is exactly `main`'s
pre-existing behavior.

Open defect at drop time (from `code-logic-review-commit-1555c5c25b.md`,
Moderate):

3. **The POSIX prefix check can still select the wrong file.** A literal
   backslash inside a filename (e.g. a deliverable named `reports\out.md`)
   is split as if it were a separator, so the task-folder prefix match
   fails even though the entry is already prefixed. A forward-slash spelled
   Windows path (`C:/task/out.md`) is not treated as the intended "one
   opaque segment," unlike its backslash-spelled equivalent.

A real fix needs `startsWithFolder` (or whatever replaces it) to use the
selected platform's own separator rule for prefix detection, consistently
with the absoluteness check beside it, and an explicit answer for what a
forward-slash-native foreign-platform spelling (`C:/...`, `//server/share/...`
read on POSIX) should mean, not just the backslash-native one.

## What stays fixed on this PR

- Item 1: `ptah_agent_wait` / `agent_wait` removed completely from both
  transports, prompts, tool descriptions and docs.
- Item 2.1: `ptah_agent_spawn` refuses `permission: 'plan'` with declared
  `deliverables` at spawn time (`agent-spawn-args.schema.ts`).
- Item 2.2 (noise-suppression half only): a pre-turn Codex
  `CodexLaneResumeIdentityError` refusal (direct or through its `cause`
  chain) no longer builds a misleading completion envelope
  (`agent-process-manager.service.ts`'s `isPreTurnRefusal`). The separate
  "surface once as a synchronous error on the spawn result" half was already
  out of scope before this drop (see `decisions.md` #6) and remains so.
