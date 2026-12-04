# Fix round 1

| Defect | Fixed yes/no | Change file:line | Test name |
| --- | --- | --- | --- |
| 1. Activation host lookup | Yes | `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts:118`, `:439` | Resolves a child-only host and sends the completion with its original id. Delivers a durable completion to the replacement SDK iterator after normal EOF. |
| 2. Offline tab ownership and rebinding | No (partial) | `libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts:312`, `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts:138`, `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2666`, `:3090`, `:3118` | Declines when the recorded tab now owns another session. |
| 3. User-intent deferral | Yes | `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts:454` | Delivers after the user intent ends with the parent still offline. |
| 4. Stop receipt for tab-reset and other abort sources | Yes | `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2826`, `:3046` | Declines after tab-reset even after the follow-up stop receipt expires. |
| 5. Stale activation deferrals | Yes | `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts:213`, `:317` | Rechecks activation after a live drain clears a stale deferral. |
| 6. Deletion during SDK launch | Yes | `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts:951`, `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:3112` | Ends the relaunched SDK session when session:delete runs during launch. |

## Verification

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.spec.ts` — Passed, 65 tests. Log `.ptah/tmp/fix1-drainer.log`.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-session-parent-delivery-activation.spec.ts libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-watchdog-recovery.spec.ts libs/backend/rpc-handlers/src/lib/chat/di.spec.ts` — Passed on rerun, 226 tests across four suites, including watchdog recovery and chat DI. The first attempt failed to compile a queue mock’s logger cast. The corrected rerun passed. Initial log `.ptah/tmp/fix1-rpc-initial.log`. Log `.ptah/tmp/fix1-rpc.log`.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts` — Default heap exited 134. Retried the same command with `NODE_OPTIONS=--max-old-space-size=4096`. The retry exited 1 with 67 passing tests and one failing phase-4 fixture missing `TOKENS.LOGGER`. Retry log `.ptah/tmp/fix1-electron-heap4096.log`. Log `.ptah/tmp/fix1-electron.log`.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — Passed. Log `.ptah/tmp/fix1-runtime-lib.log`.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — Passed. Log `.ptah/tmp/fix1-rpc-lib.log`.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — Passed. Log `.ptah/tmp/fix1-electron-app.log`.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — Passed. Log `.ptah/tmp/fix1-runtime-spec.log`.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — Default heap exited 134. Retried the same command with `NODE_OPTIONS=--max-old-space-size=4096`, which passed. Retry log `.ptah/tmp/fix1-rpc-spec-heap4096.log`. Log `.ptah/tmp/fix1-rpc-spec.log`.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-parent-delivery-activation.spec.ts libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.spec.ts libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.spec.ts` — Passed with 0 errors and 11 warnings for file length and caught-error causes. Log `.ptah/tmp/fix1-eslint.log`.
- Scoped Ptah diagnostics did not return a result within its 45-second window. Used the native commands above for verification.

## Decisions

- Used the optional platform container token with recursive, lazy host lookup. The existing Electron registration supplies the child container, and direct construction and hosts without the port still work. The factory registration was also viable. This choice is reversible.
- Kept the bounded stream receipt and marked it invalid when a history resume rebinds its tab. This preserves the `not-owned` decline, including after the tab returns to the original session. The offline check requires an actual tab binding. Clearing the receipt entirely would return `no-clean-end`. This choice is reversible.
- Shared the synchronous stop bookkeeping between abort and delete. Abort still reports the source-derived end cause. The existence recheck applies to sessions with previously observed metadata, so older transcript-only sessions can still activate. This choice is reversible.

### Additional source reads

- Read the drainer constructor and drain cleanup at original lines 100–125 and 245–260. Read its spec at 1–68, 167–315 and 422–445 for the DI harness, activation fixtures and retryable send error.
- Read the chat session service’s queue contract, resume-history path and teardown helpers at lines 320–360, 2470–2757, 2990–3068 and 3270–3288 in targeted ranges. Read the activation spec harness and cases at lines 1–62, 64–199 and 200–308.
- Read queue state, registration, stop and ownership sections at lines 55–120, 152–180, 270–323 and 565–604. Read broadcaster receipt sections at lines 90–160, 184–198 and 545–568. The first Ptah broadcaster path lookup returned a path error. The corrected path uses the streaming directory.
- Read session RPC validation, delete setup and provider release at lines 413–434 and 936–1030. Read its spec at lines 232–252 and 2033–2058. Used targeted Ptah searches for DI registration, tab-binding callers, and fixture symbols.
- Read the review, context and both earlier batch reports. Skill discovery was unnecessary because the task assigned no skills.
- Followed the Electron smoke-test failure to its fixture at `apps/ptah-electron/src/di/container.smoke.spec.ts:1028` and `:1180`, phase 4 at `apps/ptah-electron/src/di/phase-4-handlers.ts:105`, and host-routing prerequisite validation at `libs/backend/rpc-handlers/src/lib/chat/host-routing/register-host-routing.ts:56`.
- Checked the renderer close path at `libs/frontend/chat/src/lib/services/closed-tab-session-ender.service.ts:49` to determine what close signal the backend receives.

## Not done

- A renderer close that sends no RPC remains invisible to the backend. `closed-tab-session-ender.service.ts:55` skips `chat:abort` when another surface still displays the session, so that tab can remain in the backend’s remembered bindings. A renderer-to-host notification for the specific closed tab would require changes outside the assigned write set. Reported this to the parent session.
- The Electron smoke spec’s activation-host case reaches `registerHostRouting()` with no `TOKENS.LOGGER` binding. `buildPhase4Container()` creates and returns a mock logger, and the case at `container.smoke.spec.ts:1183` passes it as an argument without registering it. Other phase-4 cases register it before calling phase 4. The failing fixture is outside the assigned write set.
