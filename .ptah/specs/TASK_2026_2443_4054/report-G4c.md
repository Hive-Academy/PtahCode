# G4c — ACP session authentication

## Changes

- `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts` adds `ProviderSessionOpenRequest.credentialKind?: SessionCredentialKind`. D-29 corrects D-27 to the existing shared values `'cli-sign-in' | 'api-key'`. Omission keeps CLI behavior.
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts` requires a nonblank key and successful advertised `gemini-api-key` authentication after initialize on each API connection before new, resume or load. CLI authentication remains challenge-driven with advertised `oauth-personal`. API rejection stops the child and blocks retry, attach fallback and prompt respawn. Authentication failures use sanitized errors. The runtime redacts the key in stderr and error text and withholds nested API error data from logs and prompt observers.
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts` adds fake-agent coverage of ordering, both credential paths, missing method, blank key, service failure, timeout, rejection during authentication, create, resume, load and prompt, blocked reuse and sentinel disclosure.

## G4e handoff under D-31

Match only for `gemini-api`. The discriminant is `ProviderSessionErrorCode`, exported with `ProviderSessionError` and `ProviderSessionEvent` from `@ptah-extension/provider-session-contracts` via `libs/backend/provider-session-contracts/src/index.ts`.

- Failed open throws `AcpProviderSessionError` exported from `@ptah-extension/acp-runtime` via `libs/backend/acp-runtime/src/index.ts`. Read `error.code`.
- After open, handle `ProviderSessionEvent` with `event.type === 'error'` and read `event.error.code`. The error payload is a `ProviderSessionError`.

| Code | Host action |
| --- | --- |
| `auth-required` | ACP authentication required (-32000) on API authentication or subsequent session work. Record rejection against the launch revision only. CLI can also emit this code, so gate on provider id. |
| `protocol-unsupported` | Unsupported, including missing advertised method. Leave rejection state unchanged. |
| `handshake-timeout` | Unavailable. Leave rejection state unchanged. |
| `request-failed` | Includes missing key or other authenticate RPC errors. No evidence of rejection. |

G4e owns recording against the expected revision from launch for chat and background runs. G4c has no revision store. No new setter or host changes were made.

## Focused checks

- `npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts` — final exit 0, 1 suite passed, 71/71 tests passed, 0 snapshots, 1.842 s. Node warned that it failed to load jest.config.ts as an ES module. Jest completed. The initial test compile caught TS2322 for the stale sign-in literal, corrected per D-29. An intermediate run passed 69/69 before adding the final two cases.
- `npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/provider-session-contracts/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx eslint libs/backend/provider-session-contracts/src/lib/provider-session.types.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts` — exit 0, 0 errors, 1 warning. `acp-session-runtime.ts` line 1006 triggers `max-lines` (1917 counted, maximum 700). The existing runtime already exceeded the limit.

## Open items

The host revision integration above remains assigned to G4e. Verification used the scripted fake agent with sentinel values only. No live agy or real credential was used. No other coordinator decision is pending.
