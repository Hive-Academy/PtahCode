# G4b · TASK_2026_2443_4054

ACP now passes SessionCredentialKind. CLI and omitted kinds strip inherited and supplied GEMINI_API_KEY and use oauth-personal. Only api-key with a nonblank stored key selects gemini-api-key and injects the trimmed key.

## Files changed

- `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts`
- `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts`
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts`

## Focused checks

- PASS (75/75, Node emitted a Jest config module warning) `npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts`
- PASS `npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json`
- PASS `npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json`
- PASS `npx eslint libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts`

## Open issues

No G4b blockers. G4c owns ProviderSessionOpenRequest.credentialKind and mandatory authentication before API work. The internal request type uses an optional Pick until the shared contract lands. Missing or blank API keys yield no auth method.
