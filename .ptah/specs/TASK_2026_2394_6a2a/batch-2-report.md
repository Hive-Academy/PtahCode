# Batch 2 — Host-owned permission closure

## Changes

- `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts` registers the pending request before delivery and funnels timeouts, aborts, delivery failures, shutdown, and teardown through host settlement. The SDK deny result carries the selected `origin` and sets `interrupt: false`. `handleResponse` continues to handle human answers and strips renderer-supplied attribution.
- `libs/backend/agent-sdk/src/lib/system-abort-permission-message.ts` formats host closures through the shared text and preserves its existing origin type export for session-lifecycle consumers.
- `libs/shared/src/lib/types/permission.types.ts`, `permission.schemas.ts`, and `messages/message-constants.ts` define the closure capability, shared message, and validation for `chat:permission-close` with `{ id, kind }`.
- `apps/ptah-electron/src/ipc/ipc-bridge.ts` and `libs/backend/vscode-core/src/services/webview-message-handler.service.ts` validate the dedicated message and select the origin. The older response message still accepts human answers.
- `libs/frontend/chat-routing/src/lib/stream-router.service.ts` and `libs/frontend/chat-streaming/src/lib/permission-handler.service.ts` close surface-only prompts through the host without setting the hard-deny marker.
- `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts` sends expiry through the dedicated message. `libs/frontend/chat/src/lib/services/lane-permission-view.ts` reserves the answer path for button submissions and uses the existing deadline to display the expiry status once the prompt leaves the lane queue.
- `libs/backend/worker-runtime/src/lib/pending-permissions.ts` attributes held and indexed expiry to the host and uses teardown when a held start ends. `libs/backend/worker-host/src/lib/commands/remote-sessions.ts` closes overflow through the same SDK host method.

## Automated closure paths

| Path | File:line | Before | After | Origin value |
| --- | --- | --- | --- | --- |
| Noninteractive surface without a tab | `stream-router.service.ts:476` → `ipc-bridge.ts:783` | Sent a plain renderer deny | Sends an unroutable closure. The host reports that the prompt could not be shown | `host-delivery-failed` |
| Permission card reaches its deadline | `permission-request-card.component.ts:265` → `ipc-bridge.ts:783` or `webview-message-handler.service.ts:491` | Emitted a plain deny, including on a lane card | Sends an expiry. The host reports the timeout. A late expiry is idempotent | `host-timeout` |
| Legacy SDK answer cannot be parsed | `webview-message-handler.service.ts:460` | A missing decision defaulted to a plain deny | A malformed answer with a request ID closes through host cancellation | `host-delivery-failed` |
| Worker permission index expires a bound or held request | `pending-permissions.ts:217` | Sent a plain deny through the SDK answer method | Closes through host timeout and retains the bound request's journal entry | `host-timeout` |
| Worker session start ends while its requests are held | `pending-permissions.ts:153` | Reused index expiry and sent a plain deny | Takes the held entry and closes it as session end | `host-teardown` |
| Worker awaiting-session queue fills | `remote-sessions.ts:626` | Tried to answer during publication with a plain deny | Host closes the registered waiter immediately and reports that the prompt could not be shown | `host-delivery-failed` |
| SDK delivery fails or lane owner is unavailable | `sdk-permission-handler.ts:559`, `:596`, `:636`, `:1438`, `:1533` | Tagged delivery failures internally, tagged missing owner as teardown, or returned an untagged denial for missing lane identity | Settles with the host closure message and exposes attribution on the result | `host-delivery-failed`, or `host-teardown` when the signal is already aborted |
| SDK deadline elapses | `sdk-permission-handler.ts:1862` | Internal timeout tag and timeout text | Centralized host closure with a result origin and a dismissal for a chat card | `host-timeout` |
| SDK abort signal or session cleanup | `sdk-permission-handler.ts:1821`, `:1834`, `:1909`, `:1927` | Null response on signal abort, or internal tag during cleanup | Host closure with a result origin and session-ended guidance | `host-teardown` |
| SDK host disposal | `sdk-permission-handler.ts:1875` | Internal disposal tag | Host closure with a result origin and shutdown guidance | `host-disposal` |

Every SDK closure in the table returns `interrupt: false`. The text identifies Ptah as the actor, gives the reason, tells the agent the user did not deny it, and asks the agent to continue other work and request permission again if needed.

## Tests

Commands run from the worktree, one check at a time. Logs are under `.ptah/tmp/fc2-*.log`.

- Jest used `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <changed specs>`.
- TypeScript used `npx tsc --noEmit --project <project>/tsconfig.lib.json`. The Electron app used `apps/ptah-electron/tsconfig.app.json`.
- ESLint used `npx eslint <changed TypeScript files>`.

| Project | Jest passed | Failed | Skipped | TypeScript |
| --- | ---: | ---: | ---: | --- |
| agent-sdk | 124 | 0 | 0 | Passed |
| worker-runtime | 11 | 0 | 0 | Passed |
| worker-host | 29 | 0 | 0 | Passed on retry |
| vscode-core | 4 | 0 | 0 | Passed |
| chat-routing | 111 | 0 | 0 | Passed |
| chat-streaming | 71 | 0 | 1 | Passed |
| chat-ui | 10 | 0 | 0 | Passed |
| chat | 24 | 0 | 0 | Passed |
| shared | 5 | 0 | 0 | Passed |
| ptah-electron | 25 | 0 | 0 | Passed on retry |
| **Total** | **414** | **0** | **1** | |

- The stock worker-host Jest rerun reached Node's heap limit. The same focused command with `--transform` set to the project's ts-jest transformer and `isolatedModules: true` passed all 29 tests. Logs are `fc2-jest-worker-host.log` and `fc2-jest-worker-host-isolated.log`.
- The stock TypeScript commands for worker-host and Electron exited 134 at Node's heap limit. Both passed on sequential retries using the same command with `NODE_OPTIONS=--max-old-space-size=3072` once memory was available. Logs are `fc2-tsc-worker-host-retry.log` and `fc2-tsc-ptah-electron-retry.log`.
- ESLint exited 0 with 0 errors and 33 warnings. `@nx/enforce-module-boundaries` skipped because the cached project graph was unavailable. Log is `fc2-eslint.log`.
- `ptah_get_diagnostics` timed out twice while its compiler check was still running. The TypeScript results in the table are from the direct commands.

## Decisions

- Reused the existing four origin values. Queue overflow and unavailable lane ownership use `host-delivery-failed` because the host could not show those prompts. A worker start ending before session binding uses `host-teardown`. These mappings are reversible and require no new origin from the session-lifecycle batch.
- Added a separate fire-and-forget message using the existing Electron and VS Code permission transport. The alternative was adding separate chat and lane RPCs. Both surfaces render the same permission card and already use the same host bridge. The operation accepts an ID and closure kind, and each bridge chooses the origin. The existing human message preserves plain Deny's `interrupt: true` and Deny with Message's existing feedback and `interrupt: false`.
- Kept the cancellation capability optional on the shared compatibility interface for existing consumers of the answer/lifecycle methods. The concrete SDK handler supplies it. Electron retains routing to existing Codex, provider-session, and MCP resolvers with a host-generated denial for the new operation.
- Kept worker deadlines, SDK deny windows, and permission policies. Registering the SDK waiter before delivery allows synchronous closure from the worker tap. Closure clears the same timer and abort listener as a human answer.

## Follow-ups

- Native CLI synthetic cancellation and result recovery are part of the separate session-lifecycle batch. The permission result exposes the existing origin values for its `host-cancel` classification.

## Extra reads

- Task context and the scoped verification rules in `CLAUDE.md`.
- Existing Electron provider dispatch, VS Code legacy response parsing, lane queue expiry, and worker held-request lifecycle.
- Session query executor's origin mapping, read only, to check compatibility with the other batch.
