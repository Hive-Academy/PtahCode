# Independent code-logic review — `fix/stale-completion-signals-pr` vs `main`

Scope: `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts`
(and its spec), `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts`
(and its spec), `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts`
(and its spec), `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts`
(and its spec), `libs/backend/cli-agent-runtime/src/lib/session-children/session-child.registry.ts`,
`libs/shared/src/lib/types/{agent-adapter,ai-provider}.types.ts`, `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts`,
`libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts`,
`libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.ts`.

This review was done without reading any prior review document for this change, per the
reviewing agent's instructions. Design intent and H1–H8 hazards were read from
`context.md` only, and treated as fixed constraints, not re-litigated.

## Verdict: NEEDS_REVISION

One confirmed Serious/Blocking-leaning defect that defeats part of the stated goal (a
completion signal can still be silently dropped forever, via a path the design did not
anticipate), plus two Moderate observations that match documented "Known limits" and are
reported only for completeness (not new defects).

## Confirmed defects

### 1. `onTurnFailed` unconditionally clears a pending deferred settle, including on its own
"swallowed, do nothing" branches — permanently drops an earlier turn's completion signal

- File: `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2737`
  (`this.clearDeferredSettle(runtime);`, inside `onTurnFailed`, lines 2730–2767).
- Confirmed new in this diff: `git diff main...HEAD` shows this exact line added inside
  `onTurnFailed`, immediately after the `runtime` null-check and before the two early-return
  branches that follow it (the stale-timestamp dedupe check at line 2740, and the
  no-response/watchdog-owned recovery check at lines 2744–2751).
- Scenario:
  1. Turn N of a child ends with queued input still pending (`onTurnEnded`,
     `session-spawner.service.ts:2666-2681`). No queue-drain happens within the window, so
     `runtime.deferredSettle` holds turn N's event (with its real recap) and an armed
     30s fallback timer (`armDeferredSettle`, lines 2687-2713).
  2. Turn N+1 starts (processing the queued input) and its provider call later aborts with a
     "no response" reason (`ProviderTurnEndError` + `isProviderNoResponse`, checked at
     `session-spawner.service.ts:2744-2746`) — a recognized, normal, recoverable condition that
     this same function is explicitly written to swallow (no settle, no signal, just `return`).
     This branch is not limited to the child's very first turn: `firstInputKey`/
     `watchdogRecovery.owns(...)` is the handoff-retry-specific half of the `||`, but the
     `providerEnd instanceof ProviderTurnEndError && isProviderNoResponse(...)` half runs for
     any turn's abort reason, so it is reachable on turn N+1, N+2, etc., not only turn 1.
  3. Because `this.clearDeferredSettle(runtime)` runs unconditionally at the top of
     `onTurnFailed`, before either early-return branch is evaluated, turn N's deferred settle
     (and its timer) is destroyed the instant this swallowed event arrives — with nothing to
     replace it. No settle happens for turn N+1 either (that is correct, by design, for a
     swallowed retry), but turn N's own, already-complete, legitimate recap is now gone: no
     timer will ever fire for it again, and no other code path re-creates a deferred settle for
     an already-ended turn.
  4. The same unconditional clear also fires on the plain stale-timestamp dedupe return
     (`session-spawner.service.ts:2740-2741`, `!event.turnRevision &&
     runtime.lastSettleTimestamp === event.timestamp`), for the identical reason: a duplicate
     event that is correctly ignored still wipes out any unrelated pending deferred settle.
- Impact: the parent never receives turn N's completion signal. This is exactly the class of
  defect the task is meant to fix (a turn whose work genuinely finished never reaches the
  parent) — introduced by the new deferred-settle machinery interacting with a pre-existing,
  unrelated control-flow path that was not updated to account for it. It silently fails: no
  error, no log distinguishing "cleared because this is a real failure settle" from "cleared
  because an unrelated event arrived."
- Current handling: `clearDeferredSettle` runs before either early return, so both "swallowed,
  do nothing" paths destroy the deferred state as a side effect.
- Fix direction: move `this.clearDeferredSettle(runtime);` down to just before the real
  settle call (mirroring `onTurnEnded`, which only clears it on the branch that actually calls
  `settleCompletedTurn`). I.e. clear it immediately before
  `runtime.observedTurnResult = true; runtime.lastSettleTimestamp = event.timestamp; void
  this.settle(...)` (around line 2752), not at function entry. The two early-return branches
  (stale dedupe, no-response/watchdog-owned swallow) should leave `runtime.deferredSettle` and
  its timer untouched, exactly as they leave everything else about the runtime untouched.
- No existing test exercises this: `session-spawner.service.spec.ts` tests `onTurnFailed`
  (e.g. "pushes failed for a failed turn", line 2657; "settles a max_turns result failed...",
  line 2676) always start from a runtime with no pending `deferredSettle`. None of them first
  arm a deferred settle (via a queued-input `onTurnEnded`) and then deliver a swallowed
  `onTurnFailed` event to check that the earlier deferred settle survives.

## Five logic questions

### 1. How does this fail silently?

The defect above: a provider "no response" abort on any turn after a queued-input turn end
wipes the earlier turn's pending completion silently — no log line records that a deferred
settle was discarded without being delivered, no error surfaces to the parent or the child.
`settle()`'s own dedupe/correction bookkeeping never sees this turn at all, since `settle()` is
never called for it.

### 2. What user action produces unexpected behaviour?

A user (or an automated queued follow-up) sends a second message to a child session while its
first turn is still wrapping up, immediately followed by a transient provider hiccup on the
turn that drains that queued message. The user sees no completion notice for the first turn's
work at all — the orchestrator/parent chat simply never hears about it, with no retry and no
way to know it was dropped (it is not held, not failed, not stale-annotated — it never reaches
`deliverSettle` at all).

### 3. What input data produces a wrong answer?

Not applicable in the sense of a "wrong" value — this is a dropped value, not a wrong one. The
`SdkAdapterTurnFailedEvent` whose abort reason resolves to `isProviderNoResponse(...) === true`
is the "input" that triggers the drop; its content (lastAssistantMessage, timestamp) is
irrelevant to the trigger.

### 4. What happens when a dependency fails?

If the live-registry lookup in `endState` (`session-spawner.service.ts:3420-3428`) or in
`activateParent`'s stopped-child guard (`parent-delivery-drainer.service.ts:441`) throws, that
is not exercised by any code path reviewed here (both are plain synchronous `Map`/registry
reads with no I/O, so a throw there is not a realistic failure mode). The
`stopChildLanes`/`liveLaneIds`/`agents.stop(agentId)` dependency failures are handled: each
lane stop is wrapped individually (`Promise.allSettled` semantics via try/catch per lane,
`session-spawner.service.ts:3983-3989`), a hard 10s cap prevents a hang
(`LANE_STOP_WAIT_MS`, line 247; confirmed by the spec's "releases the budget before waiting up
to 10 seconds for lane stops" test), and `listTrackedAgents()` throwing is caught by the
outer try/catch in `stopChildLanes` (confirmed by the "ends the child even when listing
tracked lanes throws" test). These are all correctly handled.

### 5. What is missing that the requirements never mentioned?

- The design's own "Known limits" already names this: `<agent-report>` completions routed
  through `ParentDeliveryDrainerService.drainOnce` (not `signalSessionChild`) never get a
  `renderAtDelivery`/stale-note treatment at all (confirmed:
  `parent-delivery-drainer.service.ts:393-403`, the `sendMessageToSession` call there passes
  no `renderAtDelivery`). The stopped-child guard in `activateParent` only runs when the
  recipient needed (re)activation (`drainOnce`, `!this.adapter?.isSessionActive(id)` at line
  309); if the recipient session object is still technically "active" in the adapter's
  bookkeeping at the moment a queued lane report for it is drained — even though its registry
  record already carries `terminalStatus === 'stopped'` — the message is sent straight through
  with no stale annotation, because `activateParent` (and its guard) is never called on that
  path. This is the same residual the design already flags under "Known limits" item 5, so it
  is reported here only for completeness, not as a new defect; the window's width was not
  measured and may be narrow in practice (it requires the adapter to still report the session
  active after `markEnded('stopped', ...)` but before its teardown clears that bit).
- Not mentioned anywhere: the `onTurnFailed`/`clearDeferredSettle` interaction above, which is
  a genuine gap, not a documented limit.

## Design-conformance check (H1–H8, Core fix A/B, Safety gaps 1–2)

All verified directly against code and tests, independent of the prior review documents:

| Rule | Verified | Evidence |
| --- | --- | --- |
| No cancel/withdraw/tombstone, no check-then-enqueue | Yes | No new cancellation write exists; `endState`/`renderAtDelivery` are closures read at yield time, not snapshots (`lane-completion-notifier.service.ts:1200-1209`, `session-stream-pump.service.ts:248-266`). |
| Staleness decided at delivery time from live registry | Yes | `endState` closure re-reads `this.registry.get(childSessionId)` each call (`session-spawner.service.ts:3420-3428`); `renderAtDelivery` is invoked once, synchronously, inside the dequeue loop (`session-stream-pump.service.ts:248-266`), never before. |
| First deferral deadline is not pushed back by continuous queued input | Yes | `onTurnEnded` only arms a new timer when `previous` is undefined; a later turn end with the queue still non-empty replaces `previous.event` but keeps the same timer (`session-spawner.service.ts:2672-2680`). Confirmed by the "settles the latest queued turn at the first 30 second deadline" test (`session-spawner.service.spec.ts:2559-2577`), which ends 3 turns at t=0/10s/20s and asserts settle fires at t=30s, not t=50s. |
| A stop never produces a late/duplicate settle | Yes | Successful `stop()` calls `releaseResources` → `clearTimers` → `clearDeferredSettle` (`session-spawner.service.ts:2121, 4172, 4264-4265`); confirmed by "cancels the deferred settle when the child stops". A *failed* stop (`still-active`) correctly leaves the deferred settle alone so it still fires later; confirmed by "keeps the deferred settle after a still-active refusal". |
| `stop()` stops live child lanes unconditionally, no flag, continues past one failure, never hangs, retried on re-stop | Yes | `stopChildLanes` (lines 3974-4005): per-lane try/catch, `Promise.race` against a 10s unref'd timer, outer try/catch around `listTrackedAgents()`. Confirmed by "stops only live child lanes across both ids even if one stop rejects", "releases the budget before waiting up to 10 seconds for lane stops", "ends the child even when listing tracked lanes throws", "retries live lanes on a second stop of a stopped child". |
| A resume (new agent/child id) is not hidden by a stale guard keyed on the old id | Yes | `endState` and the `activateParent` guard are keyed on the registry record read by `childSessionId`/`parentSessionId`, not a lane id; a new succession record has no `terminalStatus: 'stopped'` of its own. |
| `ptah_session_stop` leaves no auto-resume path for a stopped child's queued lane report | Yes, for the inactive-recipient path | `activateParent` declines with reason `'stopped'`, non-retryable (`parent-delivery-drainer.service.ts:441-442, 458-459`); confirmed by "declines activation of a stopped child recipient with reason stopped". See the residual noted in Q5 for the already-active-recipient path, which is outside this guard's reach by design (documented limit, not this guard's job). |

## Failure modes

### Dropped deferred completion on a swallowed `onTurnFailed`

- Trigger: queued-input turn end (arms deferred settle) immediately followed by a
  provider "no response" abort (or a duplicate/stale-timestamp event) on any later turn of the
  same child, before the 30s fallback fires or the queue drains.
- Symptom: the parent never receives a completion signal for the earlier, already-finished
  turn. No error, no retry, no held completion.
- Evidence: `session-spawner.service.ts:2737` (unconditional `clearDeferredSettle`), 2740-2741
  and 2744-2751 (the two early-return branches that run after it with no replacement).
- Current handling: none; the deferred settle is simply gone.
- Recommendation: move the `clearDeferredSettle` call to immediately before the real
  `settle()` call at the bottom of `onTurnFailed`, so only an event that actually produces a
  new settle can retire the old deferred one.

### (Documented, not new) Queued `<agent-report>` lane completions bypass the stopped-child
stale guard when the recipient is still "active"

- Trigger: a lane spawned by session child X reports completion while X is still
  `adapter.isSessionActive(X) === true`, and X's registry record is concurrently marked
  `terminalStatus: 'stopped'` (e.g. the window between `markEnded` and the adapter's own
  teardown of X's session object).
- Symptom: the lane's completion text reaches X with no "this is from before you were
  stopped" annotation, because `drainOnce` skips `activateParent` (and its guard) entirely when
  the recipient is already active (`parent-delivery-drainer.service.ts:309-316`), and the
  direct `sendMessageToSession` call at line 394 passes no `renderAtDelivery`.
  Reported for completeness only — this matches "Known limits" item 5 in `context.md`
  ("Child reports (`<agent-report>`) queued in the parent also lack a stale note after a
  stop"), which the design explicitly defers. Not counted as a new defect.
- Evidence: `parent-delivery-drainer.service.ts:299-410` (no `renderAtDelivery` anywhere in
  `drainOnce`), `309-316` (guard bypassed when already active).
- Recommendation (future work, matching the design's own follow-up list): extend
  `renderAtDelivery`/`endState` coverage to the `drainOnce` session-originated delivery path.

## Blocking issues

None that rise to data loss/corruption/security. The `onTurnFailed` defect above is reported
under "Confirmed defects" rather than here because it is a silent information loss, not a
crash or corruption; given the task's explicit goal (stop signals being lost or stale), I
weight it as Serious-to-Blocking and it is the deciding factor for NEEDS_REVISION.

## Serious issues

### Unconditional `clearDeferredSettle` in `onTurnFailed`

See "Confirmed defects" §1 above. File: `session-spawner.service.ts:2737`.

## Moderate and minor issues

- `armDeferredSettle`'s re-arm condition includes `deferred.event.backgroundTasks.length > 0`
  (`session-spawner.service.ts:2703`), but the only code path that stores an event into
  `deferredSettle` (`onTurnEnded`'s queued-input branch) is only reached after an earlier
  `if (event.backgroundTasks.length > 0) { ...; return; }` guard already returned, so the
  stored event's `backgroundTasks` is always empty by construction. Dead condition, not a
  correctness defect (it just never evaluates true) — flagged for code-style-reviewer, not
  repeated as a logic defect.
- Residual stale-delivery window for `<agent-report>` lane completions noted in "Failure
  modes" above — already a documented, deferred limitation.

## Data flow

1. Child turn ends → `onTurnEnded` — OK, correctly gates on background tasks, running lanes,
   then queued input, with the "first deadline" invariant preserved.
2. Queued-input gate active → `armDeferredSettle` fallback timer (30s, unref'd) — OK, re-checks
   liveness/generating/lane/background state at fire time from the live registry/runtime, not
   a snapshot.
3. Timer fires or queue drains → `settleCompletedTurn` → `settle` → `deliverSettle` →
   `notifier.signalSessionChild` with an `endState` closure over the live registry — OK, closure
   evaluated at render time inside `SessionStreamPump`'s dequeue loop, not at enqueue time.
   GAP: a concurrent `onTurnFailed` for a *different, later* turn that gets swallowed
   (no-response/duplicate) destroys this pending chain before it reaches `settle()` — see
   Confirmed defect §1.
4. Parent's queue eventually dequeues the completion turn → `renderAtDelivery` called once,
   synchronously, replaces text only if `endState()` reports `stopped` and the queued
   message's content is a plain string — OK for this call site (the envelope is always built
   as a string), falls back safely (keeps queued text) on throw/undefined/non-string content.
5. `ptah_session_stop` → `verifyAndHardStop` → `markEnded('stopped', ...)` → `releaseResources`
   (clears the deferred-settle timer) → `stopChildLanes` (best-effort, capped at 10s, retried
   on a repeated stop call) — OK, matches Safety gap 1, no hang, no throw past an ended entry on
   the success path.
6. A lane's own completion report for a session-child parent → `ParentDeliveryDrainerService`
   → `activateParent`'s stopped-child guard (only when the parent needs reactivation) — OK for
   the documented case; GAP (documented, not new) when the parent is still "active" at drain
   time, per "Failure modes" above.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| No settle while child has queued input (Core fix A) | COMPLETE | — |
| Fallback timer does not let continuous queued input push the first deadline back | COMPLETE | — |
| `onTurnFailed` not gated by the queue check | COMPLETE | Gated correctly for the queue check, but see the new `clearDeferredSettle` side effect (Confirmed defect §1) |
| Stale note at parent delivery for a stopped child, decided at yield time (Core fix B) | COMPLETE | Only for the `signalSessionChild` path; `<agent-report>` lane deliveries excluded by design |
| `ptah_session_stop` stops child's live CLI lanes (Safety gap 1) | COMPLETE | — |
| No auto-resume of a stopped child via a lane completion (Safety gap 2) | COMPLETE | Only reached when the recipient needs reactivation; see residual window |
| No new flag/cancel/tombstone/check-then-enqueue (H1–H7 answers) | COMPLETE | — |
| A resumed lane's new id is not hidden by a guard on the old id (H8) | COMPLETE | — |

Implicit requirements not addressed: a deferred-but-not-yet-settled turn's recap must survive
any later event on the same child that does not itself produce a replacement settle. This is
exactly where Confirmed defect §1 lives.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Continuous queued input across many turns | YES | First-deadline timer kept, event replaced | None |
| Stop while a deferred settle is pending | YES | `releaseResources` clears it | None |
| Failed/refused stop (`still-active`) while a deferred settle is pending | YES | Deferred settle left untouched, fires later | None |
| Lane stop that never acknowledges | YES | 10s race, best-effort continues in background | Background stragglers never log their eventual outcome past the 10s window (observability only) |
| Second `stop()` call on an already-stopped child with a lane still live | YES | Re-runs `stopChildLanes` | None |
| Provider "no response"/duplicate turn-failed event arriving while a deferred settle from an earlier turn is pending | **NO** | `clearDeferredSettle` runs unconditionally, destroying it | Confirmed defect §1 — the earlier turn's completion is lost |
| Resumed child (new succession record) after a stopped predecessor | YES | Guards keyed on registry record, not lane id | None |
| `<agent-report>`-originated lane completion to a session-child parent that is still "active" when stopped | PARTIAL | No stale annotation on that path | Documented known limit, not new |

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Top risk: `onTurnFailed`'s new unconditional `clearDeferredSettle(runtime)` call
  (`session-spawner.service.ts:2737`) silently discards an earlier turn's pending, legitimate
  completion signal whenever a later turn's failure event is swallowed (duplicate timestamp, or
  a provider "no response" abort) — defeating the deferred-settle mechanism's own purpose in
  exactly the scenario it was built to cover (a child that keeps taking queued input across
  turns).
- What a robust implementation would add: move the `clearDeferredSettle` call in
  `onTurnFailed` to the branch that actually calls `settle()`, mirroring `onTurnEnded`'s
  structure; add a test that arms a deferred settle via a queued-input `onTurnEnded` and then
  delivers a swallowed `onTurnFailed` (duplicate timestamp, or a `ProviderTurnEndError` with a
  no-response cause) for a later turn, asserting the deferred settle still fires at its
  original deadline.
