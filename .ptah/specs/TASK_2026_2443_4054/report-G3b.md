# G3b · TASK_2026_2443_4054

## Changes

- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts` validates auth:setApiKey with AuthSetApiKeySchema and fixed error text. The antigravity slot accepts only a trimmed nonblank save or an explicit delete. NativeApiKeyAccess serializes mutations and advances revisions. Failed deletes re-read Gemini status and return a fixed failure. Successful mutations clear the gemini-api connection check, auth status and model cache. Status enumeration keeps one physical row per native slot. Codex save, blank clear, login and logout logic is unchanged.
- `libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts` resolves the generic key target once and rejects inferred native API ids and slots before settings writes. Debug logging omits credential parameters.
- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts` covers both successful mutations, two gemini-api check clears and auth cache invalidations, shared revisions, safe failures, uncertain deletion, inferred settings writes, masked status and custom provider saves. Existing Codex cases remain intact.

## Focused checks

All four checks passed twice. Final results follow.

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts` exited 0. 1 suite passed, 25 tests passed, 0 snapshots, 4.973 s. Node warned about loading jest.config.ts as an ES module. Jest completed successfully.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` exited 0. No diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` exited 0. No diagnostics.
- `npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts` exited 0. No diagnostics.

## Coordinator follow-up

- Warm Gemini session retirement and live consumer refresh remain downstream integration work. The handler advances the shared revision and invalidates caches. No provider-specific retirement hook was available in the write set. No global adapter reset was added.
- Verified by source inspection that G3d passes the injected singleton into ApiKeyMethods, and auth-providers registers it with Lifecycle.Singleton. The legacy constructor fallback creates a local instance for harnesses when omitted. Confirm host registration at phase review since an unwired host would have independent revisions. No live host or credential tests were run.
