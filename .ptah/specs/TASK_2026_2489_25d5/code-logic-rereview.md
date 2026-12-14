Verdict: REVISE

# Phase A2 Code-Logic Re-Review

Re-reviewed the fixes reported in `.ptah/specs/TASK_2026_2489_25d5/fix-report.md` across the four changed backend modules (`sdk-agent-adapter.ts`, `session-budget.service.ts`, `session-budget-handoff.ts`, `post-tool-use-hook-handler.ts`) and their specs. All six original findings are addressed for their reported scenarios, **but two new defects were introduced** by the fixes for Findings 2 and 3.

---

## Status of Original 6 Findings

1. **Interrupted result without a successor** (`sdk-agent-adapter.ts:2878-2884`): **Fixed.**
   `wrapResultStatsForActivity` now suppresses `observeBudget` only on `record.token !== token || (record.lastResultWasInterruptedLate && record.turnInFlight)`. An interrupted turn's authoritative `result` with no successor turn in flight now updates confirmed spend and forwards `budget` to the host; a late result arriving during a running successor turn still leaves the newer turn untouched.

2. **Stop and interrupt retirement stranding notice & estimate** (`sdk-agent-adapter.ts:391-399, 956, 1451-1456, 2563`): **Fixed for single-tab Stop/retirement; introduces New Defect 2 (Moderate) for shared `realSessionId`.**
   - `interruptSession` (`sdk-agent-adapter.ts:2563`) synchronously calls `settleBudgetTurn(this.sessionKeys(sessionId))` before awaiting `endSession`, settling pending notices, `liveFigure`, and `pendingBudgetCompactions` while preserving confirmed spend, stage, and compactions.
   - The `onRecordRemoved` subscription (`sdk-agent-adapter.ts:391-399`) covers `retireInterruptedRecord`, `remove`, `evictStale`, and `displaceExisting`, and is cleanly unsubscribed in `dispose()` (`sdk-agent-adapter.ts:956`) — no listener leak. Double cleanup (`interruptSession` → `onRecordRemoved`, or `evictStale` → `notifyEvicted` → `onRecordRemoved`) is idempotent because `onBudgetStreamEnd` is a no-op once settled or released.
   - However, checking ownership via `this.sessionLifecycle.find(key)` misses another live tab sharing the same `realSessionId` (see **New Defect 2** below).

3. **Reload during active usage wiping estimate & notice** (`session-budget.service.ts:431-443`, `session-budget-handoff.ts:98-100`): **Fixed for preserving active estimate/notice; introduces New Defect 1 (Serious) that suppresses Phase A when `route` is already `'boundary'`.**
   - `observeLoaded` with unchanged measured settings no longer wipes `liveFigure`/`liveSnapshot` or calls `settle()`/`canQueue()` while an in-turn estimate or pending notice is active, while disable and settings-change reset paths still work.
   - However, unconditionally forcing `autoHandoff: false` whenever `entry.liveFigure` is truthy regresses sessions already settled on `'boundary'` (see **New Defect 1** below).

4. **Weighted estimate followed by priced spend** (`session-budget.service.ts:112-113, 275-296, 311-325, 366-376, 524-533`, `session-budget-handoff.ts:103-108`): **Fixed.**
   `provisionalMeasure` and `compactionFloor` properly separate unconfirmed spend floors from qualifying compaction triggers (both on Turn 1 and after a measured settings change where `entry.configKey !== entry.floorKey`), and `SessionBudgetHandoff.canQueue()` settles any invalidated pending notice even when the confirmed stage corrects back to `'normal'`.

5. **Aborted `PostToolUse` hook draining notice** (`post-tool-use-hook-handler.ts:231-240`): **Fixed.**
   `options?.signal?.aborted` is checked synchronously after `await this.capToolOutput(...)` and `this.fanOut(...)`, directly before `this.takeNotice(input, sessionId)` with no subsequent `await`. When aborted, `queue.take(...)` is skipped so the notice remains in `MainThreadNoticeQueue` and is cleanly withdrawn by `SessionBudgetHandoff.settle()` at turn end (`route = 'boundary'`, preserving Phase A).

6. **Empty session identifier in `SessionBudgetHandoff.consider()`** (`session-budget-handoff.ts:73-76`): **Fixed.**
   `!this.sessionId.length` transitions directly to `'boundary'` without setting `pending` or calling `queue.post()`, matching `MainThreadNoticeQueue.post`'s `sessionId.length === 0` no-op guard.

---

## New Defects Introduced

### 1. [Serious] Mid-turn `observeLoaded` forces `autoHandoff: false` even when `route === 'boundary'`, withdrawing queued Phase A advisories and leaving Phase A stuck suppressed
- **Location**: `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts:431-443` (interacting with `libs/frontend/chat-state/src/lib/tab-manager.service.ts:201-209, 2974-2978`, `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:684, 792, 808-819`, and `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts:210-213`)
- **Failure scenario**:
  1. Turn 0 completes at confirmed `stage: 'handoff'` (e.g., 82%, `revision: 5`) with `entry.handoff.route === 'boundary'` and `autoHandoff: true` (for example, Turn 0 crossed `handoff` without another tool call, so the in-turn notice was withdrawn at Turn 0's boundary). The frontend holds `tab.sessionBudget = { stage: 'handoff', revision: 5, autoHandoff: true }`.
  2. Turn 1 starts (e.g., a queued user follow-up, or while a Phase A automatic handoff advisory is queued in `FollowUpQueueService` waiting for active work or a permission prompt) and emits an assistant usage frame. `observeInTurn` sets `entry.liveFigure` (non-null, `revision: 8`). Note that `entry.handoff.hasPendingNotice` is `false` because `route` is already `'boundary'`.
  3. Mid-Turn 1, a reload, resync, or compaction reload (`session-loader.service.ts:1231-1236`) calls `chat:resume` → `sessionBudget.observeLoaded(stats)` (stamped with `revision: 8`).
  4. `session-budget.service.ts:434` enters the early return because `entry.liveFigure` is truthy, and unconditionally returns `{ ...this.composeState(entry, entry.figure, config), autoHandoff: false }`.
  5. `TabManagerService.applyLoadedSessionStats` accepts `revision: 8` and overwrites `tab.sessionBudget.autoHandoff` from `true` to `false`.
  6. Two behavioral failures follow:
     - **Immediate withdrawal**: Any already-queued Phase A automatic handoff advisory in `FollowUpQueueService` fails `budgetAdvisoryStillApplies` (`tab.sessionBudget.autoHandoff === true` at `follow-up-queue.service.ts:817`) and is immediately withdrawn (`canFlushBudgetAdvisory:792` / `checkBudgetAdvisoryReceipt:684`).
     - **Stuck suppressed**: If Turn 1 then ends without emitting a `result` (e.g., user clicks Stop / `interruptSession`, `interruptCurrentTurn` hits the 3s timeout and retires the record, or the stream errors/aborts), `onBudgetStreamEnd` clears `entry.liveFigure = null`, no `observe(result)` arrives to republish `autoHandoff: true`, and `tab.sessionBudget` stays stuck at `{ stage: 'handoff', autoHandoff: false }`, preventing `SessionAutoHandoffCoordinatorService.candidates()` (`session-auto-handoff-coordinator.service.ts:210`) from firing Phase A even though backend `route === 'boundary'` and `autoHandoffAtLimit === true`.
- **Suggested fix**:
  Expose a non-mutating getter/method on `SessionBudgetHandoff`, e.g.:
  ```ts
  allowsBoundary(enabled: boolean): boolean {
    return enabled && this.route === 'boundary';
  }
  ```
  and use `autoHandoff: entry.handoff.allowsBoundary(config.autoHandoffAtLimit)` at `session-budget.service.ts:440` instead of hardcoded `false`.
  - When `route === 'boundary'`, no in-turn notice is pending or can ever be posted (`consider()` requires `route === 'available'`), so `autoHandoff` stays `config.autoHandoffAtLimit` (`true`), avoiding both queued-advisory withdrawal and stuck suppression.
  - When `route === 'available'` (pending notice or not yet crossed), `'delivered'`, or `'uncertain'`, `allowsBoundary` returns `false`, so Phase A still never races an active in-turn notice and never re-enables after delivery/uncertainty.

### 2. [Moderate] `onRecordRemoved` uses `find(key)` instead of checking all remaining tabs, settling a surviving live tab's turn when two tabs share `realSessionId`
- **Location**: `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:391-399` (also `sdk-agent-adapter.ts:2563`; interacting with `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry.service.ts:528-542, 568-590, 870-919, 951-965, 992-1025`)
- **Failure scenario**:
  1. `tab_1` has an active streaming query for `realSessionId = S` with `liveFigure` set and a pending in-turn handoff notice queued under `S`.
  2. `tab_2` is also registered for `realSessionId = S` (e.g., a second/query-less tab sharing `S`, the scenario explicitly documented in `SessionRegistry.notifyEvicted` at `session-registry.service.ts:903-906`), so `byTabId` holds both `tab_1 -> rec1` and `tab_2 -> rec2`, and `bySessionId.get(S) === rec2`.
  3. `rec2` is removed via `evictStale()`, `remove(rec2)`, or `displaceExisting('tab_2')`. Before firing `recordRemovedListeners`, `SessionRegistry` deletes `byTabId.get('tab_2')` and `bySessionId.get(S)` (because `bySessionId.get(S) === rec2`).
  4. Note that in `evictStale()`, `notifyEvicted(rec2)` (`session-registry.service.ts:887, 907-910`) uses `isSessionIdHeldByAnotherRecord(S, rec2)` — which scans `byTabId.values()` — and correctly skips releasing `S`.
  5. On the very next line (`session-registry.service.ts:888`), `recordRemovedListeners` fires with `rec2`. `sdk-agent-adapter.ts:394-397` calls `this.sessionLifecycle.find(S)`, which checks only `byTabId.get(S) ?? bySessionId.get(S)` (`session-registry.service.ts:541`) and returns `undefined` (because `rec1` is keyed under `tab_1` in `byTabId`, and `bySessionId.get(S)` was just deleted).
  6. Because `!owner` is `true`, `this.settleBudgetTurn(['tab_2', S])` runs `onBudgetStreamEnd(S)` and `clearPendingBudgetCompaction(S)` on `rec1`'s actively running turn — withdrawing `rec1`'s pending in-turn handoff notice mid-turn (locking `route = 'boundary'`) and wiping `rec1`'s `liveFigure` and pending compaction sample. (The same occurs if `interruptSession('tab_2')` runs at `sdk-agent-adapter.ts:2563` without filtering keys still held by another record.)
- **Suggested fix**:
  Check whether any other record still holds the key before settling it — for example, using `this.sessionLifecycle.findMatches(key)` (`session-lifecycle-manager.ts:732`, `session-registry.service.ts:528`), which scans `byTabId.values()` for `realSessionId === key`:
  ```ts
  const heldByOther = (key: string, self: SessionRecord): boolean => {
    const direct = this.sessionLifecycle.find(key);
    if (direct && direct !== self) return true;
    return this.sessionLifecycle.findMatches(key).some((other) => other !== self);
  };
  ```
  Apply `heldByOther` in `onRecordRemoved` (`sdk-agent-adapter.ts:391-399`), and in `interruptSession` (`sdk-agent-adapter.ts:2563`) when `rec` exists, so removing or stopping one tab never settles a `realSessionId` still owned by another live tab.

---

## Verification

Ran the focused backend Jest suites on the changed specs (no source edits, no git changes):
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.live-stats.spec.ts`
- Result: **5 suites passed, 330 tests passed**.
