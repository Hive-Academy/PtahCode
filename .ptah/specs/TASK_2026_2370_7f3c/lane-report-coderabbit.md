# CodeRabbit follow-ups for PR #1566

## PRRT_kwDOPngTds69ojqs — disputed

Electron always passes a credential checker to `CodexAppServerLaneAdapter` in `codex-lane-composition.ts`. Both detection and `ensureTokensFresh()` use that checker, which canonicalizes the home before probing. The adapter reaches the unresolved default in `readAccountStatus()` only when a host omits that checker. The remaining Electron caller of `runtime.probeAccount`, the lane start preflight, takes `resolved.lane.identity.normalizedHome` from the Electron profile resolver, whose `home()` already calls `canonical()`. Both Electron paths therefore probe the real home that login invalidates. No code change for this thread.

## PRRT_kwDOPngTds69ojq3 — fixed

Electron now clears the instantiated readiness reader's cache when successful sign-in calls `accountUpdated()` on the shared account probe. Any readiness probe already in flight can finish for its original callers, while reads issued after invalidation use a follow-up probe. The Electron composition spec covers a signed-out readiness result followed by a successful login and an ordinary signed-in read. The reader spec covers invalidation during an active read. The separate protocol notification is handled by the usage client for its own cache. Electron login is the production caller of the shared probe's `accountUpdated()`, so the fix uses that existing event path without adding a subscription.

## PRRT_kwDOPngTds69ojq9 — fixed

The auth facade obtains its delegate from `CodexHomeAuthService` on each operation, so the owner resolves the current target of the configured home for every read and cache clear. A filesystem alias regression spec retargets the home from a signed-out account to a signed-in account and verifies authentication, token status, sign-in outcome, billing mode, and invalidation.

## PRRT_kwDOPngTds69ojrI — fixed

An unreadable Codex sign-in outcome without models now yields `not-signed-in` when the catalog did not throw a classified error, preserving main's failure reason in that case. Classified catalog failures keep their reason when sign-in is unreadable. A signed-in account with no live catalog yields `no-live-source`, and a signed-in account whose catalog answers with an empty list still gets `[]`. The docstring and focused RPC cases reflect those outcomes.

## Files changed

- `apps/ptah-electron/src/di/codex-login-composition.ts` and `codex-login-composition.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.ts` and `codex-auth.service.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.ts` and `codex-readiness.reader.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts` and `provider-rpc.handlers.spec.ts`
- This lane report

## Verification

- Initial `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-login-composition.spec.ts apps/ptah-electron/src/di/codex-lane-composition.spec.ts` passed all 17 lane tests. The login spec failed to compile on its partial DI registration and missing readiness options. The harness now spies on the registered probe and supplies readiness options.
- `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-login-composition.spec.ts` passed all 6 tests after the harness correction.
- `npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.spec.ts` passed all 17 tests across both suites. Node emitted a Jest config module-format warning.
- `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts` passed all 77 tests. The run emitted a Jest config module-format warning and missing pricing-map warnings in unrelated model fixtures.

- `npx.cmd ts-node --transpile-only tools/degradation-audit/check-degradation.ts` passed with zero unsuppressed sites across 4,786 files.
- `npx.cmd eslint apps/ptah-electron/src/di/codex-login-composition.ts apps/ptah-electron/src/di/codex-login-composition.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.ts libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts` passed with zero errors and one `max-lines` warning in `provider-rpc.handlers.ts`.
- `git diff --check` passed.
- `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` passed.
- `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` passed.
- `npx.cmd tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` passed.

Ptah's dependency graph was partial. I used PowerShell and `rg` to trace the concrete call paths. Native CLI skill discovery was unavailable in this lane, which was already delegated by the parent session.
