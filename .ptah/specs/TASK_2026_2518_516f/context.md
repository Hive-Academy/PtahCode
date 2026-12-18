# Context: confirmed-device slot fix

Program: TASK_2026_2458_c54c (remote browser access). Base branch: `feat/remote-browser-access`.
Follow-up of TASK_2026_2483_2391 (P4 minimal) decisions #9 and #10.

## Problem
- A device record is live before the browser confirms it saved its token. A failed save strands
  the one-device pairing slot until "Sign out all devices".
- The first fix (6aae31598c) was reverted: login read device state outside the StoreQueue, so a
  first login could race a superseding createDevice and keep a live socket on a revoked record.

## Design (as built)
- `DeviceStore.confirmDevice` runs in the StoreQueue, re-checks the record, persists
  `confirmedAt`, and only then the hub admits the client and sends `auth:ok`.
- RPC frames that arrive while confirmation is pending are buffered (pre-auth byte limit) and
  dispatched only after admission.
- Only an explicit `confirmedAt: null` record is replaceable, at once. Legacy records without
  the field count as confirmed.
- `persist()` reports committed revocations to `RemoteClientHub.closeDevice`, so a revoked device
  has no live socket.

## Execution
- Gate 0.1: lanes enabled (user asked for codex, gemini and others). Approval mode: lane-review.
- Implement: codex (gpt). Review: antigravity (gemini), cross-family.
