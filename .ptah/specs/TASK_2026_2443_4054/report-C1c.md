# C1c • TASK_2026_2443_4054 • GitHub #1732

## Result

Both `openai-codex` and `codex-api` return an empty environment before cache or proxy lookup. The legacy `codex` dispatch alias keeps its empty environment without gaining connection identity. Quota checks still precede resolution. Codex refusals retain the selected connection ID through generic auth, SDK guards, curator proxy and draft verification. Native intent must match the connection.

D-68 uses the existing `oauth-proxy` strategy solely for native ownership or refusal on both Codex connections. Both entries have `requiresProxy: false`. The flag lives in `entries/codex-provider-entry.ts`, so the registry file itself was unchanged. Effective route carries the ID and RPC reports `oauth` for ChatGPT sign-in and `api-key` for Codex API. No credential fallback was added.

Tests cover zero SDK construction after the guard, zero draft SDK execution, zero proxy factory calls, no generic key lookup, no sentinel leakage, and distinct refusal identities. These are focused unit checks with mocks. No live account or App Server was used.

## Changed files

- `libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts`
- `libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts`
- `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.ts`
- `libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/effective-route.ts`
- `libs/backend/auth-providers/src/lib/auth/effective-route.spec.ts`
- `libs/backend/agent-sdk/src/lib/errors/auth-required.error.ts`
- `libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts`
- `libs/shared/src/lib/providers/entries/codex-provider-entry.ts`
- `libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts`
- `libs/shared/src/lib/types/auth-strategy.types.ts`
- `libs/shared/src/lib/types/auth-strategy.types.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.ts`
- `libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts`
- `libs/backend/auth-providers/src/lib/auth/draft-verification.service.ts`

The entry flag and spec, shared strategy and spec, effective routes and specs, SDK error and spec, and draft classifier are covered by the coordinator extensions. The native refusal spec is new.

## Final focused checks after restart

All commands exited 0. Jest passed 335 tests across 12 suites with no snapshots. TypeScript and ESLint produced no diagnostics. ESLint covered all 19 source and test files.

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/effective-route.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/draft-verification.service.spec.ts` — Test Suites: 8 passed, 8 total, Tests:       234 passed, 234 total
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts` — Test Suites: 1 passed, 1 total, Tests:       9 passed, 9 total
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts libs/shared/src/lib/types/auth-strategy.types.spec.ts` — Test Suites: 2 passed, 2 total, Tests:       83 passed, 83 total
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts` — Test Suites: 1 passed, 1 total, Tests:       9 passed, 9 total
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` — exit 0
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — exit 0
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — exit 0
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — exit 0
- `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` — exit 0
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0
- `npx eslint libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.ts libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/effective-route.ts libs/backend/auth-providers/src/lib/auth/effective-route.spec.ts libs/backend/agent-sdk/src/lib/errors/auth-required.error.ts libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts libs/shared/src/lib/providers/entries/codex-provider-entry.ts libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts libs/shared/src/lib/types/auth-strategy.types.ts libs/shared/src/lib/types/auth-strategy.types.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts libs/backend/auth-providers/src/lib/auth/draft-verification.service.ts` — exit 0

The initial auth run found one draft classifier mismatch for `codex-api`. Extending the existing Codex guard fixed it. The initial RPC run hit TS4111 in C2a's activation state file. The owning lane corrected that file and the RPC rerun passed.

## Coordinator follow-up

No C1c blockers. Native Codex readiness remains assigned to later work per coordinator guidance. The RPC tests here verify strategy and modality only. No concurrent-lane files were edited by C1c.
