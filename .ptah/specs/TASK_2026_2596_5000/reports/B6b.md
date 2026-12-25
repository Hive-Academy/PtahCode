# B6b · Window identity

## Changes

- `libs/backend/rpc-handlers/src/lib/remote-access/rpc-caller-context.ts` adds optional `windowId` to desktop RPC sources. Its adjacent spec covers nested desktop and remote dispatch.
- `apps/ptah-electron/src/ipc/ipc-bridge.ts` supplies the trusted IPC sender ID to local RPC and fire-and-forget handlers. `mainWindowId()` reads the live main webContents ID. `onWindowDestroyed(windowId, callback)` registers a one-shot listener on that owner and returns whether registration succeeded.
- `captureWindowSender(windowId)` returns a document-bound send function or null. Capture it before queuing work. It returns false after replacement, destruction or full main-frame navigation. Successful delivery goes directly to the captured webContents.
- `apps/ptah-electron/src/ipc/ipc-bridge.window-identity.spec.ts` exercises these APIs with synthetic Electron events.

## Acceptance evidence

- “takes identity from the sender across reload and replacement despite renderer-supplied IDs” dispatches through the IPC listener, verifies both identities in the handler response, and checks the main ID after reload and replacement.
- “exposes the local window only inside its desktop dispatch” verifies the remote context has no window ID and the desktop ID is restored.
- “sends only to the captured document and requires recapture after reload” verifies delivery to the owner, remote sink and replay isolation, and expiry on navigation. An ordinary push exercises the enabled recorder.
- “drops queued delivery after destruction even when a successor exists” checks the destruction callback, the null accessor, and a deferred callback running after replacement.

- “stops delivery on replacement while still observing the original owner until destruction” verifies replacement alone invalidates delivery and the original destruction subscription still fires.

## Focused checks

- `node scripts/verify.mjs --exec --task B6b-1 -- npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/remote-access/rpc-caller-context.spec.ts` — 1 suite, 5 tests passed
- `node scripts/verify.mjs --exec --task B6b-2 -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/ipc/ipc-bridge.window-identity.spec.ts apps/ptah-electron/src/ipc/ipc-bridge.remote-sink.spec.ts apps/ptah-electron/src/ipc/ipc-bridge.window-availability.spec.ts` — 3 suites, 12 tests passed
- `node scripts/verify.mjs --exec --task B6b-3 -- npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — passed, 0 compiler errors
- `node scripts/verify.mjs --exec --task B6b-4 -- npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — passed, 0 compiler errors
- `node scripts/verify.mjs --exec --task B6b-5 -- npx eslint libs/backend/rpc-handlers/src/lib/remote-access/rpc-caller-context.ts libs/backend/rpc-handlers/src/lib/remote-access/rpc-caller-context.spec.ts apps/ptah-electron/src/ipc/ipc-bridge.ts apps/ptah-electron/src/ipc/ipc-bridge.window-identity.spec.ts` — exit 0, 4 files checked. Four warnings reported that the Nx module-boundary rule skipped verification because no cached project graph was available

## Scope

No plan deviations. Reload and destruction use Electron test doubles. Live Electron lifecycle verification belongs to B16.
