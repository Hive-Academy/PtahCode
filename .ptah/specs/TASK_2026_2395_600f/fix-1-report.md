# Review fixes for TASK_2026_2395_600f

## Findings

| Finding | Resolution and evidence |
| --- | --- |
| B1 | Fixed at slash admission and immediately before SDK teardown. Live or unreadable work prevents stale-record cleanup and slash routing, and a queued handoff slash waits for quiet work after the root turn settles. `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2109`, `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:3924`, `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:663` |
| M1 | Fixed. The work-status RPC resolves provider-native ownership, checks both IDs for tracked work, and accepts an ended Claude query as quiet when the inventory is empty. Read failures return unknown. `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts:62` |
| M2 | Fixed. Pending advice backs off from 2 to 30 seconds, exposes the work groups and their IDs, and can be withdrawn before manual admission. `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:273`, `libs/frontend/chat/src/lib/services/session-budget-actions.service.ts:254` |
| M3 | Fixed. Both backend retirement timers back off from 1 to 30 seconds. The existing status RPC returns the reason and work count, which the budget banner displays for reconciled handoffs. `libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.ts:324`, `libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.ts:1454`, `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:4258`, `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts:224` |
| M4 | Fixed with a one-line notice. A renderer session-storage marker records a pending manual request and is cleared at admission, withdrawal, or failure. `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:50`, `libs/frontend/chat/src/lib/services/session-budget-actions.service.ts:174` |
| m1 | Valid residual risk. The watchdog removes tasks on terminal events and replaces wakeups on authoritative Stop snapshots. A fired wakeup without a replacement snapshot can remain visible. See Follow-ups. `libs/backend/agent-sdk/src/lib/helpers/no-activity-watchdog.ts:332` |
| m2 | Fixed. The banner now describes a queued automatic handoff and displays its work-aware wait. `libs/frontend/chat/src/lib/components/molecules/notifications/session-budget-banner.component.ts:103` |

## Changes

- The chat continuation boundary and the read-only RPC use the same query-owned watchdog, foreground state, subagent, CLI lane, and child inventories. Checks cover both the SDK session ID and renderer tab ID.
- The queue rechecks held handoff commands after background work settles and rechecks advisory work immediately before admission. Ordinary composer traffic continues through its existing queue.
- Manual advisory delivery enters the existing handoff status reconciliation. A close-pending predecessor keeps reconciling while its tab is present.

## UI text changes

- “Automatic handoff queued”
- “Waiting for 2 background tasks: task-a, task-b” and “Waiting for the session work status”
- “Cancel” with the accessible name “Cancel the wrap-up request”
- “Previous session stays open until 2 tasks finish” with corresponding wording for an active turn or unavailable work status
- “The wrap-up request was not sent before reload.”
- Slash refusals identify the running work or explain that the work status was unavailable. They tell the user to wait or deliberately stop the work before retrying and end with “Nothing was closed.”

## Tests

| Command | Result | Log in `.ptah/tmp` |
| --- | --- | --- |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs below>` | 2 suites passed, 70 tests passed, 0 failed | `sh3-jest-rpc.log` |
| `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs below>` | 4 suites passed, 503 tests passed, 0 failed | `sh3-jest-runtime.log` |
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs below>` | 7 suites passed, 292 tests passed, 0 failed | `sh3-jest-chat-final.log` |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | Passed | `sh3-tsc-rpc.log` |
| `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Passed | `sh3-tsc-runtime.log` |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | Passed | `sh3-tsc-chat-final.log` |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | Passed | `sh3-tsc-shared.log` |
| `npx eslint <review-round TypeScript and HTML files>` | Passed with 0 errors and 56 warnings | `sh3-eslint-final.log` |

The focused Jest paths were grouped by project.

- rpc: `session-handoff-rpc.handlers.spec.ts`, `chat-continue-slash-before-resume.spec.ts`.
- runtime: `session-handoff.service.spec.ts`, `session-spawner.service.spec.ts`, `session-spawner.succession.spec.ts`, `session-handoff-ack.service.spec.ts`.
- chat: `follow-up-queue.service.spec.ts`, `session-budget-actions.service.spec.ts`, `session-budget-actions.auto-handoff.spec.ts`, `session-budget-actions.queue.spec.ts`, `session-auto-handoff-coordinator.service.spec.ts`, `session-budget-banner.component.spec.ts`, `chat-view.component.spec.ts`.

The review's coverage gaps now have regressions for the typed slash route, a held slash with an idle root, native runtime sessions, and advisory polling through the 30-second interval. Tests also cover manual withdrawal, the reload notice, and the deferred-retirement status. The initial RPC run found a TypeScript return-path error. The initial renderer run had 291 passing tests and one stale view assertion for the old composer path. Both were corrected and rerun.

`ptah_get_diagnostics` timed out on the scoped RPC file. Its output is in `sh3-ptah-diagnostics.log`. The native checks above completed. The banner assertions rendered the component in Jest. No desktop browser session was connected. This round did not edit either skill copy, so the batch 1 manifest results still apply.

## Slash teardown follow-up

The coordinator authorized three additional source files for B1. The chat service passes its existing synchronous work check only for `/session-handoff`. The slash router passes it with the SDK command. The SDK adapter carries it across its metadata preparation, and the SDK lifecycle manager reads it immediately before ending the old query. A live or unavailable inventory produces the same plain refusal. The lifecycle manager cannot reach query replacement on that path.

- `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts:505`
- `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:2268`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:991`

The RPC spec starts work during router preparation and verifies the plain refusal. The SDK spec uses the real lifecycle method and starts work during adapter metadata preparation. It verifies that the old query is never ended and a replacement is never launched.

### Focused follow-up checks

| Command | Result | Log in `.ptah/tmp` |
| --- | --- | --- |
| `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath <paths below>` | 3 suites passed, 296 tests passed, 0 failed | `sh3-sdk-jest.log` |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath <paths below>` | 5 suites passed, 142 tests passed, 0 failed | `sh3-rpc-jest-atomic.log` |
| `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` | Passed | `sh3-sdk-tsc.log` |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | Passed | `sh3-rpc-tsc-atomic.log` |
| `npx eslint <six follow-up source and spec files>` | Passed with 0 errors and 3 warnings | `sh3-eslint-atomic.log` |

- Agent SDK specs: `sdk-agent-adapter.spec.ts`, `session-lifecycle-manager.spec.ts`, `session-control.service.spec.ts`.
- RPC handlers specs: `session-handoff-rpc.handlers.spec.ts`, `chat-continue-slash-before-resume.spec.ts`, `chat-slash-command-router.accounts.spec.ts`, `chat-slash-command-router.native.spec.ts`, `chat-slash-command-router.provider-session.spec.ts`.

Ptah diagnostics reported no issues for the SDK lifecycle file in `sh3-atomic-ptah-diagnostics.log`. The SDK Jest run emitted a warning about open handles and exited successfully.

## Decisions

- Used a session-storage marker for the reload notice. Restoring a pending send would require preserving the request and its admission state. The marker contains only the session ID and loses its scope when the renderer session ends. The change is reversible.
- Retained the existing SDK watchdog as the query inventory and grouped known entries for the RPC. This keeps a single source for unsnapshotted SDK launches and can be reverted within the RPC and renderer.
- Used bounded retry intervals with no forced-delivery or forced-retirement deadline. Explicit user stops can clear the blocking work.
- Kept the work-aware held-command check specific to `/session-handoff`. Other slash commands include controls the user can invoke deliberately.

- Threaded the existing synchronous work check to the lifecycle manager. The located teardown call marks the SDK query as ending before yielding. The callback is supplied only for the session handoff slash and can be removed with its internal parameters.

## Follow-ups

- Reconcile a fired wakeup when the SDK exposes authoritative terminal evidence without a subsequent Stop snapshot. An elapsed-time heuristic could incorrectly report quiet while work is live.

