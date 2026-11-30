# Batch B — Electron host activation for offline parent delivery

## Changes

- `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts:133` — retains up to 128 stream ends by canonical SDK session ID, records clean token-owned EOF, and invalidates a receipt when a new stream or a user stop supersedes it.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:3049` — routes offline parent activation through the existing activation gate and recovery watch, checks stop and tab ownership, resolves the session folder, and restricts resume to the Claude SDK. The port reports a structured outcome and the drainer owns the completion send.
- `libs/backend/rpc-handlers/src/lib/chat/session/parent-activation-host.adapter.ts:8` and `libs/backend/rpc-handlers/src/index.ts:155` — injectable host adapter and public export.
- `apps/ptah-electron/src/di/phase-4-handlers.ts:114`, `apps/ptah-electron/src/di/expected-resolvable.ts:94`, and `apps/ptah-electron/src/di/container.smoke.spec.ts:1180` — Electron phase 4 binding, expected token, and binding assertion.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session-parent-delivery-activation.spec.ts:195` — real broadcaster normal EOF and real drainer and store through to the replacement fake SDK iterator. The race harness uses the same user-intent and activation helpers as chat continue and resume.

## Verification

| Command | Result |
| --- | --- |
| `npx eslint libs/backend/rpc-handlers/src/lib/chat/session/chat-session-parent-delivery-activation.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts libs/backend/rpc-handlers/src/lib/chat/session/parent-activation-host.adapter.ts libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts libs/backend/rpc-handlers/src/index.ts apps/ptah-electron/src/di/phase-4-handlers.ts apps/ptah-electron/src/di/expected-resolvable.ts apps/ptah-electron/src/di/container.smoke.spec.ts` | Exit 0. Two existing warnings and the Nx module-boundary rule skipped because the project graph was unavailable. Log `.ptah/tmp/batch-b-eslint.log`. |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | Exit 0. Log `.ptah/tmp/batch-b-rpc-tsc.log`. |
| `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | Exit 0. Log `.ptah/tmp/batch-b-electron-tsc.log`. |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-session-parent-delivery-activation.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-watchdog-recovery.spec.ts libs/backend/rpc-handlers/src/lib/chat/di.spec.ts` | Exit 0. 46 tests passed across 3 suites, including the unchanged watchdog and DI specs. Log `.ptah/tmp/batch-b-jest.log`. |

Scoped `ptah_get_diagnostics` reported eight files unchecked after its 45-second window on both attempts. The direct TypeScript commands above completed successfully.

## Decisions

- Use broadcaster-owned in-memory receipts with capacity 128. Persistent receipts could survive a host restart after tab ownership ended. A bounded map follows the host lifetime and limits memory. The capacity and eviction policy are reversible.
- Mark existing stream evidence on explicit Stop, tab close, and workspace close. Relying on the follow-up stop receipt alone would lose the stop when that receipt expires. The marker is local to the current receipt and is reversible.
- Share recovery-watch registration and cleanup with watchdog recovery. The launch and outcome rules stay in each recovery path because the watchdog also sends a prompt. This is an internal, reversible change.
- Bind the port in Electron phase 4. The drainer resolves the optional port on demand from the container, so a startup-time constructor dependency is unnecessary. The binding is reversible and affects Electron composition.
- Use the real envelope persistence service with in-memory state storage in the regression, and fake the SDK resume boundary. This keeps the durable claim and delivery ID in the tested path while avoiding a provider process. The harness is reversible.

## Not done

- Electron DI smoke spec execution is outside the approved focused command list.
- Additional source inspection for the requested cross-lane integration was limited to the runtime public index, the drainer, and the envelope store constructor and persistence API. The streaming-stop regression led to reading `libs/backend/rpc-handlers/src/lib/chat/session/abort-end-cause.ts` to verify the distinct stop-button, tab-close, and workspace-close causes. Task folder inspection also covered the carrier and context. The Ptah file search returned zero task-folder hits, so native directory listing established the path.

