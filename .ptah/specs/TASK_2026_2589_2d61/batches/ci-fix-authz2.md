# CI Fix — Protocol 2 Workspace Removal Follow-Up (`ci-fix-authz2`)

Follow-up fixes, path audit, and removal tests for the independent review of the protocol 2 live workspace removal changes.

## Review Items Addressed

1. **Major — `libs/backend/worker-runtime/src/lib/profile-dispatch.ts` (`list` cursor path)**
   - **Defect**: On a `work.list` / `admin.work.list` cursor request, each cached item in `this.page.items` was checked with `allowed(await access.permits('work.get', ...))`. That threw `NOT_PERMITTED` for the entire page when one item's workspace was removed (losing remaining permitted items), and lacked a final synchronous `access.allows(work.workspaceId)` filter after the last `await` (allowing a previously checked item of workspace A to be sent if A was removed during a held check of workspace B).
   - **Fix**: Updated the cursor branch in `ProfileDispatch.list()` to collect permitted items without throwing for the whole page, then enforce `allowed(access.current())` and apply a synchronous `items.filter((work) => access.allows(work.workspaceId))` filter after the last `await` and before the frame-size loop (shared across both cursor and non-cursor branches). Also updated `ProfileDispatch.receive()` to run `finalizeResponse(...)` synchronously right before `this.socket.send(...)`.
   - **Specs** (`libs/backend/worker-runtime/src/lib/profile-dispatch.spec.ts`):
     - `drops removed workspace items from a cached work.list cursor page after a held sibling check without losing remaining items`: removes workspace `a` while the check for `b` is held; verifies no data of `a` is sent and `b` arrives.
     - `returns remaining workspace items on a work.list cursor request after another workspace was removed`: removes `a` before the cursor request; verifies `b` arrives.
     - Updated `drops queued incoming requests, buffered work pages, and queued outbound notices and history frames on workspace removal` (`queuedPage2`) to expect `{ ok: true, result: { items: [], next: null } }` rather than `NOT_PERMITTED` when all cached items belong to the removed workspace.

2. **`libs/backend/worker-runtime/src/lib/profile-dispatch.spec.ts` (mid-flight `sessions.list` signal & frame count)**
   - Added `onHandleEnter` to the `handle` mock so the mid-flight `sessions.list` test awaits `handleEntered` before deleting the workspace (making it fail when the post-await `liveGrant` check in `connection.ts` is reverted).
   - Replaced `const sentBefore = sockets.length` with a `framesBefore` listener on `ws` capturing actual frames sent before workspace removal.

3. **Additional removal tests**
   - `pair.exchange` with a removed workspace in the grant (`libs/backend/worker-runtime/src/lib/connection.ts` `liveGrant` at reply): added `filters removed workspaces from pair.exchange grant on protocol 2 while keeping protocol 1 unchanged` in `libs/backend/worker-runtime/src/lib/connection.spec.ts`.
   - Removal between `session.start` and engine `submit` (`libs/backend/worker-runtime/src/lib/engine-admission.ts` `submit` `await context.check()`): added `aborts before engine submit if workspace access is removed between session.start and submit` in `libs/backend/worker-runtime/src/lib/admission.spec.ts`.
   - Removal between answer claim and delivery (`libs/backend/worker-runtime/src/lib/pending-permissions.ts` `answerEngineCard` `await context.check()`), for both a permission and a question: added `blocks permission and question delivery when workspace access is removed between claim and delivery` in `libs/backend/worker-runtime/src/lib/admission.spec.ts` (and extended the test harness `answer` mock to handle questions).
   - All three paths already enforced live workspace checks; no code defect was found.

4. **`libs/backend/worker-runtime/src/lib/profile-dispatch.ts` / `worker-authorizer.ts` (`capacity.set` with no live workspace left)**
   - **Fix**: Added `ProfileAccess.hasLiveWorkspace()` (`this.current() && (!this.grant || this.grant.workspaceIds.some((id) => this.allows(id)))`), enforced it in `ProfileAccess.permits('capacity.set', ...)` (`worker-authorizer.ts`), inside `capacity.set` before and after `tx.claim(...)` (`profile-dispatch.ts`), and in `ProfileDispatch.finalizeResponse(...)`. Clients with zero remaining live workspaces can no longer mutate machine capacity, while clients with a remaining sibling workspace and local `Admin2` operators retain access.
   - **Specs**: `worker-authorizer.spec.ts` (`ProfileAccess` assertions for `hasLiveWorkspace()` and `permits('capacity.set', ...)`) and `profile-dispatch.spec.ts` (`refuses capacity.set once a client has no live workspace left while allowing it while a sibling workspace remains`, including mid-lock removal).

5. **`libs/backend/worker-runtime/src/lib/worker-methods.ts` / `profile-dispatch.ts` (`session.detach` for owned subscriptions)**
   - **Fix**: Added `HistoryChannel.has(session)` in `worker-methods.ts`. In `ProfileDispatch.receive()`, `session.detach` for a session currently owned in `this.channel` checks `access.current()` instead of `access.allows(workspaceId)`, allowing a connected client to detach its own active subscription after workspace removal while still refusing unowned or already-detached sessions with `NOT_PERMITTED`.
   - **Spec**: Updated `blocks methods, watches, history, cards, and machine.info on live workspace removal while keeping protocol 1 unchanged` in `profile-dispatch.spec.ts` to verify owned `session.detach` succeeds once with `{}` and subsequent or unowned `session.detach` calls return `NOT_PERMITTED`, while `HistorySubscription.sendEvent` still ends silently without emitting frames.

6. **`libs/backend/worker-host/src/lib/commands/work-watch.ts` (pre-existing parallel attach `STORAGE`, not modified)**
   - Noted only: `admissionChecks` (`work-watch.ts` lines 354-360) constructs `grant()` from `deps.registry.list()` across all registered workspaces, and `unique` passes it to `WorkerSessionIndex.workspaceOf`, which refreshes every workspace in `grant()`. Removing one workspace while a parallel `session.attach` is running in another workspace can cause `list(removedWorkspaceId)` to throw, which `ProfileDispatch.receive()` catches and maps to `STORAGE`.

## Protocol 2 Response & Event Paths Audited ("await, then send" without final synchronous check)

- **`WorkerConnection.receive` (`libs/backend/worker-runtime/src/lib/connection.ts`)**
  - `hello`: pre-auth synchronous response; no workspace data. OK.
  - `pair.exchange`: awaits `pairing.exchange` and `tokens.issue`, then computes `this.liveGrant(result.grant)` synchronously right before `this.respond(...)`. OK.
  - `auth`: admin branch is synchronous; client branch awaits `tokens.recordUse`, checks `this.closed`, re-reads `tokens.authenticate`, and computes `this.liveGrant(current.grant)` synchronously right before `this.respond(...)`. OK.
  - Inherited protocol 2 methods (`machine.info`, `workspaces.list`, `sessions.list`, `token.revokeSelf`): awaits `options.handle`, then recomputes `live = this.liveGrant(grant)` and `this.current(grant)` synchronously right before filtering/updating `machine.info` / `workspaces.list` and calling `this.respond(...)` (for all except `token.revokeSelf`). OK.
- **`ProfileDispatch.receive` (`libs/backend/worker-runtime/src/lib/profile-dispatch.ts`)**
  - **Gap found & fixed**: `await check()` before `this.socket.send(response.data)` yielded a microtask (and for `work.list` / `work.watch` / `admin.work.list`, `access.permits` only checked `this.current()`). Added synchronous `finalizeResponse(access, method, params, response.data, ownedDetach)` right before `this.socket.send(...)` to synchronously check `access.current()`, `access.hasLiveWorkspace()` (`capacity.set`), `access.allows(...)` for workspace/target-scoped methods, and synchronously filter `WorkPage.items` through `access.allows(item.workspaceId)`.
- **`ProfileDispatch.list` (`libs/backend/worker-runtime/src/lib/profile-dispatch.ts`)**
  - **Gap found & fixed**: Cursor path awaited `access.permits('work.get', ...)` per item without a final synchronous `access.allows` filter before the size loop. Fixed for both paths as detailed in item 1.
- **`ProfileDispatch.handlers['work.watch']` (`work.changed` control frames)**
  - Awaits `access.permits('work.get', ref)`, then synchronously checks `!access.allows(ref.workspaceId)` right before `this.socket.send(...)`. OK.
- **`HistoryChannel` / `HistorySubscription` (`libs/backend/worker-runtime/src/lib/worker-methods.ts`)**
  - **Gap found & fixed**: `sendEvent` (invalid baseline error and normal event), `deliver` (history page loop), and `deliver` (baseline error catch) awaited `this.valid()` before `this.emit(...)`, leaving a microtask gap between `await this.valid()` and `this.emit(...)`. Added `validSync` (`() => access.allows(session.workspaceId)` combined with `!subscription.signal.aborted && this.subscriptions.get(key) === subscription`) checked synchronously via `this.canEmit()` immediately before every `this.emit(...)`.
- **`EngineAdmission` (`libs/backend/worker-runtime/src/lib/engine-admission.ts`), `answerEngineCard` (`libs/backend/worker-runtime/src/lib/pending-permissions.ts`), `replayCanonical` (`libs/backend/worker-host/src/lib/commands/work-watch.ts`)**
  - Checked: `admit`/`submit`, `control`, `stop`, `answerEngineCard` all invoke `await context.check()` prior to side effects and return receipts through `ProfileDispatch.receive()`; `replayCanonical` routes all replayed and live fan-out frames through `HistorySubscription.sendEvent`.

## Revert-to-Fail Verification (hand-reverted, run, restored)

Each production fix was temporarily reverted by hand and verified to cause its corresponding test(s) to fail before restoring:
- `connection.ts` (`pair.exchange` `grant: result.grant`): `connection.spec.ts` failed with `'w1'` present in returned `grant.workspaceIds`.
- `connection.ts` (post-await `sessions.list` `live.workspaceIds.includes` check): `profile-dispatch.spec.ts` (`rejects running requests in flight...`) failed (`inFlightSessions` returned `ok: true`).
- `engine-admission.ts` (`submit` `await context.check()` removed): `admission.spec.ts` (`aborts before engine submit...`) failed (`submitted` received `['/plain']`).
- `pending-permissions.ts` (`answerEngineCard` `await context.check()` removed): `admission.spec.ts` (`blocks permission and question delivery...`) failed (`permission.respond` resolved with `state: 'applied'` instead of `NOT_PERMITTED`).
- `worker-authorizer.ts` & `profile-dispatch.ts` (`capacity.set` `hasLiveWorkspace` removed): `worker-authorizer.spec.ts` failed (`permits('capacity.set', ...)` returned `true`) and `profile-dispatch.spec.ts` (`refuses capacity.set...`) failed (`inFlightCap` returned `ok: true`).
- `profile-dispatch.ts` (`ownedDetach` disabled): `profile-dispatch.spec.ts` (`blocks methods...` owned `session.detach` on `s2`) failed (`ok: false`).
- `profile-dispatch.ts` (`list` cursor path vs `finalizeResponse` filter): removing only the `list()` filter (`items.filter((work) => access.allows(work.workspaceId))`) keeps both two-workspace cursor tests passing because `finalizeResponse()` still filters `WorkPage.items` before `socket.send()`. The held-check cursor test (`drops removed workspace items from a cached work.list cursor page after a held sibling check without losing remaining items`) fails only when BOTH the `list()` filter and the `finalizeResponse()` `WorkPage.items` filter are removed (leaking workspace `a`). Reverting `list()`'s cursor branch to throw via `allowed(await access.permits(...))` causes the post-removal cursor test (`returns remaining workspace items on a work.list cursor request after another workspace was removed`) to fail with `ok: false`.

## Check Results (all run after the final edit)

All checks ran under `node scripts/verify.mjs --exec --task ci-fix-authz2 -- timeout 600 <command>`:

- **Typecheck (`tsc --noEmit`)**:
  - `libs/backend/worker-runtime/tsconfig.lib.json`, `libs/backend/worker-runtime/tsconfig.spec.json`, `libs/backend/worker-host/tsconfig.lib.json`, `libs/backend/worker-host/tsconfig.spec.json`: **passed** (exit code 0).
- **ESLint (`npx eslint`)**:
  - All 7 changed files (`profile-dispatch.ts`, `worker-authorizer.ts`, `worker-methods.ts`, `profile-dispatch.spec.ts`, `worker-authorizer.spec.ts`, `connection.spec.ts`, `admission.spec.ts`): **passed** (0 errors, 0 warnings, exit code 0).
- **Degradation Audit (`npx ts-node tools/degradation-audit/check-degradation.ts --changed-files ...`)**:
  - Scanned 3 changed non-spec `.ts` files: **0 violations** (exit code 0).
- **Jest (`libs/backend/worker-runtime/jest.config.ts`, `--runInBand --coverage=false --runTestsByPath`)**:
  - 9 suites (`worker-authorizer.spec.ts`, `profile-dispatch.spec.ts`, `connection.spec.ts`, `admission.spec.ts`, `worker-methods.spec.ts`, `pending-permissions.spec.ts`, `admin-listener.spec.ts`, `worker-service.spec.ts`, `worker-server.spec.ts`): **9 suites passed, 97 tests passed**.
- **Jest (`libs/backend/worker-host/jest.config.ts`, `--runInBand --coverage=false --runTestsByPath`)**:
  - `serve.spec.ts` alone: **1 suite passed, 8 tests passed** (1.584 s; did not hang).
  - `profile-matrix.spec.ts`, `work.spec.ts`, `serve-sessions.spec.ts`, `remote-sessions.spec.ts`, `admin-client.spec.ts`, `serve.spec.ts` together: **6 suites passed, 92 tests passed** (5.225 s; did not hang).

## Not Covered / Notes

- Remaining unrelated spec files in `worker-runtime` and `worker-host` and workspace-wide `nx` / `npm run verify` / `build` / `e2e` targets were not run per lane rules (focused checks only).
- Protocol 1 behavior was not changed.
