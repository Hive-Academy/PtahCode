REVISE

# PR1 review C: protocol client, chat frames, turn capacity

Score 6/10. Blocking 0, Serious 1, Moderate 4, Minor 5. Static read only; no tests or diagnostics were run.

Paths: `client/*`, `chat-*` and `version.ts` are under `libs/worker-protocol/src/lib/`; `turn-capacity.ts` is under `libs/backend/worker-runtime/src/lib/`.

## Serious

### S1. Capacity `revision` is reused or goes backwards when a turn changes during `setLimit`
- Where: `turn-capacity.ts` `setLimit` (about lines 481-503): `nextRevision = this.revisionValue + 1` is read before the awaited write and assigned after it.
- Scenario: revision is 5 and `setLimit` starts (6). Two `reserveStart` or `releaseCycle` calls run during the fsync and emit 6 and 7. `setLimit` then sets 6 and emits it. A client that keeps the highest revision drops the new limit; one that does not sees revision go backwards.
- Fix: after the write, do `this.revisionValue += 1` and emit that. Keep the persisted number as a floor only. Add a test with a deferred `syncFile` and a reservation in between.
- Note: I found no production caller of this class in `libs` yet, so fix it before wiring.

## Moderate

### M1. `session.detach` does not cancel a pending profile 2 attach
- Where: `client/worker-client.ts:813-815` (detach), `:1105-1117` (log reply), `:1374-1425` (page checks).
- Scenario: attach, then detach before the reply. The log reply still installs the subscription. Following baseline pages pass the `sub` checks, and `onEvent` delivers a baseline for a detached session. A snapshot attach also resolves successfully after the detach. Plain `evt` frames are dropped, but pages never consult `detachedV2Sessions`.
- Fix: in `detachSessionSubscription`, reject and remove pending `session.attach` calls for that session. Or skip `subscriptions.set` and reject when `detachedV2Sessions.has(sessionId)`.

### M2. A grant refresh silently disables later baselines on kept subscriptions
- Where: `client/worker-client.ts:583-595` with `:1407`.
- Scenario: `updateGrant` receives a grant that still includes the workspace. `grantVersion` increments, but retained subscriptions keep the old value. Every later rebaseline page is reported `unsolicited`. The subscription stays and events keep flowing, so the replaced history is never applied.
- Fix: re-stamp retained subscriptions with the new `grantVersion` in that loop.

### M3. `updateGrant(null)` does not block later attaches or snapshot pages
- Where: `client/worker-client.ts:782-786`, `:1153`, `:1362-1365`. Every check is skipped when `boundGrant === null`, which also means an unrestricted role.
- Scenario: the grant is revoked with `null` while a snapshot attach is pending and before its first page. The pages build an assembly under the new `grantVersion`, and the call resolves with revoked history. A pending log attach also re-creates a subscription. New `callV2('session.attach')` calls are sent.
- Fix: store a separate `revoked` state. Reject pending attaches in `updateGrant`, and refuse attaches and pages while revoked. Worker-side authorization remains the real gate.

### M4. A throwing capacity listener leaks a slot
- Where: `turn-capacity.ts` `emitChange` (about lines 506-510), called after `activeCycles.set` in `reserveStart` and `countWake`.
- Scenario: a listener (for example a push to a closing socket) throws. `reserveStart` throws after the slot is taken, the caller never releases it, and capacity shrinks until restart. `setLimit` also rejects after the new limit is already saved.
- Fix: wrap each listener call in `try/catch` and report the error through an injected sink.

## Minor

- m1. `client/worker-client.ts:687` (`call` for `session.detach`) and `:950-955`: detach removes the session from `attachedV1Sessions` immediately. With the 8 MiB opt-in, a baseline over 1 MiB already in flight then closes the whole socket with a protocol error. Fix: keep the entry until the detach reply. Related and unverified: a large baseline for a session not attached on this socket (for example one delivered before the attach reply) is rejected the same way. Confirm the worker's ordering in M1.
- m2. `client/worker-client.ts:1105-1117`: a `mode: 'log'` reply does not discard a snapshot assembly with the same request ID. A hostile peer can hold one of the two assembly slots for 30 s. Fix: `discardAssembly(requestId, 'header-mismatch', false)` in that branch.
- m3. `client/worker-client.ts:1434-1446`: `seenSnapshotIds` has no limit for the life of the socket, and a peer can repeat baselines on one subscription with new IDs. Fix: cap it, or close the socket past a cap.
- m4. `client/session-event-reducer.ts` `applyProfile2Frame`: `profile2Records.some(...)` plus an array spread on each record is quadratic over a long session. `seq <= last` is already filtered, so drop `some` and use an append log like `SessionRecordLog`.
- m5. `turn-capacity.ts`: only `setLimit` persists `revision`, so it restarts lower after a worker restart. `restoreHeldSlot` changes `used` without a revision bump. Clients must reset their capacity revision on reconnect, or the revision needs an epoch.

## Five logic questions

1. Silent failure: M2 and S1.
2. User action: closing a view during attach (M1, m1).
3. Wrong answer rather than error: S1 and m5.
4. Dependency failure: M4. A failed directory sync after the rename leaves the new limit on disk and the old one in memory until restart.
5. Missing: a distinct "revoked" grant state (M3) and cancellation of a pending attach (M1).

## Checked, no defect found

- v1 path: the 1 MiB ceiling is unchanged without the opt-in. `version.ts` keeps the default at 1..1. The reducer diff only adds code.
- History bounds: the 1 MiB check runs before parsing. Assembly is limited to 256 pages, two per socket and 16 MiB, including buffered events. Index order and header identity are enforced.
- Timers: assembly and call timers are cleared on settle, discard and teardown.
- Capacity accounting: a cycle is counted and released once, and tombstoned or closed cycles cannot be reopened.

## Not covered

Spec files, the other `worker-runtime` files, and worker-side send ordering (`connection.ts`). `chat-profile.ts` history member schemas were compared with the shared event types for the main fields only.
