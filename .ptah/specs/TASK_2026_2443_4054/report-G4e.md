# G4e · TASK_2026_2443_4054

Implemented D-12, D-30, D-31, D-32 and D-32b in the approved scope, including the coordinator's launch-owner correction. No commit or push.

## Files changed

Original write set

- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.ts`
- `apps/ptah-electron/src/di/provider-session-composition.ts`
- `apps/ptah-electron/src/di/provider-session-composition.spec.ts`

Additional scope approved by the coordinator (message c883b652-5139-479a-9893-43fb6ef69cea)

- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-history-port.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-history-port.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.spec.ts`
- `libs/backend/rpc-handlers/src/index.ts`

This report is `.ptah/specs/TASK_2026_2443_4054/report-G4e.md`.

## Behavior

- Chat passes the seed provider id and history passes the stored execution provider id. Open options include the id and non-secret key revision. The pool checks them separately for reuse, including loaded history and warm entries without native ids. It refuses a change during an active turn, closes an old idle entry before reopening, and rechecks revision under the lock, at dispatch and after open.
- Only Gemini API can request a launch key. The launch callback uses the shared NativeApiKeyAccess.forLaunch with the expected revision. Missing, unreadable, blank and stale credentials fail closed. Chat strips inherited GEMINI_API_KEY. Antigravity CLI keeps CLI sign-in and CLI usage prewarm. API sessions skip that prewarm.
- Electron registers a separate Gemini API background binding with agy detection and profile. AsyncLocalStorage keeps revision and opaque owner per run across the runner's own signal. A missing launch credential never records rejection.
- The shared ConnectionCheckRecorder receives credential-rejected only for a current launch revision on chat auth-required at open or on the event stream, or on background auth/signed-out after key binding. The rejection takes a fresh sequence, fencing older successes. Existing key mutation handlers clear the recorder. Unsupported method and handshake timeout leave rejection state alone.

## Coordinator action for G7a

The coordinator accepted these two type additions for wave integration (message 23fecb61-1893-4235-9759-5fafc0b48ee7). Add `readonly ownerKey?: string` to both interfaces. The runtime values already exist. No contract casts or edits to these two files were needed here.

- `ProviderSession` in `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts:180`. Read `live.ownerKey` on the acquired session for each turn.
- `BackgroundRunResult` in `libs/backend/agent-sdk/src/lib/background-run/background-run.types.ts:85`. Read `result.ownerKey` on the returned run result.

Every production owner write is in `apps/ptah-electron/src/di/provider-session-composition.ts`.

- Lines 390–394 call ProviderOwnerResolver.ownerForCredential with gemini-api and return only the credential identity's opaque key. Unknown ownership stays undefined.
- Chat lines 428 and 433 derive the owner once from the launch environment produced from forLaunch (line 642), then attach it with Object.assign(session, { ownerKey }) to preserve live ACP getters.
- Background lines 463–466 derive and store launch.ownerKey from credential.apiKey on the very same launch object providing credential.env. Line 482 returns the successful result with ownerKey from that run.
- No owner write for CLI. Never look up the current slot at completion. G4a's provider-session-execution.ts:128–146 already supplies providerId and the provider-specific billingBasis. G4e preserves that seed unchanged.

## Focused checks

Each check ran separately. Final results

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-history-port.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.spec.ts` — exit 0, 4 suites passed, 90/90 tests, 0 snapshots, 9.949 s. Node warned about ES module loading for jest.config.ts. Jest completed.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts` — final exit 0, 1 suite passed, 33/33 tests, 0 snapshots, 6.582 s. The first compile caught TS2322 in the new fixture's scope. After fixing scope, 29/32 passed. The fake agent lacked mode negotiation for background auto and chat plan. Added the mode responses and a timeout test, then all passed.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx eslint libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.ts apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-history-port.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-history-port.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.spec.ts libs/backend/rpc-handlers/src/index.ts` — exit 0, 0 errors and 1 warning. Electron provider-session-composition.ts:804 exceeds max-lines (816 counted, limit 700).

Tests used sentinel credentials and fake ACP agents. They exercised actual child environment options and ACP transcripts through Electron chat and the registered background runner. No live credential, live agy process, workspace-wide verification or role matrix rerun. G4d covered role behavior. No further coordinator decisions beyond the accepted type integration.
