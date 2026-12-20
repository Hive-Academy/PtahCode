# Review — all four lenses — PR #1942, head `72329fb7ff192cdbb66a487c8402c522ec2f32a2`

Scope: `git diff main...HEAD` for the source files (excluding task-spec markdown, already reviewed
separately). Read fresh against this exact head; prior review documents
(`review-code-logic.md`, `review-independent-pr-worktree.md`, `review-host-di-config-manual.md`)
were skimmed only to avoid duplicate reporting, not treated as ground truth.

## 1. Correctness

**Verdict: 1 new Moderate finding; several previously-reported defects are confirmed fixed at
this head.**

### Confirmed fixed since the last reviews (reported for the record, not re-flagged)

- **Fallback firing mid-turn** (`session-spawner.service.ts:2740-2766`, `armDeferredSettle`):
  the timer callback now re-checks `current.stopping`, `this.phaseOf(record) === 'generating'`,
  `this.hasRunningLane(record)` and `this.hasLiveBackgroundTasks(record)` before settling, and
  re-arms instead of firing while the child is busy (`:2752-2760`). `hasLiveBackgroundTasks`
  (`:4014-4020`) reads live turn state rather than the stale `event.backgroundTasks` snapshot, so
  a `background_tasks_changed` message that arrives without a new turn-ended event is honoured.
- **Starvation under continuous queued input** (`:2719-2734`): when a `deferredSettle` already
  exists, a later turn end only replaces `previous.event`, it does not re-arm the timer — the
  original 30 s deadline from the first deferral is preserved ("Short turns must not push back
  the first deadline" comment at `:2725`).
- **`onTurnFailed` no longer silently drops an unrelated deferred settle**
  (`:2783-2823`): `clearDeferredSettle` now runs only immediately before the real `settle()` call
  at `:2807`. Both swallowed branches (provider-no-response at `:2796-2798`, watchdog-owned at
  `:2799`) return at `:2805` without touching `runtime.deferredSettle`, and a new test
  ("keeps a deferred settle when a stale duplicate turn-failed event arrives",
  `session-spawner.service.spec.ts:2869-2904` area) exercises exactly this.
- **Deferred settle lost on normal session end** (`:2930-2939`, `onSessionEnd`): a pending
  `deferredSettle` is now delivered immediately when the child's SDK session ends, instead of
  being left for a fallback timer that could fire after the record is already terminal (which
  would have hit the now-added `if (!record || record.terminalStatus) { drop }` branch in
  `armDeferredSettle` at `:2748-2751` and lost it silently).
- **`stop()` budget/lane-stop ordering** (`:2160-2169`): `releaseBudget(id)` now runs at `:2164`,
  before `await this.stopChildLanes(target)` at `:2166`, so a hung lane stop no longer blocks
  budget release. `stopChildLanes` (`:4052-4093`) wraps `liveLaneIds`/`listTrackedAgents()` in the
  same `try` as the lane stops, so a synchronous throw from listing no longer escapes `stop()`
  after the registry was already marked ended (tested: "ends the child even when listing tracked
  lanes throws", `session-spawner.service.spec.ts:4136-4147`). A second `stop()` call on an
  already-stopped child now retries unresolved lanes (`:2101-2102`, tested "retries live lanes on
  a second stop of a stopped child", `:4149+`).

### New finding

**MODERATE — `unresolvedLaneStops` entries are never cleaned up, and a failed lane stop has no
automatic retry**

- File: `session-spawner.service.ts:4052-4093` (`stopChildLanes`), `:4260`
  (`releaseResources` deletes `this.unresolvedLaneStops.delete(childSessionId)`), `:2160-2166`
  (`stop()` ordering).
- Scenario: `stop()` calls `this.registry.markEnded(...)` (`:2160`), then
  `this.releaseResources(id)` (`:2161`) — which is the *only* place that clears
  `unresolvedLaneStops` for that child — and only *after* that does it `await
  this.stopChildLanes(target)` (`:2166`). If a lane's `agents.stop(agentId)` call rejects inside
  `stopChildLanes`, the agent id is added to `this.unresolvedLaneStops.get(id) ?? ... .add(agentId)`
  (`:4074-4075`) — strictly *after* the one cleanup call for that id has already run. Nothing else
  ever deletes that map entry: `dispose()` only iterates `this.registry.live()` (`:2666`), which no
  longer includes this child, and no timer or background sweep revisits
  `this.unresolvedLaneStops`.
- Symptom: (a) the underlying CLI lane process that failed to stop is never automatically retried
  — it is only retried if a caller explicitly calls `ptah_session_stop` again for that exact
  already-ended child, which is not a normal flow (the registered test only exercises this via a
  deliberate second `stop()` call, not any automatic trigger); until then the lane keeps running
  unobserved. (b) the `Map<string, Set<string>>` entry for that child id persists for the life of
  the host process once created, growing with every distinct child that ever has a lane-stop
  failure — small per-entry, but genuinely unbounded, matching the "cost that grows with the
  session" and "missing disposal" categories.
- Current handling: logged only (`:4073` `this.log(...)`); `stop()`'s result has no field
  indicating a lane may still be running.
- Fix: either (1) sweep `unresolvedLaneStops` for ids whose `registry.get(id)` is now pruned from
  ended history, on the existing ended-history prune path, or (2) surface unresolved lane ids in
  the `stop()` result so a caller/health-check can decide to retry, or (3) add a bounded background
  retry (e.g. one more attempt after `LANE_STOP_WAIT_MS`) instead of relying on a second explicit
  `ptah_session_stop` call that nothing in the system is wired to make.

### Noted, not flagged (intended by design per `context.md`)

- `stop()`, `dispose()` (`:2666-2678`) and `endOutside` (`:3146-3199`) still drop any pending
  `runtime.deferredSettle` via `releaseResources`/`clearTimers` without delivering it.
  `context.md`'s design section says this explicitly: "`stop()`, `releaseResources` and
  `clearTimers` clear it. A stop therefore never produces a late settle." This is a deliberate,
  documented trade-off (favouring "no late/stale push" over "never lose a completed turn's
  signal"), not a new defect, for the plain `stop()` path.
- One path I could not fully rule out within this review's time budget: `recoverDeadCaller`
  (`:4612-4621`) arms grace directly for "a child whose session ended while a tool-driven
  succession ran" and whose end was "not routed" through the normal `onSessionEnd` flow. I traced
  `onGraceExpired` → `endOutside` and confirmed that in the *main* flow `armGrace` is only reached
  from `onSessionEnd` *after* it has already drained `deferredSettle` (`:2932-2953`), so by the
  time grace expires there is nothing left to lose. I could not fully confirm within scope whether
  `recoverDeadCaller`'s secondary trigger can ever run with a still-live `deferredSettle` that
  `onSessionEnd` never got a chance to drain. Flagged as residual uncertainty, not a confirmed
  defect — worth a closer look by someone who can trace the succession state machine
  (`succeedChild`, `:4700-4890`) end to end.

## 2. Contracts

**Verdict: clean, with one latent (unexercised) looseness worth naming.**

- `IAgentAdapter.queuedInputCount?(sessionId)` (`libs/shared/src/lib/types/agent-adapter.types.ts:411-412`)
  and `AIMessageOptions.renderAtDelivery?` / `HeldPeerMessage.renderAtDelivery?`
  (`libs/shared/src/lib/types/ai-provider.types.ts:177-183`, `:173-175`) are additive, optional
  members — non-breaking widenings. Every concrete adapter implements or delegates them
  consistently: `SdkAgentAdapter.queuedInputCount` → `SessionLifecycleManager.queuedInputCount` →
  `SessionStreamPump.queuedInputCount` (`session-stream-pump.service.ts:712-714`, counts
  `messageQueue.length`, matching the contract's "every message... whatever its origin");
  `RoutingAgentAdapter.queuedInputCount` delegates to the routed adapter with `?? 0` fallback
  (`routing-agent-adapter.ts:183-185`), matching "an absent method counts as 0."
- `SessionChildCompletionSubject.endState?` (`session-spawner.port.ts`, new) is built once per
  delivery as a closure over the *live* registry (`session-spawner.service.ts:3484-3492`,
  `this.registry.get(childSessionId)` read inside the closure, not captured at construction time)
  — matches the H2/H5 answer in `context.md` ("no snapshot... read by the parent... at the moment
  of yield").
- **Fixed since the last review**: `transferHeldPeerMessages` now forwards `renderAtDelivery`
  end-to-end. Construction site: `session-stream-pump.service.ts:650-664` (both the
  `QueuedUserTurn.renderAtDelivery` and the `heldPeer.renderAtDelivery` fields are set from the
  same `options?.renderAtDelivery`); forwarding site:
  `session-held-message-transfer.ts:43-48` now passes `renderAtDelivery: message.renderAtDelivery`
  through to `adapter.sendMessageToSession` on replay to a successor. This closes the minor gap
  flagged in the prior `review-code-logic.md` (finding 7).
- **Latent looseness (Minor, unexercised today)**: `SessionStreamPump.createUserMessageStream`
  only substitutes the rendered text when `typeof message.content === 'string'`
  (`session-stream-pump.service.ts:271-283`). If a queued turn's content were ever a multi-part
  array (e.g. built from images/files as content blocks) by the time `renderAtDelivery` is called,
  the rendered replacement is silently discarded even on success and the original (possibly
  stale) content stands. Today's only producer of `renderAtDelivery`
  (`lane-completion-notifier.service.ts:1200-1209`) always builds a plain string envelope, so this
  is not exercised in practice — named for completeness, consistent with `context.md`'s own
  phrasing ("replaces the text of a string-content message").
- `ParentDeliveryDrainerService.drainOnce`/`activateParent` (`parent-delivery-drainer.service.ts:299-310`,
  `:393-403`, `:416-445`) still never attaches `renderAtDelivery` to its own
  `sendMessageToSession` calls for `<agent-report>` lane deliveries. This is unchanged from the
  prior reviews and matches `context.md`'s own "Known limits"/follow-up #5 — not a regression.

## 3. Security and privacy

**Verdict: clean.**

- `buildSessionChildCompletionEnvelope` (`lane-completion-notifier.service.ts:272-331`) escapes
  every interpolated attribute via `escapeAttribute(...)` consistently (agent id, label, status,
  verdict). The stale-note lines it prepends (`:307-312`) only interpolate `stopped.endedAt` and
  `stopped.reason`, both of which originate from the registry's own `endedAt`/`endReason` fields
  via `endState()` (`session-spawner.service.ts:3484-3492`) — no file path, secret, or raw session
  content is introduced by this diff.
- The stale-note insertion for the `<agent-lane-completed>` text path uses a **replacer function**,
  not a template string: `insertStaleNote = (text) => text.replace(/(<agent-lane-completed[^>]*>\n)/,
  (_match, open) => \`${open}${staleLines}\`)`. The accompanying comment explains why: a literal
  `$` in a propagated interrupt/stop-reason message (e.g. `"boom $& $' $1 $$ here"`, exercised by
  the new test at `session-spawner.service.spec.ts` around the `interruptSession` rejection) would
  otherwise be expanded by `String.replace`'s special replacement patterns if passed as a plain
  string substitution — this fix correctly avoids that class of text-corruption/injection bug.
- `stopChildLanes` (`session-spawner.service.ts:4052-4093`) logs only `agentId` and
  `errorMessage(err)` (`:4073`, `:4089`) — no session transcript, prompt text or file path is
  logged on the lane-stop failure path.
- No new `innerHTML`/markdown-render path is touched by this diff; the rendered text ultimately
  flows through the existing `sendMessageToSession`/queue machinery unchanged in kind, only its
  *content* is swapped at delivery time.

## 4. Host/DI/config

**Verdict: clean, independently confirmed.**

- No new `@inject` token, no new `register*` call, and no change to
  `apps/ptah-electron/src/di/` in this diff (confirmed: `git diff main...HEAD` touches no file
  under `apps/`). `queuedInputCount` and `renderAtDelivery` are plain optional members added to
  interfaces already implemented by classes that are already constructed/registered
  (`SdkAgentAdapter`, `RoutingAgentAdapter`, `SessionLifecycleManager`, `SessionStreamPump` — the
  latter two are explicitly "Plain class — NOT `@injectable`" per its own file header, constructed
  eagerly by the facade, unaffected by DI wiring).
- No new or changed `I*` port in `libs/backend/platform-core/src/interfaces/`, no change to
  `libs/backend/platform-electron/src/registration.ts`, no change to the shared contract suite
  under `libs/backend/platform-core/src/testing/contracts/`. The only port touched is
  `session-spawner.port.ts`'s `SessionChildCompletionSubject`, a plain data/closure shape passed
  between already-registered services, not a DI-registered interface itself.
- No config schema, settings file, or `file-settings-manager.ts` surface is touched by this diff.
- `platform-cli`/benchmark consumers are not touched by this diff (no reference to
  `AGENT_PROCESS_MANAGER` or `SessionChildRegistry` tokens changes anywhere in the diffed files).

## Overall recommendation

The queue-gate, fallback-timer busy-check, starvation fix, `onTurnFailed` deferred-settle
preservation, and `onSessionEnd` deferred-settle delivery are all correctly implemented and fix
the specific defects raised against earlier heads of this PR; approve on correctness grounds
conditional on addressing the new `unresolvedLaneStops` cleanup/retry gap (Moderate, not
blocking) before or shortly after merge, since every other lens (contracts, security/privacy,
host/DI/config) is clean at this head.
