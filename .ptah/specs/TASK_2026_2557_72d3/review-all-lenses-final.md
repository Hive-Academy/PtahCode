# Independent review (second pass) — PR #1952, `cdf2b37277b75cf6e038de6fbcc7adff9352ab4a`

Scope: `git diff main...HEAD` touching `review-orchestrator.service.ts` (+its spec),
`review-publication.service.ts` (+its spec), `review-markdown.renderer.ts`,
`review-status-conclusion.ts` (+its spec), `review-status-coordinator.service.ts` (+its spec),
plus task-spec docs. Read in full at this head; cross-checked against
`sqlite-review.repository.ts`, `review-finding.schema.ts`, `publication-text.ts`. This is a
fresh pass, not a re-statement of `review-independent.md`'s "clean" verdicts — each is
re-verified below against this exact head.

## Lens 1 — Correctness

**Verdict: 1 Serious finding. The primary (Blocking) fix from the first review is confirmed
correct for the scenario it targets.**

### Lease-renewal fix — confirmed correct for the tested scenario

`review-orchestrator.service.ts:390-415` (`onAbort`), `:69-70` (`REVIEW_LEASE_MS` 60 s,
`REVIEW_HEARTBEAT_MS` 20 s), `:77` (`REVIEW_ABORT_LEASE_MS = REVIEW_ABORT_GRACE_MS +
REVIEW_HEARTBEAT_MS` = 80 s), `:510-522` (the release/requeue call after grace).

- Timing: at abort, the lease has 0-60 s left (worst case 0 s if two beats were missed in a
  row, as in the regression test). The renewal sets `lease_expires_at = now + 80s`
  (`REVIEW_ABORT_LEASE_MS`), i.e. a full grace period (60 s) plus one heartbeat interval
  (20 s) of margin for the awaits/SQLite busy waits between the timer firing and the
  eventual `release`/`requeue` call. This margin is sufficient: the grace timer itself is
  exactly `REVIEW_ABORT_GRACE_MS` (60 s) from the same abort instant the renewal is armed
  from, so the renewed lease (80 s window) always outlives the grace deadline (60 s window)
  by the full 20 s margin.
- Skips renewal correctly on the two paths that must not release: `if (workerSignal?.aborted
  || leaseLost) return;` (`:398`) — shutdown (resumed by a future claim) and a lease already
  proven lost (owned by a new owner) both skip renewal and, via the same flags checked again
  at `:510`, skip the subsequent release/requeue call entirely.
- In-flight-heartbeat ordering is handled: `const inFlight = pendingHeartbeat; ... await
  inFlight;` (`:399-402`) before renewing, so a heartbeat tick already in flight when abort
  fires cannot land *after* the renewal and shorten it back to `REVIEW_LEASE_MS`.
- A renewal that reports the lease already gone (`!await this.queue.heartbeat(...)`) sets
  `leaseLost = true` (`:405`), which the `:510` gate then correctly uses to skip release —
  same handling as a proven loss detected by the ordinary heartbeat.
- Regression test: `review-orchestrator.service.spec.ts:348-379`, "releases an abandoned
  attempt on the real SQLite queue after its last lease renewal would have expired". It
  builds a real in-memory `better-sqlite3` DB, runs the review migrations
  (`:352-356`), and constructs a real `SqliteReviewRepository` behind a real
  `ReviewQueueService` (`:359-363`) — not a mock. It fails two heartbeat writes (20 s, 40 s),
  lets the context stage ignore its abort signal, advances fake timers past the old
  (unrenewed) lease expiry and the grace deadline, and asserts `release` actually resolves
  `true`, the DB row ends `completed`/`partial`, and `finished()` is called with
  `interruption: { reason: 'lease-lost', stage: 'context' }` (`:371-378`). This is a real
  assertion against real SQL (`OWNED_GENERATION`'s `lease_expires_at > @now` guard,
  `sqlite-review.repository.ts:60-62`), not a mocked `release`. findings.md's claim that this
  test fails without the fix (`ended` observed `false`) is consistent with the code: without
  the renewal call, the only `lease_expires_at` on record is the one set at claim time (ends
  at 60 s), and the grace timer only fires at 100 s (40 s abort + 60 s grace) — past expiry —
  so `OWNED_GENERATION` matches no row and `release` returns `false`.

### Serious — the lease renewal has no explicit fallback when the renewal call itself throws

- File: `review-orchestrator.service.ts:404-410`.
- Trigger: the lease-lost abort path (`heartbeatErrors >= REVIEW_HEARTBEAT_MAX_ERRORS`, two
  consecutive heartbeat **write failures**, e.g. sustained `SQLITE_BUSY`) fires, and the
  renewal call made from `onAbort` *also* throws (the same contention that caused the two
  prior failures is still present a few hundred ms later).
- Symptom: the `catch` block only logs — `this.logger.error('Review lease renewal for the
  abort grace period failed', ...)` — and does not set `leaseLost`. The lease is therefore
  **not actually extended** at the DB level (the write never landed), yet `leaseLost` stays
  `false`, so the `:510` gate (`!workerSignal?.aborted && !leaseLost`) still lets the process
  attempt `queue.release`/`queue.requeue` after the grace period, against a lease that, by
  then, is provably expired (it was already at 0-20 s remaining when the first renewal
  attempt was made, and a further 60 s grace period elapses before release is attempted).
  `OWNED_GENERATION`'s `lease_expires_at > @now` guard (`sqlite-review.repository.ts:60-62`)
  then matches no row, `ended` is `false`, and `this.statuses?.finished(...)` is skipped
  (gated by `if (ended)` at `:523`) — the same terminal-status-never-written failure mode
  this PR exists to fix, recurring under a narrower condition (three consecutive
  heartbeat/renewal failures against the same contended resource instead of two).
- Current handling: none explicit. In practice this degrades *safely* rather than
  corrupting anything: the failed release call is a no-op (0 rows), and the row is still
  recoverable later by `reconcileExpiredLeases` (the same path already named as "Known
  follow-up #1" in findings.md, for not updating the GitHub status when it reclaims). But
  that safety is incidental — it comes from the pre-existing owner-guard on `release`, not
  from a deliberate decision in the new renewal code — and there is no log signal that
  distinguishes "renewal landed, release will succeed" from "renewal failed, release is
  about to be a silent no-op", so an operator cannot tell how often this sub-case fires.
- Evidence it is not covered: `review-orchestrator.service.spec.ts:348-379`'s real-SQLite
  test only fails the first two heartbeat calls via `mockRejectedValueOnce` twice
  (`:365`); the third call (the renewal itself) falls through to the real
  `SqliteReviewRepository` implementation and succeeds. No test exercises "the renewal call
  itself throws."
- Recommendation: in the `catch` at `:406-409`, treat a throw the same as a renewal that
  returns `false` — set `leaseLost = true` — so the code path that already knows how to
  handle a lost lease handles this one explicitly instead of relying on the subsequent
  owner-guarded write failing by coincidence. Add a test that makes the renewal call itself
  reject and asserts the attempt is left to `reconcileExpiredLeases` rather than attempting
  (and silently failing) its own release.

### Attempt deadline / `REVIEW_ATTEMPT_MAX_MS` wiring — correct

- `review-orchestrator.service.ts:66` (`REVIEW_ATTEMPT_MAX_MS = 90 * 60_000`), `:343`
  (`hardDeadline` fixed once at the top of `process()`), `:386-387` (`deadlineTimer`, a
  one-shot `setTimeout`, unref'd, never reset by heartbeats — unlike `attemptDeadline`,
  which heartbeats do extend at `:372`). `retry()` (`:350-356`) caps every stage's own
  deadline at `Math.min(attemptDeadline, hardDeadline)`, so the 90-minute ceiling is also
  enforced per-stage, not only via the standalone timer.
- Branching at `:501-502`: `stoppedBy` (an explicit `ReviewStageDeadlineError` thrown mid-
  stage) takes priority; else `deadlineController.signal.aborted` → `'deadline'`; else
  `leaseController.signal.aborted` → `'lease-lost'`; else `undefined` (covers the
  `workerSignal` shutdown case, which never reaches `finished()` at all because the `:510`
  gate skips the whole block). Test `review-orchestrator.service.spec.ts:319-331` exercises
  the hard-deadline path end to end (a publication stage that never resolves, advanced past
  `90*60_000 + 60_000 + 1`, asserts `release(..., 'partial', ...)` and
  `interruption: { reason: 'deadline', stage: 'publication' }`) — consistent with the code.
- Sizing (90 min vs. the observed max of ~37.3 min) is a reasonable, data-justified choice;
  not a logic defect either way.

### Budget-exhaustion publication fix — correct, and appropriately scoped

- `review-publication.service.ts:114-119`: a verdict is added to `unverified` only when
  `!output && item.result.status === 'partial' && item.result.reason === LANE_BUDGET_EXHAUSTED
  ('budget')`, **and** `item.finding.confidence >= settings.confidenceFloor` **and**
  `severityRank[item.finding.severity] >= severityRank[settings.minimumSeverity]`. This
  correctly reuses the same confidence/severity gates applied to verified findings, so
  bypassing verification does not also bypass the floor — a low-confidence finding whose
  verifier simply never ran is still held, not published as "unconfirmed."
- Test `review-publication.service.spec.ts:224-240` exercises three verdicts in one call: a
  high-confidence Major with reason `'budget'` (expected to surface), a low-confidence one
  with reason `'budget'` (expected to stay out, via the confidence floor), and one with
  reason `'lane-failed'` (not budget, expected to stay out). The assertions include negative
  checks (`not.toContain('Low confidence guess')`, `not.toContain('Verifier crashed')`), so
  the test would catch an over-broad fix that surfaced every `partial` verdict, not only
  budget ones. This matches `context.md`'s explicit scope ("when the verification stage
  cannot run because the budget is exhausted") and does not over-claim.
- Moderate / implicit-requirement gap: a finding whose verifier failed for a reason *other*
  than budget (`'lane-failed'`, the third case in the new test) still falls through to the
  pre-existing `suppressed.push(...)` path (`review-publication.service.ts:126`) with no
  "unconfirmed" label — the exact symptom this task was created to fix (a real finding held
  locally, never surfaced) can still occur for a crashed verifier lane, just outside this
  fix's declared scope. Worth tracking as a follow-up in the same vein as the two already
  listed in findings.md's "Known follow-ups."

## Five logic questions

1. **Fails silently:** the renewal-throws sub-case above (`review-orchestrator.service.ts:
   404-409`) — the renewed lease silently fails to land, yet the code proceeds as if release
   might still succeed; the eventual (failed) release attempt produces no log distinguishing
   it from the normal path.
2. **User action → unexpected behaviour:** none newly introduced by this diff beyond what
   `review-independent.md` already covered (a push mid-abort can still show stale progress
   text until `reconcileExpiredLeases` runs — acknowledged, unchanged by this fix).
3. **Wrong answer from input data:** none found. The `'budget'`-only branch and the
   confidence/severity floors on `unverified` are precisely scoped (see above); a
   non-`'budget'` partial result is not misclassified either way.
4. **Dependency failure:** SQLite write failure during the *first* heartbeat round — handled
   (abort + eventual renewal). SQLite write failure during the *renewal itself* — not
   explicitly handled, degrades safely into the pre-existing `reconcileExpiredLeases` gap
   (see Serious finding). GitHub API failure during publication — handled via `requeued()`.
5. **Missing, not in requirements:** a verifier-lane crash (not budget) still drops a
   confirmed finding without a label (see Moderate item above); no metric distinguishing a
   renewal that succeeded from one that silently failed.

## Lens 2 — Contracts

**Verdict: clean.**

- `ReviewStatusCoverage.interruption?` (`review-status-conclusion.ts:9-19`) is a new optional
  field — backward compatible for any caller that does not set it; `partialDescription`
  (`:36-45`) handles its absence (`stopped === null`) the same as before.
- `ReviewStatusCoordinatorService.requeued()` (`review-status-coordinator.service.ts:60-68`)
  posts a `pending`/`'Review paused (...); automatic retry queued'` row. The resync branch
  that reconstructs a GitHub status from a stored description (`:188-194`) was updated in the
  same diff to recognise `description.startsWith(PAUSED_PREFIX)` *before* falling through to
  the `/^Reviewing… (\d+)\/(\d+) lenses$/` regex branch — so a paused/requeued row is mapped
  to `queued`, not misread as an in-progress lens-count row with a bogus `0/0` progress. This
  is exactly the kind of drift this lens looks for, and it is handled correctly.
- `renderSummary`'s new `unverified` parameter (`review-markdown.renderer.ts:76`) is
  positional but optional with a `[]` default — does not break any other caller signature;
  confirmed the only caller that needed updating (`review-publication.service.ts:167-168`)
  passes it.
- `UnverifiedFinding = Pick<ReviewFinding, 'severity' | 'title' | 'path' | 'line' |
  'affectedBehavior'>` (`review-markdown.renderer.ts:72`) is structurally, not nominally,
  enforced: `review-publication.service.ts:117` pushes the *full* `item.finding` object (a
  variable, not an object literal, so TypeScript's excess-property check does not fire) into
  an array typed as `UnverifiedFinding[]`. This is legal TypeScript and not a bug today —
  `renderSummary` only ever reads the five picked fields (`:96-97`) — but the `Pick` does not
  itself prevent a future change to `renderSummary` from reaching for `item.evidence` on an
  object that, at the call site, is actually a full `ReviewFinding` carrying it. Worth a
  comment at the push site noting the type is a safety *contract*, not an enforced narrowing,
  given what Lens 3 below depends on it for.

## Lens 3 — Security and privacy

**Explicit answer: NO — the new "Not independently verified" section cannot render secrets,
literal home paths, or raw source-code excerpts/evidence, based on three independent,
verified layers.**

Exact render call: `review-publication.service.ts:167-168` —
`renderSummary(claim.headSha, runRows, inline, suppressed.length, followUps.map(item =>
item.body), value => safeText(value, secrets), options.usage ?? null, listedUnverified)`.
Exact field list rendered for each unverified item, `review-markdown.renderer.ts:96-97`:

```
`- ${badge[item.severity]} · ${safe(item.title)}`
  + `${item.line === null ? ` — ${safe(item.path)}` : ` — ${safe(item.path)}:${item.line}`}: ${safe(item.affectedBehavior)}`
```

Only `severity`, `title`, `path`, `line`, `affectedBehavior` are read — never `evidence`
(which carries `excerpt`, a literal source-code snippet up to 2000 chars), never
`failureMode`, `fixPrompt`, or `suggestedDiff`. This is enforced by the `UnverifiedFinding`
Pick type at the renderer boundary and, independently, by `renderSummary`'s code simply never
dereferencing those fields in this branch — so even though `review-publication.service.ts:117`
pushes a full `ReviewFinding` object (see Lens 2), nothing downstream reads the excluded
fields.

Three independent layers prevent the specific leaks asked about:

1. **Path cannot be an absolute/home path by construction.** `ReviewPathSchema`
   (`libs/backend/review-contracts/src/lib/review-finding.schema.ts:5-17`) is a `.refine()`
   that rejects any path starting with `/`, containing `\`, containing a `..` segment, or
   matching a Windows drive letter. Every `CandidateFinding`/`ReviewFinding` — i.e. every
   finding a lens can produce, including the ones that become `unverified` — is parsed
   through this schema (`CandidateFindingSchema`, `review-finding.schema.ts:28-54`,
   referenced by `VerificationSchema` in `review-orchestrator.service.ts:34-38`) before this
   point in the pipeline. A literal `/home/<user>/...` value in `finding.path` would fail
   that parse and the finding would never reach publication.
2. **Raw evidence/excerpts are excluded by field selection**, as shown above — `evidence`
   (where a verbatim code excerpt lives), `fixPrompt`, and `suggestedDiff` are never read in
   this render path, regardless of what the underlying object carries.
3. **Every rendered string still passes through `redact`.** The `redact` closure
   (`value => safeText(value, secrets)`, `review-publication.service.ts:167`) flows into
   `renderSummary`'s `safe = (value) => escapeText(redact(value))` (`review-markdown.renderer.
   ts:77`) and wraps `title`, `path`, and `affectedBehavior` in the unverified block.
   `safeText` (`libs/backend/review-core/src/lib/publication/publication-text.ts:11-15`) does
   two things, not one: it strips every string in the caller-supplied `secrets` list
   (`redactSecrets`, `:5-9`, e.g. the GitHub bot token), **and**, independently of that list,
   applies a fixed regex (`unsafeText`, `:3`) that redacts Windows paths
   (`[A-Za-z]:\...`), Unix `/Users/`, `/home/`, `/tmp/`, `/var/`, `/private/` paths, common
   token prefixes (`ghp_`, `github_pat_`, `sk-...`), and known prompt-injection phrases. So
   even a hypothetical path that somehow bypassed layer 1, or a secret the operator never
   configured but that matches a known token shape, is still caught here.

Residual, theoretical, **not new** observation: `title` (max 256 chars) and
`affectedBehavior` (max 4000 chars, free prose) are LLM-authored text with no structural
guarantee a lens never pastes a source fragment into them instead of into `evidence.excerpt`
— but that risk is identical for the already-shipped verified-finding path (`renderInline`,
`review-markdown.renderer.ts:32-57`, also renders `affectedBehavior` through the same `safe`
wrapper) and is not introduced or widened by this diff.

## Lens 4 — Host/DI/config

**Verdict: clean — no `@inject` tokens, DI registrations, or config/schema surfaces touched.**

- `git diff main...HEAD --stat` touches only `libs/backend/review-core/src/lib/**` (service +
  spec files) and `.ptah/specs/TASK_2026_2557_72d3/**` docs. No file under
  `apps/ptah-electron/src/di/`, `libs/backend/platform-electron/src/registration.ts`, or any
  `*.schema.ts` config surface is part of this diff.
- `review-orchestrator.service.ts`'s constructor (`:99-117`) is unchanged by this diff (no new
  `@inject` parameter; confirmed via `git diff` showing no touched lines in that range beyond
  context).
- `review:retryHead` (named in findings.md as satisfying requirement 2) is pre-existing code
  on `main` — `git log --oneline main..HEAD -- libs/backend/rpc-handlers/...` and `git diff
  main...HEAD --name-only | grep rpc` both return nothing, confirming no RPC, schema, or
  capability-registry file was touched by this PR. There is therefore nothing to verify here
  for host/DI/config; the retry RPC is out of this diff's blast radius.

## Overall recommendation

The Blocking lease-ownership race identified in the first review is genuinely fixed and
covered by a real-SQLite regression test that would fail without the fix; approve the PR on
the strength of that fix and the clean Contracts/Security/Host-DI lenses, but have the
implementer add the `leaseLost = true` fallback for a throwing renewal call (Serious finding
above) either before merge or as an immediate fast-follow, since it is a narrower recurrence
of the exact bug class this PR was written to close.
