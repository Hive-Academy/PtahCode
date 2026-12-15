# G2c · TASK_2026_2443_4054 · #1732

Changed under `libs/backend/agent-sdk/src/lib/`

- `errors/auth-required.error.ts` shares the existing typed native refusals.
- `helpers/sdk-query-options-builder.ts` and `helpers/sdk-query-runner.service.ts` reject native auth scopes before env resolution and check resolved IDs before building SDK options. Provider-session dispatch overrides are blocked.
- `sdk-agent-adapter.ts` rejects provider-session profiles and matches key owners literally except for the two direct Claude IDs.

## Focused checks

- PASS `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json`
- PASS `npx eslint libs/backend/agent-sdk/src/lib/errors/auth-required.error.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts` (0 errors, 3 max-lines warnings and 1 no-useless-assignment warning)
- PASS `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/errors/auth-required.error.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.session-env.spec.ts` (435 tests, 5 suites)

## Open issues

No G2c blocker. Specs were outside the write set. The existing suites do not directly assert Gemini sentinel isolation or cross-connection invalidation. The Codex guard covers the registered `openai-codex` ID. Extend it when `codex-api` is registered.
