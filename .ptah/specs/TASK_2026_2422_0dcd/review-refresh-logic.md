# Review: usage ledger refresh (A) + plan-limit backoff recovery (B)

**Verdict: APPROVED** — both fixes are correct, bounded, and covered by passing focused tests. One Moderate robustness gap and several Minor items; none block merge.

## Evidence gathered

- Read the full working-tree diff plus every new file, and the surrounding context of each change (runner cache path, antigravity kill backoff, plan-usage settle/assemble, snapshot service deadlines, message router, DI registration).
- Focused checks run (all pass): auth-providers runner/kimi/antigravity specs (128), plan-usage.service (74), usage-analytics warm-retry/worker-client/summary (91), ptah-electron notifier/worker-client (11) and container.smoke (102), plan-limits.store (49), analytics-usage.store.ledger (7), usage-dashboard.component (46), vitals-load.invalidate (2), host-source-registry.contract (5). `tsc --noEmit` clean on usage-analytics lib; eslint clean on the new/changed core files.

## What checks out

- **Loop bounds (A).** Push → debounced (1 s) refetch only while a view is open and a summary is loaded; in-flight loads coalesce via `refetchAfterLoad` with a generation check (`analytics-usage.store.ts:194-201`). The refetched summary can re-arm the Codex warm read, but `CodexWarmRetry` caps at 3 reads/process with one in flight (`codex-warm-retry.ts:40`), and the notifier emits at most one push per 3 s window (`usage-ledger-change-notifier.ts:44-74`). No self-sustaining storm.
- **Loop bounds (B).** Runner: first `cli-timeout` per key caches 30 s, repeats 5 min, only a success resets the streak (`fallback-usage.runner.ts:147-153`); a permanently failing CLI backs off forever at 5 min — no hot retry. Frontend: one timer, per-owner cap of 3 reloads, counter reset only when the owner leaves the backoff state (`plan-limits.store.ts:331-357`); a disabled Antigravity source (`cli-unavailable` without `retryAfter`) never enters the waiting set.
- **Cold window vs deadlines.** `KIMI_CLI_COLD_TIMEOUT_MS` = 11 s < 12 s `SLOW_LIMIT_LOOKUP_DEADLINE_MS`; the snapshot service reads owners in parallel with `min(12 s, ~24 s budget)` (`plan-limits-snapshot.service.ts:281,331`), so the runner's own `cli-timeout` (with `retryAfter`) wins over the outer abort. A spec asserts the invariant.
- **retryAfter plumbing.** Runner cache-hit returns `cli-backoff` + `retryAfter`; kimi and antigravity (the only runner consumers) propagate it; `assemble()` and the stale branch copy it (`plan-usage.service.ts:587,689`); `isPlanLimitsSnapshot` is structural and non-stripping; past instants clamp to the 5 s frontend minimum (tested).
- **Host compatibility.** The sink is optional; without it `codexWarm` is null and the worker client gets no callback, so CLI/benchmark hosts are unchanged. `container.smoke.spec` validates the new Electron binding.
- **Races/cleanup.** Stale-generation guard on both stores; older `generatedAt` pushes ignored before rescheduling; backoff timer cleared on destroy and on last view detach; broadcast resolves the webview manager at push time and tolerates absence.

## Findings

1. **Moderate — failed reload RPC silently ends the backoff chain.** `plan-limits.store.ts:349-353`: the timer increments the per-owner counters, then `void this.load()`. On RPC failure `applyLoadFailure()` (line 370) keeps the old snapshot and never calls `scheduleBackoffReload`, so no new timer is armed — yet the attempt was counted. One transient failure during the reload reverts that owner to the pre-fix symptom (stuck "paused") until an unrelated push or manual load, and burns 1 of 3 attempts. Fix: reschedule from the held snapshot on failure (e.g. call `scheduleBackoffReload(this._snapshot())` in `applyLoadFailure` when a backoff timer was pending), or increment counters only after a snapshot is applied.

2. **Minor — warm read scheduled on aborted summaries.** `usage-summary.service.ts:480`: when the caller aborts, `skippedSources` marks unread sources — possibly Codex — `unavailable/time-budget` (lines 462, 472), so a cancelled summary spends one of the 3 per-process warm attempts and later pushes `codex-warm` to nobody. Bounded, but wasteful. Fix: skip scheduling when `signal?.aborted`, or only when the Codex status came from an actual read.

3. **Minor — warm-attempt cap never resets.** `codex-warm-retry.ts:29`: after 3 reads in the process lifetime (which finding 2 can burn early), a later genuinely cold state never warms until app restart. Consider resetting `attempts` after a complete (non-time-budget) Codex read.

4. **Minor — `UsageLedgerChangeNotifier.dispose()` is never wired.** Registered via `instanceCachingFactory` in `phase-2-libraries.ts:334` with no shutdown hook. Harmless today (unref'd timer, guarded push), but either wire dispose into shutdown or drop the method.

5. **Minor — missing integration test for the warm trigger.** No spec asserts `summarize()` calls `codexWarm.schedule` on a Codex `time-budget` status (acknowledged in the batch A report). The scheduler is unit-tested; the 3-line guard that activates fix A's second half is not. One `usage-summary.service.spec` case would close this.

6. **Minor — style glitch.** `libs/backend/usage-analytics/src/index.ts:4`: two export statements on one line (`...types';export { IMPORT_STATUS_PROVIDER_IDS ...`). Valid TS, eslint-clean, but inconsistent with the file and will be rewritten by prettier-on-commit.

7. **Minor — vitals invalidation lost during an in-flight fetch.** `vitals-load.ts:95-97`: `invalidate()` clears `lastSuccessAt`, but a fetch that started before the push settles as fresh for the 60 s TTL. Documented in the comment and bounded; noted only because the dashboard store handles the same race with `refetchAfterLoad` — the empty screens can show pre-push data for up to a TTL.

## Notes for the coordinator

- Batch A's report flags a required Gate 2 exception entry in TASK_2026_610 for the `BASELINE_MESSAGE_TYPES` addition (per the baseline file header). Process follow-up, not code.
- `scenario-sanitizer` `DEFAULT_ALLOWED_PUSH_TYPES` lacks `usage:ledgerChanged`; replays drop the push (harmless, per batch A).
