# Phase A2 fix report

All six findings confirmed and fixed. Ten new regression cases failed before production edits and passed after the fixes. Only four backend modules and their four specs changed in this round. File references are relative to `libs/backend/agent-sdk/src/lib/`. The budget files are in `helpers/session-budget/`.

## 1. Interrupted result without a successor — confirmed

`helpers/session-lifecycle/interrupted-result.ts:19–31` classifies a result as interrupted even when no later turn yielded. `helpers/session-lifecycle-manager.ts:561–568` sets the late flag. The old adapter skipped observation on that flag alone, producing zero calls in the regression.

`sdk-agent-adapter.ts:2878–2884` now accepts the authoritative result when the same record is idle. A token mismatch or an interrupted result during a successor turn still prevents budget mutation.

**Regression passed** in `sdk-agent-adapter.spec.ts:3679–3695`. It verifies observation and the budget forwarded to the host.

## 2. Stop and interrupt retirement — confirmed with a revision correction

`helpers/session-lifecycle/session-control.service.ts:171,219,323,454` retires or deregisters records. The stream callback at `sdk-agent-adapter.ts:2860–2863` needs a current record. Both regressions saw zero cleanup calls before the fix. The old estimate and notice could survive. The predicted revision restart at 1 is inaccurate for the same owner service. `session-stats/session-stats-owner.service.ts:462,869,1062–1068` stamps live updates from a service-wide counter.

`sdk-agent-adapter.ts:2563` settles both aliases synchronously before Stop waits. The existing removal event at `helpers/session-lifecycle/session-registry.service.ts:568–589` also covers timeout and failure. The adapter subscribes at `sdk-agent-adapter.ts:391–399`, skips keys held by another record and unsubscribes at line 956. Lines 1451–1456 clear pending compaction samples and end transient budget work without releasing confirmed spend, stage or compaction count. This keeps cleanup within the adapter and avoids relying on a late stream callback.

**Regressions passed** in `sdk-agent-adapter.spec.ts:3697–3722`. They exercise immediate Stop and simulate the removal notification followed by replacement and late stream cleanup.

## 3. Reload during active usage — confirmed

The load path could clear the estimate at `session-budget.service.ts:489` and reserve the renderer route at line 446. Both cached and current revisions incorrectly returned a raised stage before the fix.

`session-budget.service.ts:425–443` and `session-budget-handoff.ts:98–100` keep reloads with unchanged measurement settings from mutating an active estimate or pending notice. The caller gets the previous confirmed state with automatic handoff suppressed, or no update before first confirmation. Disable and settings reset paths remain available.

**Three cases passed** in `session-budget.service.spec.ts:400–426`. They cover revisions 5 and 12 and the first turn without a confirmed figure.

## 4. Weighted estimate followed by priced spend — confirmed

The previous stage comparison reused an unpriced 9M weighted-token limit at USD 1.50 of 30. Both regressions produced limit at 5% before the fix.

`session-budget.service.ts:112–113,275–296,311–325,366–376,526–529` tracks the provisional measure and independently retains a qualifying compaction. An incompatible first confirmation discards the provisional spend floor. Same-measure corrections retain it. `session-budget-handoff.ts:103–108` settles the pending notice even when the corrected stage is normal. An intermediate run caught the leftover notice after the stage itself was corrected.

**Two cases passed** in `session-budget.service.spec.ts:552–583`. The corrected stage is normal without qualifying compaction and handoff with it. Neither leaves a queued notice.

## 5. Aborted tool hook — confirmed

After awaiting capping, the hook took the notice even when aborted. The regression could no longer withdraw it. `session-budget-handoff.ts:111–118` interprets a failed withdrawal as delivery.

`helpers/post-tool-use-hook-handler.ts:220–229` checks the abort signal before taking a notice. Turn cleanup can still withdraw it and preserve Phase A.

**Regression passed** in `helpers/post-tool-use-hook-handler.spec.ts:553–578`. The cap callback aborts during the hook, and the notice remains withdrawable.

## 6. Empty session identifier — confirmed

`helpers/main-thread-notice-queue.ts:63–68` ignores an empty identifier without a drop callback. Settlement previously reported delivery. `session-budget-handoff.ts:73–76` now chooses the boundary route before setting pending text.

**Regression passed** in `session-budget-handoff.spec.ts:29–35`. Settlement reports boundary and Phase A stays eligible.

## Checks

Ran focused checks sequentially in the worktree. All six findings passed the same final checks.

- Before fixes, the filtered regression run failed all 10 new cases across four suites.
- Final Jest run passed 330 tests in five suites. Node emitted a module-loading warning for the Jest TypeScript config. Jest loaded the config and completed successfully.
- The library TypeScript check exited 0 with no diagnostics.
- ESLint on the eight changed files exited 0 with no errors. Four warnings remain in existing code or file-level rules. Two non-null assertions are at `sdk-agent-adapter.spec.ts:2241–2242`. The adapter has an unused assignment at line 565 and exceeds the file length limit.
- No renderer changes, builds, Nx, verification wrapper or Git state changes.

```sh
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.live-stats.spec.ts
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx eslint libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts
```
