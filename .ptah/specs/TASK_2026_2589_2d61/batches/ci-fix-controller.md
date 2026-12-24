# CI Fix Controller Report — PR 2003

Scoped edits were restricted to `libs/backend/remote-machines/**`, `libs/backend/worker-host/**`, `libs/frontend/machines-ui/**`, and this report. All `worker-runtime`, `worker-protocol`, and unrelated worktree files were left untouched.

## Part A: `degradation-audit:lint` Sites (14 sites)

### `libs/backend/remote-machines` (9 sites)

1. **`libs/backend/remote-machines/src/lib/chat-connection.ts:659` (was `657`, `rejectToken`) — Suppressed (`reported`)**
   - `this.state = 'unpaired'`, `this.reason = 're-pair-required'`, and `this.emit()` have already transitioned the connection and pushed the state update; a failed `onTokenRejected` keyring delete only leaves behind a token the worker already rejected.
2. **`libs/backend/remote-machines/src/lib/chat-connection.ts:683` (was `679`, `schedule`) — Suppressed (`reported`)**
   - `open()` transitions state (`offline`, `unpaired`, or `version-mismatch`), emits `onState`, and schedules the next retry before rejecting; catching the timer-driven `connect()` rejection prevents an unhandled rejection.
3. **`libs/backend/remote-machines/src/lib/chat-connection.ts:800` (was `796`, `open` auto-attach loop) — Fixed**
   - Replaced `.catch(() => undefined)` with `handleAutoAttachFailure(attempt, owner, gen, error)`, which ignores superseded owners (`owner.disposed` / `owner.generation !== gen`), inactive/disconnected attempts (`this.active !== attempt` / `!attempt.verified` / `NOT_CONNECTED` / `CONNECTION_CLOSED`), and already-reported history failures (`HISTORY_TOO_LARGE` / `HISTORY_FAILED`), while routing real auto-attach failures (e.g., `NOT_FOUND`, `NOT_PERMITTED`, `PAIRING_REJECTED`) to `failViewOwner(owner, error)` (`failed: true`, `owner.callbacks.onError`).
4. **`libs/backend/remote-machines/src/lib/chat-connection.ts:984` (was `976`, `sendCommand`) — Suppressed (`reported`)**
   - The command has already been executed on the worker and the caller receives `result` (or `unknown` if the attempt changed); the durable `pending` record written before send remains in the ledger for reconciliation.
5. **`libs/backend/remote-machines/src/lib/chat-connection.ts:1003` (was `993`, `markNeverSentRefused`) — Suppressed (`reported`)**
   - The caller immediately receives the original `NOT_CONNECTED` error; a failed best-effort `refused` update must not mask `NOT_CONNECTED`, and the durable `pending` record remains in the ledger.
6. **`libs/backend/remote-machines/src/lib/chat-connection.ts:1058` (was `1046`, `queryOperation`) — Suppressed (`reported`)**
   - The caller receives the authoritative `receipt` returned by `operation.get`; a failed local ledger cache update leaves the prior entry intact on disk.
7. **`libs/backend/remote-machines/src/lib/chat-connection.ts:1570` (was `1558`, `deliverEventFrame`) — Suppressed (`reported`)**
   - `failViewOwner(owner, error)` marks the view `failed: true`, detaches it, notifies `owner.callbacks.onError`, and returns `false` to halt frame drain before advancing `applied`.
8. **`libs/backend/remote-machines/src/lib/chat-connection.ts:1655` (was `1640`, `handleViewGap`) — Fixed**
   - Replaced `.catch(() => undefined)` on gap auto-reattach with `handleAutoAttachFailure(attempt, owner, gapGen, error)` so non-history, non-disconnect, non-superseded reattach errors are reported via `failViewOwner(owner, error)` rather than swallowed.
9. **`libs/backend/remote-machines/src/lib/controller-receipts.ts:197` (was `195`, `atomicWriteJson`) — Suppressed (`reported`)**
   - Best-effort temp-file `unlink` cleanup inside the failure handler; the original write or rename error is rethrown immediately below.

### `libs/backend/worker-host` (4 sites)

10. **`libs/backend/worker-host/src/lib/commands/work-watch.ts:180` (was `178`, `replayCanonical`) — Suppressed (`reported`)**
    - `HistorySubscription.sendEvent` emits any `history-error` before rejecting; `stop()` unsubscribes from fan-out and detaches the subscription.
11. **`libs/backend/worker-host/src/lib/commands/work-watch.ts:464` (was `460`, `captureEngine` live route) — Suppressed (`reported`)**
    - `onError` logs the enqueue rejection via `deps.log`, and `SessionLogWriter` surfaces append failures through its writer callbacks.
12. **`libs/backend/worker-host/src/lib/commands/work-watch.ts:486` (was `480`, `captureEngine` pending flush) — Suppressed (`reported`)**
    - `onError` logs the enqueue rejection via `deps.log`, and `SessionLogWriter` surfaces append failures through its writer callbacks.
13. **`libs/backend/worker-host/src/lib/commands/work-watch.ts:565` (was `556`, `captureEngine` `observe`) — Suppressed (`reported`)**
    - `onError` logs the enqueue rejection via `deps.log`, and `SessionLogWriter` surfaces append failures through its writer callbacks.

### `libs/frontend/machines-ui` (1 site)

14. **`libs/frontend/machines-ui/src/lib/services/remote-chat-adapter.ts:203` (was `184`, `hasGrant`) — Suppressed (`optional-capability`)**
    - Security fail-closed boundary: if `resolveGrant` throws, `hasGrant` returns `false` so unverified actions remain `blocked` and unverified events return `null`.

## Part B: Unverified Review Findings

### B1 (Major): `RemoteWorkStore.createAdapter` blocks lifecycle and recovery intents before catch-up and while offline

- **Verdict**: Confirmed (`true`).
  - `RemoteWorkStore.createAdapter` routed all `'action'` intents through `resolveGrant(scope)` -> `isEnabled(scope, sessionId)`, which requires `catchUp === 'ready'` and `sessionCaughtUp === true`. That blocked `retryConnection`, `open`, `subscribe`, `replay`, `refresh`, and `detach` before catch-up and while offline (`stale` or unregistered), deadlocking initial attach and catch-up. In addition, `RemoteChatAdapter.hasGrant` required `sameWork(binding.work, grant.work)` for `unbound` owners even when dispatching lifecycle/recovery intents.
- **Fix**:
  - `libs/frontend/machines-ui/src/lib/services/remote-chat-adapter.ts`: Added `LIFECYCLE_OPS` (`retryConnection`, `open`, `subscribe`, `replay`, `refresh`, `detach`), passed `op` into `resolveGrant(purpose, op)` from `hasGrant` (called in `dispatch`), and bypassed the `unbound` `sameWork` check only for lifecycle/recovery ops.
  - `libs/frontend/machines-ui/src/lib/services/remote-work-store.ts`: Updated `createAdapter` to route lifecycle/recovery ops through `resolveLifecycleGrant(scope, op)`:
    - Before any `registerConnection` (`record === undefined`): allows `retryConnection` and `detach` (so initial offline recovery and view cleanup work), while blocking `open`/`subscribe`/`replay`/`refresh` until a connection is registered.
    - When a connection record exists (including `catching-up`, `ready`, and offline `stale`): enforces `workerId` and `connectionGeneration` match, enforces `authorizedWorkspaces` for `open`/`subscribe`/`replay`/`refresh`, and allows all 6 lifecycle/recovery ops.
    - All session-changing and non-lifecycle intents (`send`, `selectModel`, `selectMode`, `stop`, `permission`, `question`, `catalog`, `list`) continue to go through `resolveGrant(scope)` and stay gated as before.
- **Spec**:
  - `libs/frontend/machines-ui/src/lib/services/remote-work-store.spec.ts` (`allows lifecycle and recovery intents before catch-up and while offline while keeping session actions gated`): failed before the fix (`retryConnection` returned `{ state: 'blocked', reason: 'Remote chat access or work is no longer current.' }`), passes after the fix.

### B2 (Minor): `ChatQueryV2Method` omits `capacity.get`

- **Verdict**: Confirmed (`true`).
  - `libs/worker-protocol/src/lib/chat-profile.ts` defines `'capacity.get': method(empty, CapacitySchema)` in `V2_METHOD_SCHEMAS` as a read-only V2 query (unlike `capacity.set`, which takes `CommandSchema` and is in `ChatCommandMethod`).
- **Fix**:
  - `libs/backend/remote-machines/src/lib/chat-connection.ts`: Added `'capacity.get'` to `ChatQueryV2Method`.
- **Spec**:
  - `libs/backend/remote-machines/src/lib/chat-connection.spec.ts` (`queries capacity.get via callV2`): failed `tsc --noEmit` on `tsconfig.spec.json` before the fix (`TS2345: Argument of type '"capacity.get"' is not assignable to parameter of type 'ChatQueryV2Method'`), passes both `tsc --noEmit` and Jest after the fix.
  - Added `reports non-history auto-attach failures to onError instead of swallowing` in `libs/backend/remote-machines/src/lib/chat-connection.spec.ts` to verify Part A's `handleAutoAttachFailure` fix.

## Verification Results

All focused checks were executed under `node scripts/verify.mjs --exec --task ci-fix-controller --`:

- **Degradation audit** (`npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`): passed (`scanned 5429 file(s)`, `TOTAL 0 unsuppressed site(s)`).
- **Prettier** (`npx prettier --check` on all 7 modified files): passed (`All matched files use Prettier code style!`).
- **ESLint** (`npx eslint` on all 7 modified files): passed with 0 errors (4 pre-existing `max-lines` warnings on `chat-connection.ts`, `controller-receipts.ts`, `work-watch.ts`, `remote-work-store.ts`).
- **TypeScript (`tsc --noEmit`)**:
  - `libs/backend/remote-machines/tsconfig.lib.json`: passed (0 errors).
  - `libs/backend/remote-machines/tsconfig.spec.json`: passed (0 errors).
  - `libs/backend/worker-host/tsconfig.lib.json`: passed (0 errors).
  - `libs/backend/worker-host/tsconfig.spec.json`: passed (0 errors).
  - `libs/frontend/machines-ui/tsconfig.lib.json`: passed (0 errors).
  - `libs/frontend/machines-ui/tsconfig.spec.json`: exited with code 2 solely on pre-existing errors in unrelated files (`copy-command.component.spec.ts`, `capability-id-codec.ts`, `attention-identity.ts`, `pairing-code.ts`) due to `target: "es2016"` in `machines-ui/tsconfig.spec.json` (`machines-ui` has no `typecheck-spec` target in CI); 0 errors in `remote-work-store.spec.ts` or any edited file.
- **Jest (`--runInBand --coverage=false --runTestsByPath`)**:
  - `libs/backend/remote-machines` (`chat-connection.spec.ts`, `controller-receipts.spec.ts`): 2 suites passed, 29/29 tests passed.
  - `libs/backend/worker-host` (`remote-sessions.spec.ts`, `profile-matrix.spec.ts`): 2 suites passed, 48/48 tests passed.
  - `libs/frontend/machines-ui` (`remote-work-store.spec.ts`, `remote-chat-adapter.spec.ts`): 2 suites passed, 21/21 tests passed.
