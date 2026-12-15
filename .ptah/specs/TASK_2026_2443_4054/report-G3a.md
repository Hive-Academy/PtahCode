# G3a · #1732

Added a singleton NativeApiKeyAccess for masked status, serialized slot writes and revision-checked Gemini launch. CLI ids never read a slot. Status and route DTOs carry no credentials.

## Files changed
- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts`
- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts`
- `libs/backend/auth-providers/src/lib/di/register.ts`
- `libs/shared/src/lib/types/rpc/rpc-auth.types.ts`
- `libs/shared/src/lib/types/rpc.types.ts`

## Focused checks
- PASS (14 tests) — `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts`
- PASS — `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json`
- PASS — `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json`
- PASS — `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
- PASS (0 errors, 3 warnings in rpc.types.ts for two unused SkillSynthesis imports and file length) — `npx eslint libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts libs/backend/auth-providers/src/lib/di/register.ts libs/shared/src/lib/types/rpc/rpc-auth.types.ts libs/shared/src/lib/types/rpc.types.ts`

## Open integration
Coordinator notified. Export NativeApiKeyAccess from the auth-providers barrel for downstream consumers. Later handlers must use save/delete on the physical slot to advance revisions and wire status/forLaunch by connection id. Those files are outside G3a.
