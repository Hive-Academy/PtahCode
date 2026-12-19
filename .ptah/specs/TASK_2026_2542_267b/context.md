# TASK_2026_2542_267b: Stop stale and duplicate child session completion signals

Related: TASK_2026_2377_2d42 (PR #1591, first attempt), TASK_2026_2540_7707 (root-cause report, on
branch `fix/duplicate-child-completion-signals`).

## Defect

A child session releases queued input one message per turn. Each turn end settles and sends a parent
signal with a new turn number. The duplicate key `childId:turn:N` never matches. `hasRunningLane` ignores
queued input. The parent reads one signal per parent turn, so signals arrive late and after a stop.

## Hazards from the first attempt

Sources: PR #1591 review threads (CodeRabbit and PtahCode review), `code-logic-review-fix-commits.md`,
`code-logic-review-commit-1555c5c25b.md`, `followup-dropped-work.md` (all in TASK_2026_2377_2d42).
The first attempt added `LaneCompletionNotifier.retire(agentId)`. It cancelled queued notices and kept an
in-memory `retiredAgents` set. Review found 8 hazards. Each hazard has a named answer in this design.

| ID | Hazard | Severity in review | Answer in this design |
| --- | --- | --- | --- |
| H1 | HTTP accepted a malformed flag (`"retire": "false"`) and discarded a completion. | Blocking | No new flag on `ptah_session_stop` or `ptah_agent_stop`. No caller input can discard a signal. Lane stop on session stop is unconditional and has no option. |
| H2 | An outbox-only completion survived retirement across a restart. | Serious | No retirement set and no cancellation. Stale state is read from the child registry record (`terminalStatus`) when the parent receives the message. Nothing needs to persist. |
| H3 | Retirement lost the race to `signalOnce` between its check and its enqueue (awaits in between). | Serious | No check-then-enqueue. The signal is always enqueued. The stale decision runs later, at yield time, in one synchronous step. |
| H4 | Retirement lost the race to a replay (durable lookup await, then enqueue). | Serious | Same as H3. Replay is unchanged. A replayed signal is also rendered at yield time. |
| H5 | Retirement lost the race to an enqueue already in flight inside the envelope store (restore, prune, body write). The drainer then sent the row. | Serious (hardest) | The envelope store is not touched. No snapshot of "what is queued" is taken. Every queued signal is read by the parent through `renderAtDelivery`, which reads the live registry at the moment of yield. An in-flight write cannot escape the check. |
| H6 | A failed cancellation write was logged and swallowed as `already-signalled`. The stop went on. | Serious | No cancellation write exists. The only durable write is the existing `markEnded`. |
| H7 | The in-memory tombstone set was bounded at 256 and evicted the oldest ids. | Serious | No tombstone set. The registry keeps ended children in `SESSION_CHILD_ENDED_HISTORY_SIZE`. A pruned child returns no record, so its signal is not annotated (recorded limit, see "Known limits"). |
| H8 | A resumed lane has a new agent id. A guard keyed on the old id must not hide its valid completion (reviewer "no defect" note). | Guard | The stale check is keyed on the child session record, not on a lane id. A resume of the child (new record) is not stopped, so its signals are not marked. |

Out of scope hazards in the same PR (not part of this defect): POSIX/win32 path prefix (Moderate),
plan-permission refusal on spawn paths. They stay in the follow-up file of TASK_2026_2377_2d42.

Rule that follows from H1 to H8: **no withdraw, no cancel, no tombstone, no check-then-enqueue.** Annotate at
yield time from the live registry, and block the resume path where the activation happens.

## Design

### Core fix A: no parent signal while the child has queued input

- `IAgentAdapter` gets optional `queuedInputCount?(sessionId: SessionId): number`. It counts every message
  in the pump queue, whatever its origin. `SdkAgentAdapter` implements it through `SessionLifecycleManager`
  and `SessionStreamPump`. `RoutingAgentAdapter` delegates. Codex and provider-session adapters have no
  such queue in this shape, so they omit it. An absent method counts as 0 (today's behaviour).
- `SessionSpawnerService.onTurnEnded`: after the lane guard, if `queuedInputCount(activeId) > 0`, do not
  settle. Log "queued input; waiting, no push". Keep the latest event in `runtime.deferredSettle` and arm a
  fallback timer (`QUEUED_INPUT_SETTLE_FALLBACK_MS`, 30 s, unref). A later turn end replaces the deferred
  event and re-arms the timer. A later turn end with an empty queue settles normally and clears the timer.
- The fallback covers a queued item that never runs (a vetoed continuation, a stuck queue, a dropped
  record). When it fires, it re-checks that the child is live and not stopping, then settles with the
  deferred event. `stop()`, `releaseResources` and `clearTimers` clear it. A stop therefore never produces
  a late settle.
- `onTurnFailed` is NOT gated. A failure is information the parent needs now.
- The decision about `session-spawner.service.spec.ts:2592-2595` ("a later turn with a new revision settles
  again"): **keep the assertion.** It tests two turns with an empty queue between them. A second signal is
  correct there, because the parent needs one signal for each finished burst of work. The burst came from the
  missing queue check, not from that rule. New tests cover the queued case.

### Core fix B: mark a signal stale when the parent reads it after the child stopped

- `AIMessageOptions` gets optional `renderAtDelivery?: () => string | undefined`. `SessionStreamPump`
  stores it on the `QueuedUserTurn`. At yield, in the same synchronous block that picks the turn, it
  calls the function once. A string result replaces the text of a string-content message. An error or an
  `undefined` keeps the queued text. `SdkAgentAdapter.sendMessageToSession` passes it through.
- `SessionChildCompletionSubject` gets optional `endState?: () => { status, endedAt, reason } | undefined`.
  The spawner builds it as a closure over `registry.get(childSessionId)`.
- `LaneCompletionNotifier.signalSessionChild` passes `renderAtDelivery`. If `endState()` returns a value,
  the text is rebuilt with a stale note: "This signal is from before the child session was stopped at
  <time>. Do not treat it as new work." Otherwise it returns the original text (no change).

### Safety gap 1: `ptah_session_stop` leaves child CLI lanes running

After `markEnded`, `SessionSpawnerService.stop` stops each live tracked lane whose `parentSessionId` is the
child tab id or SDK id (`AgentProcessManager.stop(agentId)`). A failure on one lane is logged and does not stop
the others. It never throws out of `stop`. The registry is already ended, so the lane notices that follow
meet gap 2 and fix B.

### Safety gap 2: a lane completion for a stopped child reaches the automatic resume path

`ParentDeliveryDrainerService.activateParent` reads `SessionChildRegistry.get(parentSessionId)` before it
calls the activation host. If the record has `terminalStatus === 'stopped'`, it declines with reason
`'stopped'` and does not call the host. `'stopped'` is already a non-retryable reason.

### Not in this round

- A hard cap on child reports (prompt-only today: 30 reports per 60 s, exact-repeat block). Follow-up.
- Coalescing queued messages (root-cause item 3), same-source duplicate settle (item 6), old recap (item 7).
- Codex and provider-session adapters: no `queuedInputCount`. Follow-up.

### Known limits

- A child pruned from ended history is not annotated and not blocked from resume (H7 residual).
- `onTurnFailed` still signals per failed turn.
- A parent that is not Claude SDK (no `renderAtDelivery` support) gets the original text.

## Test list (written first, fail before the fix)

1. `session-spawner.service.spec.ts`: turn end with queued input sends no signal; the last turn end with an
   empty queue sends one; the fallback timer settles when no further turn ends; stop clears the timer;
   `stop` stops the child's live lanes (both id forms), continues after a lane failure, skips lanes of others.
2. `session-stream-pump.service.spec.ts`: `queuedInputCount` counts all origins; `renderAtDelivery` runs at yield
   and replaces text; a throwing renderer keeps the text.
3. `lane-completion-notifier.service.spec.ts`: `signalSessionChild` passes `renderAtDelivery`; it returns the stale
   text when `endState` reports a stop; it returns the original text otherwise.
4. `parent-delivery-drainer.service.spec.ts`: a stopped child as recipient gets no host call and reason `stopped`.

## Result

| Step | Commit | State |
| --- | --- | --- |
| Hazards and design | ebd45ce2f1 | done |
| Failing tests (12 new) | 82b452fcaf | done |
| Core fix (queue gate, fallback, stale note) | 35bd882fdf | done |
| Gap 2: no auto-resume of a stopped child | d095eaab06 | done |
| Gap 1: stop child CLI lanes on session stop | 27d7fbc645 | done |

Checks (focused, run once at the final head): jest 374 tests in 3 cli-agent-runtime specs, 43 in the pump
spec, 54 in 2 related agent-sdk specs, all pass. `tsc --noEmit` passes for libs/shared, libs/backend/agent-sdk
and libs/backend/cli-agent-runtime. ESLint on the 11 changed source files: 0 errors (max-lines warnings
existed before). CI is the full gate and has not run: nothing is pushed.

## Follow-ups (not in this round)

1. Hard cap on child reports in code (prompt-only today: 30 per 60 s, exact-repeat block).
2. `queuedInputCount` and `renderAtDelivery` for Codex and provider-session adapters.
3. Coalesce queued lane notices at yield time (root-cause item 3).
4. Same-source duplicate settle (item 6) and old recap reprint (item 7).
5. Child reports (`<agent-report>`) queued in the parent also lack a stale note after a stop.
6. A child pruned from ended history is neither annotated nor blocked from resume (H7 residual).
7. `onTurnFailed` still signals once per failed turn.
