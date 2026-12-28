# A1 code review · Probe on wake

Independent review of the uncommitted A1 diff in this worktree. Scope: `bridge.js`, host ping files and specs, `register-remote-access.ts`, and the new e2e push hook. `apps/ptah-electron-e2e/**` is out of scope.

Spec: `design-continuity.md` section A1 and Amendments 6; `security-review.md` section 3; `a1-report.md`.

## Checks that passed

The host answers `remote:ping` only after auth. Pre-auth ping closes `4401` and sends no pong (`ws-host.ts:118-121`, `ws-host.spec.ts:406-412`). Post-auth dispatch checks `canDeliver()`, validates a strict `{ type, id }`, rate-limits to one pong per second, and replies through `client.send` (`remote-rpc-dispatch.ts:54-69`). Malformed and excess probes call `logDrop` and leave the socket open. The ping path does not call `hub.activity`, does not touch `lastSeenAt`, and does not reset `pingSentAt`. The idle test still expires at 14 days while probes continue (`remote-client-hub.spec.ts:102-124`). `auth:ok` advertises `features: ['ping']`.

The bridge probes only an authenticated OPEN socket whose `auth:ok.features` contains `ping`. An old host keeps the prior wake path: an OPEN socket stays, and a missing socket still uses `reconnectNow()`. Hidden wakes do not consume the 250 ms burst. One probe is in flight. Sends wait 1.25 s. Any parsed inbound object clears the deadline. A matching pong id updates RTT even after another frame arrived first. Timeout detaches, fails pending calls, skips `/api/session`, and reconnects at attempt 0. A second probe failure inside 30 s uses jittered backoff. Wakes cannot skip that backoff while `retryTimer` or a session check is live. The cooldown survives `auth:ok`. Freeze detaches, forgets RTT, and closes `1000`. Resume applies the 10-minute outage limit and the single 10 s wake window. A 4411 stop ignores focus, resume, pageshow, visibility, and online.

DOM writes in the changed overlay path still use `textContent` and attributes. The token still leaves only in the auth frame and `Authorization`. `asset-parity.spec.ts` pins `FRAME_TYPES.ping` / `pong` and every `REMOTE_PING` field that `bridge.js` repeats. `hostRateLimitMs` stays host-only.

The push hook installs only when `isPackaged === false`, `PTAH_E2E === '1'`, and `PTAH_E2E_REMOTE_PUSH === '1'` (`e2e-remote-push-hook.ts:21-25`). `wireRemoteAccess` passes `app.isPackaged` (`register-remote-access.ts:47`). A packaged build cannot enable the hook through env flags.

Focused Jest, verify lock:

- Electron: `bridge.spec.ts`, `asset-parity.spec.ts`, `e2e-remote-push-hook.spec.ts` — 3 suites, 131 tests, pass.
- Host: frames, ws-host, remote-client, remote-rpc-dispatch, remote-client-hub, constants — 6 suites, 60 tests, pass.

`ptah_get_diagnostics` did not finish. This review did not re-run `tsc`.

## Findings

### Major

1. **Freeze test does not deliver the close event.**  
   `apps/ptah-electron/src/remote-access/browser/bridge.spec.ts:52-54`, `:726-733`, `:1852-1881`.  
   `FakeSocket.close()` is a no-op and never fires `close`. An authenticated `1000` close reconnects (`bridge.spec.ts:726-733`). The freeze test only spies `close(1000)` and then waits 20 s. Production `onFreeze` sets `socket = null` before `ws.close(1000)` (`bridge.js:1270-1278`), so a real close event is ignored. If that order reversed, the browser would treat freeze as an authenticated `1000` drop and reconnect at once. The current test would still pass.  
   **Fix:** after freeze, call `sock1.serverClose(1000)` and expect one socket until resume. Also make `FakeSocket.close` emit `close` with the given code, or document why freeze tests must call `serverClose`.

### Minor

2. **No two-tab test.**  
   Design A1 checks: open a second tab, resume the first, expect no takeover loop. The suite covers 4411 stop and no reconnect on focus (`bridge.spec.ts:1929-1940`) in one page. It never loads two bridges that share storage.  
   **Fix:** add a two-page test. Tab B auth must leave tab A stopped on 4411. Focus and resume on A must open no socket. Resume of A after freeze may take the slot once. B must stay stopped until Retry.

3. **A1 item 6 owner id is absent.**  
   `design-continuity.md` A1 step 6 asks for a page owner id in origin storage, a recheck before automatic reconnect after freeze, and a discarded-tab claim. `bridge.js:1461-1463` reads `document.wasDiscarded` and does nothing. Live tabs still stop on 4411, so a focus loop does not start. A discarded tab reloads and connects as a new page.  
   **Fix:** record that owner-id storage is deferred, or store the id and refuse automatic reconnect when another page holds the claim.

4. **The 4 s timeout floor is untested.**  
   `bridge.js:1171-1177`. The RTT test uses a 3000 ms sample, so the next deadline is 8 s (`bridge.spec.ts:1706-1745`). A 1000 ms sample must clamp `3 × RTT` to 4000 ms.  
   **Fix:** after a 1000 ms pong, send the next probe, expect no reconnect at 3999 ms, and expect one reconnect at 4000 ms.

5. **A non-text or invalid JSON message does not clear the probe deadline.**  
   `bridge.js:563-578`. Spec A1 step 3: any inbound frame on that socket clears the deadline. `onSocketMessage` returns before `clearProbeDeadline()` when `event.data` is not a string, JSON parse fails, or the value is not an object. This host sends text JSON, so the risk is low. A live socket that delivered a bad frame could still hit the probe timeout and reconnect.  
   **Fix:** clear the deadline for every `message` event on the current socket, then parse.

6. **`wireRemoteAccess` does not assert the packaged gate.**  
   `register-remote-access.ts:47`. Hook unit tests cover `shouldInstallE2eRemotePushHook`. No test proves `wireRemoteAccess` passes `app.isPackaged`. The Electron mock sets `isPackaged: false`.  
   **Fix:** in a `wireRemoteAccess` test, set `app.isPackaged` true with both env flags and expect `__ptahE2eRemotePush` to stay unset.

## Verdict

**APPROVE WITH CHANGES**

The wake-probe state machine, host pong rules, mixed-version path, storm cooldown, freeze/resume, outage window, and 4411 stop match the A1 spec in the code that this review read. No blocker is open. Change 1 before merge so a freeze regression cannot pass the suite. Changes 2–6 are follow-up tests and small hardening.
