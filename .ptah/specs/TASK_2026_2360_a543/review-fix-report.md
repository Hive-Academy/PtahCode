# Issue #1543 review fixes

## Finding 2

- `libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts:117` forwards explicit route refresh to the shared Claude login reader. Signed-out or unknown results suppress the earlier verified record through the existing route guard.
- `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts:179` and `providers-settings-state.service.ts:352` make the immediate route read after a completed Claude check reuse the reader memo. Ordinary route refreshes and failed check RPCs still request fresh evidence.
- `libs/backend/auth-providers/src/lib/accounts/claude-ambient-login-status.ts:134` and `:193` prevent a prior positive from surviving when a fresh read times out or an unclosed child prevents the attempt.
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts:431` seeds a connected memo and verified record, then checks signed-out and unreadable refreshes. The immediate route read uses one probe, and the later refresh drops both positives. The connection setup spec verifies the memo-read selection. The reader spec covers a read deadline and an unclosed child after positive evidence.

## Finding 3

- `libs/backend/auth-providers/src/lib/accounts/claude-ambient-login-status.ts:142` and `:217` warn with fixed text for read deadlines, unreadable probe outcomes, and probe timeouts. The warnings contain no CLI output, environment values, or credential data.
- `libs/backend/auth-providers/src/lib/accounts/claude-ambient-login-status.spec.ts:116` and `:355` assert the exact warnings and that normal signed-in and signed-out results emit none.

## Checks

The focused commands ran serially. The Electron DI smoke suite was skipped as requested. No Angular template markup changed.

- `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts` passed 29 tests.
- `npx.cmd jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts` passed 217 tests.
- `npx.cmd eslint libs/backend/auth-providers/src/lib/accounts/claude-ambient-login-status.ts libs/backend/auth-providers/src/lib/accounts/claude-ambient-login-status.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts` exited 0 with 3 warnings and no errors. The module-boundary rule was skipped because a cached Nx project graph was unavailable.
- `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` passed.

- `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` passed.

- `npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/accounts/claude-ambient-login-status.spec.ts` passed all 27 tests on the final run. The initial run caught a test-only TypeScript narrowing error. The first retry caught a change to the disposed-reader timestamp contract, which was restored before the passing run.

## Deferred

Finding 1 remains deferred. The deferral is also recorded in fix-report.md.
