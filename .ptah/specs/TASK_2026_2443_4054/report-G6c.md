# G6c · TASK_2026_2443_4054 · #1732

## Changed files

- `libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts` uses the projected identity for resume, rejects a different runtime, and records the shared credential kind on new Gemini seeds. Only the API kind gets API billing.
- `libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts` covers new seeds, repeated restore with frozen evidence, conflicting billing, explicit IDs, settings changes and mismatch guards.
- `libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.ts` blocks both gateway fallback paths for Codex and provider sessions. The bridge still imports the guard as `isNativeCodexBinding`. The typed profile-change reply remains Codex-only.
- `libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.spec.ts` (new) covers both Codex IDs, projected Gemini and CLI bindings, typed errors and legacy Claude retry.

## Checks

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts` — exit 0, 10/10 passed.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` — exit 0, passed with no output.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — exit 0, passed with no output.
- `npx jest --config libs/backend/gateway-chat-bridge/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.spec.ts` — exit 0, 6/6 passed.
- `npx tsc --noEmit --project libs/backend/gateway-chat-bridge/tsconfig.lib.json` — exit 0, passed with no output.
- `npx tsc --noEmit --project libs/backend/gateway-chat-bridge/tsconfig.spec.json` — exit 0, passed with no output.
- `npx eslint libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.ts libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts` — exit 0, passed with no output.
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.provider-session.spec.ts` — exit 1, 40/41 passed, 1 failed (see below).
- Ptah diagnostics initially timed out, then returned clean coverage, 0 errors and 0 warnings. Jest emitted Node module-loading warnings for the TypeScript configs and ran the suites.

## Open issues and handoff

- Coordinator action outside the write set. The additional resolver suite failed only at `workspace-provider-profile-resolver.provider-session.spec.ts:119`. Add `credentialKind: 'cli-sign-in'` to the expected new Antigravity seed at line 122. Existing missing/unreadable key, CLI zero-read and sentinel checks passed. Key availability remains enforced by WorkspaceProviderProfileResolver.
- G6b must pass the successful `resolveNativeSessionProvider(...).identity` as `ExecutionProfileRequest.existingIdentity` and through the gateway session identity lookup. Block unsuccessful projections before target selection. Only the metadata layer has original evidence. Keep `writeBinding` for existing metadata writes. G6c does not reconstruct evidence from settings or modify the strict identity. D-28 keeps totals-only sessions on CLI sign-in. D-29 uses `cli-sign-in` and `api-key`.
- Gateway tests cover the fallback predicates. End-to-end persistence and host lookup depend on G6b. No changes to shared contracts, credential stores or other lanes.
