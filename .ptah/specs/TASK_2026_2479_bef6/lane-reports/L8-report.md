# L8 Codex API key RPC migration

## Outcome

Codex key writes use the shared NativeApiKeyAccess instance. A stale revision or a second writer during commit is refused. Every attempted write clears just the codex-api check and model caches and invalidates auth status, including uncertain store failures. Each invalidation is independent. No key handler calls a home, login, logout, or consent port. The subscription status probe remains available for the migration note and subscription sign-in.

The two obsolete methods remain registered. The existing CodexCommandResult envelope supports a safe refusal, so rpc.types.ts, the host registry baseline and the remote policy are unchanged. The runtime barrel already exports assertCodexApiExecutableSupported from @ptah-extension/codex-runtime.

## L10 contract

- `auth:getAuthStatus` with `{}` or `{ providerId: 'codex-api' }` returns `nativeApiKeyStatus['codex-api']` with `{ status: 'saved' | 'missing' | 'unreadable', revision: number, keyHint?: string }` for an available native slot. Only saved rows may have a masked hint. Check for an absent or disabled row or absent revision on older hosts. Refresh before writing if the revision is unavailable. Zero is valid. The host samples the revision around the slot read and retries if a write intervenes.
- Use `codexHome?.homeAccount === 'apiKey'` for the migration note. The key row survives signed-out, ChatGPT, legacy API, busy and stale home states. Do not use home revision, ptahActivated or activeAccountConfirmed for the API connection.
- `auth:setApiKey` takes exactly `{ provider: 'codex', apiKey: string, expectedKeyRevision: number }`. The key is trimmed and must be nonblank. Use the same method for replacement.
- `auth:deleteStoredKey` takes exactly `{ providerId: 'codex', expectedKeyRevision: number }`. Confirm in the renderer. Both methods require the nonnegative integer revision from the row. Omit intent, confirmation and expectedRevision. The shared multi-provider types leave expectedKeyRevision optional because other providers do not require it. Codex request schemas enforce it.
- Both writes return `{ success: true }` or `{ success: false, error: string, reason?: 'stale-revision' | 'storage-failed' }`. Invalid input returns fixed error text without a reason. Refresh status after a write or stale refusal. A successful write increments the revision. No write response includes the key, home or activation state.
- Stop calling `auth:activateSavedCodexKey` and `auth:setCodexActiveAccountConsent`. For any input both return `{ success: false, reason: 'unavailable', storage: 'unchanged', activation: 'unchanged', logout: 'unchanged', codexHome: { homeAccount: 'unknown', installed: false, revision: 0, busy: false, ptahActivated: false, activeAccountConfirmed: false, reason: 'stale' } }`. This is a fixed compatibility response.
- `auth:checkConnection` with `{ providerId: 'codex-api' }` returns the existing ConnectionCheckRecord without codexHome. Local verification requires supported selected and fallback executables plus a saved slot. Unusable binaries yield not-installed, missing keys no-stored-credential, unreadable slots unclassified. Superseded checks can be cancelled. A prior credential-rejected record remains authoritative until cleared. No inference request is made.

## Files changed

- `libs/backend/remote-access/src/lib/policy/remote-capability-registry.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.delete-stored-key.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts`
- `libs/shared/src/lib/types/rpc/rpc-auth.types.ts`

## Focused verification

- RPC handlers Jest passed 246 tests in six suites. Coverage includes stale and overlapping writes, no home/login/logout calls, strict request shapes, sentinel checks on results, logs and failures, cache isolation, the home and slot matrix, and executable gating before slot reads.
- Remote access Jest passed 18 tests in one suite including all four HOST_ONLY regressions. Total 264 tests. Both runs used --runInBand --coverage=false --runTestsByPath. Node warned about loading the TypeScript Jest configs and both runs completed successfully.
- The three requested tsc --noEmit checks passed for rpc-handlers, shared and remote-access tsconfig.spec.json. No other-lane diagnostics appeared.
- ESLint on all 13 changed TypeScript files exited 0. The Nx module-boundaries rule was skipped because the cached project graph was unavailable. The supplemental Ptah diagnostics call exceeded its 1024 MB limit. The direct compiler checks above completed.
- The executable selector and support gate were mocked for the RPC tests. Real CLI, keyring, host composition, frontend, and end-to-end runs were outside L8. No real credentials or Codex home contents were used.
