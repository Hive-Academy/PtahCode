# Context

Follow-up from TASK_2026_2561_30db (R2 memory extraction fix, PR against
`fix/memory-extraction-coverage`). That task shipped backlog-recovery
termination (permanent-vs-transient classification, 7-day age limit) and a
per-draft duplicate-write fix, but deliberately left one architectural race
unfixed, by explicit decision of the coordinating session: ship the rest now,
file this as a separate task, and do not rush a change to the memory write
path.

## The race

`ObservationQueueStore.markProcessed` (claiming observation rows) and
`MemoryStore.insertMemoryWithChunks` / `appendChunks` (writing a drafted
memory) are two separate steps today, not one transaction. Two risks follow
from that:

1. **Two passes racing on the same session.** Nothing today stops two
   concurrent curate passes from both reading the same unclaimed rows before
   either marks them processed, so both can write the same drafts.
2. **An app stop between write and mark.** If the process stops after a
   draft is written but before the rows are marked processed, the next boot
   re-reads the same unclaimed rows and can write the draft again.

## Design warning (verbatim from the coordinating session)

> If the rows are claimed once before the drafts are written, an app stop
> after the claim loses the memories. Curate first without a transaction,
> then write all drafts and mark the rows in ONE transaction.

In other words: do **not** fix this by claiming/marking the rows before
curation runs — that trades a duplicate-memory risk for a lost-memory risk,
which is worse. The correct shape is: curate (read-only) outside any
transaction, then — once drafts exist — write every draft and mark every
source row processed inside a single transaction, so a stop at any point
before that transaction commits leaves the rows unclaimed and retryable,
and a stop after it commits leaves both the memories and the claim durable
together.

## Constraints carried over from the parent task

- Never touch, backfill, or delete the user's existing memory rows.
- Never test against the real memory database; no real model calls in
  tests.
- If a migration looks necessary, stop and ask before writing one —
  confirm no other task already owns a pending migration number.
- `MemoryStore` and `ObservationQueueStore` are injected with the same
  `PERSISTENCE_TOKENS.SQLITE_CONNECTION`, so they already share one
  physical SQLite connection; a cross-store transaction may be possible
  without a new connection, but confirm `doCurate`'s per-draft loop (which
  calls `appendChunks`/`insertMemoryWithChunks` once per draft, each in its
  own transaction today) can be restructured to write every draft of a pass
  before any row is marked, without changing bot-path (`access !==
  undefined`) semantics.
- Repository is public with squash merges disabled: every commit's patch
  and message publishes. No session IDs, home paths, transcript text, or
  memory content in code, tests, or task files.

## Known remaining duplicate/lost-memory cases to re-verify once fixed

- Two concurrent passes on the same session (not covered by any existing
  test).
- An app stop between a draft write and the row being marked processed
  (the gap this task closes).
- The already-shipped TASK_2026_2561_30db fix only prevents a *single*
  pass's own per-draft loop from re-writing an earlier, already-committed
  draft when a later draft in the same pass is refused; it does not touch
  either case above.

## Also deferred from the cutoff / retry-counter push (second PR on
TASK_2026_2561_30db, same branch, same PR #1963)

Recorded here by explicit instruction of the coordinating session, so this
follow-up task carries them instead of the shipped PR:

- **Persisted per-session first-attempt time.** The shipped fix bounds a
  backlog candidate's own oldest row by `max(cutoff, now - 7 days)` in SQL,
  measured from capture time, not from the first recovery attempt. A
  persisted per-session first-attempt time would be a more precise bound
  (it would not re-start the clock on every restart the way a
  capture-time floor implicitly does not either, but it was judged a
  larger design than this push's deadline allowed). Not built.
- **Close-out `skipped` propagation.** `TaskEndCurateCounts`/
  `CuratePassExit` do not yet propagate a `skipped` outcome through
  close-out curate-pass counting. Proposed by the coordinating session,
  explicitly deferred by it when it risked the push deadline.
- **Masking of memories already stored.** The home-directory/secret
  redaction added in this push's `redact-memory-paths.ts` guard only
  applies to newly curator-drafted free-text fields going forward; it does
  not retroactively mask memories written before this guard existed.
- **`pendingSessions` diagnostics gap.** Reported as a diagnostics field
  only (no new UI); a UI surface for it is out of scope and not built.
- **A row arriving between a session's selection and its drain, with a
  different workspace root than the rows already selected.** The
  selection-time check (`HAVING COUNT(DISTINCT workspace_root) <= 1` etc.)
  only sees rows present at selection time; `drainForSession` has no root
  filter of its own. The independent gate review judged this race rare
  enough not to block the shipped PR. One line is in PR #1963's body under
  "Known limit, not fixed here."
- **A real-temporary-SQLite test of `listDeferredSessions`'s SQL bounds**
  (cutoff, 7-day floor, mixed-root exclusion, NULL-vs-root exclusion, a
  20+-candidate batch not starved by permanently-excluded sessions). The
  shipped PR's own tests cover this SQL indirectly through a fake queue
  store that mirrors the real `HAVING` logic; a direct real-SQLite test
  was proposed by the coordinating session but deferred because the
  independent gate review already built and ran an equivalent battery (a
  "durable half" of checks on a real temporary SQLite database) against
  the same head independently. If that gate coverage is ever removed, add
  this test here first.

## Follow-up items from the gate's post-merge-approval review of PR #1963

Sent by the gate session at the Command Center's request, after approving
#1963 for merge at `6fd287dd02f86bac160d62319a9fb138912d0f73`. None blocks
that merge.

### Follow-up 1 — PreCompact can join a backlog-recovery pass (known limit)

Class: data loss, narrow. Accepted as a known limit, not a blocker, because
the same join already exists in main with a live pass, no observation row
is marked, and the window is small.

`MemoryCuratorService` runs the PreCompact handler, so it sees only its own
`inFlight` coalescing map, never `MemoryTriggerService.inFlightCurates`. The
recovery guard therefore does not reach it.

Sequence: recovery holds the slot for session S and its pass is running. A
PreCompact for the same S and the same root calls `this.curate(...)` at
`memory-curator.service.ts:349`. `curate` matches the key
`${workspaceRoot}::${sessionId}` and returns the recovery pass's promise,
discarding the transcript PreCompact just read. On a `'ran'` result the
`.then` at `memory-curator.service.ts:369-375` stamps the watermark,
described there as "Stamp an auto pass that dispatched". The next
PreCompact inside `CURATOR_PRECOMPACT_MIN_INTERVAL_MS` is then skipped, so
the content compaction was about to remove is not captured.

Reachability: recovery selects only a session absent from `this.sessions`,
while PreCompact fires for a live one. A session resumed in a new process,
whose `SessionStart` has not registered it yet, satisfies both shortly
after a boot.

Possible fix, same shape as the one already applied in #1963: let the
curator consult a capture-in-flight check that the trigger owns, or have
the PreCompact path decline when a pass for that session is already
running. Do not stamp the watermark on a result the pass did not produce.

### Follow-up 2 — `memory:runNow` reports a joined pass's counts

Class: minor.

`memory-rpc.handlers.ts:827` calls `curator.curate` with
`userInitiated: true`. While recovery holds the slot, that call joins the
recovery pass through `joinAsUser` and the RPC reports that pass's
`extracted`, `merged`, `created` and `skipped` to the user as the result of
their manual run. Nothing is consumed and no row is marked, so there is no
data loss. The cost is a wrong reading at the one surface a human drives
and waits on, which is the reading the comment at lines 837-843 was written
to prevent.

Possible fix: report that the run joined a pass already in progress,
rather than presenting another pass's counts as the manual run's own.

### Follow-up 3 — an empty `workspace_root` is not excluded

Class: minor, not new in this PR.

A chat with no open folder is already safe: `resolveHookCwd(input.cwd,
cwd)` returns `null` (`hook-session-resolver.ts:62-67`) and the guard at
`stop-hook-handler.ts:66-77` skips both fan-outs, so nothing is captured
and no null root reaches the queue. That claim holds for that case.

The residual is an empty string, not null. `stop-hook-handler.ts:82` sends
`workspaceRoot: cwd`, the closure value, while the guard at line 66 tested
`resolvedCwd`, which prefers the payload. If the closure `cwd` were `''`
while `input.cwd` was set, the guard would pass and an empty-string root
would be stored. The closure is typed `string` at line 32, so this needs a
caller that passes `''`; the gate found none and did not trace every hook
builder. Neither layer normalizes the value: `ObservationQueueStore.enqueue`
stores `row.workspaceRoot` verbatim (`observation-queue.store.ts:499` and
`:503`), and `resolveCaptureOwner` accepts any value.

Effect if it did occur: the memories are written under the empty root
itself. `''` is not nullish, so `candidate.workspaceRoot ?? root` at
`memory-trigger.service.ts:2260` keeps `''` and does not fall back to the
booting workspace's root. There is no cross-workspace leak.

Possible fix: have the fan-out send `resolvedCwd` rather than the closure
`cwd`, so the value sent is the one the guard tested, or reject a blank
root in `enqueue`.
