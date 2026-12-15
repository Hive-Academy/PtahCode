# C9a · Codex phase review D-78 · GitHub #1732

Six backend source and test files changed. No frontend or provider registration edits. D-12 remains in effect. All login tests use fakes.

- `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts`

## 1. Status flicker

Changed auth-status-cache.ts and its spec. invalidateCodex() advances a separate Codex generation and performs normal invalidation on both edges of duringCodexTransition. Both compute and readCodexHome use that generation for Codex evidence. A generic invalidation still prevents cache writes. A test invalidates inside the home snapshot and checks the authenticated flag, token freshness, saved slot, home and empty cache. Existing tests cover pending and completed transitions.

Audited api-key-methods.ts. Save (210), activate (292), consent (298) and delete (434) converge on codexCommand and duringCodexTransition at 382. Interactive login uses the same wrapper at interactive-login-methods.ts:171, including cancellation through the terminal callback. No standalone generic invalidation needed conversion. Checks B, D and E passed.

## 2. Concurrent login

Changed codex-home-auth.service.ts, interactive-login-methods.ts and both specs. transition checks pending synchronously before incrementing or queueing. It returns false immediately under its boolean contract. The RPC reads a fresh snapshot and reports busy for a busy home when perform did not start. The cross-instance test takes both snapshots before the first enqueue and awaits refusal before releasing the first login. The RPC test verifies the new busy snapshot and no second start. Checks A through E passed.

## 3. Bounded ownership

Changed interactive-login-methods.ts and its spec. CodexLoginService.start emits to a new attempt's observer at codex-login.service.ts:148. Its reuse paths at 134 and 140 do not attach that observer. Require a matching observed attempt ID before publishing the returned state. Ignore foreign and late events. Bound start and terminal completion together to 630,000 ms, including a 30-second cleanup margin. Clear the timer on exit and unref it while waiting. Tests cover missing and mismatched ownership, ignored callbacks and timeout release. Checks B, D and E passed.

The ten-minute value mirrors CODEX_LOGIN_TIMEOUT_MS at codex-login.service.ts:29 because the public provider barrel does not export it. Keep the values aligned if the service timeout changes.

## 4. Host queue sharing

Verified by source inspection and check A. Electron phase-0-platform.ts:46 invokes registerPlatformElectronServices. libs/backend/platform-electron/src/registration.ts:146 binds global STATE_STORAGE by useValue. Electron phase-2-libraries.ts:318 registers auth. CliDIContainer.setup in libs/backend/cli-engine/src/lib/container.ts:509 calls registerPlatformCliServices. libs/backend/platform-cli/src/registration.ts:103 binds global STATE_STORAGE by useValue. The CLI workspace override targets WORKSPACE_STATE_STORAGE. Thus forHost instances in each host container use one storage identity and share the WeakMap queue. No storage-free fallback needed for these hosts. The service spec exercises shared storage across two instances. This is in-process serialization only.

## 5. Benchmark registration

Verified by source inspection. The CLI container calls registerAuthProvidersServices at container.ts:740 before registerCliCodexLaneFactory at 896. libs/backend/auth-providers/src/lib/di/register.ts:113 calls registerProviders. providers/register-providers.ts:82–86 registers SDK_CODEX_HOME_AUTH with an instanceCachingFactory over CodexHomeAuthService.forHost. This supplies codex-lane-runtime-composition.ts:159 through the same chain as Electron. No registration change or benchmark execution needed.

## Focused verification

- A. Home service Jest passed 40/40 tests, 1/1 suite, exit 0.
- B. RPC Jest passed 118/118 tests, 3/3 suites, exit 0. The first run passed assertions but stayed open due to a pending simulated login timer. Stopped that process (143), added unref and verified clean exit on rerun. Both projects emitted a Node ES module loading warning for jest.config.ts.
- C. Auth providers lib and spec TypeScript checks each exited 0, no diagnostics.
- D. RPC handlers lib and spec TypeScript checks each exited 0, no diagnostics.
- E. ESLint on all six changed files exited 0, no output.

```sh
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts
```

Additional ptah_get_diagnostics for the six files exceeded its 1024 MB memory limit and reported them unchecked. The four direct tsc checks above completed. No open coordinator decisions.
