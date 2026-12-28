# CI Fix — Tests & Notes Follow-Up (`ci-fix-authz3`)

Added focused regression tests for the two last-moment synchronous guards and multi-workspace subscription isolation, verified each new test fails when its covered guard is removed, and corrected `batches/ci-fix-authz2.md` on the held-check cursor test behavior. No production files were modified.

## Changes

- **`libs/backend/worker-runtime/src/lib/profile-dispatch.spec.ts`**:
  1. `blocks HistorySubscription emissions via validSync even when valid resolves true`: attaches `HistoryChannel` subscriptions with `valid = async () => true` and `validSync = () => false`, and verifies all four `canEmit()` emission paths (`sendEvent` live event, `sendSnapshot` history page delivery, oversized baseline `HistoryError`, and invalid baseline `HistoryError`) emit zero frames and reject (`HISTORY_FAILED` / `HISTORY_TOO_LARGE`).
  2. `enforces final synchronous workspace checks and work-page filtering in finalizeResponse`:
     - Calls `ProfileDispatch.receive` for `models.list` while removing workspace `w` in a microtask scheduled during the final `await check()`, verifying `finalizeResponse` returns `NOT_PERMITTED`.
     - Calls `ProfileDispatch.receive` for `work.list` while removing workspace `w` in a microtask scheduled after `list()`'s `items.filter(...)`, verifying `finalizeResponse` strips the removed workspace's item so `items` is `[]`.
  3. `keeps a workspace B subscription delivering events after workspace A is removed`: attaches `session.attach` subscriptions for both workspace `a` and workspace `b`, removes workspace `a`, verifies workspace `a`'s subscription rejects with `HISTORY_FAILED` (`signal.aborted === true`), and verifies workspace `b`'s subscription continues delivering live events (`signal.aborted === false`).

- **`.ptah/specs/TASK_2026_2589_2d61/batches/ci-fix-authz2.md`**:
  - Corrected the revert-to-fail note for `profile-dispatch.ts`: removing only `list()`'s `items.filter(...)` keeps both two-workspace cursor tests passing because `finalizeResponse()` still filters `WorkPage.items` before `socket.send()`. The held-check cursor test fails only when BOTH the `list()` filter and `finalizeResponse()`'s `WorkPage.items` filter are removed (leaking workspace `a`). Reverting `list()`'s cursor branch to throw via `allowed(await access.permits(...))` causes the post-removal cursor test to fail with `ok: false`.

## Guard Removal Proofs (hand-edited, run, restored)

1. **`HistorySubscription.canEmit()` (`libs/backend/worker-runtime/src/lib/worker-methods.ts`)**:
   - Temporarily changed `return !this.failed && this.validSync();` to `return !this.failed;`.
   - `blocks HistorySubscription emissions via validSync even when valid resolves true` failed (`liveStream.sendEvent` resolved instead of rejecting).
   - Restored `worker-methods.ts` verbatim.
2. **`ProfileDispatch.finalizeResponse()` (`libs/backend/worker-runtime/src/lib/profile-dispatch.ts`)**:
   - Temporarily replaced `this.socket.send(this.finalizeResponse(...))` with `this.socket.send(response.data)` and ran all 27 tests in `profile-dispatch.spec.ts`: 26 passed, and only `enforces final synchronous workspace checks and work-page filtering in finalizeResponse` failed (`finalize-models` returned `ok: true` instead of `NOT_PERMITTED`).
   - Restored `finalizeResponse(...)` and temporarily removed only the `WorkPage.items` filter block inside `finalizeResponse(...)`: `enforces final synchronous workspace checks and work-page filtering in finalizeResponse` failed (`finalize-work-list` leaked the `w` work item).
   - Restored `profile-dispatch.ts` verbatim.
3. **Held-check cursor test (`libs/backend/worker-runtime/src/lib/profile-dispatch.ts`)**:
   - Temporarily removed only `items = items.filter((work) => access.allows(work.workspaceId));` in `list()`: both cursor tests in `profile-dispatch.spec.ts` passed.
   - Temporarily removed both the `list()` filter and `finalizeResponse()`'s `WorkPage.items` filter: `drops removed workspace items from a cached work.list cursor page after a held sibling check without losing remaining items` failed (leaked workspace `a`).
   - Restored `profile-dispatch.ts` verbatim.
4. **Per-workspace subscription check (`libs/backend/worker-runtime/src/lib/profile-dispatch.ts`)**:
   - Temporarily replaced `() => access.session(session)` and `() => access.allows(session.workspaceId)` in `session.attach` with `async () => access.hasLiveWorkspace()` and `() => access.hasLiveWorkspace()`.
   - `keeps a workspace B subscription delivering events after workspace A is removed` failed (`streamA.sendEvent` threw `NOT_PERMITTED` in `projectEvent` instead of rejecting with `HISTORY_FAILED` in `HistorySubscription`).
   - Restored `profile-dispatch.ts` verbatim.

## Check Results (all run after final spec/note edits, except `ci-fix-authz3.md` written last)

All checks ran under `node scripts/verify.mjs --exec --task ci-fix-authz3 -- timeout 600 <command>`:

- **Typecheck (`npx tsc --noEmit --project libs/backend/worker-runtime/tsconfig.spec.json`)**: **passed** (exit code 0).
- **ESLint (`npx eslint libs/backend/worker-runtime/src/lib/profile-dispatch.spec.ts`)**: **passed** (0 errors, 0 warnings, exit code 0).
- **Jest (`libs/backend/worker-runtime/jest.config.ts`, `--runInBand --coverage=false --runTestsByPath`)**:
  - 9 suites (`worker-authorizer.spec.ts`, `profile-dispatch.spec.ts`, `connection.spec.ts`, `admission.spec.ts`, `worker-methods.spec.ts`, `pending-permissions.spec.ts`, `admin-listener.spec.ts`, `worker-service.spec.ts`, `worker-server.spec.ts`): **9 suites passed, 100 tests passed** (27 tests in `profile-dispatch.spec.ts`).

## Not Covered / Notes

- Remaining unrelated spec files, `worker-host` specs, `nx` / `npm run verify`, `build`, `serve`, `dev`, `e2e`, and `package` targets were not run per lane rules (focused checks only).
- No production files were changed; `git diff --stat` contains only `libs/backend/worker-runtime/src/lib/profile-dispatch.spec.ts` and `.ptah/specs/TASK_2026_2589_2d61/batches/ci-fix-authz2.md` (with `batches/ci-fix-authz3.md` added).
