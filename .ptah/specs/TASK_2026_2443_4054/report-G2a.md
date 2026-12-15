# G2a · #1732

Changed files under `libs/backend/auth-providers/src/lib/auth/`

- `provider-env-resolver.ts` returns an empty native API env before proxy lookup. The existing env map is `vars`.
- `provider-auth-resolver.ts`, `provider-proxy-pool.ts`, `strategies/api-key.strategy.ts` and `draft-verification.service.ts` refuse generic native requests before credential access.
- `provider-env-resolver.spec.ts` covers Gemini API, Antigravity CLI and OpenAI Codex, including sentinel isolation and switching to Claude.

## Checks

- PASS (43/43, non-fatal Jest config module warning) `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts`
- PASS `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json`
- PASS `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json`
- PASS `npx eslint libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts libs/backend/auth-providers/src/lib/auth/provider-proxy-pool.ts libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts libs/backend/auth-providers/src/lib/auth/draft-verification.service.ts`

No open G2a issues. No commits.
