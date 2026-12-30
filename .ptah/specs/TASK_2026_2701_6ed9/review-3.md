# Linux shutdown final review

**APPROVED** at `5b5d28519cff77bb4bc12b6178df82c61c41ff65`. I reviewed the latest commit and the complete `main...HEAD` diff against the reported abort on main.

## Findings

No remaining defect warrants revision. The changes address the three scenarios from review 2.

- **Late agent completion.** At a five-second limit, the normal quit can finish the 4.1-second agent exit, SQLite outcome drain and 4.3-second state update from the previous example before the emergency flush starts at 4.5 seconds. A stalled profile close still reaches forced exit. The handler does not restart a deferred quit or extend its deadline on a repeat signal (`apps/ptah-electron/src/activation/system-shutdown.ts:83-108`).
- **Timing.** The Linux installer starts one limit read. The monotonic calculation subtracts only time spent waiting after the signal. With a 750 ms limit and the earlier 400 ms read still outstanding at shutdown, the flush can start at 400 ms and time out near 650 ms. With the limit already available, the same timeout falls near 500 ms. These are timer targets on a responsive main loop.
- **Tests.** The controlled promise now checks that exit waits for resolution. The hanging case checks both sides of the 250 ms boundary. Separate cases exercise rejection, elapsed time, microsecond conversion, command failure and malformed output (`apps/ptah-electron/src/activation/system-shutdown.spec.ts:175-258`).

The full diff keeps installation inside the single-instance winner and after the logger. The Linux guard precedes the busctl read. The ordinary quit and sleep paths are unchanged. I found no second disposal when normal completion coincides with the fallback.

## Follow-ups

- `apps/ptah-electron/src/activation/system-shutdown.spec.ts:213-228` sends shutdown immediately after installation. Moving the read back to signal time would still pass. Assert one read before the first signal and no additional reads on repeated signals.
- `apps/ptah-electron/src/activation/system-shutdown.ts:83-84,105-124` uses a startup snapshot. If the configured limit later drops or the read fails on a shorter-limit host, the timer may run too late. Refreshing a stale value is a possible improvement. The five-second fallback is reasonable for an unknown limit.
- A session reference first staged after the emergency snapshot may still be lost. With a five-second limit and an empty flush at 4.5 seconds, an agent taking 4.6 seconds may never finish. This residual risk does not justify coupling disposal to the timer given the baseline abort. The fallback cannot guarantee SQLite close or completion of every pending state write.

## Verification limits

All 17 tests in the focused system-shutdown Jest suite passed. The tests use fake timers and mocked process calls. I did not reproduce the private D-Bus probe, measure native lock acquisition or exit latency, inspect persisted data after a forced exit, or run a real shutdown. Limits below 500 ms were outside this review.
