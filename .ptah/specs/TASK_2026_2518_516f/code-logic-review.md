# Code-Logic Review: Confirmed Device Slot (`TASK_2026_2518_516f`)

**Verdict: REVISE**

The core concurrency design—serializing `DeviceStore.confirmDevice` with `createDevice`/`revokeDevice`/`bumpEpoch` inside `StoreQueue`, bounding coalesced pre-confirmation frames with `PreAuthGate`, and closing newly revoked sockets via `persist()` → `onRevoked` → `RemoteClientHub.closeDevice`—closes the race that forced the revert of `6aae31598c`. However, there is one **Serious** UX/design defect in the 5-minute confirmation grace window that leaves the primary failed-save retry flow blocked with a misleading error, plus two **Moderate** findings (legacy device false-revocation risk due to 60 s `touch()` persistence throttling, and missing tests for buffered-frame failure/overflow and `onRevoked` write-failure boundaries) and three **Minor** polish items.

---

## Findings

### 1. [Serious] 5-minute confirmation grace leaves the failed-save retry flow blocked behind `"already-paired"`

- **Location:**
  - `libs/backend/remote-access/src/lib/store/device-store.ts:71-79`
  - `libs/backend/remote-access/src/lib/service/remote-access.service.ts:742-743`
  - `apps/ptah-electron/src/assets/remote-access/pair.js:60-61, 209-221`
  - `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.ts:387-388`
- **Evidence:**
  - `confirmationGraceMs` is set to `PAIRING.codeTtlDefaultSec * 1000` (`300_000` ms = 5 minutes). `hasBlockingDevice()` treats any unconfirmed record with `now - r.createdAt < 300_000` as blocking.
  - When a browser's `localStorage.setItem` fails after `POST /api/pair` returns 200 (the exact stranded-slot failure this task is fixing), `pair.js:60-61` immediately shows:
    > `"This browser did not save the sign-in. Allow site storage for this address, then ask for a new code."`
  - When the user enables site storage and asks for a new code seconds later, `RemoteAccessService.createPairingCode()` hits `if (this.devices.hasBlockingDevice()) return { ok: false, reason: 'already-paired' }`, and the desktop UI (`remote-access-pairing-panel.component.ts:388`) displays:
    > `"One device is already paired. Sign out all devices first to pair a new one."`
  - For the entire 5-minute retry window, the user is still stranded and told to sign out all devices, with no hint that waiting 5 minutes would clear the slot.
  - Conflating `PAIRING.codeTtlDefaultSec` with post-exchange confirmation grace is also conceptually mismatched: the pairing code is single-use and already consumed before `createDevice` runs (`pairing-code-manager.ts:95`). Once `POST /api/pair` returns 200, `pair.js:210-220` synchronously writes `localStorage` and immediately calls `window.location.replace('/')`, which opens WebSocket and sends `auth` within seconds. Moreover, no second `POST /api/pair` can even occur unless the desktop owner explicitly requests a new code, and `StoreQueue` serialization + `onRevoked` already make supersession race-free regardless of grace duration.
- **Concrete fix:**
  - Remove the 5-minute grace (`confirmationGraceMs = 0`, so any explicitly unconfirmed `confirmedAt === null` record never blocks `createPairingCode()` / `createDevice()` and is atomically superseded when the desktop owner explicitly issues and redeems a new code—while a normal pairing confirms on its first WS `auth` in <1 s and blocks thereafter).
  - If a short redirect grace is intentionally desired to protect a slow mobile redirect against accidental double-clicks, cap it to a short redirect window (e.g., `WS_LIMITS.authTimeoutMs` = 5 s or 10–15 s, not `PAIRING.codeTtlDefaultSec`), and document why; even then, zero grace is strictly cleaner with the existing `"One device is already paired..."` copy.

---

### 2. [Moderate] Legacy unused rule (`confirmedAt === undefined && lastSeenAt === createdAt`) can falsely revoke a real, in-use device

- **Location:**
  - `libs/backend/remote-access/src/lib/store/device-store.ts:72-79, 324-358`
  - `libs/backend/remote-access/src/lib/remote-access.constants.ts:47`
  - `libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.ts:70, 94`
- **Evidence:**
  - `replaceable()` (`device-store.ts:75-78`) classifies a legacy record (`confirmedAt === undefined`) as unused whenever `r.lastSeenAt === r.createdAt`.
  - However, `DeviceStore.touch()` is only called from `hub.activity(client)` inside `dispatchRemoteRpc()`—never on WebSocket authentication, never on `ping`/`pong`, never on `/api/session`, and never on `/api/upload`.
  - Furthermore, `touch()` throttles disk writes to `TOKENS.lastSeenSaveIntervalMs` (**60,000 ms** at `device-store.ts:350-353`).
  - Consequently, any real legacy device that paired, connected over WebSocket, sent initial RPCs within its first 60 seconds, and either restarted/upgraded PtahCode within 60 seconds or only passively watched streaming agent pushes/pings after the first 60 seconds still has `lastSeenAt === createdAt` on disk.
  - After upgrading to this build, if that device has not yet reconnected (so `confirmDevice` has not stamped `confirmedAt`) and `now - createdAt >= confirmationGraceMs`, `hasBlockingDevice()` returns `false` and a new pairing silently revokes that genuinely paired, previously used device.
- **Concrete fix:**
  - Treat legacy records with `confirmedAt === undefined` as confirmed/blocking (`const unused = r.confirmedAt === null;`) so an upgrade can never silently revoke a previously paired device. Any pre-existing stranded legacy record can still be cleared via the existing "Sign out all devices" action, while every device created going forward has explicit `confirmedAt: null` and gets the new behavior cleanly.

---

### 3. [Moderate] Missing tests for buffered RPC failure/overflow during pending confirmation and `onRevoked` write-failure boundaries

- **Location:**
  - `libs/backend/remote-access/src/lib/ws/ws-host.spec.ts:128-137, 207-215`
  - `libs/backend/remote-access/src/lib/store/device-store.spec.ts:67-124`
- **Evidence:**
  - `ws-host.spec.ts:207` (`parses coalesced auth and RPC in order at exactly 4096 bytes`) exercises the happy path with an already-resolved `confirmDevice` mock, and `ws-host.spec.ts:128` only tests `confirmDevice` rejection with no trailing RPCs. There is no test holding `confirmDevice` pending (deferred promise) to prove:
    1. buffered RPCs are **not** dispatched before `confirmDevice` resolves,
    2. buffered RPCs are **dropped** (never dispatched) when `confirmDevice` returns `{ ok: false, reason: 'revoked' }`, rejects, or when `hub.closeAll(...)` fires while confirmation is pending,
    3. exceeding `WS_LIMITS.preAuthRawBytes` (4096 bytes) while confirmation is pending closes with `1009` and never admits or dispatches buffered frames,
    4. an existing live same-device socket remains untouched when a replacement handshake's `confirmDevice` rejects or returns `revoked`.
  - `device-store.spec.ts` does not assert `onRevoked` directly for `before-rename` write failure (must NOT fire) vs `after-rename` write failure (must fire for a superseded record, must NOT fire for the newly `created` record).
- **Concrete fix:**
  - Add focused tests in `ws-host.spec.ts` using a deferred `confirmDevice` promise covering pending-frame gating, drop on revoke/reject/`closeAll`, pre-auth byte overflow while pending, and same-device takeover preservation on confirm failure.
  - Add a test in `device-store.spec.ts` spying on `onRevoked` across `before-rename` and `after-rename` write failures (including superseding a replaceable record).

---

### 4. [Minor] `ws-host.ts` confirmation `.catch` can TCP-RST an already-initiated graceful close

- **Location:** `libs/backend/remote-access/src/lib/ws/ws-host.ts:174-177`
- **Evidence:**
  - If `disable()` / `observeFunnel()` / `closeNow()` initiates `client.close(4410, ...)` while `confirmDevice` is in flight, `RemoteClient.close` queues the WebSocket close frame with a 2 s `closeGraceMs` flush timer and sets `client.closing = true`.
  - If `confirmDevice` simultaneously rejects (e.g., disk I/O error), `.catch(() => { client.terminate(); })` calls `client.terminate()`, which does not check `client.closing` (`remote-client.ts:152-155`) and immediately calls `socket.terminate()` (TCP RST), potentially cutting off the 4410 close frame before the browser receives it.
- **Concrete fix:**
  - Guard with `if (!client.closing) client.terminate();` in `ws-host.ts:176`.

---

### 5. [Minor] Refactored `.catch` in `ws-host.ts` `dispatch` helper lacks a `// degradation-audit:` comment

- **Location:** `libs/backend/remote-access/src/lib/ws/ws-host.ts:103-107`
- **Evidence:**
  - The diff extracts `dispatchRemoteRpc(...).catch(() => client.terminate())` into `const dispatch = ...` at lines 103–107 without a `// degradation-audit:` comment, whereas the sibling `.catch` at lines 174–177 has one. (`tools/degradation-audit/check-degradation.ts` does not flag `client.terminate()` because it is neither empty nor a literal sentinel, so CI will pass, but annotating it keeps all touched catches uniform.)
- **Concrete fix:**
  - Add `// degradation-audit: reported - an unexpected RPC dispatch failure terminates this socket.` above or inside the `.catch` at `ws-host.ts:104`.

---

### 6. [Minor] `RemoteClientHub` types `confirmDevice` as optional (`Partial`), deferring missing wiring to a runtime throw

- **Location:** `libs/backend/remote-access/src/lib/ws/remote-client-hub.ts:45-46, 74-76`
- **Evidence:**
  - `RemoteClientHub`'s constructor accepts `Pick<DeviceStore, 'touch'> & Partial<Pick<DeviceStore, 'confirmDevice'>>` and throws `Error('Device confirmation unavailable')` at runtime inside `confirmAndAuthenticate`. Production (`remote-access.service.ts:176`) always passes `DeviceStore`, so this only exists to avoid updating two unit-test stubs (`remote-client-hub.spec.ts:21`, `remote-rpc-dispatch.spec.ts:38`).
- **Concrete fix:**
  - Require `Pick<DeviceStore, 'touch' | 'confirmDevice'>` on `RemoteClientHub` (updating the two spec stubs) so missing `confirmDevice` wiring is a compile-time error rather than a runtime handshake failure.

---

## Checklist Verification Summary

1. **Interleavings (`verify` → `confirmDevice` → `authenticate` → `send(ok)`):**
   - **Pass (with Minor #4):** `confirmDevice` runs inside `DeviceStore`'s `StoreQueue` and re-verifies readability, `canAdmit()`, device existence, `revokedAt`, `credentialEpoch`, and `live(record, now)` before persisting `confirmedAt`.
   - `login` vs `createDevice`: serialized in `StoreQueue`; whichever runs first wins cleanly.
   - `login` vs `revokeDevice`: if `revokeDevice` runs first, `confirmDevice` returns `revoked`; if `confirmDevice` runs first, Promise microtask FIFO order ensures `confirmAndAuthenticate` resumes and adds `client` to `hub.live` before `revokeDevice` executes its `StoreQueue` turn (which also awaits `savePrivateJson`), so `persist()` → `onRevoked(id)` → `hub.closeDevice(id)` closes the live socket with `(4401, 'revoked')`.
   - `login` vs `bumpEpoch`/sign-out/`disable`/`observeFunnel`/`closeNow`: all call `hub.closeAll(...)` synchronously (closing both `pending` and `live` clients and deleting them from `this.pending`), and `admission.revoke` synchronously sets `canAdmit() === false` before queuing `bumpEpoch`. Even if `confirmDevice` was mid-write, `hub.authenticate`'s `if (!this.clearPending(client)) return false` prevents admission.
2. **Buffered frames during confirmation:**
   - **Pass (with Moderate #3 test gap):** Bounded by `PreAuthGate` (`4096` raw bytes) until after `confirmAndAuthenticate` and `client.send(ok)` succeed; overflow detaches `client` via `1009` so `authenticate` returns `false`; failure/rejection drops `pending` without dispatching; `auth:ok` is always sent before `pending` is flushed, and a bad earlier frame in `pending` closes the client so later frames short-circuit in `dispatchRemoteRpc`'s `canDeliver()` check.
3. **`onRevoked` inside `persist()`:**
   - **Pass (with Moderate #3 test gap):** Every sign-out / `disable` / `observeFunnel` / `closeNow` / `exposure.withdraw` path calls `hub.closeAll(...)` synchronously before `bumpEpoch`, emptying `hub.live` with the intended code/reason (`4410 disabled/funnel/quit` or `4401 revoked`) before `persist()` runs. `onRevoked` is not called for `created` (absent from `previous.devices` and `revokedAt === null` during the loop) and is not called on `before-rename` write failures.
4. **Legacy rule:** **Moderate finding #2** (see above).
5. **Pairing UX & 5-minute grace:** **Serious finding #1** (see above). Also note `getStatus().counts.pairedDevices` (`remote-access.service.ts:260`) still uses `liveRecordCount()`, which keeps `classifyLoad` / `exposure-monitor` trust checks unchanged, though an expired-grace unconfirmed record will still show `1 paired` until replaced or expired.
6. **`// degradation-audit:` comments & unrelated catches:**
   - **Pass (with Minor #5):** All 9 annotated catches in `remote-access.service.ts` and 1 in `remote-client-hub.ts` have valid `// degradation-audit:` syntax and zero behavior change.
7. **Tests & focused verification runs:**
   - Executed `npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (6 suites): **6/6 suites passed, 131/131 tests passed** (15.6 s).
   - Executed `npx tsc --noEmit` on `tsconfig.lib.json` and `tsconfig.spec.json`: **exit 0** for both.
   - Executed `npx eslint` on all 7 changed files: **0 errors, 1 warning** (`remote-access.service.ts` 765 lines vs `max-lines` 700, pre-existing).
   - The integration race tests (`remote-access-host.integration.spec.ts:267-329`) genuinely exercise `StoreQueue` serialization after `verify()` and are not tautological; see **Moderate #3** for remaining unit-test gaps.
