# Linux shutdown re-review

Reviewed HEAD `ce7e6ecc0872bd044f505b4d10adacb38c42b678`, including `git show HEAD` and the full `main...HEAD` change. **REVISE**

The original stalled-profile case is fixed for a responsive main loop and the default five-second limit. The whole change still needs revision for persistence and shorter deadlines.

## Findings

**Serious — A fast emergency flush can discard an agent result that would have persisted in time.** `apps/ptah-electron/src/activation/system-shutdown.ts:105-116`, `apps/ptah-electron/src/activation/shutdown.ts:128-134,528-549,640,969-997`

On a five-second host, let gateway drain and chat disposal each consume 1.9 seconds. Agent reap starts around 3.8 seconds. At 4.0 seconds the emergency flush finds no pending snapshot and resolves immediately. Ptah calls exit before an agent finishing at 4.1 seconds can stage its CLI session reference or queue its SQLite outcome. With the prior deferred quit and fast remaining disposals, the outcome drain, SQLite close and final state update could all finish by 4.3 seconds. The session can now reopen without the agent reference. The flush only sees already staged data (`libs/backend/agent-sdk/src/lib/session-metadata-store.ts:2879-2893`). This is a loss of pending work, with no evidence of corruption of committed SQLite rows.

Keep a hard exit cutoff, but let pending critical work use the available 500 ms even when the first flush is empty. Expose completion of agent staging and outcome drain to the deadline handler, flush again after staging within the remaining budget, and allow normal quit to win if it completes. Test an agent finishing between 4.0 and 4.5 seconds alongside the stalled-profile case.

**Moderate — Short limits can expire during the fixed flush allowance.** `apps/ptah-electron/src/activation/system-shutdown.ts:27-44,96-108`

For a 750 ms inhibitor and a successful 400 ms property read, the initial wait clamps to zero. A pending flush still gets 500 ms, placing exit at approximately 900 ms. Logind can already be tearing down the GPU process. If busctl fails on a host with a two-second limit, the five-second default similarly starts the flush two seconds too late.

Use a monotonic deadline and cap both the read and flush waits by remaining time after reserving exit headroom. Cache the host limit ahead of shutdown where possible, so a failed shutdown-time read can reuse it. Document the unknown-limit fallback as best effort. Test delayed reads, short limits and failed reads.

**Minor — The tests do not establish flush-before-exit ordering.** `apps/ptah-electron/src/activation/system-shutdown.spec.ts:59,135-149,165-180`

An implementation that starts the flush and exits immediately without awaiting it could pass the call-count assertions, including the hanging case. Use a controllable promise, assert no exit while pending, then resolve it and assert exit. For a hang, check immediately before and at the timeout. The injected immediate delay also bypasses the production parser, timeout and elapsed-time subtraction. Cover those separately with a mocked child process.

## Checks and limits

- The busctl property, unsigned 64-bit output format and microsecond conversion agree with [logind's inhibitor interface](https://www.freedesktop.org/wiki/Software/systemd/inhibit/). For five and thirty seconds, elapsed read time is subtracted correctly assuming a stable clock. Flush starts one second early. Forced exit follows zero to 500 ms later. The comment at `system-shutdown.ts:6` and decision D2 describe the flush start as the exit time.
- Fresh and already deferred quits arm the same timer once. A repeat signal cannot extend it. If normal disposal finishes at the deadline, the JS callbacks run serially. [Electron 44.4.3 Browser::Shutdown](https://raw.githubusercontent.com/electron/electron/v44.4.3/shell/browser/browser.cc) guards repeated shutdown, and the application guards repeated will-quit. I found no double-disposal defect when both paths finish together.
- The Linux and single-instance guards, listener ordering, sleep handling and ordinary quit path remain intact.
- Static review only. I did not run Jest, reproduce the private D-Bus probe, measure exit latency, verify persisted data after a forced exit, or perform a real shutdown. A blocked main loop or delayed signal delivery can consume the available margin before a JS timer runs.
