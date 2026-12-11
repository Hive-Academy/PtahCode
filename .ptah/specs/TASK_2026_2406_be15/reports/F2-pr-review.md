# PR #1681 review fixes

## 1. Background membership after the grace period

`libs/backend/vscode-core/src/services/subagent-registry.service.ts:939` copies each parent's latest SDK membership. A known empty set allows completion after 15 seconds. An unknown set leaves the records alone. Session removal and registry reset discard the snapshot. Partial pruning retains it while background records survive. At `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts:91`, each status read rechecks both owners before enumerating their agents.

The grace-boundary and session-removal specs are at `libs/backend/vscode-core/src/services/subagent-registry.service.spec.ts:98` and `:112`. The owner-ordering regression is at `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.spec.ts:458`.

## 2. Late slash teardown refusal

`libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2192` throws a typed RpcUserError when the final synchronous guard sees busy work. The slash router rethrows it and chat:continue returns the session ID, message and HANDOFF_WORK_RUNNING code at line 2438. Unknown status follows the existing message path with Stop guidance. The router-backed spec covers busy status with an attached or detached stream, and unreadable status, at `libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts:369`.

## 3. Ten-minute queue guidance

`libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:287` formats the action supplied by the caller. The budget advisory supplies Cancel the handoff at line 371 and the held command supplies Withdraw the command at line 738. Both escalation messages are covered at `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts:279` and `:299`.

## Extra reads

Read the verification rules in CLAUDE.md, the final synchronous guard in session-lifecycle-manager.ts:1032, and the slash error mapping in chat-slash-command-router.service.ts:541. Targeted searches also returned matching lines in session-driver-lock-coordinator.ts, session-folder.ts, RPC handler implementations and specs, and session-lifecycle-manager.spec.ts. Inspected Git status, diff statistics, dependency metadata and focused check logs.

## Check results

| Check | Result | Log in `.ptah/tmp/` |
| --- | --- | --- |
| Registry Jest suite | 14 passed | F2-checked-registry.log |
| Handoff RPC and slash-before-resume Jest suites | 75 passed | F2-jest-rpc-handlers.log |
| Follow-up queue Jest suite | 61 passed | F2-checked-chat.log |
| vscode-core, rpc-handlers and chat library type checks | All exited 0 | F2-final-checks.log, F2-tsc-rpc-handlers.log, F2-tsc-chat.log |
| ESLint on all eight changed TypeScript files | 0 errors, 43 warnings | F2-eslint-final.log |

Jest ran serially with coverage disabled and PTAH_MCP_HEADER unset. An intermediate queue rerun caught an encoding change in the expected advisory text. The corrected queue and registry suites passed, and the final registry type check exited 0. The pre-existing task.md status edit was left in place.
