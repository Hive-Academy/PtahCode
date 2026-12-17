Verdict: APPROVED

# Phase A2 Code-Logic Final Re-Review (Round 2)

Re-reviewed the round-2 fixes reported in `.ptah/specs/TASK_2026_2489_25d5/fix2-report.md` across `session-budget-handoff.ts`, `session-budget.service.ts`, `sdk-agent-adapter.ts`, their specs, and the interacting `SessionStatsOwnerService`, `SessionRegistry`, `StreamTransformer`, `SessionStatsAggregatorService`, and `TabManagerService` paths. Both defects from `code-logic-rereview.md` are cleanly fixed with no new behavioral defects introduced.

---

## Verification of Round-2 Fixes

### 1. Defect 1 (Serious) — Mid-turn reload & resultless turn-end Phase A eligibility: **Fixed**
- **Reload path** (`libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.ts:98-101`, `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts:472-484`):
  - `SessionBudgetHandoff.allowsBoundary(enabled)` performs a read-only check (`enabled && this.route === 'boundary'`) without withdrawing a queued notice or mutating route state.
  - `observeLoaded` uses `entry.handoff.allowsBoundary(config.autoHandoffAtLimit)`, preserving `autoHandoff: true` when the route already settled to `'boundary'` (preventing queued Phase A advisory withdrawal) while still returning `false` for `'available'` (pending notice stays queued), `'delivered'`, `'uncertain'`, or disabled `autoHandoffAtLimit`.
- **Snapshot-only boundary publication** (`libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:390-404, 978`; `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts:342-384, 536-579`):
  - **No provisional spend committed**: `statsOwner.snapshot(entry.sessionId)` invokes `SessionStatsOwnerService.publish()` → `build(sessionId, state, false)`, omitting `run.provisional`; the fallback `entry.snapshot` holds only confirmed snapshots; and `if (!snapshot || snapshot.provisional) return;` blocks provisional data explicitly. `confirmedFigure()` is read-only and never mutates `entry.snapshot`, `entry.figure`, `entry.floor`, `entry.configKey`, `entry.provisionalMeasure`, or `entry.compactionFloor`.
  - **No stage actions**: `publishBoundary` calls `confirmedFigure()`, bypassing `applyEvaluation()`, `actedRank`, `tighten()`, and `evaluateRotation()`.
  - **Correct session & lifecycle scoping**: `entry.sessionId`, `snapshot.sessionId`, and `budget.sessionId` all match the canonical SDK session id. On `dispose()`, `stopBudgetCleanup()`, `setBoundaryPublisher(undefined)`, and `sessionBudget.clearAll()` execute synchronously before `disposeAllSessions()` resumes into `registry.remove()`. On `evictStale()`, `notifyEvicted()` releases the budget entry before `recordRemovedListeners` fires.
  - **No duplicate publication**: `onBudgetStreamEnd` captures `unsettled = entry.liveFigure !== null || entry.handoff.hasPendingNotice` and synchronously settles the route and clears the live estimate before calling `publishBoundary`. Overlapping teardowns (`interruptSession` → `onRecordRemoved` → `onBudgetStreamEnd`) no-op on subsequent calls; normal `result` turns already cleared `liveFigure` and settled `handoff`; delivered notices settle to `'delivered'` (skipped); disabled config, changed settings (`floorKey !== configKeyOf(config)`), or sub-`handoff` stages return early; broadcast rejections are caught and `warnOnce`'d without blocking cleanup.
  - **Renderer compatibility & revision ordering**: The `{ sessionId, sessionStats, budget }` payload has `turnCost`, `tokens`, `duration`, and `modelUsage` absent (`undefined`), so `SessionStatsAggregatorService.handleSessionStats` (`libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.ts:117-129`) takes the `isSnapshotOnly` branch, installs `sessionStats` + `budget` via `tabManager.installSessionStats()`, and returns early — never touching compaction state, `liveModelStats`, `streamingHandler.handleSessionStats` (turn footer / `pendingStats`), or sidebar refresh. Because `onBudgetStreamEnd` runs synchronously before `livePublisher.dispose()` (`stream-transformer.ts:1331-1341`) and before `releaseStatsOwners()` (`sdk-agent-adapter.ts:2601-2603`), `statsOwner.snapshot()` is read at the owner's current revision (matching the renderer's `SessionStatsRevisionFloor` before post-teardown `session:stats-live` advances it), so `TabManagerService.acceptSessionStats()` admits the update.

### 2. Defect 2 (Moderate) — Shared `realSessionId` ownership checks & stats leases: **Fixed**
- `exclusiveSessionKeys(keys, self)` (`libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1474-1483`) deduplicates keys and excludes any key held by another record via either direct lookup (`find(key)`) or full live-tab scan (`findMatches(key)` over `byTabId.values()`).
- Consistently applied across all three teardown paths:
  - Record removal (`sdk-agent-adapter.ts:417-420`), protecting a surviving tab's `realSessionId` even after `SessionRegistry` deletes `bySessionId.get(realSessionId)`.
  - Stop / `interruptSession` (`sdk-agent-adapter.ts:2596-2603`), filtering `keys` before both `captureStatsLeases(keys)` and `settleBudgetTurn(keys)` so the surviving tab retains both its stats owner lease and its active budget/notice state.
  - Stream exit / `onBudgetStreamEnd` (`sdk-agent-adapter.ts:2898-2904`).
- `settleBudgetTurn` (`sdk-agent-adapter.ts:1485-1490`) uses `this.pendingBudgetCompactions.delete(key)` rather than alias-sweeping `clearPendingBudgetCompaction`, keeping the surviving tab's `realSessionId` compaction sample intact.
- Once the final owner of `realSessionId` leaves, `findMatches(realSessionId)` has no other live record and `realSessionId` is settled cleanly.

---

## Defects Found

None.

---

## Verification Checks

Ran focused verification (no source edits, no git state changes):
- Focused Jest suites:
  `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.live-stats.spec.ts`
  - Result: **5 suites passed, 342 tests passed**.
- TypeScript diagnostics (`ptah_get_diagnostics`) on `sdk-agent-adapter.ts`, `session-budget.service.ts`, and `session-budget-handoff.ts`: **0 errors, 0 warnings**.
