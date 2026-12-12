# C3d · TASK_2026_2443_4054 · D-77 · GitHub #1732

## Outcome

Generic and explicit auth:getAuthStatus responses now project the host snapshot for resolveCodexHome(). The public fields are homeAccount, installed, ptahActivated, activeAccountConfirmed, revision, busy and optional reason. Hosts without the service omit codexHome. A failed snapshot read omits it without logging the error. Generic results keep the existing TTL and invalidation fence. Explicit Codex results bypass the completed cache. Pending and stale reads suppress both providers' positive evidence and preserve a safe unknown snapshot when available.

A busy host snapshot also carries reason stale. Previously restart returned confirmation-required before reaching the busy check. Valid restart requests now return busy and the current snapshot before checking revision or confirmation. The active login retains its queue entry until the terminal event. Tests exercise restart with and without B while the original login remains unresolved, verifying a single transition, a single start and no cancellation.

The coordinator extended scope to auth:checkConnection. ConnectionChecker now recognizes both Codex IDs and reads the same uncached projection. It records only the verdict and attaches codexHome to the response copy. No change was needed in connection-settings-methods.ts because it returns the checker result directly. ChatGPT requires chatgpt evidence. The API verdict requires apiKey with Ptah activation or active account confirmation and preserves a recorded credential rejection. Hosts without home auth retain the legacy ChatGPT check and fail closed for codex-api. Other providers never request the snapshot. No payer fallback or key submission was added.

## Changed files

- libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts
- libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts
- libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts
- libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts
- libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts
- libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts
- libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts
- libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts

## Final focused checks

- PASS exit 0, 4 suites, 151 tests, 0 snapshots, 5.623 s. Node warned about ES module loading for jest.config.ts before Jest ran successfully.
  `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts`
- PASS exit 0, no diagnostics. `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`
- PASS exit 0, no diagnostics. `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json`
- PASS exit 0, no diagnostics. `npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts`

## Coordinator notes

No open blockers. The connection check uses the host's local account and activation evidence. It does not perform a billable network verification. Verification used mocked host and login fixtures, with no live Electron sign-in or real credentials. No matching backend RPC CLI skill was listed in the workspace. No commit or push.
