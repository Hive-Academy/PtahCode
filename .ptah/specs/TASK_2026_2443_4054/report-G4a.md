# G4a · TASK_2026_2443_4054

Billing follows the provider ID. Only `gemini-api` receives `billingBasis: 'api-key'`. Execution validates the registered profile and compares the stored identity with the target ID on resume, including when the profile is shared. The resolver checks Gemini readiness through NativeApiKeyAccess.status after validation. Missing and unreadable credentials fail closed. CLI sign-in and ChatGPT sign-in skip key reads.

## Changed files

- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts` checks readiness independently of billing.
- `libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts` derives billing in the seed builder and checks the binding.
- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts` verifies ChatGPT isolation and generic setup rejection.
- `libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts` adds resume, catalog and mismatch tests.
- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.provider-session.spec.ts` rewrites the billing case in place and checks credential failures and sentinel isolation. The coordinator authorized this extension in message fc20f50a-7f52-4129-b941-6f7ac99bd714.

## Focused checks

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.provider-session.spec.ts` — Exit 0. All 3 suites and 160 tests passed, 0 snapshots, 4.15 s. Node warned that it failed to load jest.config.ts as an ES module. Jest ran all specified suites.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` — Exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — Exit 0, no diagnostics.
- `npx eslint libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.provider-session.spec.ts` — Exit 0, 0 errors and 1 max-lines warning at workspace-provider-profile-resolver.ts line 911 (923 counted lines, maximum 700).

## Open issues

No G4a blockers or pending decisions. The file-length and Jest configuration warnings remain. Checks covered the auth-providers lane only.
