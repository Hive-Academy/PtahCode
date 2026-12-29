# Fix Report — PR 1 Review B (`TASK_2026_2589_2d61`)

Status: Complete — all 6 findings (`S1`, `M1`, `M2`, `M3`, `m1`, `m2`) fixed with red-then-green regression tests and focused verification passing.

## Findings

### S1 — Peer-sent close 1009 reconnects with backoff; suppress only locally detected oversize with a state reason
- **Change**:
  - `libs/backend/remote-machines/src/lib/machine-connection.ts`:
    - In `closed(attempt, code)`, changed `wasOversize` from `code === WS_CLOSE_MESSAGE_TOO_BIG || attempt.oversize` to `attempt.oversize === true` so a peer-initiated close `1009` (without a locally detected inbound violation) falls through to `this.schedule()` and reconnects with backoff without recording a misleading `historyError`.
    - In both `closed()` and `open()` catch blocks for locally detected oversize (`attempt.oversize === true` or `isOversizeWebSocketError(error)`), preserved loop suppression, cleared tracked sessions on post-auth oversize (`if (!wasPreAuth) this.sessions.clear()`) so manual `retry()` does not immediately re-trigger the oversize session, and surfaced `this.reason = 'session-reattach-failed'` from `MachineStateReason` so the machine is never left `offline` with reconnect suppressed and no reason.
- **Test**:
  - `libs/backend/remote-machines/src/lib/machine-connection.regressions.spec.ts`:
    - `reconnects with backoff on peer-sent close 1009 without setting historyError` (failed before fix: `delays` was `[]` instead of `[1000]`).
    - `suppresses auto-reconnect with a state reason on locally detected oversize and bounds HistoryError` (failed before fix: `connection.reason` was `undefined` instead of `'session-reattach-failed'`).
    - Updated pre-auth oversize test assertion to verify `blocked.state === 'offline'` and `blocked.reason === 'session-reattach-failed'` (failed before fix: `blocked.reason` was `undefined`).
- **Result**: Passed (`machine-connection.regressions.spec.ts`, 33/33 tests).

### M1 — `fitLegacy` preserves standalone events
- **Change**:
  - `libs/backend/worker-host/src/lib/commands/work-watch.ts`:
    - In `fitLegacy`, pre-scanned `events` to build a `framed` set of `messageId`s that have a `message_start` or `message_complete` anywhere in `events`. When walking backwards, events whose `messageId` is not in `framed` (standalone events such as `agent_completed` / background terminal events) are kept via `continue` instead of hitting `break`, while still preserving clean top-level `message_start` cut points so unframed partial `text_delta` streams do not emit broken prefixes.
- **Test**:
  - `libs/backend/worker-host/src/lib/commands/remote-sessions.spec.ts`:
    - `preserves standalone events without message_start or message_complete during legacy truncation` covering both a trailing `agent_completed` event and a mid-history `agent_completed` event through `legacySnapshot` and `legacyFrame` (failed before fix: returned only the notice and dropped both `recent` and `agent_completed`).
- **Result**: Passed (`remote-sessions.spec.ts`, 32/32 tests; `profile-matrix.spec.ts` unframed `text_delta` check also passed).

### M2 — `detach` cancels a queued `attach`
- **Change**:
  - `libs/backend/remote-machines/src/lib/machine-connection.ts`:
    - Added per-session `detachGenerations` counter incremented by `detach(sessionId)` and `markSessionDetached(sessionId)`.
    - Captured `detachGen` at `attach()` entry (and `open()` auto-reattach entry) and aborted queued work inside `serializeAttach` with `WorkerClientError('NOT_CONNECTED')` (or early return in `open()`) if the session's detach generation changed while waiting.
    - Guarded `attachLog()` before its `result.fromSeq > result.headSeq` restart call so an in-flight attach detached before its reply cannot issue a follow-up `session.attach`.
- **Test**:
  - `libs/backend/remote-machines/src/lib/machine-connection.regressions.spec.ts`:
    - `cancels a queued attach when detach is called while an earlier attach is in flight` verifying that queued attach B rejects with `NOT_CONNECTED`, sends no second `session.attach`, does not re-attach on reconnect, and allows a later post-detach attach C to proceed (failed before fix: attach B resolved and sent `session.attach`).
- **Result**: Passed (`machine-connection.regressions.spec.ts`, 33/33 tests).

### M3 — Single installed revoke handler covered by tests
- **Change**:
  - `libs/backend/worker-host/src/lib/commands/work-watch.ts`:
    - Moved `remainingWorkRefs`, `Admin2RevokeDeps`, and `createAdmin2RevokeHandler` into `work-watch.ts` (avoiding circular imports with `admin-handlers.ts` / `remote-sessions.ts`) and registered `createAdmin2RevokeHandler({ revoke: options.revoke, listWorks: () => registry.listWorks() })` in `createWorkWatch` for `admin.grants.revoke`.
  - `libs/backend/worker-host/src/lib/commands/admin-handlers.ts`:
    - Removed the unused duplicate `createAdmin2RevokeHandler` and `remainingWorkRefs`.
  - `libs/backend/worker-host/src/lib/commands/serve.ts`:
    - Aligned `options.revoke` callback to check `record?.revokedAt` before closing token connections and returning `Boolean(record?.revokedAt)`.
  - `libs/backend/worker-host/src/lib/commands/work.spec.ts`:
    - Switched `createAdmin2RevokeHandler` import to `./work-watch` with `{ revoke, listWorks }`.
- **Test**:
  - `libs/backend/worker-host/src/lib/commands/profile-matrix.spec.ts`:
    - `rejects non-operator context in the installed admin.grants.revoke handler and allows operator revoke` invoking `w.host.profile2.handlers['admin.grants.revoke']` installed by `createWorkWatch` (failed before fix: inline handler resolved and revoked the token under a non-operator `ProfileContext`).
- **Result**: Passed (`profile-matrix.spec.ts` and `work.spec.ts`).

### m1 — Reject `work`-only flags (`--force`, `--work`, `--generation`) on non-`work` commands
- **Change**:
  - `libs/backend/worker-host/src/lib/dispatch.ts`:
    - After command extraction in `runWorkerCommand`, rejected `values.work !== undefined`, `values.generation !== undefined`, and `values.force !== undefined` when `command !== 'work'`, throwing `Unknown option '--<flag>' for <command>` before executing the command.
- **Test**:
  - `libs/backend/worker-host/src/lib/dispatch.spec.ts`:
    - `rejects work-only flag on %s` covering `locks release --force`, `status --work`, `grants revoke --generation`, `pair --force`, and `workspace list --work`, verifying exit code `1`, stderr message, empty stdout, and zero side-effect mock calls (failed before fix: all 5 returned exit code `0`).
- **Result**: Passed (`dispatch.spec.ts`).

### m2 — Validate admin socket only in `withOperator`, not in `runningEndpoint`
- **Change**:
  - `libs/backend/worker-host/src/lib/commands/status.ts`:
    - Removed `await assertPrivateAdminSocket(paths, parsed)` from `runningEndpoint` so TCP callers (`status`, `pair`, `grants`, `workspace`) are unaffected by a missing or mis-permissioned admin socket while `withOperator` in `admin-client.ts` continues to enforce `assertPrivateAdminSocket`.
- **Test**:
  - `libs/backend/worker-host/src/lib/commands/admin-client.spec.ts`:
    - Updated `refuses forged admin addresses in endpoint.json without sending any proof` and `refuses an overly permissive admin socket and an impostor admin listener without sending proof` to assert `runningEndpoint` and TCP `adminCall` succeed when the admin socket is missing, a symlink, a plain file, or `0o644`, while `operatorCall` (`withOperator`) still rejects without sending proof (failed before fix: `runningEndpoint` threw `admin socket is unavailable`).
- **Result**: Passed (`admin-client.spec.ts`).

## Verification
- **Jest (`remote-machines`)**:
  `npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machine-connection.regressions.spec.ts libs/backend/remote-machines/src/lib/machine-connection.spec.ts libs/backend/remote-machines/src/lib/machines-service.spec.ts`
  -> **PASS** (3 suites, 92/92 tests).
- **Jest (`worker-host`)**:
  `npx jest --config libs/backend/worker-host/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/worker-host/src/lib/commands/remote-sessions.spec.ts libs/backend/worker-host/src/lib/commands/profile-matrix.spec.ts libs/backend/worker-host/src/lib/dispatch.spec.ts libs/backend/worker-host/src/lib/commands/admin-client.spec.ts libs/backend/worker-host/src/lib/commands/work.spec.ts libs/backend/worker-host/src/lib/commands/serve.spec.ts libs/backend/worker-host/src/lib/commands/serve-sessions.spec.ts`
  -> **PASS** (7 suites, 106/106 tests).
- **TypeScript (`tsc --noEmit`)**:
  - `libs/backend/remote-machines/tsconfig.lib.json` -> **PASS** (0 errors)
  - `libs/backend/remote-machines/tsconfig.spec.json` -> **PASS** (0 errors)
  - `libs/backend/worker-host/tsconfig.lib.json` -> **PASS** (0 errors)
  - `libs/backend/worker-host/tsconfig.spec.json` -> **PASS** (0 errors)
- **ESLint**:
  `npx eslint` on all 12 changed files -> **PASS** (0 errors; 2 pre-existing `max-lines` warnings in `machine-connection.ts` and `work-watch.ts`).
- **Prettier**:
  `npx prettier --check` on all 12 changed files -> **PASS** (`All matched files use Prettier code style!`).
