# TASK_2026_2589_2d61 — PR 1 client fixes

Scope: M1, M2, M3 and m1 only. Writes are limited to `libs/worker-protocol/src/lib/client/worker-client.ts`, `profile-replay.spec.ts`, `worker-client.spec.ts` and this report.

## Findings and regression evidence

- **M1:** Detach removes and rejects pending profile 2 attaches for the session, clears their timers, and preserves existing assembly cancellation. Late attach replies cannot reinstall a subscription; late snapshot pages cannot complete the cancelled call. `cancels a pending %s attach on detach before its reply` covers log and snapshot responses, no delivered history, no pending calls and an open socket.
- **M2:** Grant refresh copies each retained subscription with the current `grantVersion`. `accepts later baselines on subscriptions retained by a grant refresh` verifies a later baseline reaches `onEvent` without an unsolicited-history failure.
- **M3:** A separate `grantRevoked` flag distinguishes explicit revocation from unrestricted admin authentication. Grant updates reject pending attaches whose workspace is no longer allowed, including all pending attaches on null revocation. New attaches and history pages are refused while revoked; snapshot settlement also checks the flag. Authentication and connection reset clear the flag, and a new non-null grant restores access. `rejects pending and new %s attaches and history after grant revocation` covers log and snapshot replies, revocation before the first page, late history, no new request on the wire and recovery after a new grant. `allows unrestricted admin attaches and snapshots when no grant was revoked` protects null-as-unrestricted behavior.
- **m1:** Pending v1 calls retain the detach session ID. The session remains in `attachedV1Sessions` until a validated successful detach reply; failed or timed-out detaches retain the attachment. `accepts an in-flight large baseline until the v1 detach reply` accepts a baseline over 1 MiB during detach and rejects it after the reply. The authenticated v1 opt-in and default 1 MiB ceiling are unchanged.

## Related m1 case: worker send order (read-only)

The inspected production v1 path does not send attach replay before the attach reply. `remote-sessions.ts:485-517` schedules log subscription through `subscribe`; `remote-sessions.ts:350-385` registers fan-out and replays only inside `peer.afterReply`. `connection.ts:528-535` calls `respond` before executing those callbacks. Thus the client processes the successful log reply and records the attached session before this worker sends its replay baseline. No worker files were changed. A deliberately unsolicited large baseline for a session not attached on the socket remains rejected (existing coverage). This was a static ordering check only, not a remote-machine or end-to-end runtime verification.

## Verification

- Before the production fix, the two focused suites produced **6 failures / 65 passes**: both M1 variants, M2, both M3 variants and m1 failed for the reported behavior; the unrestricted-admin guard passed.
- After the fix, the same suites passed: **2 suites, 71 tests**, using `node scripts/verify.mjs --exec --task fix-c -- npx jest --config libs/worker-protocol/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/worker-protocol/src/lib/client/profile-replay.spec.ts libs/worker-protocol/src/lib/client/worker-client.spec.ts`. Jest emitted a non-fatal module-loading warning for its existing TypeScript config.
- Prettier formatted the three changed TypeScript files.
- Scoped Ptah diagnostics were unavailable: the compiler exceeded its 45-second response window and reported all three files unchecked. The explicit focused TypeScript checks below both passed.
- Library typecheck: **PASS**, `node scripts/verify.mjs --exec --task fix-c -- npx tsc --noEmit --project libs/worker-protocol/tsconfig.lib.json` (exit 0).
- Spec typecheck: **PASS**, `node scripts/verify.mjs --exec --task fix-c -- npx tsc --noEmit --project libs/worker-protocol/tsconfig.spec.json` (exit 0).
- Changed-file ESLint: **PASS**, `node scripts/verify.mjs --exec --task fix-c -- npx eslint libs/worker-protocol/src/lib/client/worker-client.ts libs/worker-protocol/src/lib/client/profile-replay.spec.ts libs/worker-protocol/src/lib/client/worker-client.spec.ts` (exit 0; no errors, one `max-lines` warning for the already oversized `worker-client.ts`). All explicit heavy checks ran sequentially under the verification lock.

## Limits and exclusions

No S1, M4, m2–m5 fixes; no changes to worker-runtime, worker-host, remote-machines or machines-ui. Existing default/v1 compatibility tests are included in the passing focused suite. No remote connection, git mutation, Nx, build, serve, dev, e2e, package or full verification target was run. CI was not run. No matching client-protocol CLI skill was available in the discovered skill catalog; this task makes no UI changes.
