# Confirmed device slot · Fix round 1

All six review findings addressed. Paths below are relative to `libs/backend/remote-access/src/lib/` unless otherwise indicated.

## Findings

1. **Immediate retry.** Removed the confirmation grace and timestamp comparison in `store/device-store.ts`. Only a live record with explicit `confirmedAt: null` is replaceable. The existing `service/remote-access.service.ts` check now permits an immediate retry. Issuing a code leaves the old token intact. Redeeming it queues replacement and writes the previous revocation and new record together. If confirmation wins the queue, creation fails with `DeviceLimitError`. If replacement wins, the old login gets 4401 revoked.
2. **Legacy safety.** The optional schema field remains compatible with older files. Missing values block pairing, even when last-seen and creation timestamps match. The schema comment explains why throttled activity writes cannot establish non-use.
3. **Failure coverage.** Deferred confirmation tests use a WebSocket pong to establish that the preceding RPC reached the server while confirmation was pending. They cover success, revocation, rejection, overflow, shutdown and preservation of a working peer. Store tests drain queued cleanup before checking the exact callback list. Before rename there are no notifications. After rename only the superseded ID is reported, never the newly minted ID.
4. **Graceful close.** In `ws/ws-host.ts`, a failed confirmation terminates the socket only if it is still open for work. An in-progress shutdown retains its close frame.
5. **Dispatch audit.** Added the requested degradation-audit comment to the RPC dispatch catch in `ws/ws-host.ts`.
6. **Required store contract.** `ws/remote-client-hub.ts` requires both `touch` and `confirmDevice` at compile time. Removed the runtime missing-method throw and updated the stubs in `ws/remote-client-hub.spec.ts` and `ws/remote-rpc-dispatch.spec.ts`.

## New and updated tests

### `store/device-store.spec.ts`

- `refuses a second device once the first confirms`
- `atomically replaces an unconfirmed device immediately`
- `persists first confirmation and keeps the slot across reconnect and restart`
- `protects legacy records regardless of recorded activity, touched=%s` (false, true)
- `reports only committed revocations on %s replacement failure` (before-rename, after-rename)
- `keeps only the last of two concurrent unconfirmed creations`

### `service/remote-access.service.spec.ts`

- `allows immediate pairing retries until the device confirms`

### `remote-access-host.integration.spec.ts`

- `serializes first WebSocket login against replacement, loginFirst=%s` (false, true)
- `replaces immediately, closes a stale socket and refuses the superseded token`

The store and integration fixtures for older two-device files now confirm the first device before bypassing the admission limit.

### `ws/ws-host.spec.ts`

- `dispatches buffered RPCs only after confirmation succeeds`
- `drops buffered RPCs and preserves the live peer on confirmation %s` (revoke, fail)
- `closes with 1009 on pending overflow and discards buffered RPCs`
- `preserves closeAll and drops buffered RPCs on late confirmation %s` (accept, fail)

## Focused verification

| Check | Result |
| --- | --- |
| Jest | Exit 0. 6/6 suites and 146/146 tests passed, 0 snapshots, 22.516 s. Node warned about loading jest.config.ts as an ES module. |
| TypeScript library | Exit 0, no diagnostics |
| TypeScript specs | Exit 0, no diagnostics |
| ESLint on all 10 changed TypeScript files | Exit 0, 0 errors, 1 warning. Existing max-lines warning at service/remote-access.service.ts 743:1, 765 lines against 700 allowed. |

Commands run from the worktree root

```sh
npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-access/src/lib/store/device-store.spec.ts libs/backend/remote-access/src/lib/service/remote-access.service.spec.ts libs/backend/remote-access/src/lib/ws/remote-client-hub.spec.ts libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.spec.ts libs/backend/remote-access/src/lib/ws/ws-host.spec.ts libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts
npx tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/remote-access/tsconfig.spec.json
npx eslint libs/backend/remote-access/src/lib/store/device-store.ts libs/backend/remote-access/src/lib/store/device-store.spec.ts libs/backend/remote-access/src/lib/service/remote-access.service.ts libs/backend/remote-access/src/lib/service/remote-access.service.spec.ts libs/backend/remote-access/src/lib/ws/remote-client-hub.ts libs/backend/remote-access/src/lib/ws/remote-client-hub.spec.ts libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.spec.ts libs/backend/remote-access/src/lib/ws/ws-host.ts libs/backend/remote-access/src/lib/ws/ws-host.spec.ts libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts
```
