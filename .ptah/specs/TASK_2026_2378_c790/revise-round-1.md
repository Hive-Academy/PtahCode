# Revise round 1 — `review-codex-7.md`

Scope: the 4 findings in `review-codex-7.md`. All changes are uncommitted in the worktree
`fix-session-max-turns-settle-v2-7602b75dad8c` (branch `fix/session-max-turns-settle-v2`).

## Finding 1 — child permission requests lose their live-parent route: CLOSED

The `policyFor` drift was restored to match merge-base `ae1878dc93` / `origin/main`. It again takes
`parentRoutingId` and `branch` and returns `parentRoutingId` and ``childLabel: `${label} (${branch})` ``.
Both call sites pass the caller and branch again. A check of every removed line in
`git diff ae1878dc93 -- libs apps` found no other drift.
Test: the assertion in `session-spawner.service.spec.ts` was restored
(`parentRoutingId: PARENT`, ``childLabel: `parser fix (${BRANCH})` ``). It fails if the routing id
is dropped again.

## Finding 2 — corrected turns stay pending forever: CLOSED (D15)

The per-object `deliveryPending` flag was replaced with a `WeakSet` keyed by the delivery promise.
Spread copies made by the refinement branches now share the pending state.
Test: the extended `[review-codex-4.md finding 1] a 3rd turn settling does not discard turn 1's
pending correction` releases every delivery, settles turns 4 and 5, and asserts that turn 1's entry
is reclaimed and turn 5's entry is kept. RED was checked against a never-clearing mark.

## Finding 3 — the dedupe test bypasses the SDK id allocation: DISPUTED, scoped (D17)

No code change. The test was renamed to say that it covers pre-correlated turn ids only. D17
records the evidence that the SDK processes the hook control request, and our handlers call
`openTurn`, before the `result` line is read. That `StopFailure` arrives before `result` is an
**unverified assumption** about the closed CLI binary.

## Finding 4 — a live parent can receive the old cause: CLOSED (D16)

`SessionChildSettle.latestCause` was added. The notifier resolves it when it builds the envelope and
again right before the send, and rebuilds the envelope when the cause changed. The spawner returns a
cause only for a matching status.
Test: `[review-codex-7.md finding 4] sends the cause that became authoritative while the send
waited` in `lane-completion-notifier.service.spec.ts`. RED was checked with `withLatestCause` as a
no-op.

## Known open gap (follow-up, not settlement correctness)

A delivery promise that never settles keeps its `settledTurns` entry alive. The notifier's own
awaits (deliverable checks, lineage read, send) have no timeout, so a stalled notifier call keeps one
entry per stalled turn. Reclaiming those entries needs a delivery timeout. That is out of scope for
this round.
