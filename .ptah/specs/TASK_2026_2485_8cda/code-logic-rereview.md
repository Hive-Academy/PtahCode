# Code Logic Re-Review — Phase A (`TASK_2026_2485_8cda`)

Verdict: REVISE

Reviewed uncommitted fix diff (`.ptah/tmp/b3-fix.diff`, vs `3f13d3b049`) and `batch-B3-fix-report.md` against D9 triage (`F1`, `F2`, `F3`, `F4`, `F6` + D8 settings copy; `F5` and `F7` deferred). Focused Jest passed (5 suites, 216 tests, `.ptah/tmp/rereview-jest.log`).

## Per-Finding Status

- **F1 (Serious — delivered prompt bubble and boundary)**: **Fixed**. `settleBudgetAdvisory` (`follow-up-queue.service.ts:551-566`) calls the generalized `appendDeliveredBubble(entry, consumedAt)` (`:1209-1228`) for automatic `'delivered'` settlements across all four delivery paths (submit reply `:434`, receipt `:491`, state push `:633`, consumed prompt `:694`). Deduplication on `clientMessageId`, session-binding check, and skipping a duplicate boundary when `consumedAt !== undefined` are intact.
- **F2 (Serious — re-fire after Stop)**: **Not fully fixed** (queued push and `restoreAfterStop` paths are fixed, and `'stopped'` cancels via `SessionAutoHandoffCoordinatorService` `:370-371` without leaking to manual advisories; however, two Stop paths still allow a new handoff turn to start on the stopped session — see Defects 1 and 2 below).
- **F3 (Serious — `withdrawnDuringRequest` race)**: **Fixed**. `withdrawQueuedBudgetAdvisory` (`follow-up-queue.service.ts:275-292`) settles on `withdrawn || entry.withdrawnDuringRequest` (`:286`) and resolves `entry.outcome === 'withdrawn' || entry.outcome === 'stopped'` (`:287`), so a confirmed withdrawal push resolves `true` regardless of RPC refusal/failure/rejection, while a concurrent `'delivered'` settlement leaves `entry.outcome === 'delivered'` and resolves `false`.
- **F4 (Moderate — Cancel or stage-drop during `phase === 'sending'`)**: **Fixed**. `withdrawBudgetAdvisory` (`:256-267`) tracks a shared `pendingWithdrawal` for automatic advisories in `'sending'`, deduplicates repeated calls, and `withdrawAfterSubmission` (`:460-468`) withdraws immediately once submission transitions to `'queued'` (via `finally` `:455`, receipt check `:487`, or state push `:629`). Stage drops during `'sending'` also invoke `withdrawStale` -> `withdrawBudgetAdvisory`. (Minor residual: toggling `autoHandoff` off in settings during the ~5ms `sending` RPC is not watched by `staleQueued()` and falls back to the receipt-check poll; non-blocking.)
- **F6 (Minor — multi-microtask unclaimed gap on Cancel)**: **Fixed**. `SessionBudgetActionsService.cancelAutoHandoff` (`session-budget-actions.service.ts:251`) passes `() => this.autoHandoff.cancel(sessionId)` as `onWithdrawn`, which `settleBudgetAdvisory` (`follow-up-queue.service.ts:563-564`) runs synchronously before `entry.onSettled(outcome)` and skips when `outcome === 'delivered'`.
- **D8 (Visual minor — settings help text)**: **Fixed**. Shortened in `session-budget-settings.component.ts:146` and asserted in `session-budget-settings.component.spec.ts:744`.

## Regression Checks

- **Double bubbles**: None (`settleBudgetAdvisory` deletes the advisory on first call; `appendDeliveredBubble` also deduplicates by `clientMessageId`).
- **Double settle**: None (`settleBudgetAdvisory` guards on `this.budgetAdvisories.get(entry.sessionId) !== entry`).
- **Cancel resolving `true` while prompt was delivered**: None (`withdrawQueuedBudgetAdvisory` checks `entry.outcome === 'withdrawn' || entry.outcome === 'stopped'`; `settleBudgetAdvisory` resolves `pendingWithdrawal` with `outcome !== 'delivered'`).
- **`'stopped'` leaking to manual advisories**: None (all `'stopped'` paths require `automatic === true`).
- **Re-fire after Stop**: Still reproducible via Defects 1 and 2 below.

## Remaining / New Defects

### 1. [Serious] Pressing Stop while an automatic advisory is in `phase === 'held'` leaves it armed and fires a new turn on the stopped session

- **Location**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:833-837` (`beginStop`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:533-543` (`canFlushBudgetAdvisory`)
- **Failure scenario**:
  1. A streaming session has a queued composer follow-up (`hasPending(tab.id) === true`), a pending permission/compaction (`isBlocked() === true`), or is within the initial `setTimeout(..., 0)` window after hitting `handoff`/`limit`. The coordinator enqueues the automatic advisory, which remains in `phase === 'held'` (blocked at `:540-542`).
  2. The user clicks **Stop** (`ConversationService.abortCurrentMessageFor`). `takeHeldForStop` clears held composer items (`this.store` only), and `beginStop` skips the held automatic advisory because of `advisory.phase !== 'held'` (`:836`).
  3. `chat:abort` stops the turn and withdraws queued composer follow-ups (`hasPending(tab.id)` becomes `false`), `endStop` deletes `sessionId` from `stopWithdrawals`, and the tab goes idle.
  4. On the next `advisoryTimer` tick (`:366-367`), `canFlushBudgetAdvisory` returns `true` (`!this.stopWithdrawals.has(sessionId)` and `!this.hasPending(tab.id)` are now both true) and calls `submitAutomaticBudgetAdvisory`, **starting a brand-new handoff turn on the stopped session**.
- **Suggested fix**:
  - In `beginStop(sessionId)` (`:835-836`), mirror `takeHeldForStop` for automatic advisories: if `advisory?.automatic && advisory.phase === 'held'`, settle it immediately via `this.settleBudgetAdvisory(advisory, 'stopped')` (which cancels the session's automatic handoff while leaving manual wrap-up available); otherwise add it to `this.stoppingBudgetAdvisories`.

### 2. [Moderate] `data?.cancelled === true` arriving after `endStop` settles `'withdrawn'` instead of `'stopped'` and re-fires after Stop

- **Location**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:436-437` (`submitAutomaticBudgetAdvisory`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:839-846` (`endStop`)
- **Failure scenario**:
  1. An automatic advisory is in `phase === 'sending'` (`submitQueuedFollowUp` is waiting on the backend `driverLock` or activation).
  2. The user presses **Stop**. `beginStop` adds `entry` to `this.stoppingBudgetAdvisories`. The backend `abortSession` bumps `stopGeneration` and returns `withdrawn: []` before `continueSession` completes (the exact sequence tested in `chat-session.follow-up-queue.spec.ts:293-298`).
  3. `ConversationService` calls `endStop(sessionId)` (`:844`), whose `queueMicrotask` deletes `entry` from `this.stoppingBudgetAdvisories`.
  4. `submitQueuedFollowUp` then resolves with `{ success: false, cancelled: true, error: 'Follow-up withdrawn by Stop.' }` (`chat-session.service.ts:2536-2541`).
  5. Line `:437` evaluates `this.stoppingBudgetAdvisories.has(entry)` as `false` and settles `'withdrawn'` instead of `'stopped'`. The coordinator calls `autoHandoff.release(sessionId)` (`session-auto-handoff-coordinator.service.ts:373`), and its reactive effect immediately queues and launches a new handoff turn on the stopped session.
- **Suggested fix**:
  - Because `data?.cancelled === true` on `submitQueuedFollowUp` unconditionally means Stop ended the operation (`message-sender.service.ts:109`, `chat-session.service.ts:2539`), settle `data?.cancelled === true` unconditionally as `'stopped'` at `follow-up-queue.service.ts:437` (not gated on `this.stoppingBudgetAdvisories.has(entry)`). In `settleBudgetAdvisory` (`:563`), also allow `entry.onWithdrawn?.()` when `outcome === 'stopped'` (or `outcome !== 'delivered'`) so Cancel-during-submit callbacks remain consistent.
