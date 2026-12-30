# Context

BUGFIX, Partial. Coordinator wrote the change (one new file plus wiring); review is independent.

## Symptom

Ubuntu shows "PtahCode has closed unexpectedly" (SIGTRAP) after login. The report is from the
previous power-off, not from the start of the app. Between 2026-12-10 and 2026-12-30 the journal has
15 `GPU process isn't usable. Goodbye.` aborts; 12 are at a power-off or reboot.

## Root cause

- Electron 44.4.3 `lib/browser/api/power-monitor.ts` calls
  `setListeningForShutdown(listenerCount('shutdown') > 0)` inside `once('newListener')`. Node emits
  `newListener` before it adds the listener, so a first `shutdown` listener counts as 0.
- `close-initiator-logger.ts` registers `shutdown` as the first `powerMonitor` listener. Electron
  takes no logind delay lock and never emits `shutdown`.
- A probe app on 44.4.3 confirms it with `systemd-inhibit --list`: no lock when `shutdown` is the
  first listener, a lock when `resume` is registered before it.
- Even with the event, nothing called `app.quit()`.

## Decisions

- D1 Linux only. macOS behavior is unchanged.
- D2 No forced exit at a deadline. The logind limit is 5 s by default and 30 s on Ubuntu with
  unattended-upgrades; 23 logged quits took at most 3.2 s. A fixed deadline would cut cleanup short
  where more time is available.
- D3 Do not call `app.quit()` when `will-quit` has started: the second call ends a deferred quit early.

## Out of scope

- Three GPU aborts without a shutdown (Dec 18 19:45 and 19:46, Dec 20 01:11).
- Process traps on Dec 14 22:21 and Dec 29 03:20 (Display window renderer).

## Evidence

A probe app on Electron 44.4.3 ran the compiled `system-shutdown.ts` and `close-initiator-logger.ts`
with a deferred `will-quit` of 1.5 s, against a fake `login1` service on a private D-Bus:

| Case                       | Shutdown lock | Result                                        |
| -------------------------- | ------------- | --------------------------------------------- |
| Old wiring                 | none          | `GPU process isn't usable. Goodbye.`, SIGTRAP |
| With the fix               | held          | cleanup complete, lock released, exit code 0  |
| With the fix, quit running | held          | the running cleanup completes, exit code 0    |

Not run: a real power-off with a packaged build.

## Review

Implementer family: Claude. Reviewer: Codex, `review.md`.
