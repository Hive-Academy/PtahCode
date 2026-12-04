# Re-review 2 — TASK_2026_2355_0c89 (uncommitted diff)

Verdict: REVISE (one Moderate, one Minor; no Blocking or Serious).

## Per-fix check
1. markWaiting rejection (drainer.service.ts waitForParent): correct. The `finally` schedules the recheck with `!marked`, counts pending/blocked-retryable rows, and the original error still propagates. No double delivery: the recheck runs the normal drain path and the existing sending/claim guards apply. Spec "still rechecks ... write fails once" proves it (timer count 1, delivered after 30 s).
2. keepAlive:false: correct for the main cases. A new unref'd request is skipped when an earlier timer exists. An earlier unref'd timer gets `ref()` when a later keep-alive request arrives (the early-return branch). retryTick's `scheduleNext` uses the default keep-alive, and offline rows are excluded from it. Gap: see M1. No spec covers it.
3. finalizeMcpAttachment early-return on 'attached' (agent-process-manager.service.ts:2161): correct. Spec proves it, provided `tracked.info.mcpAttachment` is set at handshake confirmation. The spec's `getStatus` assertion shows it is.
4. Non-session parent id: correct. `waitForParent(parent, id !== null)` still marks rows waiting but never polls. The second call site passes `true`, which is right because the id parsed. Spec asserts no 30 s timer.

## Findings
- M1 (Moderate) parent-delivery-drainer.service.ts `schedule` (~L660): a later-due ref'd timer (send retry with backoff over 30 s) is replaced by an earlier unref'd 30 s recheck timer. The `clearTimeout` branch then creates an unref'd timer and the retry loses its keep-alive. In a CLI-engine process with no other handles, the process can exit before the retry fires; the report stays pending until the next start. The mixed case is only handled in one direction. Fix: track `timerKeepAlive`. When replacing, create the new timer with `keepAlive = newKeepAlive || oldKeepAlive`. On the early-return branch, set the flag when `ref()` is called. Add a spec that checks `unref`/`ref` calls (spy on the timer or the `timer.hasRef()` result).
- m1 (Minor) waitForParent `finally`: if `store.list` throws inside `finally`, it masks the `markWaiting` error. Very unlikely, since `list` is synchronous and in-memory. A try/catch around the recheck block would still be safer.
- m2 (Minor) No spec proves fix 2 (unref on the poll timer; ref on promotion). Add one with fake timers: after an offline drain, `hasRef()` is false. After a later keep-alive schedule, `hasRef()` is true.

## Lost wake-up / double delivery
None found. Every offline path now arms a recheck, except non-session ids, which cannot resolve anyway. `disposed` is checked in both `schedule` and the `finally`.
