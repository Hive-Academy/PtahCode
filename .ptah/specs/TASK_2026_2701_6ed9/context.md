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
- D2 (changed after review) End a quit that is still running 500 ms before the logind limit: flush the
  session metadata (250 ms budget), then exit. The first version had no deadline because 23 logged
  quits took at most 3.2 s, but a stalled browser profile close can take 15 s. The limit is read from
  logind at start-up (5 s by default, 30 s on Ubuntu with unattended-upgrades), so a host with more
  time keeps it. The window is short on purpose: the normal quit keeps work that finishes late.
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

After the review fix, the same setup also gave: a stalled 15 s cleanup with a 5 s limit exits with
code 0 after 4.5 s, following a last metadata flush; a 7 s cleanup with a 10 s limit completes.

Not run: a real power-off with a packaged build.

## Review

Implementer family: Claude. Reviewer: Codex. `review.md` and `review-2.md` asked for changes to the
deadline; both are fixed. `review-3.md` approves `5b5d28519c`.

Follow-ups from the review, not done here: assert that the limit is read once and before the signal;
refresh the limit if it changes while the app runs.
