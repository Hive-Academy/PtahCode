Verdict: APPROVED

# Code Logic Re-Review (Round 2) — Phase A (`TASK_2026_2485_8cda`)

Scoped re-review of `.ptah/specs/TASK_2026_2485_8cda/batch-B3-fix2-report.md` and `.ptah/tmp/b3-fix2-full.diff` (verified identical to `git diff 3f13d3b049 -- libs/`) for Round-1 re-review Defects 1 and 2.

Focused Jest verification: 4 suites, 167 tests passed (`.ptah/tmp/rereview2-jest.log`: `follow-up-queue.service.spec.ts`, `session-auto-handoff-coordinator.service.spec.ts`, `session-budget-actions.auto-handoff.spec.ts`, `session-budget-actions.service.spec.ts`).

## Defects

None.

## Scoped Checks

1. **Defect 1 — Held automatic advisory on Stop (`Fixed`)**:
   - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:833-842` (`beginStop`): returns early for `!advisory?.automatic`, immediately calls `this.settleBudgetAdvisory(advisory, 'stopped')` when `advisory.phase === 'held'`, and adds non-held automatic advisories (`'sending' | 'confirming' | 'queued'`) to `this.stoppingBudgetAdvisories`.
   - Settling `'stopped'` deletes the advisory from `budgetAdvisories` and invokes `onSettled('stopped')` -> `SessionAutoHandoffCoordinatorService` (`session-auto-handoff-coordinator.service.ts:370-371`) -> `autoHandoff.cancel(sessionId)`, preventing any timer flush or coordinator re-fire after Stop finishes and the tab returns to idle.
   - Regression coverage verified at `follow-up-queue.service.spec.ts:325-337` and `session-auto-handoff-coordinator.service.spec.ts:553-565`.

2. **Defect 2 — Late `cancelled: true` reply after Stop cleanup & `onWithdrawn` consistency (`Fixed`)**:
   - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:436-437` (`submitAutomaticBudgetAdvisory`): `data?.cancelled === true` unconditionally settles `'stopped'` instead of gating on `this.stoppingBudgetAdvisories.has(entry)` (which `endStop`'s microtask may have cleared). Verified in `chat-session.service.ts:2531-2541` (and `:1164`, `:2986`, `:3832`, `:4183`) and `message-sender.service.ts:979` that `data.cancelled === true` corresponds to Stop/cancellation, matching `FollowUpQueueService.submit:981,990`.
   - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:563-565` (`settleBudgetAdvisory`): `if (outcome !== 'delivered') entry.onWithdrawn?.();` runs synchronously before `entry.onSettled(outcome)` and `entry.pendingWithdrawal?.resolve(outcome !== 'delivered')`.
   - Regression coverage verified at `follow-up-queue.service.spec.ts:339-363`.

3. **Regression check for `if (outcome !== 'delivered') entry.onWithdrawn?.()` (`No new defects`)**:
   - **No Cancel pressed (`'failed'`, `'withdrawn'`, `'stopped'`)**: Repo-wide search of `withdrawBudgetAdvisory` confirms `SessionBudgetActionsService.cancelAutoHandoff` (`session-budget-actions.service.ts:251`) is the only caller that supplies `onWithdrawn` (`withdrawStale` at `session-auto-handoff-coordinator.service.ts:264` and `withdrawManualBudgetAdvisory` at `follow-up-queue.service.ts:300` omit it). Without a Cancel click, `entry.onWithdrawn` is `undefined`, so a `'failed'` settlement does not cancel auto-handoff and still transitions to `'failed'` (preserving Retry).
   - **Cancel pressed during `'sending'`**: `'failed'` and `'stopped'` run `onWithdrawn` (`autoHandoff.cancel(sessionId)`) before `onSettled` (`SessionAutoHandoffService.transition:73` preserves `'cancelled'`), and resolve the pending withdrawal promise to `true`. `'delivered'` skips `onWithdrawn`, appends the delivered bubble, transitions to `'delivered'`, and resolves the withdrawal promise to `false`.
   - **Manual advisories**: Never pass `onWithdrawn` (`withdrawManualBudgetAdvisory:300`) and are excluded from `beginStop` (`:836`), `submitAutomaticBudgetAdvisory`, `handleStateEvent` (`:624`), and `restoreAfterStop` (`:867`). Unaffected.
