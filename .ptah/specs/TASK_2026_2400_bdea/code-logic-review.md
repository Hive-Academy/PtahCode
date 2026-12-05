# Code Logic Review — `TASK_2026_2400_bdea`

Scope note: the diff is 50 files. I read in full `root-quiet.ts`, the adapter retirement and refresh path (`sdk-agent-adapter.ts:960-1086`), the executor boundary hook (`session-query-executor.service.ts:2010-2060`), the registry boundary calls, `endSessionIfTokenMatches`, and the spawner and handoff wait loops. I did not read in full: the stream pump, the lane runner beyond `observeRootActivity`, the agent router and process manager, the removed block in `chat-session.service.ts` (-37 lines), and the specs. No tests or diagnostics were run. Residual uncertainty is therefore MEDIUM.

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 6/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 0              |
| Serious issues      | 3              |
| Moderate issues     | 4              |
| Failure modes found | 6              |

## Five logic questions

### 1. How does this fail silently?
- `markSessionsStale` sets `record.staleConfig = true` once, and `sdk-agent-adapter.ts:1055` then skips that record for every later refresh. If `retireStaleConfig` returns early at `:1078-1079` (ownership changed or `ending`), or `endSessionIfTokenMatches` returns false at `:1081`, nothing logs and nothing retries. The session keeps the old provider, key or config, and no signal says so. The `outcome: 'retired'` log is the only trace, and it is absent in that case.
- `staleConfig` is written but never read to gate new turns (grep: only `sdk-agent-adapter.ts:1055-1056`). A stale session therefore keeps serving prompts on the old config indefinitely if turns arrive back to back.

### 2. What user action produces unexpected behaviour?
- Changing shared auth while any session on the shared local proxy is mid-turn makes every new shared-auth session start throw "Shared authentication is refreshing" (`:1020-1023`). This lasts until every owner session retires, and retirement waits on the quiet signal. If the user steps away during a `requires_action` permission prompt, the whole app cannot start new sessions until they return.
- Stop followed by a prompt: after a human interrupt, `rootSessionState` is only reset by an `idle` frame (`session-query-executor.service.ts:2026-2027`). The interrupted-result branch at `:2043-2047` wakes waiters but does not clear the state. If the SDK emits no `idle` after an interrupt, `isRootBusy` stays true.

### 3. What input data produces a wrong answer?
- An SDK or executable override that never emits `session_state_changed` (the plan itself notes that runtime executable overrides exist) leaves `rootSessionState` undefined. Busy then falls back to `turnInFlight` and `nativeTurnActive` only. A SDK-native turn with no prior root frame is then misread as quiet, and the retirement interrupts it. This is the original phantom-cancellation scenario, left open for those executables.
- In the lane runner, any root `assistant` or `stream_event` sets `nativeTurnActive = true` (`claude-sdk-lane-runner.ts:411`). It clears only on `result` or `idle`. A lane whose final result is dropped (the transformer now skips subagent results) can stay "busy" forever.

### 4. What happens when a dependency fails?
- `whenRootQuiet` has no timeout or deadline. It resolves only on a boundary, retirement or abort. If the SDK process hangs mid-tool and the activity watchdog is not armed (a held or `NoActivityWatchdog` record, see `session-registry.service.ts:779-783`), every automatic path parks forever. These are: config re-init, shared-proxy refresh, handoff retirement (`session-handoff.service.ts:1443`), spawner hard-stop (`session-spawner.service.ts:1932`) and `slash-relaunch`, which throws "busy" instead.
- `refreshInitialization` failure (`:1011-1013`) is logged and cleared in `finally`, so the proxy refresh is silently dropped. The shared proxy then stays in its pre-refresh state until the next config change.

### 5. What is missing that the requirements never mentioned?
- No upper bound or user-visible status for "waiting for turn to finish". The user sees nothing while a config change is deferred.
- No handling for the gap between a prompt being accepted (queued) and the pump setting `turnInFlight` (`session-registry.service.ts:788`, called from the pump at `session-stream-pump.service.ts:304`). I did not confirm the window is closed. If it is open, a retire at `idle` can interrupt a freshly accepted user message.

## Failure modes

### Stuck busy state after interrupt
- Trigger: human Stop where the SDK emits no `idle` frame (or the frame is dropped by the late-result path).
- Symptom: automatic retirements and shared-auth refresh never complete. New shared-auth sessions are refused.
- Evidence: `session-query-executor.service.ts:2026-2047`, `root-quiet.ts:5-9`, `sdk-agent-adapter.ts:1020`.
- Current handling: wait without limit.
- Recommendation: clear `rootSessionState` and `nativeTurnActive` when an interrupt boundary is observed, and add a bounded fallback (a deadline with a logged forced retirement, or `staleConfig` surfaced to the user).

### Shared-auth lockout
- Trigger: auth change with a long or blocked turn on a shared-proxy session.
- Symptom: `SdkError` on every new non-profile session start.
- Evidence: `sdk-agent-adapter.ts:978-1024`, `:1132`.
- Current handling: reject until all owners retire.
- Recommendation: allow new sessions against the refreshed proxy, or queue them rather than failing.

### Retirement never retried
- Trigger: `endSessionIfTokenMatches` false or throws.
- Symptom: session stays on old config.
- Evidence: `sdk-agent-adapter.ts:1055-1086`.
- Recommendation: clear `staleConfig` on a failed or no-op retirement, or re-arm on the next boundary.

### Unbounded waiters
- Trigger: hung tool with no watchdog.
- Evidence: `root-quiet.ts:15-35`, loops at `session-spawner.service.ts:1932` and `session-handoff.service.ts:1443`.
- Recommendation: add a deadline option with a logged outcome.

### Executable without session_state frames
- Trigger: runtime executable override.
- Symptom: native turns look quiet. See question 3.
- Recommendation: treat a missing state as busy while any root stream activity is pending, or record that these executables are unsupported.

### Handoff and spawner "queued" paths throw instead of wait
- Trigger: slash relaunch while busy (`session-lifecycle-manager.ts:1035-1045`).
- Symptom: a user-visible error ("The session is busy. Retry...") for a path described as automatic, with no queueing.
- Current handling: refuses. This is acceptable but differs from "properly wait".

## Blocking issues
None found.

## Serious issues

### 1. Busy state can stick and has no bound
- File: `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/root-quiet.ts:15`, `session-query-executor.service.ts:2026-2047`
- Scenario: interrupt or hung tool with no `idle` frame.
- Impact: config changes silently never apply, and handoff or spawner retirements hang.
- Fix: reset the state on interrupt boundary. Add a deadline with a logged fallback.

### 2. Shared-auth refresh can lock out new sessions indefinitely
- File: `sdk-agent-adapter.ts:1020-1023`
- Scenario: see question 2.
- Impact: availability loss that depends on other sessions' turns.
- Fix: queue or admit the new session instead of throwing, or bound the wait.

### 3. `staleConfig` is one-shot and failure leaves the session stale forever
- File: `sdk-agent-adapter.ts:1055-1086`
- Scenario: retirement returns false or throws.
- Impact: silent persistence of old credentials or config.
- Fix: reset the flag on non-retirement, log the early return.

## Moderate and minor issues
- `sdk-agent-adapter.ts:1011-1016`: a failed deferred auth refresh is logged and dropped with no retry.
- `sdk-agent-adapter.ts:1057`: the warn log carries only the error name, which hides the cause of retirement failures.
- `claude-sdk-lane-runner.ts:411`: `nativeTurnActive` set by any root frame, including late frames after a `result`, can re-mark an idle lane as busy.
- Unverified: whether prompt acceptance and `markTurnStarted` are atomic with respect to retirement at `idle` (`session-stream-pump.service.ts:304`). Add a test that enqueues a prompt in the same tick as `idle`.
- Unreviewed: removal of 37 lines in `chat-session.service.ts`. Confirm no consumer relied on the removed behaviour.

## Data flow
1. Config or auth change: the `configChanged` handler calls `refreshConfig` (`:960`). OK.
2. `markSessionsStale` flags records and starts `retireStaleConfig`. Gap: one-shot flag.
3. `whenRootQuiet` waits on the boundary (`root-quiet.ts`). Gap: unbounded.
4. The executor and registry call `notifyRootBoundary` (`:2027`, `:2047`, `registry:563`, `:820`). Gap: the interrupt path does not reset the busy state.
5. `endSessionIfTokenMatches(..., requireQuiet)` rechecks synchronously and tears down (`session-control.service.ts:369-380`). OK. The recheck is atomic before the first await.
6. Shared proxy refresh waits for `onRecordRemoved` of all owners, then `initializeFresh`. Gap: new sessions are blocked meanwhile.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Automatic config re-init waits for the running turn | COMPLETE | Unbounded wait |
| Slash relaunch, handoff retirement, spawner hard-stop wait for quiet | PARTIAL | Slash relaunch refuses instead of waiting |
| Native turns count as busy | PARTIAL | Depends on the SDK emitting state frames |
| Human actions stay immediate | COMPLETE | Not verified for every path (pump and router not read in full) |
| Quit attributes the cause and does not show the Shape A text | COMPLETE | Needs a live check (batch-3-report says not exercised) |

Implicit requirements not addressed: a deadline or user-visible state for deferred actions, and recovery when a retirement fails.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Token changed while waiting | YES | token compare, `record.retired` | none |
| Record removed while waiting | YES | `remove` calls `notifyRootBoundary`, `abort` listener | none |
| Wake while still busy | YES | do-while loops recheck | none |
| Back-to-back turns, never quiet | PARTIAL | loop continues | stale config persists |
| No `idle` frame | NO | none | stuck busy |
| Prompt accepted at the `idle` instant | UNKNOWN | not verified | possible interrupt of a new message |
| Retirement fails | NO | one-shot flag | silent stale session |

## Verdict

- Recommendation: REVISE
- Confidence: MEDIUM
- Top risk: the quiet-wait paths have no bound and a stuck `rootSessionState`, so deferred retirement and the shared-auth refresh can hang while new sessions are refused.
- What a robust implementation would add: reset busy state on interrupt boundaries, a deadline with a logged outcome for every `whenRootQuiet` caller, clearing `staleConfig` on a failed or no-op retirement, a queue instead of a throw in `assertSharedAuthReady`, and a test for a prompt arriving in the same tick as `idle`.
