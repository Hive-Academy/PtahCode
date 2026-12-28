# PR A1 Report: Wake Probe

## Files changed

- `libs/backend/remote-access/src/lib/remote-access.constants.ts`
- `libs/backend/remote-access/src/lib/remote-access.constants.spec.ts`
- `libs/backend/remote-access/src/lib/ws/frames.ts`
- `libs/backend/remote-access/src/lib/ws/frames.spec.ts`
- `libs/backend/remote-access/src/lib/ws/remote-client.ts`
- `libs/backend/remote-access/src/lib/ws/remote-client.spec.ts`
- `libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.ts`
- `libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.spec.ts`
- `libs/backend/remote-access/src/lib/ws/remote-client-hub.spec.ts`
- `libs/backend/remote-access/src/lib/ws/ws-host.ts`
- `libs/backend/remote-access/src/lib/ws/ws-host.spec.ts`
- `apps/ptah-electron/src/assets/remote-access/bridge.js`
- `apps/ptah-electron/src/remote-access/browser/bridge.spec.ts`
- `apps/ptah-electron/src/remote-access/browser/asset-parity.spec.ts`

## Behavior implemented

### Host (`libs/backend/remote-access`)

- `WsHost` adds `features: ['ping']` (`REMOTE_PING.feature`) to `auth:ok`.
- `frames.ts` adds `RemotePingFrameSchema` (strict `{ type: 'remote:ping', id }` where `id` is a positive safe integer), `RemotePongFrame` (`{ type: 'remote:pong', id }`), and optional `features?: string[]` on `AuthOkFrame`.
- `remote-access.constants.ts` adds `REMOTE_PING` with `feature`, `hostRateLimitMs` (`1000`), and the bridge timing limits.
- `dispatchRemoteRpc` checks `client.canDeliver()`, validates `remote:ping` before RPC routing, checks `client.allowWakePing()` (at most 1 pong per second per client on `RemoteClient`), and replies through `client.send({ type: 'remote:pong', id })`.
- The host ignores malformed and rate-limited `remote:ping` frames without closing the socket, never broadcasts pongs through `hub.deliver`, never calls `hub.activity`, never touches `lastSeenAt` or the 14-day idle deadline, and never resets `pingSentAt` (the 30 s protocol heartbeat).
- Before auth, `remote:ping` fails `AuthFrameSchema` and closes with `4401` (`auth-required`) with no pong.

### Browser bridge (`apps/ptah-electron/src/assets/remote-access/bridge.js`)

- Repeats `FRAME_TYPES.ping`, `FRAME_TYPES.pong`, and `REMOTE_PING` limits (verified by `asset-parity.spec.ts`).
- Routes `visibilitychange`, `pageshow`, `online`, `window` `focus`, and `document` `resume` to one `onWake` handler. Ignores `visibilityState === 'hidden'` wakes without consuming the burst window, and coalesces bursts for `250 ms` on the leading edge.
- Probes only an authenticated `OPEN` socket whose current `auth:ok.features` contains `'ping'`. Leaves `CONNECTING`, pre-auth, `CLOSING`, and old-host sockets alone. With no socket, calls `reconnectNow()` once per burst, keeping all stops, close codes, the 10-minute outage limit, and the single 10-second wake window.
- Enforces at most one probe in flight and at least `1.25 s` between sends. Arms a socket-bound timer for `clamp(4 s, 3 * lastRttMs, 8 s)` (`5 s` initially).
- Clears the active probe deadline on any valid inbound frame on that socket, consumes `remote:pong` locally, and updates `lastRttMs` only when `{ type: 'remote:pong', id }` is a strict object matching the most recent unmatched probe id on that socket.
- On probe timeout or send failure, rechecks socket identity and state, detaches `socket = null` first, fails pending RPC calls with `Remote connection lost`, closes the old socket best effort, starts outage accounting (`noteOutage()`), and connects immediately at `attempt = 0` without calling `/api/session`.
- Enforces a `30 s` storm-guard cooldown after a fast probe reconnect (kept across `auth:ok`): further probe failures within `30 s` go through `scheduleReconnect()` (jittered 1–30 s backoff), and wake events cannot bypass that backoff timer or in-flight session check.
- On `document` `freeze`, cancels probes and session checks, clears timers (`retryTimer`, `countdownTimer`, `outageTimer`), forgets `lastRttMs`, fails pending calls, detaches `socket = null`, and closes with code `1000`. On `resume`, re-arms or enforces elapsed outage limits (`ensureOutageTimer()` / `reconnectNow()`) and wakes once.
- Reads `document.wasDiscarded === true` at start without logging. Keeps DOM writes to `textContent` and attributes only, keeps the device token only in `auth` and `Authorization` headers, and keeps the existing overlay UI unchanged.

## Verification results

### Bridge Jest specs (`a1-bridge`)

Command:
`node scripts/verify.mjs --exec --task a1-bridge -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/remote-access/browser/bridge.spec.ts apps/ptah-electron/src/remote-access/browser/asset-parity.spec.ts`

```text
PASS ptah-electron apps/ptah-electron/src/remote-access/browser/asset-parity.spec.ts
PASS ptah-electron apps/ptah-electron/src/remote-access/browser/bridge.spec.ts

Test Suites: 2 passed, 2 total
Tests:       124 passed, 124 total
```

### Host Jest specs (`a1-host`)

Command:
`node scripts/verify.mjs --exec --task a1-host -- npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-access/src/lib/ws/frames.spec.ts libs/backend/remote-access/src/lib/ws/ws-host.spec.ts libs/backend/remote-access/src/lib/ws/remote-client.spec.ts libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.spec.ts libs/backend/remote-access/src/lib/ws/remote-client-hub.spec.ts libs/backend/remote-access/src/lib/remote-access.constants.spec.ts`

```text
PASS remote-access libs/backend/remote-access/src/lib/ws/ws-host.spec.ts (9.65 s)
PASS remote-access libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.spec.ts
PASS remote-access libs/backend/remote-access/src/lib/ws/remote-client-hub.spec.ts
PASS remote-access libs/backend/remote-access/src/lib/ws/frames.spec.ts
PASS remote-access libs/backend/remote-access/src/lib/remote-access.constants.spec.ts
PASS remote-access libs/backend/remote-access/src/lib/ws/remote-client.spec.ts

Test Suites: 6 passed, 6 total
Tests:       60 passed, 60 total
```

### TypeScript and ESLint

- `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json` — passed (exit 0).
- `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.spec.json` — passed (exit 0).
- `npx eslint` on all 14 changed files — passed (exit 0, 0 errors, 0 warnings).

## Not run (out of lane scope)

- Full Electron app build, `npm run verify`, `nx` workspace targets, and the `apps/ptah-electron-e2e` harness were not run because the lane rules forbid builds, workspace-wide targets, Electron launches, and e2e runs.

## Review fixes

### Files changed

- `apps/ptah-electron/src/assets/remote-access/bridge.js`
- `apps/ptah-electron/src/remote-access/browser/bridge.spec.ts`
- `apps/ptah-electron/src/remote-access/register-remote-access.spec.ts` (new)
- `.ptah/specs/TASK_2026_2647_a572/a1-report.md`

### Fixes applied

1. **Freeze close delivery (`bridge.spec.ts`)**: `FakeSocket.close(code = 1000, reason = '')` now sets `readyState = 3` and emits a `close` event with `{ code, reason }`. The freeze test asserts `FakeSocket.instances` stays at `1` right after `freeze` and after `20 s`, then opens one new socket after `resume`. All existing tests pass with active `FakeSocket.close`.
2. **Two-tab continuity test (`bridge.spec.ts`)**: Added a two-tab test with shared `localStorage` and separate `document` / `sessionStorage`. When tab B authenticates, tab A stops on `4411` (`Opened on another tab or device`), ignores `focus`, `resume`, `visibilitychange`, `pageshow`, and `online`, and tab B stays live. A second flow verifies that resuming a frozen tab takes the slot once and leaves the other tab stopped on `4411` without a loop until explicit `Retry`.
3. **Owner ID deferred**: The page owner ID in origin storage remains deferred per instruction (no change to `bridge.js`).
4. **4 s timeout floor test (`bridge.spec.ts`)**: Added a test where a `1000 ms` pong sets `lastRttMs = 1000`, and the next probe stays on the same socket at `3999 ms` and reconnects at `4000 ms`.
5. **Clear probe deadline before parsing (`bridge.js`, `bridge.spec.ts`)**: Moved `clearProbeDeadline()` to the start of `onSocketMessage(event)` before type, `JSON.parse`, and object checks. Added a test verifying that both a non-JSON text frame and a binary `ArrayBuffer` frame clear the probe deadline.
6. **Packaged gate in `wireRemoteAccess` (`register-remote-access.spec.ts`)**: Added unit tests mocking `electron` `app.isPackaged` to verify `wireRemoteAccess` does not install `globalThis.__ptahE2eRemotePush` when `app.isPackaged` is `true` even with `PTAH_E2E=1` and `PTAH_E2E_REMOTE_PUSH=1`, and installs it only when `app.isPackaged` is `false` with both flags set to `'1'`.

### Verification results after review fixes

Command:
`node scripts/verify.mjs --exec --task a1-bridge -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/remote-access/browser/bridge.spec.ts apps/ptah-electron/src/remote-access/browser/asset-parity.spec.ts apps/ptah-electron/src/remote-access/register-remote-access.spec.ts apps/ptah-electron/src/remote-access/e2e-remote-push-hook.spec.ts`

```text
PASS ptah-electron apps/ptah-electron/src/remote-access/browser/bridge.spec.ts
PASS ptah-electron apps/ptah-electron/src/remote-access/register-remote-access.spec.ts
PASS ptah-electron apps/ptah-electron/src/remote-access/browser/asset-parity.spec.ts
PASS ptah-electron apps/ptah-electron/src/remote-access/e2e-remote-push-hook.spec.ts

Test Suites: 4 passed, 4 total
Tests:       136 passed, 136 total
```

- `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json` — passed (exit 0).
- `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.spec.json` — passed (exit 0).
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — passed (exit 0).
- `npx eslint apps/ptah-electron/src/assets/remote-access/bridge.js apps/ptah-electron/src/remote-access/browser/bridge.spec.ts apps/ptah-electron/src/remote-access/register-remote-access.spec.ts` — passed (exit 0, 0 errors, 0 warnings).
