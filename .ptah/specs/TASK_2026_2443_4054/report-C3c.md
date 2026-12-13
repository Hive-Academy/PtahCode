# C3c · TASK_2026_2443_4054 · GitHub #1732

## Outcome

Implemented the confirmed Codex commands and registered both new methods. Codex schema failures, wrong confirmations and stale requests return confirmation-required before any requested mutation. Each transition runs inside AuthStatusCache.duringCodexTransition. Results include fresh home facts and separate storage, activation and logout outcomes. A committed save or deletion remains successful if the native operation fails. The RPC handlers clear connection checks and model caches for both Codex routes.

Only NativeApiKeyAccess.forCodexActivation reads the current trimmed Codex credential for login. It refuses pending changes and stale revisions. forLaunch remains Gemini-only. Tests use sentinels and check RPC results, logs, telemetry and broadcasts. The existing schema and registry suites were exercised without fixture changes. The obsolete skipped registration fixture now checks every declared method.

The coordinator approved the home service and test extension in message 9d436ec6-4be7-4c11-8644-06e92d57f940. The optional callback runs inside the same queue after durable invalidation and successful storage. It checks the captured marker, generation, normalized path, payer kind and native revision before activation or owned logout. Uncertain ownership skips logout. A separate test covers intervening ownership changes that reconciliation would otherwise hide.

Interactive login returns live browser/device instructions while the queue and cache remain fenced through terminal success, failure or cancellation. The host command runner uses the same confirmation guard. Coordinator approval 4e4112ff-14a8-400b-aa5f-ad0f16db4781 permits a fresh getSignInOutcome probe for the active ChatGPT transition home so CodexLoginService can finish. Only ChatGPT can pass that probe. It bypasses the queue without changing state. Admission, token checks and snapshots remain fenced.

## Files changed

- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.delete-stored-key.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts`
- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts`

## Focused checks

All eight final commands ran sequentially and exited 0. Both Jest runs emitted the Node ES module warning for jest.config.ts and then passed.

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts` — 2 suites passed, 55 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` — 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — 0 diagnostics.
- `npx eslint libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts` — 0 errors, 0 warnings.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.delete-stored-key.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts libs/backend/rpc-handlers/src/lib/host-profile/manifest.spec.ts libs/backend/rpc-handlers/src/lib/rpc-allowlist.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts` — 7 suites passed, 279 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — 0 diagnostics.
- `npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.delete-stored-key.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts` — 0 errors, 0 warnings.

## Coordinator handoff

No open C3c decisions. No CLI skill was required by the brief. No commit or push. No renderer, settings, assignments, launch credentials or unrelated worktree files changed by this lane. The manifest and allowlist passed through registration alone.

No live account, real credential, Electron session or cross-process run was used. First-turn refusal is tested at the home admission boundary. Live dispatch and UI refresh belong to downstream batches. The existing account/read limitation remains for external API-to-API swaps with no observable kind change. The renderer must supply a fresh revision and the appropriate confirmation, including B for API and unknown homes. The temporary zero revision receives no special handling.
