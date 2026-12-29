# L1 implementation report

Implemented the auth and runtime contracts for TASK_2026_2479_bef6. L2 and L3 own runtime wiring and end-to-end verification.

## Contracts for the next lanes

- In `select-codex-executable.ts`, await `assertCodexApiExecutableSupported(selected, bundledFallback?)` before reading a key. Both arguments are `CodexExecutableSelection`. The function returns `Promise<void>` and throws the section E error using only parsed numeric version or unknown. Check the actual fallback again when switching binaries. Use `[...CODEX_API_APP_SERVER_ARGS]` for every API spawn. This frozen tuple contains app-server and only the two guard overrides. The API floor is `CODEX_API_MIN_SUPPORTED_VERSION` (0.177.3). The subscription floor remains 0.165.0.
- In `native-api-key-access.ts`, `NativeApiKeyAccess.forCodexApiLaunch(expectedRevision: number): Promise<CodexApiLaunchCredential | undefined>` and `forLaunch('codex-api', expectedRevision)` return the same handle type. Capture the concrete handle in the host admission closure and await `isLaunchCredentialCurrent(cred): Promise<boolean>` before each dispatch. This checks local writes and revision around a fresh slot read and compares private SHA-256 digests with timingSafeEqual. GeminiConnectionId retains the Gemini return type.
- In `codex-runtime.types.ts`, `CodexApiLaunchCredentialPort` exposes readonly revision and `materializeEnv(): { PTAH_CODEX_API_KEY: string }`. Pass it separately from profile and MCP maps. Materialize once after wrapping the local request. Only the final child env should receive a spread of that object. Spreading exposes the raw value and drops serialization guards.
- In `codex-stderr-tail.ts`, call `tail.setActiveSecret(env.PTAH_CODEX_API_KEY)` before spawn or construct `new CodexStderrTail(activeSecret)`. Append original chunks. A private partial match is withheld between chunks. Use `scrubActiveSecret(text, activeSecret?)` or `redactCodexDiagnostics(text, activeSecret?)` on complete diagnostics before shortening.
- `buildCodexExecutionProfile` derives frozen `apiProvider?: CodexApiProvider` from providerId, pinned to ptah-api, PTAH_CODEX_API_KEY and https://api.openai.com/v1. L3 must supply providerId to `codexProfileFingerprint` when rebuilding policy in `RuntimeContext.updateNextTurn`. Only codex-api hashes the env-key transport. Persist and validate `CodexThreadIdentity.apiTransport?: 'env-key'` for API threads.
- These exports are in the listed modules. Package barrels use explicit exports and are outside L1. The coordinator should arrange barrel exports if other projects need direct imports.

## Files changed

- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts`
- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts`
- `libs/backend/codex-runtime/src/lib/select-codex-executable.ts`
- `libs/backend/codex-runtime/src/lib/select-codex-executable.spec.ts`
- `libs/backend/codex-runtime/src/lib/codex-stderr-tail.ts`
- `libs/backend/codex-runtime/src/lib/codex-stderr-tail.spec.ts`
- `libs/backend/codex-runtime/src/lib/codex-runtime.types.ts`
- `libs/backend/codex-runtime/src/lib/codex-execution-profile.ts`
- `libs/backend/codex-runtime/src/lib/codex-execution-profile.spec.ts`

## Decisions

Home admission now refuses codex-api without probing and keeps all subscription busy and revision checks. Legacy state tests continue to check snapshots. The activation RPC still calls forCodexActivation, so it remains deprecated. The probe caches the initialization result by path, mtime and size. It uses an isolated temporary home and cwd, a fresh environment, disabled network settings, and only stdio initialize. It requires a valid reply and clean exit without configuration refusal. No provider flags or keys enter the probe.

## Verification

- Focused Jest with runInBand, coverage disabled and runTestsByPath passed 59 tests in 2 auth-providers suites and 97 tests in 3 codex-runtime suites. Node warned about loading the TypeScript Jest configs. Both projects ran successfully.
- Both requested tsc --noEmit spec projects passed. No outside-file type errors. Ptah diagnostics reported zero errors. The Gemini union is checked by a typed fixture matching the adapter call. The CLI adapter project was outside this verification scope.
- ESLint exited 0 for all 11 TypeScript files. The Nx boundary rule skipped because the cached graph was absent. Reviewed the ESLint constraints and checked that codex-runtime has no auth-providers import.
- Captured the subscription fixture hash before changing the builder and pinned sha256:cb2d22140c8785620c9e2815f59746fdf4fa9a27bfbbc12d0bcf738c176d0313.
- Tests used fake keys and a temporary POSIX executable. Windows execution, real Codex behavior, network isolation at the OS level, real RPC turns, MCP and shell inheritance remain unverified in L1. The L3 real-binary matrix remains necessary.
- Loaded ddd-architecture. typescript-advanced-types was absent from the local inventory.
