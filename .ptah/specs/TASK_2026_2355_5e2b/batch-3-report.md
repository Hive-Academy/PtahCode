# Batch 3 — Sessions RPC and renderer

## Changed files and symbols

| File | Change |
| --- | --- |
| `libs/shared/src/lib/types/rpc/rpc-chat.types.ts` | Added `ChatAgentSessionsResult.startup`, `ChatCancelQueuedStartParams` and `ChatCancelQueuedStartResult`. |
| `libs/shared/src/lib/types/rpc.types.ts` | Added the cancel RPC to `RpcMethodMap` and the runtime method registry alongside `chat:agent-sessions`. |
| `libs/shared/src/lib/types/messages/agent-session.ts` | Added the startup row, snapshot and update types and the startup push validator. |
| `libs/shared/src/lib/types/messages/message-constants.ts`, `payload-map.ts` | Registered `AGENT_SESSION_STARTUP_CHANGED` and its typed payload. |
| `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts` | Extended the list handler, registered queue-only cancellation, and forwarded startup updates through the webview manager. Added subscription disposal. |
| `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.spec.ts` | Covered workspace scope, push delivery and disposal, cancel input validation and an already-advanced cancel result. |
| `libs/frontend/chat/src/lib/services/agent-session-adoption.service.ts` | Added signal-backed startup rows and cancellation state. Merged snapshots and pushes by revision, discarded stale workspace responses and removed rows on live adoption. |
| `libs/frontend/chat/src/lib/services/agent-session-adoption.service.spec.ts` | Covered initial load, live transitions and removal, a late snapshot, a raced cancel, workspace switching and adoption deduplication. |
| `libs/frontend/chat/src/lib/components/organisms/previous-sessions/previous-sessions-modal.component.ts` and `.html` | Displayed a Child session starts section in the existing scroll region, with queue details, provisioning stage, failure, rollback, reconciliation guidance and a Cancel button. |
| `libs/frontend/chat/src/lib/components/organisms/previous-sessions/previous-sessions-modal.component.spec.ts` | Covered rendered states, the enabled and busy Cancel button and its absence after provisioning begins. |

## RPC and event contracts

- `chat:agent-sessions` keeps `sessions` and includes optional `startup: { revision, rows }` when an authorized workspace is specified and supported. Each row carries its revision, child ID, workspace root, label, branch, start time and discriminated startup state.
- `agentSession:startupChanged` sends `{ kind: 'changed', row }` or `{ kind: 'removed', revision, workspaceRoot, childSessionId }`. The renderer subscribes before requesting the snapshot and preserves per-row changes newer than the snapshot revision.
- `chat:cancel-queued-start` takes `{ workspaceRoot, childSessionId }`. The handler verifies the path, child ID and active authorized workspace. The runtime verifies the record's scope and atomically returns `cancelled`, `already-advanced` or `unavailable`. Startup rows follow the authoritative event stream after a cancel request.

## Decisions

- The existing optional startup snapshot lets one request hydrate both the Sessions view and live tab adoption. A second list RPC would require a second request on every workspace switch. The startup payload is additive and independently removable.
- The Electron bridge and extension transport both deliver window message events. The adoption service subscribes through that boundary because the central renderer handler table is configured in app files outside Batch 3 ownership. The listener is replaceable by an entry in that table and is removed on service destruction.
- The existing host-source registry contract selects a restricted pattern of RPC and push names. The new names fall outside that pattern, so the baseline required no change.

## Verification

The handoff recorded two passing shared Jest suites, including the host-source registry contract. Ptah diagnostics timed out in the prior lane. The following commands ran serially in the foreground.

- `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.spec.ts` — Pass, 96 tests.
- `npx.cmd jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/agent-session-adoption.service.spec.ts libs/frontend/chat/src/lib/components/organisms/previous-sessions/previous-sessions-modal.component.spec.ts` — Pass, 128 tests across two suites.
- `npx.cmd tsc --noEmit --project libs/shared/tsconfig.lib.json` — Pass.
- `npx.cmd tsc --noEmit --project libs/shared/tsconfig.spec.json` — Pass.
- `npx.cmd tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — Fail (exit 2). `review-worktree.service.ts` rejects nullable `exitCode` and `tasks-rpc.handlers.ts` returns error codes missing from `TasksCreateResult`.
- `npx.cmd tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — Fail (exit 134). Node exhausted its default heap.
- `npx.cmd tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — Pass.
- `npx.cmd tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` — Fail (exit 2). Diagnostics involve unrelated spec typings and BigInt literals below ES2020.
- `npx.cmd eslint libs/shared/src/lib/types/rpc/rpc-chat.types.ts libs/shared/src/lib/types/rpc.types.ts libs/shared/src/lib/types/messages/agent-session.ts libs/shared/src/lib/types/messages/message-constants.ts libs/shared/src/lib/types/messages/payload-map.ts libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.spec.ts libs/frontend/chat/src/lib/services/agent-session-adoption.service.ts libs/frontend/chat/src/lib/services/agent-session-adoption.service.spec.ts libs/frontend/chat/src/lib/components/organisms/previous-sessions/previous-sessions-modal.component.ts libs/frontend/chat/src/lib/components/organisms/previous-sessions/previous-sessions-modal.component.html libs/frontend/chat/src/lib/components/organisms/previous-sessions/previous-sessions-modal.component.spec.ts` — Fail initially (exit 1) on `@angular-eslint/prefer-inject`. Pass on rerun (exit 0) after adding a line-level exception to preserve the requested constructor injection. Three existing warnings remain in `rpc.types.ts`. Nx skipped its module-boundaries rule because no cached project graph was available.

- With `$env:NODE_OPTIONS = '--max-old-space-size=2432'`, reran `npx.cmd tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — fail (exit 2). The compiler completed and reported type errors outside the Batch 3 files.

## Unverified

Renderer template typechecking and Electron visual review are assigned to the coordinator. No Electron process was running in this lane during inspection. The host did not expose a skill loader.
