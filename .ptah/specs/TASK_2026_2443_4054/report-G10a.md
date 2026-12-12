# G10a backend fixes for #1732

## Changes

1. Gemini API checks the native key status before discovery. A missing key yields `no-key`. Unreadable or disabled status yields `no-live-source`. The agy probe remains credential-free and shared. A signed-out CLI still gets `not-signed-in`. Gemini API gets `no-live-source` with valid credential-free persisted rows when available, otherwise an empty unavailable list. A separately registered Gemini fetcher is retained. RPC registers the agy probe once and logs only the classified probe failure. No endpoint or key forwarding was added.
2. Direct guard and one-shot tests assert the provider-session refusal for Gemini API. The runner test also checks that no provider environment was resolved and no query ran. Codex cases remain.
3. AuthRpcHandlers requires NativeApiKeyAccess and passes the same instance to key methods, connection checks and status probes. ApiKeyMethods no longer constructs a second instance. All four direct AuthRpcHandlers harnesses supply it. The existing direct ApiKeyMethods harness already supplied it.

## Files changed by G10a

- `libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts`
- `libs/backend/auth-providers/src/lib/provider-models.service.ts`
- `libs/backend/auth-providers/src/lib/provider-models.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.delete-stored-key.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.key-hint.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts`
- `.ptah/specs/TASK_2026_2443_4054/report-G10a.md`

## Focused checks

Ran one check at a time. All paths below are relative to the worktree.

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts` — 2 suites, 96 passed, exit 0.
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/provider-models.service.spec.ts` — 1 suite, 112 passed, exit 0.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.delete-stored-key.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.key-hint.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts` — 6 suites, 268 passed, 1 existing skip (registers all nine auth RPC methods), exit 0.

Jest emitted a Node ES module warning for the TypeScript config files. The first RPC run had a TS2345 literal widening error in the new fixture (5 suites passed, 1 failed to compile, 181 tests passed, 1 skipped). Narrowed the fixture literals and reran all six successfully.

### Mutation

Used the same two-spec agent-sdk command with temporary Jest beforeAll hooks removing `gemini-api` from the actual in-memory `PROVIDER_SESSION_PROVIDER_IDS` array in both isolated suites. The shared source remained untouched. Exit 1, 2 suites failed, 2 tests failed and 94 passed. The guard did not throw and runOneShot reached the resolver trap. Removed both hooks and reran with 96/96 passing.

### TypeScript and lint

- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — before editing 0 errors, after 0 errors, both exit 0.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` — before editing 0 errors, after 0 errors, both exit 0.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — before editing 0 errors, after 0 errors, both exit 0.
- `npx eslint libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts libs/backend/auth-providers/src/lib/provider-models.service.ts libs/backend/auth-providers/src/lib/provider-models.service.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.delete-stored-key.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.key-hint.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts` — exit 0, 0 errors, 3 warnings. Two files exceed max-lines (provider-models.service.ts and provider-rpc.handlers.ts). The existing non-null assertion at provider-models.service.spec.ts:1642 also warned.

## Open issues and host coverage

- A key-only user without a saved catalogue still needs an official key-backed listing surface for live discovery when agy cannot list. This requires a separate decision and implementation. No live credential or network test was used.
- Electron phase-2-libraries.ts and cli-engine/container.ts call registerAuthProvidersServices, which binds NativeApiKeyAccess as a singleton. No separate VS Code host registration was found to verify. No missing binding was identified in the host paths found. No app or frontend changes by G10a.
