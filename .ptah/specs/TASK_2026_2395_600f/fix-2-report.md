# Slash teardown guard reconciliation

## What was inconsistent

- The two detached-stream cases expected the SDK to be called even though they started with no attached stream. The shared inventory reports unknown for an existing query with no attached stream and no known work. The refusal therefore happened before routing, leaving the late teardown guard untested in those cases. See `libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts:352` and `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts:110`.
- The chat service read the handoff inventory twice before routing and wrapped a full RPC result to pass only its message to the SDK. See `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2109` and `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2171`.

## Changes

- The chat service reads the inventory once before routing, bypasses early stale-record cleanup for handoff, and passes the same synchronous refusal callback through the router and SDK adapter. The SDK lifecycle manager reads the callback immediately before ending the query. Both checks use the same refusal text. See `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2131`, `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts:505`, `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:2268`, and `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:991`.
- The RPC regression now starts with an attached, quiet query and introduces work or loses work visibility during asynchronous router preparation. It checks that the SDK receives the guard and that neither teardown nor stream replacement occurs. A separate admission case covers a query that starts detached. The SDK regression exercises the real lifecycle method after adapter metadata preparation. See `libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts:331` and `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts:5013`.

## Tests

The checks ran one at a time. Logs are in `.ptah/tmp`.

| Log | Result |
| --- | --- |
| `sh5-jest-rpc.log` | 5 suites passed, 145 tests passed, 0 failed |
| `sh5-jest-sdk.log` | 3 suites passed, 296 tests passed, 0 failed |
| `sh5-tsc-sdk.log` | Exit code 0, no compiler diagnostics |
| `sh5-tsc-rpc.log` | Exit code 0, no compiler diagnostics |
| `sh5-eslint.log` | Exit code 0, 0 errors, 3 warnings |

Both Jest runs emitted a module-loading warning. The SDK run also emitted an open-handle warning and exited successfully. ESLint reported two file-length warnings and one unused-assignment warning. `git diff --check` passed for the six reviewed files.

```text
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.accounts.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.provider-session.spec.ts
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.spec.ts
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx eslint libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts
```
