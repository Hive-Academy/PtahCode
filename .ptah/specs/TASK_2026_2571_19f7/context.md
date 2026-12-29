# Follow up on PR A review-deferred precision and race-condition gaps

Source: PR #1958 (TASK_2026_2559_0595), final review round, judged real but
not small enough to fix under the round's deadline. Each item already
degrades to `null`/`unknown` today (never a wrong value) — this task is a
precision and robustness improvement, not a correctness fix.

## 1. C3 — rework turn-start time
`first-ci-result.collector.ts` already marks `rework` as `uncertain` when two
turns of the same lane share an identical `started`/`ended` timestamp,
because `AgentProcessInfo.startedAt` is process-level and unchanged across
turns. Fix: plumb a true per-turn `turnStartedAt` through
`agent-process-manager.service.ts` (two spawn call sites) into
`lane-outcome-recorder.service.ts`, so rework across turns of one lane can be
measured precisely instead of degrading to unknown.

## 2. task-close-out.service.ts:166 — cleanup retries wait unnecessarily for enrichment
`cleanupCompleted()`'s `previous = this.active.get(runId)` chains onto the
same `work` promise from `start()` that awaits enrichment facts. Needs
restructuring `start()`'s async promise chaining and its interaction with
`this.active`/`this.track()`.

## 3. task-close-out.service.ts:215 — drain admission race
Needs a new admission-aware drain capability exposed on the outcome
pipeline, outside this file.

## 4. Injectable clock for WorktreeChangeTracker
The baseline race window (`diff()`/`deletionMtime()` in
`worktree-change-tracker.ts`) reads `Date.now()` and `fs` mtimes directly.
An injectable clock would let tests assert exact tolerance-boundary behavior
deterministically, instead of relying on real delays.

## 5. Cold-resume phase inheritance can register the wrong overlap exemption
`beginSpawn()` (`agent-process-manager.service.ts:841`) emits
`agent:lane-run-started` synchronously, using only `request.phase?.kind`.
A cold resume that omits `request.phase` has no phase yet: the fallback to
`previous?.phaseKind` (including `'review'`) only happens later, inside
`executeSpawn()`, once `previousResumeRecord()` runs. `recordLaneStart()`
dedupes registration by `(agentId, turnSeq)`
(`lane-outcome-recorder.service.ts:201`), so the later, better-informed
`agent:spawned` call for the same turn is a no-op: a cold-resumed review
lane can register for overlap tracking as a normal lane (a boolean) instead
of being exempted (the registry's `review`/`-review` check never sees the
inherited phase). Fix needs either resolving the previous-record phase
fallback synchronously inside `beginSpawn()` (complicated by the CLI being
only provisionally known there, which `previousResumeRecord()` also needs),
or reconciling the registration once `agent:spawned` resolves the effective
phase — both cut across admission, registry and detection-timing state, not
a single-file change.

## 6. Known edge cases in first-ci-result.collector.ts / worktree-change-tracker.ts
- `run_started_at` vs `created_at`: which timestamp a run's facts should key
  off needs a decision.
- `git rm --cached` case: a path removed from the index but left on disk.
- A backslash in a POSIX file name: path-splitting assumptions may not hold.
- Late facts arriving after the shutdown drain.
- A missing row after a forced stop.

Each of these is a known limit of the current implementation, not yet
causing a wrong stored value.

## 7. A review lane beside an implementation lane can hide real overlap
A lane whose phase is known to be `review` (or ends `-review`) never joins
`ActiveWorktreeRegistry`, by design (review lanes legitimately run beside a
task lane in the same worktree). If that review lane still writes tracked
files, an implementation lane sharing the same worktree root can still
register with `overlapped: false`, because the review lane was never a
party to the registry's pairwise marking. The implementation lane's
`unclaimedShare`/`rework` would then be computed as if its own measurement
were clean, when it actually contains the review lane's writes too. Not
proven to occur yet — the gate did not demonstrate this in practice — but
the registry's design leaves the gap open. Needs a decision: either widen
what counts as "joining" to include writer-only review lanes, or accept
this as a documented limit of the overlap signal.

## 8. The identifier pattern accepts a path or an email address
The shared `identifier` regex (`lane-outcome.schema.ts`,
`route-record.registry.ts`) is permissive enough to accept a filesystem
path or an email address as a `lane`/`model`/capability string, not just
the identifiers it is meant for. This predates this PR; not introduced by
the bracketed-model-id widening. Needs a decision on whether to tighten the
pattern, and whether any caller could ever put private data into one of
these fields in the first place.

## Cancelled (2026-12-29)

Issue #2108 closed as not planned. Unclear timing already shows as unknown, and no current user decision depends on finer attribution or faster cleanup. The two task-close-out race findings and the cold-resume lane registration case are dropped, not fixed.

Issue and task sync (goal G7). It can be opened again when there is new evidence.
