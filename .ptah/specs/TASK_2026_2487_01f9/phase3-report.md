# Phase 3 log levels

| File:line | Old | New | Reason |
|---|---|---|---|
| `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:663` | INFO | INFO | Kept for Budget admission threshold transition |
| `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:753` | INFO | INFO | Kept for Budget handoff triggered |
| `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:960` | INFO | DEBUG | Routine handoff exit check |
| `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:1000` | INFO | DEBUG | Routine handoff exit check |
| `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:1034` | INFO | DEBUG | Routine handoff exit check |
| `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:1054` | INFO | INFO | Kept for Session retired for relaunch |
| `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:1058` | INFO | DEBUG | Routine busy relaunch refusal |
| `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:1066` | INFO | DEBUG | Routine busy relaunch refusal |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:412` | INFO | INFO | Kept for Permission policy change |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:525` | INFO | INFO | Kept for Emitter startup |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:529` | INFO | INFO | Kept for Emitter ready |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:546` | INFO | DEBUG | Routine permission processing in `sendPermissionRequest` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:559` | INFO | DEBUG | Routine permission processing in `sendPermissionRequest` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:636` | INFO | DEBUG | Routine permission processing in `sendCliAgentPermissionRequest` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:771` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:777` | INFO | DEBUG | Routine canUseTool invocation |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:834` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:843` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:856` | INFO | DEBUG | Routine unattended YOLO approval |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:875` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:898` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:914` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:934` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:945` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:963` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:985` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:996` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1003` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1020` | INFO | DEBUG | Routine permission processing in `decide` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1086` | INFO | DEBUG | Routine permission processing in `decidePlanLaneToolCall` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1160` | INFO | DEBUG | Routine permission processing in `decideUnattendedToolCall` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1187` | INFO | DEBUG | Routine permission processing in `decideUnattendedToolCall` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1254` | INFO | DEBUG | Routine permission processing in `decideUnattendedToolCall` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1264` | INFO | DEBUG | Routine permission processing in `decideUnattendedToolCall` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1480` | INFO | DEBUG | Routine permission processing in `requestUserPermission` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1513` | INFO | DEBUG | Routine permission processing in `requestUserPermission` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1547` | INFO | DEBUG | Routine permission processing in `requestUserPermission` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1560` | INFO | DEBUG | Routine permission processing in `requestUserPermission` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1598` | INFO | DEBUG | Routine permission processing in `requestUserPermission` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1610` | INFO | DEBUG | Routine permission processing in `requestUserPermission` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1651` | INFO | DEBUG | Routine permission processing in `requestUserPermission` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1717` | INFO | INFO | Kept for Persistent rule created |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1761` | INFO | DEBUG | Routine permission processing in `handleResponse` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1885` | INFO | INFO | Kept for Handler disposal |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1915` | INFO | DEBUG | Routine permission processing in `cleanupPendingPermissions` |
| `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1959` | INFO | DEBUG | Routine permission processing in `cleanupPendingPermissions` |
| `libs/backend/workspace-intelligence/src/services/code-symbol-indexer.service.ts:1430` | INFO | INFO | Kept for Index run summary |

## Decisions

The first pass moved 38 of 47 INFO sites to DEBUG by changing only the method name. Messages, payloads, warnings and errors are unchanged. Each change is reversible at the listed line.

- Used SessionLifecycleManager because it emits the exact tag. Other helpers share it and fall outside the four-class scope. Retained actual retirement and demoted repeated busy checks.
- Retained budget phase changes and handoff requests as threshold events. Demoted follow-up exit checks. No per-tick INFO site was present.
- Kept policy changes and emitter lifecycle visible. Permission decisions and cleanup repeat across requests.
- Left CodeSymbolIndexer unchanged because its sole INFO call summarizes a run. No spec asserted on a changed level. The historical counts cannot establish the reduction on this revision. No new Electron log was measured.

## First pass checks

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.spec.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.idle.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager-dispose.spec.ts` passed all 342 tests in five suites. Node warned about loading the Jest config as an ES module.
- Ptah TypeScript diagnostics reported zero errors and warnings for the three changed files.
- `npx eslint libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts` exited 0 with two max-lines warnings. The module boundary rule skipped because the cached project graph was unavailable.
- Recounted nine remaining INFO calls across the four source files.

## December 16 live-log follow-up

Five additional calls moved to DEBUG, bringing the phase total to 43. The two sdk-permission-handler.ts sites at lines 777 and 856 were already DEBUG in this worktree from the first pass. The running Electron log was not remeasured.

| File:line | Old | New | Reason |
|---|---|---|---|
| `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.ts:336` | INFO | DEBUG | Routine permission callback disposition |
| `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.ts:481` | INFO | DEBUG | Routine tool result classification |
| `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts:575` | INFO | DEBUG | Routine message send |
| `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts:683–686` | INFO | DEBUG | One call for both held and queued messages |
| `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-request-accounting.ts:73` | INFO | DEBUG | Routine accepted subagent turn |

The guard previously hardcoded INFO. Its helper now defaults to INFO and accepts DEBUG for the two listed events, preserving the existing exception handling and all other callers. The four specified assertions now check DEBUG. Guard and accounting test doubles also supply debug, including those in user-message.transformer.spec.ts and subagent-context-limit.spec.ts.

## Follow-up checks

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-context-limit.spec.ts libs/backend/agent-sdk/src/lib/message-transform/user-message.transformer.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.spec.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.spec.ts` passed all 502 tests in eight suites. Node warned about the Jest config module format.
- `npx eslint libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-request-accounting.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-context-limit.spec.ts libs/backend/agent-sdk/src/lib/message-transform/user-message.transformer.spec.ts` exited 0 with nine warnings. The module boundary rule skipped because no cached project graph was available.
- Ptah TypeScript diagnostics found zero errors and warnings across the seven changed files.
