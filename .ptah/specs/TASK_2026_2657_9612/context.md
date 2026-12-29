# Reconnect the remote client after the desktop restarts

Part of the remote continuity program (TASK_2026_2647_a572). Follows its first part (wake probe).

## Problem
When the Ptah desktop app quits, the host closes every remote socket with code 4410 and reason
`quit`. The browser bridge treated every 4410 as "remote access is off": the page stopped on a
Retry screen and never reconnected. After the app started again the page stayed stopped. A device
paired on the same computer (loopback origin) is signed out by a restart (the host revokes stale
loopback devices on the next listener start); a device paired over the tailnet keeps working.

## Decisions
- The host stays as it is: tokens, device check, epoch, listener binding and the loopback revoke.
- 4410 with reason `quit` reconnects through the normal outage path (backoff, session check,
  10-minute limit, wake handling). Other 4410 reasons (`disabled`, `funnel`) keep the stop and Retry.
- State `restarting`: "Ptah on your computer is closed or restarting". It names the computer app, not a
  security event, and has no button.
- After a quit, a 401 `revoked` on a loopback hostname opens `/pair?reason=restarted` (calm text). A
  tailnet origin, or a revoke without a quit, keeps `reason=revoked`. The quit flag is kept in the tab
  (sessionStorage) so it survives a reload, and is cleared on `auth:ok`.
- The pair page accepts only known reasons. `restarted` is a page-only reason. An unknown value shows
  the neutral text and is never printed.
- Wake windows after the 10-minute limit: each real wake (tab becomes visible, `online`, `pageshow`,
  `resume`, and `focus` after the page was hidden, blurred or frozen) starts a new bounded 10 s window,
  also after an unsuccessful one. Guards: only while the page is visible, one window at a time, at least
  15 s between two window starts, no window after a definite stop (remote access off, revoked, signed
  out, opened elsewhere, too many tabs). Inside a window a wake still reconnects at once, as before.
- An abrupt close (crash, power loss, installer kill) sends no frame. A tailnet device reconnects like
  after a quit. A loopback device then sees the normal "Signed out from the desktop" text.
- No in-app updater exists (no `autoUpdater` or `quitAndInstall` in the app or libs): an update restart
  goes through a normal quit or an installer kill.

## Details added by review
- The quit flag stores the quit time. It counts as a restart for 30 minutes; later, a loopback revoke
  keeps the plain "revoked" text. A stop for remote access off, too many tabs or another tab clears it.
  The outage-limit stop keeps it, so Retry or a wake window still shows the restart text.
- After a quit, a 403 from the session check (the host listens but has not verified its tailnet
  address yet) counts as unreachable for 3 minutes from the first 403 in a row, then the page stops
  with "address not allowed".
- A real wake that only the 15 s gap denied is replayed once when the gap ends (one timer, cleared on
  stops, auth:ok and freeze). A backward clock step does not block a window.

## Tests
- `bridge.spec.ts`: describes `host restart (quit close)` and `wake windows after the 10-minute limit`
  (written red first), `pair.spec.ts` (reason banner). Older tests that pinned one window now say
  "within 15 s of the window start".
- Host side: the existing integration specs H5 (4410 quit closes authenticated sockets) and H9 (after a
  restart the loopback token is refused, the tailnet token gets 200 and logs in) are enough; no new host test.
- Electron e2e with a relaunched host: not run. The continuity harness already has a `host-restart`
  case; its acceptance values are not written for this behaviour yet.
- Visual check in Chromium with a simulated socket: restart overlay and pair banner, both colour
  schemes, desktop and phone width.

## Not tested
A real phone over Tailscale.

## Follow-ups (low)
- The restart text also covers a reconnect where `/api/session` answers 200 but the upgrade fails.
- Crash, kill or update restart sends no quit close: a loopback device then sees "Signed out from the desktop".
- Inside a wake window, repeated wakes each reconnect at once (existing behaviour, bounded by 250 ms
  wake coalescing and the 10 s window).
- A focus after sleep with no earlier blur, hide, freeze or online event does not start a window.
