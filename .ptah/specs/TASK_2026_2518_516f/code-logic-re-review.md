# Code-Logic Re-Review: Confirmed Device Slot (`TASK_2026_2518_516f`)

**Verdict: APPROVE**

All six findings from `code-logic-review.md` are properly resolved, the zero-grace policy introduces no new concurrency or self-supersession races, the docs page matches the implemented behavior, and the new unit and integration tests genuinely prove the race, failure-boundary, and framing invariants.

---

## Resolution of Prior Findings

1. **Finding #1 [Serious] — Zero confirmation grace & immediate retry: Fixed**
   - `libs/backend/remote-access/src/lib/store/device-store.ts:140-144, 253, 273-277`: Removed `confirmationGraceMs` and timestamp math. `hasBlockingDevice()` checks `this.live(r, now) && r.confirmedAt !== null`; `createDevice()` revokes only `this.live(r, now) && r.confirmedAt === null` atomically with inserting the new record.
   - `libs/backend/remote-access/src/lib/service/remote-access.service.ts:742-743`: `createPairingCode()` delegates to `this.devices.hasBlockingDevice()`, so a failed browser storage save can be retried immediately without hitting `"already-paired"`.
   - `apps/ptah-docs/src/content/docs/workspace/remote-browser-access.md:54, 87`: Updated to document that a device that paired but never connected does not hold the pairing slot.

2. **Finding #2 [Moderate] — Legacy record protection (`confirmedAt === undefined`): Fixed**
   - `libs/backend/remote-access/src/lib/store/device-store.ts:36-38, 142, 158, 274`: Schema comment updated; strict `!== null` / `=== null` ensures omitted `confirmedAt` blocks pairing and is never replaced by `createDevice()`, regardless of `lastSeenAt === createdAt`. Loose `record.confirmedAt != null` at line 158 cleanly stamps a numeric `confirmedAt` on a legacy device's next WebSocket login.
   - Covered by `libs/backend/remote-access/src/lib/store/device-store.spec.ts:103-122` (`touched=false` and `touched=true`).

3. **Finding #3 [Moderate] — Buffered RPC failure/overflow & `onRevoked` write-failure tests: Fixed**
   - `libs/backend/remote-access/src/lib/ws/ws-host.spec.ts:138-214`: `pendingLogin()` sends `auth`, a coalesced RPC `call`, and a WebSocket `ping`, then awaits `pong` before returning—deterministically proving the server processed both preceding frames while `confirmDevice` was still pending. Tests verify:
     - buffered RPCs dispatch only after confirmation resolves (`ws-host.spec.ts:168-177`);
     - `revoke` and `fail` drop buffered RPCs, close with `[4401, 'revoked']` / `1006`, and keep an already-live same-device peer open (`ws-host.spec.ts:178-192`);
     - pre-auth byte overflow during pending confirmation closes with `1009` and discards buffered RPCs even when `confirmDevice` later resolves (`ws-host.spec.ts:193-202`);
     - `hub.closeAll(4410, 'quit')` preserves the graceful `4410` close frame and drops buffered RPCs on late `accept` and late `fail` (`ws-host.spec.ts:203-214`).
   - `libs/backend/remote-access/src/lib/store/device-store.spec.ts:135-160`: Tests `onRevoked` across `before-rename` (no callback, original token stays valid) and `after-rename` (drains queued cleanup via `store.load()`, asserts `onRevoked.mock.calls` is exclusively `[[record.deviceId]]` and never the newly minted device ID, and confirms `liveRecordCount() === 0`).

4. **Finding #4 [Minor] — Prevent TCP RST over an in-progress graceful close: Fixed**
   - `libs/backend/remote-access/src/lib/ws/ws-host.ts:175-178`: `.catch()` now guards `if (!client.closing) client.terminate();`.
   - Proven by `libs/backend/remote-access/src/lib/ws/ws-host.spec.ts:203-214` (`outcome = 'fail'`), where a synchronous rejection immediately after `hub.closeAll(4410, 'quit')` preserves `[4410, 'quit']`.

5. **Finding #5 [Minor] — `// degradation-audit:` comment on extracted `dispatch` catch: Fixed**
   - `libs/backend/remote-access/src/lib/ws/ws-host.ts:103-107`: Added `// degradation-audit: reported - an unexpected RPC dispatch failure terminates this socket.`. All catch blocks across all changed production files are annotated.

6. **Finding #6 [Minor] — Compile-time `confirmDevice` contract on `RemoteClientHub`: Fixed**
   - `libs/backend/remote-access/src/lib/ws/remote-client-hub.ts:45, 73-80`: Constructor requires `Pick<DeviceStore, 'touch' | 'confirmDevice'>`; runtime throw removed; spec stubs updated in `remote-client-hub.spec.ts:21` and `remote-rpc-dispatch.spec.ts:38`.

---

## Zero-Grace Race Analysis

- **Browser double-submitting the same single-use code:** Cannot self-supersede. `apps/ptah-electron/src/assets/remote-access/pair.js:267, 278-281` blocks concurrent submits client-side (`busy` guard), and server-side `PairingCodeManager.attempt()` (`libs/backend/remote-access/src/lib/pairing/pairing-code-manager.ts:97-101`) synchronously clears `this.current = null` with no `await`. A second concurrent `POST /api/pair` with the same code gets `400 rejected` and never calls `createDevice()`.
- **Second code issued while first `POST /api/pair` is inside `createDevice()`:** `createPairingCode()` increments `manager.generation`; when the first `createDevice()` completes, `pairing-endpoint.ts:185` (`code-generation`) detects `manager.generation !== attempt.generation`, revokes the first record, and returns `400 rejected` without delivering its token.
- **Second redemption racing first WS `auth` already in `confirmDevice()` (or between `verify()` and `confirmDevice()`):** Both `confirmDevice()` and `createDevice()` serialize inside `DeviceStore`'s `StoreQueue` (`device-store.ts:146, 247`):
  - If `confirmDevice()` runs first, it persists `confirmedAt: now`, and the queued `createDevice()` throws `DeviceLimitError` (`400 rejected`, stage `'device-limit'`). The first device stays confirmed and admitted.
  - If `createDevice()` runs first, it atomically stamps `revokedAt: now` on the unconfirmed record alongside inserting the replacement, fires `onRevoked(oldId)` after commit, and the queued `confirmDevice()` sees `record.revokedAt !== null` and returns `{ ok: false, reason: 'revoked' }`, closing the old socket with `(4401, 'revoked')` before `hub.authenticate()` or `auth:ok`.
  - Proven end-to-end by `libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts:267-327`.
- **Two concurrent WS logins for the same unconfirmed device:** Serialized in `StoreQueue`; the first persists `confirmedAt` and admits socket 1, while the second sees `record.confirmedAt != null`, skips rewriting disk, and performs normal same-device takeover (`4411 opened-elsewhere`).

### Non-Blocking Note (Minor)

- `libs/backend/remote-access/src/lib/service/remote-access.service.ts:742-779`: In `createPairingCode()` for a tailnet code, `this.devices.hasBlockingDevice()` is checked at line 742 before `await this.exposure.refresh()` (line 756) and not re-checked before `this.pairing.issue(...)` (line 779). If an unconfirmed device finishes confirming over WebSocket during the async Tailscale CLI check, `createPairingCode()` can issue a pairing code that cannot succeed (redemption still fails cleanly with `DeviceLimitError` / `400 rejected` inside `StoreQueue`, so there is no security or one-device-limit violation). No action required for approval; can optionally be tightened later if desired.

---

## Focused Verification Executed

| Check | Command | Result |
| --- | --- | --- |
| Jest (6 changed suites) | `npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-access/src/lib/store/device-store.spec.ts libs/backend/remote-access/src/lib/service/remote-access.service.spec.ts libs/backend/remote-access/src/lib/ws/remote-client-hub.spec.ts libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.spec.ts libs/backend/remote-access/src/lib/ws/ws-host.spec.ts libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts` | Exit 0 — **6/6 suites, 146/146 tests passed** (17.9 s) |
| TypeScript (lib) | `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json` | Exit 0, no diagnostics |
| TypeScript (spec) | `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.spec.json` | Exit 0, no diagnostics |
| ESLint (10 changed TS files) | `npx eslint libs/backend/remote-access/src/lib/store/device-store.ts libs/backend/remote-access/src/lib/store/device-store.spec.ts libs/backend/remote-access/src/lib/service/remote-access.service.ts libs/backend/remote-access/src/lib/service/remote-access.service.spec.ts libs/backend/remote-access/src/lib/ws/remote-client-hub.ts libs/backend/remote-access/src/lib/ws/remote-client-hub.spec.ts libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.spec.ts libs/backend/remote-access/src/lib/ws/ws-host.ts libs/backend/remote-access/src/lib/ws/ws-host.spec.ts libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts` | Exit 0 — **0 errors, 1 warning** (pre-existing `max-lines` at `remote-access.service.ts:743`) |
