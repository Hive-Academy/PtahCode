# CI Fix — Protocol 2 Live Workspace Authorization (`ci-fix-authz`)

Fixed the PR #2003 authorization finding where protocol 2 ignored live workspace removal (`admin.workspace.remove` / `WorkspaceRegistry.unregister`), leaving connected protocol 2 sockets authorized via their stored `WorkerGrant` and returning the unfiltered grant from `auth`, `pair.exchange`, and `machine.info`.

## Root Cause

- `ProfileAccess` (`libs/backend/worker-runtime/src/lib/worker-authorizer.ts`) checked `this.grant.workspaceIds.includes(workspaceId)` without consulting the live `WorkspaceRegistry`.
- `ProfileDispatch` (`libs/backend/worker-runtime/src/lib/profile-dispatch.ts`) had no live workspace registry wiring, did not recheck `access.permits` right before sending a response frame, and did not gate `projectEvent` or post-await `work.list` items against live workspace membership.
- `WorkerConnection` (`libs/backend/worker-runtime/src/lib/connection.ts`) gated inherited methods (`sessions.list`, `workspaces.list`) against the unfiltered socket `this.grant`, overwrote `machine.info`'s filtered `grant` with `this.grant`, and returned the unfiltered grant in `auth` / `pair.exchange` on protocol 2.
- `EngineAdmission.profile` (`libs/backend/worker-runtime/src/lib/engine-admission.ts`) and `createWorkWatch` (`libs/backend/worker-host/src/lib/commands/work-watch.ts`) did not pass `WorkspaceRegistry` into `ProfileOptions`.

## Changes

1. **`libs/backend/worker-runtime/src/lib/worker-authorizer.ts`** (`ProfileAccess`)
   - Added `hasWorkspace: (workspaceId: string) => boolean = () => false` (fails closed when omitted).
   - Updated `allows(workspaceId)` so token-authenticated clients (`this.grant !== null`) require both `this.hasWorkspace(workspaceId)` and `this.grant.workspaceIds.includes(workspaceId)`, while preserving local operator access (`this.grant === null`).
   - Updated `session(session)` to check `this.allows(session.workspaceId)` both before and after `this.sessions.includes(...)` (and fail closed if `sessions.includes` throws after workspace removal).
   - Updated `work(ref, session)` and `receipt(receipt, workspaceId, target)` to enforce `this.allows(workspaceId)` across all receipt states (`refused`, `unknown`, `accepted`, `submitted`, `ended`, and `applied` including `Live` / `Work` / `Card` results).

2. **`libs/backend/worker-runtime/src/lib/profile-dispatch.ts`** (`ProfileOptions`, `ProfileSocket`, `ProfileDispatch`)
   - Added optional `workspaces?: Pick<WorkspaceRegistry, 'has'>` on `ProfileOptions` and `hasWorkspace?: (workspaceId: string) => boolean` on `ProfileSocket`, failing closed when neither is provided.
   - Wired `ProfileDispatch.access()` to pass `(workspaceId) => this.hasWorkspace(workspaceId)` into `ProfileAccess`.
   - Replaced `allowed(this.socket.current())` before sending a response in `ProfileDispatch.receive()` with `await check()` so late workspace removal during in-flight execution or `project()` aborts delivery and detaches subscriptions.
   - Enforced `access.allows(session.workspaceId)` in `projectEvent()`, `access.allows(ref.workspaceId)` in `work.watch` `onPublish` notice dispatch, and post-await `access.allows(work.workspaceId)` filtering in `list()`.

3. **`libs/backend/worker-runtime/src/lib/connection.ts`** (`ConnectionOptions`, `WorkerConnection`)
   - Added optional `registry?: Pick<WorkspaceRegistry, 'has'>` to `ConnectionOptions` (`WorkerServiceOptions` already carries `registry: WorkspaceRegistry`).
   - Added `hasWorkspace(workspaceId)` (fails closed when neither `profile2.workspaces` nor `registry` is provided) and `liveGrant(grant)` (returns `grant` unchanged when `this.profile !== 2 || !this.options.profile2`; filters `grant.workspaceIds` through `hasWorkspace` for protocol 2).
   - Applied `liveGrant` to `auth` and `pair.exchange` responses for protocol 2 (covering later reconnects with the same token) while keeping `this.grant = current.grant` intact so `this.current(grant)` stays valid for remaining workspaces and re-added workspaces.
   - Passed `hasWorkspace` into `ProfileDispatch`.
   - For protocol 2 inherited methods (`sessions.list`, `machine.info`, `workspaces.list`), applied `liveGrant` both before `options.handle` and after `await options.handle`, rejecting removed workspaces on `sessions.list` with `NOT_FOUND_OR_FORBIDDEN` and returning the filtered `grant` in `machine.info` and filtered list in `workspaces.list`. Protocol 1 behavior (`this.profile !== 2 || !this.options.profile2`) is unchanged.

4. **`libs/backend/worker-runtime/src/lib/engine-admission.ts` & `libs/backend/worker-host/src/lib/commands/work-watch.ts`**
   - Extended `EngineAdmission.profile(host, workspaces?)` to forward `workspaces` into `ProfileOptions`.
   - Updated `createWorkWatch` (`libs/backend/worker-host/src/lib/commands/work-watch.ts`) and `createWorkerHarness` (`libs/backend/worker-host/src/lib/commands/work.spec.ts`) to pass the live `WorkspaceRegistry` to `admission.profile(...)`.

## Scope Cases Covered & What Does Not Apply

- **(1) Running requests in flight when the workspace is removed — applies, covered**:
  - `ProfileDispatch.receive()` checks `await check()` before `invoke()`, after `invoke()`, and after `project()` right before `socket.send()`. `EngineAdmission` and `answerEngineCard` check `await context.check()` inside `journal.withLock` and before engine submission/answer. `WorkerConnection.receive()` rechecks `liveGrant` after `await options.handle()`.
  - Spec: `libs/backend/worker-runtime/src/lib/profile-dispatch.spec.ts` -> `rejects running requests in flight when the workspace is removed mid-flight` (in-flight `models.list`, `operation.get` behind `journal.withLock`, and `sessions.list` behind `handle`).
- **(2) Queued or buffered messages not yet sent — applies at application queues/buffers, covered; raw socket send-buffer scrubbing does not apply**:
  - All application-level queues and buffers check live workspace access before emitting: `WorkerConnection.receiving` (queued incoming requests), `ProfileDispatch.page` (buffered `work.list` cursor pages), `ProfileDispatch.notices` (queued `work.changed` notifications), `HistorySubscription.queue` / `HistorySubscription.deliver` / `SessionFanOut.buffered` (queued events and multi-page snapshots/baselines).
  - **What does not apply**: selectively un-sending bytes already passed synchronously to `WebSocket.send(...)` (kernel / `ws` TCP write buffer). Because a client that keeps other workspaces must stay connected (`close()` cannot be used to discard only one workspace's already-serialized TCP bytes), the boundary is at application-level queuing/dispatch prior to `socket.send(...)`.
  - Specs: `libs/backend/worker-runtime/src/lib/profile-dispatch.spec.ts` -> `drops queued incoming requests, buffered work pages, and queued outbound notices and history frames on workspace removal` and `stops multi-page history delivery before the next page when workspace access is removed`.
- **(3) Later reconnect with the same token — applies, covered**:
  - `admin.workspace.remove` does not alter `TokenStore`, so the same token can reconnect later. `WorkerConnection` applies `liveGrant` to `auth`, `machine.info`, `workspaces.list`, `sessions.list`, and `ProfileDispatch`.
  - Specs: `libs/backend/worker-runtime/src/lib/profile-dispatch.spec.ts` -> `applies the live workspace set on a later reconnect with the same token`, and `libs/backend/worker-host/src/lib/commands/profile-matrix.spec.ts` -> `enforces admin.workspace.remove on a later protocol 2 reconnect with the same token`.
- **Client keeping other workspaces stays connected and working — applies, covered**:
  - Spec: `libs/backend/worker-host/src/lib/commands/profile-matrix.spec.ts` -> `revokes live protocol 2 access, events, and machine.info grant on admin.workspace.remove while keeping other workspaces and admin intact`.
- **Protocol 1 behavior unchanged — applies, covered**:
  - Specs: `libs/backend/worker-runtime/src/lib/profile-dispatch.spec.ts` (`blocks methods, watches, history, cards, and machine.info on live workspace removal while keeping protocol 1 unchanged`, `fails closed on protocol 2 when workspace registry is absent`), `libs/backend/worker-host/src/lib/commands/profile-matrix.spec.ts` (`keeps protocol 1 behavior unchanged across admin.workspace.remove and workspace re-add`), and `libs/backend/worker-host/src/lib/commands/serve-sessions.spec.ts` (`workspace remove and add reach the running service at once`).
- **Local `Admin2` operator channel (`grant === null`) — workspace filtering does not apply**:
  - By design, the account-local operator socket has no workspace grant and must still list and force-stop work in removed workspaces (`worker-authorizer.spec.ts` -> `ProfileAccess`, `profile-matrix.spec.ts`).

## Other Specs Updated

- `libs/backend/worker-runtime/src/lib/worker-authorizer.spec.ts`: Unit tests for `ProfileAccess` (`allows`, `session`, `permits`, `work`, `receipt`, fail-closed default, and local admin).
- `libs/backend/worker-host/src/lib/commands/work.spec.ts`: Updated `createWorkerHarness` to pass `registry` to `admission.profile(..., registry)`.

## Check Results (all run after the final edit)

All checks ran under `node scripts/verify.mjs --exec --task ci-fix-authz -- timeout 600 <command>`:

- **Typecheck (`tsc --noEmit`)**:
  - `libs/backend/worker-runtime/tsconfig.lib.json`, `libs/backend/worker-runtime/tsconfig.spec.json`, `libs/backend/worker-host/tsconfig.lib.json`, `libs/backend/worker-host/tsconfig.spec.json`: **passed** (exit code 0).
- **ESLint (`npx eslint`)**:
  - All 9 changed files: **0 errors**, 2 pre-existing `max-lines` warnings (`libs/backend/worker-host/src/lib/commands/work-watch.ts`, `libs/backend/worker-runtime/src/lib/engine-admission.ts`).
- **Degradation Audit (`npx ts-node tools/degradation-audit/check-degradation.ts --changed-files ...`)**:
  - Scanned 5 changed non-spec `.ts` files: **0 violations** (exit code 0).
- **Jest (`libs/backend/worker-runtime/jest.config.ts`)**:
  - `--runInBand --coverage=false --runTestsByPath` across `worker-authorizer.spec.ts`, `profile-dispatch.spec.ts`, `connection.spec.ts`, `admin-listener.spec.ts`, `admission.spec.ts`, `worker-service.spec.ts`, `worker-server.spec.ts`: **7 suites passed, 67 tests passed**.
- **Jest (`libs/backend/worker-host/jest.config.ts`)**:
  - `--runInBand --coverage=false --runTestsByPath` across `profile-matrix.spec.ts`, `work.spec.ts`, `serve-sessions.spec.ts`, `remote-sessions.spec.ts`, `admin-client.spec.ts`: **5 suites passed, 84 tests passed**.
  - `--runInBand --coverage=false --runTestsByPath libs/backend/worker-host/src/lib/commands/serve.spec.ts`: **1 suite passed, 8 tests passed** (run separately because `serve.spec.ts` intermittently hung when executed in the same `--runInBand` process after `serve-sessions.spec.ts` / `work.spec.ts`).

## Not Covered / Notes

- Remaining unrelated spec files in `worker-runtime` and `worker-host` and workspace-wide `nx` / `npm run verify` / `build` / `e2e` targets were not run per lane rules (focused checks only).
- Error codes: inherited protocol 2 methods (`sessions.list`) return `NOT_FOUND_OR_FORBIDDEN`, while V2 profile methods return `NOT_PERMITTED` per `FailureSchema` in `@ptah-extension/worker-protocol`.
