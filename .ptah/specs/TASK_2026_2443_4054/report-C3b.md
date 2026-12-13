# C3b · Codex API login boundary

Completed the four-file write set for TASK_2026_2443_4054, GitHub #1732. The brief specifies no required skill. No commits or pushes.

## Changes

- `libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.spec.ts`
- `libs/backend/codex-runtime/src/lib/codex-account-login-client.ts`
- `libs/backend/codex-runtime/src/lib/codex-account-login-client.spec.ts`

The login service refuses blank credentials and activation after disposal. It maps rejected native calls to fixed copy without logging, starting interactive login, clearing caches or signalling success. Browser and device subprocesses exclude ambient OPENAI_API_KEY and CODEX_API_KEY case-insensitively. Existing cancellation and logout behavior remains covered.

The App Server client refuses blank keys and invalid requested homes before process creation. Missing, invalid or mismatched verified homes fail closed and the process is closed. Only the single account/login/start request with type apiKey carries the sentinel. Tests cover returned errors, logger calls, subprocess inputs, callback behavior and request contents. No live credentials or live sign-in were used.

## Focused checks

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.spec.ts` — exit 0, 1 suite passed, 25/25 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` — exit 0, no output.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — exit 0, no output.
- `npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-account-login-client.spec.ts` — exit 0, 1 suite passed, 30/30 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json` — exit 0, no output.
- `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json` — exit 0, no output.
- `npx eslint libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.spec.ts libs/backend/codex-runtime/src/lib/codex-account-login-client.ts libs/backend/codex-runtime/src/lib/codex-account-login-client.spec.ts` — exit 0, no output.

Both Jest invocations emitted a Node warning about loading jest.config.ts as an ES module and completed successfully. Ptah diagnostics on all four files returned zero errors and zero warnings.

## Coordinator handoff

No blocker or additional write requested. The existing loginWithApiKey(home, apiKey) contract remains intact. C3b cannot establish the provenance of a supplied key. The host must read the saved codex slot for codex-api inside the confirmed activation path and pass the resolved home. NativeApiKeyAccess.forLaunch is Gemini-only. Use C2a transition for the fresh account check and ownership mark after native success. No host RPCs, storage, provider assignments or other lanes' files were edited.
