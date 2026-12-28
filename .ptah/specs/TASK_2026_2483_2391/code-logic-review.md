# Code Logic Review — `TASK_2026_2483_2391`

## Summary

| Metric              | Value      |
| ------------------- | ---------- |
| Overall score       | 8/10       |
| Assessment          | APPROVED   |
| Blocking issues     | 0          |
| Serious issues      | 0          |
| Moderate issues     | 1          |
| Failure modes found | 1          |

## Five logic questions

### 1. How does this fail silently?

`RemoteAccessService.createPairingCode()` (`libs/backend/remote-access/src/lib/service/remote-access.service.ts:726-729`) checks `liveRecordCount() >= 1` before the `!this.bound || !this.view.enabled || this.admission.denyAll` ("not-running") check. `denyAll` is set only inside `AdmissionControl.revoke()`'s catch branch (`admission-control.ts:49-51`), reached when `DeviceStore.bumpEpoch()` throws. If that throw happens after `savePrivateJson` fails at the `'before-rename'` stage, `persist()` (`device-store.ts:182-195`) leaves `this.state` untouched — the old, still-"live" device records survive in memory. In that exact failure combination the desktop UI shows "One device is already paired. Sign out all devices first to pair a new one." instead of the real cause (a revoke/persistence failure, `denyAll`/`not-running`). The user is pointed at the wrong remedy (sign out) while the actual problem — the store rejecting writes — persists. See Failure modes below.

### 2. What user action produces unexpected behaviour?

Opening a second browser tab or device evicts the first with a 4411 close and a "Opened on another tab or device" overlay; this is the intended takeover and is clearly signposted with a Retry action (`bridge.js:749-751`, `remote-browser-access.md:47-54`). No other user action in this diff produces behaviour that contradicts the documented design.

### 3. What input data produces a wrong answer?

An empty `idempotencyKey` (`''`) sent by a remote caller: `namespacedSendMessageParams` (`electron-remote-gateway.ts:103-116`) now leaves it untouched instead of turning it into a non-empty, schema-passing `"${deviceId}:"` string. Traced through `isValidSendMessageParams` → `sendSchema`'s regex `{1,128}` (`agent-message-rpc.handlers.ts:68-70`, requires at least one character) → the real handler's `parse()` (same file, line 99-103), an empty key is rejected with a generic `RpcUserError('Invalid agent message parameters.', 'INVALID_PARAMS')`, identical to the local path and leaking nothing about remote/device state. Verified correct.

### 4. What happens when a dependency fails?

- Device store write failure during `createDevice` (disk full, lock): `persist()` throws `Error('Device save failed ' + stage)`, which is not an `AdmissionClosedError` or `DeviceLimitError`, so `pairing-endpoint.ts:175-177` falls through to the pre-existing `503 store-failed` + `onSaveFailed` path — unaffected by this diff, correctly generic.
- WS hub eviction: `RemoteClient.close()` synchronously calls `detach()` → `onClosing()` → `hub.remove()` before `authenticate()`'s capacity check runs (traced `remote-client.ts:131-145` and `remote-client-hub.ts:67-92`); no `await` sits in that chain, so the eviction is genuinely synchronous and `this.live.size` seen afterward already excludes the evicted peer. An in-flight RPC call on the evicted client (`remote-rpc-dispatch.ts:117-152`) has its `pendingCalls` cleared by `detach()`, so `finishCall` returns `undefined` and the late response is silently dropped rather than delivered to a disconnected client — correct, not a leak.

### 5. What is missing that the requirements never mentioned?

- No explicit handling for the `denyAll`-with-stale-live-records interaction described above; the new early check doesn't re-verify `canAdmit()`/`denyAll` before reporting `already-paired`.
- The parent context (`context.md`) doesn't discuss pre-existing (pre-P4) stores that already hold two live records (one loopback, one tailnet); the implementer added this as an implicit backward-compatibility decision and tests it explicitly (`device-store.spec.ts:106-110`, `remote-access-host.integration.spec.ts:733-739`) by bypassing the new guard with `liveRecordCount` mocks. This is a reasonable, defensible call (no migration/truncation of legacy data) and is documented inline, but it is a decision this review flags rather than one stated in the task docs.

## Failure modes

### Misleading "already-paired" message masks a revoke/persistence failure

- Trigger: `DeviceStore.bumpEpoch()` fails to persist at the `'before-rename'` stage while a device is live (e.g. disk full during a revoke triggered by trust loss or a failed disable), which sets `AdmissionControl.denyAll = true` without clearing `this.state.devices`.
- Symptom: the desktop pairing panel shows "One device is already paired. Sign out all devices first to pair a new one." (`remote-access.service.ts:726-727`) instead of surfacing the real `not-running`/denial state. The suggested remedy (sign out) will not resolve a persistence failure.
- Evidence: `remote-access.service.ts:724-729` (check order), `admission-control.ts:36-55` (`denied` set only in catch), `device-store.ts:182-195` (`persist` leaves `this.state` unchanged on a `'before-rename'` failure).
- Current handling: none; the `already-paired` check runs unconditionally before the `not-running` check.
- Recommendation: guard the new check with `this.admission.canAdmit()` (or move it after the `not-running`/`denyAll` check), e.g. `if (this.admission.canAdmit() && this.devices.liveRecordCount() >= 1) return { ok: false, reason: 'already-paired' };`.

## Blocking issues

None found.

## Serious issues

None found.

## Moderate and minor issues

- Moderate: see "Failure modes" above — `remote-access.service.ts:726-729` ordering can mask a `not-running`/denial state behind `already-paired`.
- Minor (observability only): the backward-compatibility assumption that pre-P4 stores may hold two live records of different `originKind` is tested but not written down anywhere outside code comments and test names; worth a line in `context.md` or a follow-up note so a future reader doesn't mistake the `mockReturnValueOnce(0)` spies in `device-store.spec.ts` and the `jest.spyOn(DeviceStore.prototype, 'liveRecordCount').mockReturnValue(0)` in `remote-access-host.integration.spec.ts:735-737` for dead test code.

## Data flow

1. **Pairing (atomic path):** HTTP exchange → `pairingEndpoint` → `store.createDevice()` → `queue.run(async () => { ...; if (liveRecordCount() >= 1) throw DeviceLimitError; ...; await persist(...) })`. OK — `StoreQueue.run` chains `this.tail.then(work)` and reassigns `this.tail` to a promise that only settles after `work()`'s own promise (including the internal `await persist`) settles, so a second concurrent `createDevice()` call's callback cannot start until the first one's `persist()` has fully completed and updated `this.state`. Verified with the `admits exactly one of two concurrent creations` test (`device-store.spec.ts`), which asserts exactly one fulfilled/one rejected-with-`DeviceLimitError`, not just "no throw" — a regression that removed the in-queue check or moved it outside `queue.run` would make this test fail.
2. **Pairing (UX path):** `RemoteAccessService.createPairingCode()` → `liveRecordCount() >= 1` early-return. OK as UX-only defense-in-depth, but see the Moderate finding on check ordering.
3. **Pairing refusal to the wire:** `DeviceLimitError` caught in `pairingEndpoint.ts` → `rejectExchange('device-limit')` → `reply(400, 'rejected', stage)`. OK — `stage` is host-log-only (verified by the test asserting the response body is exactly `{reason:'rejected'}` while `log.event` receives `{reason:'device-limit'}`).
4. **WS takeover:** `authenticate()` → evict existing same-device peers synchronously (`peer.close()` → `detach()` → `onClosing()` → `hub.remove()`, all synchronous, no `await`) → capacity check against `maxAuthenticated` only → admit newcomer. OK, traced end-to-end; no leftover reference to the evicted peer remains reachable (`pendingCalls` cleared, `live` set excludes it, `deliver()`/`hasLiveClients()` only ever see `this.live`).
5. **Browser close handling:** server sends `OPENED_ELSEWHERE` (4411) → `bridge.js` `onClose` switch → `stop('opened-elsewhere')` → `stopped = true`, timers cleared, static overlay with Retry. OK — test proves no new `FakeSocket` is created across a 15-minute `advanceTimersByTime`, and `Retry` → `retryNow()` resets `stopped` and reconnects in that tab only.
6. **Idempotency key:** remote `agent:sendMessage` with `idempotencyKey: ''` → `namespacedSendMessageParams` leaves params untouched → `isValidSendMessageParams` (same schema the real handler uses) returns `false` → duplicate pre-check is skipped → normal dispatch → real handler's `sendSchema.safeParse` fails the `{1,128}` regex → generic `RpcUserError('Invalid agent message parameters.', 'INVALID_PARAMS')`. OK, matches local-call behaviour exactly, no leak.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| At most one paired device, race-proof | COMPLETE | None found; check is inside the serialized queue callback, no bypass path exists. |
| Generic refusal response for device-limit | COMPLETE | None; stage is log-only. |
| UX-only early "already-paired" notice | COMPLETE (with a caveat) | Ordering can mask a `not-running`/`denyAll` state in a narrow persistence-failure scenario (see Moderate finding). |
| At most one live WS connection, newest wins | COMPLETE | Synchronous eviction verified end-to-end; test asserts exact close codes and `hub.count`, not just absence of errors. |
| `maxPerDevice` removal / `maxAuthenticated` as sole cap | COMPLETE | No new capacity-exhaustion angle: churn requires an already-valid device token. |
| Browser `opened-elsewhere` handling disables auto-reconnect | COMPLETE | Test proves no reconnect over 15 minutes; Retry button reconnects explicitly. |
| Empty `idempotencyKey` rejected like a local call | COMPLETE | Traced to the identical schema and generic error code. |
| Loopback-only binding / no Tailscale Funnel unchanged | COMPLETE | Not touched anywhere in this diff (confirmed by diff review — no origin-policy, exposure, or funnel-related files appear in the changed-file list). |
| `codexAutoApprove` doc fix factually accurate | COMPLETE | Verified against `rpc-agents.types.ts:513,754` (`@deprecated`/no-op) and `codex-lane-config.builder.ts:126` / `codex-lane-thread-config.ts:163` (`approval_policy: 'never'` always forced). |

Implicit requirements not addressed: none found beyond the Moderate ordering issue above.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Two concurrent `createDevice()` calls | YES | Serialized by `StoreQueue`; second sees first's persisted record | None — proven by dedicated race test |
| Pre-P4 store with 2 live records (loopback + tailnet) | YES | New check only blocks *new* pairing; existing records are not migrated/revoked | Backward-compat decision not documented outside test comments (Minor) |
| WS takeover at `maxAuthenticated` cap | YES | Eviction frees a slot before the cap check runs | None — covered by rewritten hub spec |
| Empty `idempotencyKey` remote vs local | YES | Both paths hit the identical `sendSchema` regex | None |
| `denyAll` set via a failed revoke while devices are still "live" in memory | NO | `createPairingCode` reports `already-paired` instead of the real denial | Misleading remedy shown to user (Moderate) |
| Page reload instead of a second tab | YES | New context has no `onClose` handler from the old context; server-side takeover still applies to the stale socket if not yet closed | None — matches design note in `context.md` |

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: the `already-paired` check in `createPairingCode()` can mask a `denyAll`/persistence-failure state with a misleading "sign out all devices" message; low likelihood (requires a store write failure mid-revoke) but worth a one-line fix before merge or as a fast follow-up.
- What a robust implementation would add: guard the UX-only `liveRecordCount()` check with `admission.canAdmit()` so it never outranks a genuine `not-running`/`denyAll` state; optionally add one line to `context.md` documenting the deliberate no-migration decision for legacy multi-device stores so the bypass-spies in the three affected tests read as intentional rather than incidental.
