# PR #1535 review fixes

## Cross-vendor review

1. **Watchdog overlap coverage.** The branch already armed the watchdog with a warming response and kept the next pull pending across a tick. The spec now rejects that pending pull and verifies another tick starts a new RPC, covering failure cleanup as well as overlap prevention.
2. **Install-scope migration admission.** Schedule the once-per-process migration on the next event-loop turn after the heavy boot phases. This gives the coordinator time to publish readiness even with a clear governor. Use `whenClear({ signal, lane })` for every configured governor and keep the call inside the admission error handler. The existing tests cover skipping on `AbortError` and failing open on other rejections. New coverage verifies clear-governor ordering and that aborting while admission waits prevents the migration even if admission later resolves.
3. **Session owner cache fallback.** The branch already marked metadata failures, deadline skips, and timeouts non-cacheable, logged skips at debug level, and deduplicated session IDs. The lookups now share a single timer and emit one warning when that timer expires. Tests verify that two hung lookups share the remaining budget after discovery consumes six seconds, and that a subsequent ordinary request retries after a timeout or metadata error. The existing zero-budget and duplicate-ID tests cover those cases.

The Windows retry comment already distinguishes the asynchronous tracked-path lookup from the synchronous file write. The gitignore writer specs now exercise resolving and rejecting asynchronous tracked-path lookups.

## CodeRabbit deadline thread

When the step deadline passes with a pull in flight, the watchdog waits for that pull to settle, then issues one final pull if steps are still unsettled. It stops the interval before dispatching that retry, which uses the normal 15-second RPC timeout. The specs cover an RPC still pending at the first tick after the deadline and one that times out between the deadline and that tick. They verify the final retry uses the RPC timeout and that further polling stops.

## Files changed

- `apps/ptah-electron/src/activation/boot-heavy-services.install-scope.spec.ts`
- `apps/ptah-electron/src/activation/boot-heavy-services.ts`
- `libs/backend/harness-sync/src/lib/gitignore/gitignore-writer.spec.ts`
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts`
- `libs/frontend/core/src/lib/services/boot-status.service.spec.ts`
- `libs/frontend/core/src/lib/services/boot-status.service.ts`
- `.ptah/specs/TASK_startup_rpc_timeouts/review-fixes.md`

## Verification

- Electron install-scope migration Jest spec passed, 13 tests.
- Frontend core boot status Jest spec passed, 43 tests.
- RPC handlers plan-limits snapshot Jest spec passed, 36 tests.
- Harness sync gitignore writer Jest spec passed, 43 tests.
- ESLint passed for all seven changed TypeScript files.
- `git diff --check` passed.

I used Ptah symbol reads and supplemented truncated results with PowerShell and `rg` in the assigned worktree. The existing `node_modules` junction was available.

