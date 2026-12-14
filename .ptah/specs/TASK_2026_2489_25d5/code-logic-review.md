Verdict: REVISE

# Phase A2 Code-Logic Review

Reviewed uncommitted changes in `<repo>/.claude-worktrees/feat-in-turn-budget-handoff-45ff684fbb35` (`git diff main -- libs` plus `session-budget-handoff.ts` and `session-budget-handoff.spec.ts`) against `.ptah/specs/TASK_2026_2489_25d5/`.

## Findings

### 1. [Serious] `wrapResultStatsForActivity` drops confirmed budget updates on every user-interrupted turn's `result`, even when no newer turn is running
- **Location**: `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:2857-2860` (interacting with `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/interrupted-result.ts:19-31` and `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:564-568`)
- **Failure scenario**:
  1. Turn P reaches `handoff` (83%) mid-turn; `observeInTurn` sets `entry.floor = 'handoff'` and posts the in-turn notice.
  2. Before a tool hook drains the notice, the user clicks Stop (`interruptCurrentTurn`). `SessionControl.interruptCurrentTurn` sets `rec.interruptAwaitingResultYieldSequence = rec.yieldSequence ?? 0` and calls `onTurnTerminal` (which withdraws the notice, sets `route = 'boundary'`, and sets `rec.turnInFlight = false`). No Turn Q is started.
  3. Turn P's authoritative SDK `result` arrives. Because `qYielded` is `false` (`interruptedYield === rec.yieldSequence`), `classifyInterruptedResult` returns `isInterruptedResult: true`, so `takeResultClientMessageId` sets `rec.lastResultWasInterruptedLate = true`.
  4. `StreamTransformer` updates `statsOwner.replaceRun(...)` and calls `onResultStats`. `wrapResultStatsForActivity` sees `record.lastResultWasInterruptedLate === true` and unconditionally skips `this.observeBudget(stats.sessionStats)`, emitting `budget: undefined`.
  5. Result: Turn P's authoritative spend never updates `entry.figure`, `tighten` is never scheduled, and the renderer never receives the confirmed `handoff` budget state (leaving the UI card stale and preventing Phase A from seeing the confirmed `handoff` state even though the in-turn notice was withdrawn). The same happens if Turn P crossed `tighten`/`handoff` via unstreamed subagent usage reported only in `result.modelUsage`.
- **Suggested fix**:
  Only suppress `observeBudget` on `lastResultWasInterruptedLate` when a successor turn is actually in flight (`record.token !== token || (record.lastResultWasInterruptedLate && record.turnInFlight)`). When `!record.turnInFlight`, `onTurnTerminal` already settled Turn P's notice, so observing Turn P's authoritative result cannot withdraw a newer turn's notice.

### 2. [Serious] `interruptSession` and `retireInterruptedRecord` remove the lifecycle record before `onBudgetStreamEnd` runs, stranding the pending handoff notice and stale `liveFigure.revision`
- **Location**: `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:2839-2842`, `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:2536-2545`, `libs/backend/agent-sdk/src/lib/helpers/stream-transformer.ts:1331-1338`, `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.ts:294-328`
- **Failure scenario**:
  1. During Turn 1 on session `S`, `observeInTurn` crosses `handoff` at `revision: 5` and posts an in-turn handoff notice into `MainThreadNoticeQueue` under `S`. No tool has drained it yet.
  2. The session is stopped via `SdkAgentAdapter.interruptSession` (`chat:abort` / Stop) OR `interruptCurrentTurn` times out at 3s / throws and calls `SessionControl.retireInterruptedRecord`. Both paths call `this.registry.remove(rec)` without calling `sessionBudget.release(...)` (intentionally, so stage/compactions survive Stop) and without calling `sessionBudget.onBudgetStreamEnd(...)` or `onTurnTerminal(...)`.
  3. When the aborted SDK stream enters `StreamTransformer`'s `finally` block and invokes `onBudgetStreamEnd()`, `current()` calls `this.sessionLifecycle.find(ownerId)` and gets `undefined` (the record was already removed), so `sessionBudget.onBudgetStreamEnd(...)` is skipped.
  4. Two defects follow when the user resumes/continues session `S`:
     - **Stale notice leaks into Turn 2**: Turn 1's notice stays queued in `MainThreadNoticeQueue` under `S` with `entry.handoff.pending` still set. On Turn 2's first main-thread tool result, `PostToolUseHookHandler` drains the stale Turn 1 notice (even if the user disabled `autoHandoffAtLimit`, disabled budget, or raised the limit before resuming).
     - **Turn 2 live observations dropped until revision catches up**: `interruptSession` calls `releaseStatsOwners`, so resume creates a fresh `SessionStatsOwnerService` entry starting at `revision: 0`/`1`. Because `entry.liveFigure` (at `revision: 5`) was never cleared, `SessionBudgetService.estimate()` (`session-budget.service.ts:233-234`) rejects all Turn 2 `observeInTurn`/`observeLive` snapshots with `revision < 5` and `budget.current(S)` keeps returning Turn 1's provisional figure.
- **Suggested fix**:
  1. In `SdkAgentAdapter.interruptSession`, capture `const budgetKeys = this.sessionKeys(sessionId)` before awaiting `endSession`, clear `pendingBudgetCompactions` for those keys, and call `this.sessionBudget.onTurnTerminal(key)` (or `onBudgetStreamEnd(key)`) so transient turn state and notices are settled immediately while preserving `entry.floor`, `entry.figure`, and `entry.compactions`.
  2. Pass `effectiveSessionId` to `config.onBudgetStreamEnd?.(effectiveSessionId)` in `StreamTransformer`. In `SdkAgentAdapter.budgetStreamCallbacks`, resolve the target id (`record?.realSessionId ?? effectiveSessionId ?? ownerId`) and call `this.sessionBudget.onBudgetStreamEnd(targetId)` unless a *different* live record (`other.token !== token`) now owns `ownerId` or `targetId`. (Also consider notifying `onTurnTerminal` inside `retireInterruptedRecord`.)

### 3. [Serious] `observeLoaded` during an active turn withdraws the running turn's pending in-turn handoff notice and wipes `liveFigure`
- **Location**: `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts:395-400, 436-451` (caller: `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2847`)
- **Failure scenario**:
  1. Session `S` completed Turn 0 at 40% (`normal`, `revision: 5`). Turn 1 is actively running and crosses 85% (`handoff`, `revision: 12`) mid-turn; `observeInTurn` sets `entry.liveFigure` (rev 12), raises `entry.floor = 'handoff'`, and posts the in-turn notice to `MainThreadNoticeQueue`.
  2. Before Turn 1's next tool hook drains the notice, a client reconnect, reload, or second view calls `session:resume`, which invokes `sessionBudget.observeLoaded(stats)`. `statsOwner.snapshot(S)` returns Turn 0's non-provisional totals stamped with `state.revision` (`12`) (and even a cached rev-5 snapshot passes `acceptsSessionBudgetSnapshot` since `5 >= 5`).
  3. `acceptOrThrow(stats, 'loaded')` clears `entry.liveFigure` and `entry.liveSnapshot` (`12 >= 12`), runs `applyEvaluation` which promotes Turn 0's confirmed figure to `stage: 'handoff'` via `entry.floor`, and then `accept()` calls `handoff.canQueue('handoff', true)` -> `settle()`, **withdrawing Turn 1's pending in-turn notice mid-turn** and permanently locking `route = 'boundary'`.
  4. Turn 1 can now run for the rest of a long turn without ever receiving an in-turn handoff notice.
- **Suggested fix**:
  Do not allow `source === 'loaded'` to settle/withdraw a pending in-turn attempt or wipe `entry.liveFigure`/`entry.liveSnapshot` while an in-turn estimate is active (`entry.liveFigure !== null`). When `source === 'loaded'` arrives while `entry.liveFigure !== null`, return the existing confirmed state (if any) without calling `settle()`, and report `autoHandoff: false` while an in-turn notice is pending so Phase A does not race it.

### 4. [Moderate] Turn-1 unpriced provisional estimate (`weighted-fallback`) permanently latches `entry.floor` onto an incompatible authoritative `cost` measure (Risk A3 gap)
- **Location**: `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts:265-276, 483-487`
- **Failure scenario**:
  1. Budget settings use `unit: 'cost'` (e.g. `usd: 30`, `fallbackWeightedTokens: 9_000_000`) on a brand-new session (`entry.figure === null`).
  2. The session runs a model whose local rate-card pricing is absent (`resolveForCost` returns `pricing: null`), so live provisional snapshots have `totalCost: null, pricingCoverage: 'none'`. Because `entry.figure === null`, the A3 guard at line 265 does not apply, and `observeInTurn` evaluates in `measure: 'weighted-fallback'`. Spend reaches 9M weighted tokens -> `entry.floor = 'limit'`.
  3. Turn 1's authoritative SDK `result` reports `total_cost_usd = $1.50` (`5%` of `$30.00`). `applyEvaluation` evaluates `measured = { measure: 'cost', used: 1.5, limit: 30, percent: 5, stage: 'normal' }`, then line 485 forces `stage = higherSessionBudgetStage('limit', 'normal') = 'limit'`.
  4. The session is now permanently stuck at `stage: 'limit'` at 5% USD spend until settings change.
- **Suggested fix**:
  Track the measure that produced a provisional-only floor (e.g. `floorMeasure`) when `entry.figure === null`. On the first confirmed evaluation (`entry.figure === null`), only apply the provisional `entry.floor` when `measured.measure === entry.floorMeasure` (or when the floor came from a qualifying compaction); otherwise compute the confirmed stage from `measured` so an unpriced live fallback cannot pin a `cost` session at `limit`.

### 5. [Moderate] Aborted `PostToolUse` hook drains `MainThreadNoticeQueue.take()`, losing the in-turn notice while suppressing Phase A
- **Location**: `libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.ts:220-235` (interacting with `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.ts:106-114`)
- **Failure scenario**:
  1. Mid-turn, `observeInTurn` crosses `handoff` and posts the in-turn notice to `MainThreadNoticeQueue`.
  2. A main-thread tool finishes and enters `PostToolUseHookHandler`, awaiting `capToolOutput(input, cwd, options?.signal)`. While awaiting (or prior to entry), `options.signal` aborts.
  3. `capToolOutput` returns early with the original output, and line 227 unconditionally calls `this.takeNotice(input, sessionId)` -> `queue.take(sessionId)` even though `options?.signal?.aborted` is `true`. The SDK discards the aborted hook's output, so the model never receives `additionalContext`.
  4. When turn cleanup calls `SessionBudgetHandoff.settle()`, `queue.withdraw(...)` returns `false` (the notice was already drained by `take()`), transitioning `route` to `'delivered'`.
  5. Result: the in-turn notice is lost and Phase A is permanently suppressed (`autoHandoff: false`) for the session.
- **Suggested fix**:
  In `PostToolUseHookHandler.createHooks`, check `options?.signal?.aborted` after `capToolOutput` and skip `takeNotice` when aborted so the notice stays in the queue for `settle()` to withdraw cleanly (`route = 'boundary'`, preserving Phase A).

### 6. [Minor] `SessionBudgetHandoff.consider()` does not guard blank `sessionId` against `MainThreadNoticeQueue.post()` silent no-op
- **Location**: `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.ts:73-88`
- **Failure scenario**:
  `MainThreadNoticeQueue.post()` silently returns without enqueuing or calling `onDropped` when `sessionId.length === 0`. If `SessionBudgetHandoff` is constructed with an empty `sessionId`, `consider()` sets `this.pending = text`, `post()` silently drops it, and `settle()` later sees `withdraw('', text) === false` and transitions `route` to `'delivered'`, suppressing Phase A. (`SdkAgentAdapter` guards blank session IDs at `init`, so this only affects direct callers or malformed inputs.)
- **Suggested fix**:
  Guard `if (this.sessionId.length === 0 || !config.autoHandoffAtLimit || !this.queue)` at line 73 so an empty session id transitions immediately to `'boundary'`.

---

## Verified Areas (No Defects Found)

- **Double counting & accumulator math** (`live-session-stats-publisher.ts`, `session-stats-owner.service.ts`): Per-`message.id` maxima with incremental `usageByModel` deltas prevent double-counting parallel tool calls and partial/out-of-order frames. `onResult()` clears `usageById`, `usageByModel`, and `run.provisional` before `replaceRun()`, avoiding live+result double counting and preserving resumed restored bases. Subagent `compact_boundary` messages are excluded via `!hasParentToolUse(sdkMessage)` in both `stream-transformer.ts:1180` and `sdk-agent-adapter.ts:1514`.
- **Same-measure correction & monotonic stage** (`session-budget.service.ts`): A lower authoritative result replaces confirmed `used`/`percent` while retaining `entry.floor`, and the next turn's provisional delta adds onto the authoritative total. Measured config changes reset `floor` and `actedRank`.
- **Memory bounds** (`session-budget.service.ts:362-384`): `released` is a `Map<string, HandoffRoute>` capped at `RELEASED_IDS_CAP` (1,024) with LRU refresh (`delete` + `set`) and oldest eviction; only the primitive route string survives `release()`, and `clearAll()` clears both maps.
- **Callback error isolation**: `onBudgetUsage`, `onBudgetStreamEnd`, `onCompactBoundary`, `observeInTurn`, `observeLive`, `observe`, `observeLoaded`, `queue.post`, and `queue.withdraw` are all guarded against throwing into the stream or teardown paths.
- **External callers**: Checked `libs/backend/rpc-handlers`, `libs/backend/cli-agent-runtime`, `libs/backend/cli-engine`, `libs/backend/platform-cli`, `apps/ptah-electron`, and `libs/frontend/chat`. All type signatures remain compatible (note runtime interaction with `ChatSessionService.observeLoaded` in Finding 3).
- **Focused verification**: Ran `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath` on the 6 modified/added backend specs (`360 passed` in 6 suites).
