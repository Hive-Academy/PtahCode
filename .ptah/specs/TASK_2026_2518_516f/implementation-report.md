# Confirmed device slot

## Changed files

- `libs/backend/remote-access/src/lib/store/device-store.ts`
- `libs/backend/remote-access/src/lib/ws/remote-client-hub.ts`
- `libs/backend/remote-access/src/lib/ws/ws-host.ts`
- `libs/backend/remote-access/src/lib/service/remote-access.service.ts`
- `libs/backend/remote-access/src/lib/store/device-store.spec.ts`
- `libs/backend/remote-access/src/lib/ws/ws-host.spec.ts`
- `libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts`
- `.ptah/specs/TASK_2026_2518_516f/implementation-report.md` (this report)

## Design

WsHost checks the token, origin and listener and prepares startup configuration before takeover. RemoteClientHub awaits DeviceStore.confirmDevice in the same StoreQueue used by createDevice. Confirmation checks readability, admission, device existence, revocation, epoch and expiry again. It persists the first confirmation timestamp before admitting the client and sending auth:ok. Reconnects preserve the timestamp. The pre-auth byte limit bounds coalesced RPCs waiting for confirmation. A failed write terminates the handshake.

RemoteAccessService.createPairingCode preserves the already-paired response for blocking records. DeviceStore repeats the check inside the queue. A confirmed live record blocks pairing. A new record starts with confirmedAt null and blocks for the default pairing-code TTL of 300 seconds. At or beyond that boundary, creation stamps revokedAt on stale unconfirmed records and saves the replacement in the same atomic write. Live counts used by trust checks remain unchanged.

Legacy files can omit confirmedAt. Creation sets lastSeenAt equal to createdAt, so only a strictly later lastSeenAt proves use on those records. An unrecorded or same-millisecond touch is indistinguishable from no use. Explicit null requires WebSocket confirmation.

If confirmation wins, replacement throws DeviceLimitError. If replacement wins, confirmation returns revoked and the socket closes with 4401 before admission. The service routes committed revocations through RemoteClientHub.closeDevice, including supersession, revokeDevice, bumpEpoch and post-rename sync failures. Sign-out retains its immediate closeAll path. Same-device takeover retains 4411. No browser, frame or loopback binding changes.

## Added tests

- protects a new device until the grace boundary then atomically replaces it
- persists first confirmation and keeps the slot across reconnect and restart
- loads legacy records and protects only prior use, touched=false / true
- rejects confirmation after expiry or a queued epoch change
- never admits a client when confirmation persistence fails
- serializes first WebSocket login against replacement, loginFirst=false / true (also checks direct revocation of the winning login)
- replaces after grace, closes a stale socket and refuses the superseded token (simulates the withdrawn behavior by bypassing confirmation once)

## Final focused checks

- Jest passed 131/131 tests across 6/6 suites, 0 snapshots, 30.18 seconds. Node emitted a module-loading warning for jest.config.ts before Jest ran.
- TypeScript passed both projects, exit 0 for each.
- ESLint exited 0 for seven files with 0 errors and 1 max-lines warning in remote-access.service.ts (765 lines against 700). The module-boundary rule skipped all seven files because no cached project graph was available.

```sh
npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-access/src/lib/store/device-store.spec.ts libs/backend/remote-access/src/lib/ws/remote-client-hub.spec.ts libs/backend/remote-access/src/lib/ws/ws-host.spec.ts libs/backend/remote-access/src/lib/service/remote-access.service.spec.ts libs/backend/remote-access/src/lib/remote-access.constants.spec.ts libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts
npx tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/remote-access/tsconfig.spec.json
npx eslint libs/backend/remote-access/src/lib/store/device-store.ts libs/backend/remote-access/src/lib/ws/remote-client-hub.ts libs/backend/remote-access/src/lib/ws/ws-host.ts libs/backend/remote-access/src/lib/service/remote-access.service.ts libs/backend/remote-access/src/lib/store/device-store.spec.ts libs/backend/remote-access/src/lib/ws/ws-host.spec.ts libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts
```
