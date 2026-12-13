# G1b · #1732

Changed the six files listed in the ESLint command. Gemini shares Antigravity’s catalogue and all four ACP policies while retaining its stored identity. Added RPC literals, clarified the adapter comment and preserved the ProviderId union. Specs cover both identity directions and separate quota owners.

## Focused checks

- PASS `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/claude-connection-ids.spec.ts libs/shared/src/lib/providers/background-role-matrix.spec.ts` (31 tests, including all four registry cases. Nonfatal Jest config module warning.)
- PASS `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
- PASS `npx tsc --noEmit --project libs/shared/tsconfig.spec.json`
- PASS `npx eslint libs/shared/src/lib/providers/claude-connection-ids.ts libs/shared/src/lib/providers/claude-connection-ids.spec.ts libs/shared/src/lib/types/ai-provider.types.ts libs/shared/src/lib/types/rpc/rpc-providers.types.ts libs/shared/src/lib/providers/background-role-matrix.ts libs/shared/src/lib/providers/background-role-matrix.spec.ts`

## Open issues

None in G1b. The quota test uses the concurrent registry fix. Resolver quota handling and runtime credential isolation are outside this write set. No keys or logging paths were involved.
