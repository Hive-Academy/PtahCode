# G1a · #1732

Under `libs/shared/src/lib/providers/` I added `native-connection-ids.ts` and `native-connection-ids.spec.ts`, and updated `entries/provider-session-provider-entries.ts`, `provider-registry.ts`, `provider-registry.spec.ts` and `index.ts`.

Gemini API uses the Antigravity profile and usage pricing. Only `gemini-api` maps to the `antigravity` slot and back. Generic Ptah CLI lookup excludes native runtimes.

## Checks

- PASS (70 tests, twice) `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/native-connection-ids.spec.ts libs/shared/src/lib/providers/provider-registry.spec.ts`
- PASS  `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
- PASS (twice) `npx tsc --noEmit --project libs/shared/tsconfig.spec.json`
- PASS (twice, caveat below) `npx eslint libs/shared/src/lib/providers/native-connection-ids.ts libs/shared/src/lib/providers/native-connection-ids.spec.ts libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts libs/shared/src/lib/providers/provider-registry.ts libs/shared/src/lib/providers/provider-registry.spec.ts libs/shared/src/lib/providers/index.ts`

## Open issues

Jest warned about config module loading. ESLint skipped `@nx/enforce-module-boundaries` because no cached graph was available. Backend store, RPC and background caller tests and runtime fallback removal are outside G1a. Review downstream quota handling since `planOwnerProviderId` still maps both connections to the shared profile.
