# G2b · TASK_2026_2443_4054 · #1732

Gemini API preserves its selected ID and independent retry-after bucket. It shares Antigravity discovery, cache, tiers and effort metadata. Tests cover concurrent discovery, stale lists, credential isolation, native setup and dispatch.

## Changed files under `libs/backend/auth-providers/src/lib/`

- `provider-models.service.ts`
- `provider-models.service.spec.ts`
- `auth/workspace-llm-resolver.ts`
- `auth/workspace-llm-resolver.spec.ts`
- `auth/background-target-resolver.spec.ts`

`auth/active-provider-resolver.ts` already preserved the selected ID and needed no edit.

## Focused checks

- PASS (251 tests in 3 suites) `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/provider-models.service.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts`
- PASS `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json`
- PASS `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json`
- PASS (0 errors, 3 warnings) `npx eslint libs/backend/auth-providers/src/lib/provider-models.service.ts libs/backend/auth-providers/src/lib/provider-models.service.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/active-provider-resolver.ts`

The initial Jest run failed the Codex tier test. Reading native metadata from the provider registry fixed it. Both subsequent runs passed.

## Open issues

No G2b blockers. Existing lint warnings cover two oversized files and one non-null assertion. Jest emitted a config module warning. No live credential or runtime checks.
