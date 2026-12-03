## Changes

- `false-cancellation-guard.ts` recognizes the two SDK signatures. Shape B requires the no-prompt correction. The guard separates correlated host cancellation from text-only candidates, admits one continuation per affected turn, and applies the rolling two-per-hour quota to text-only candidates. It preserves human, stale-turn, unrelated-error, and failed-result vetoes. The continuation names Ptah and tells the agent to check the effects of a stopped running call before repeating it.
- `session-query-executor.service.ts` classifies permission callbacks and observable PreToolUse answers while preserving the SDK's return values and errors. It supplies the guard's continuation text and rejects it for retired, replaced, aborted, or ending records.
- `session-control.service.ts` and `session-registry.service.ts` record the targeting turn, operation, and stop cause before dispatch. Interrupt acknowledgement, timeout and failure, and subsequent abort escalation can be correlated with the same operation.
- `session-lifecycle-manager.ts` identifies the explicit subagent Stop RPC as a user stop.
- `session-stream-pump.service.ts` records existing queue vetoes and continuation yields.
- The lifecycle specs exercise the matcher, recovery and vetoes, quota, correlated diagnostics, and exclusion of tool or permission contents.

## Tests

Each Jest spec ran separately with `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath <spec>`. Verification logs are in `.ptah/tmp/fc1-*.log`.


| Spec | Passed | Failed |
| --- | ---: | ---: |
| `false-cancellation-guard.spec.ts` | 17 | 0 |
| `session-query-executor.service.spec.ts` | 77 | 0 |
| `session-control.service.spec.ts` | 73 | 0 |
| `session-registry.service.spec.ts` | 79 | 0 |
| `session-stream-pump.service.spec.ts` | 34 | 0 |
| `subagent-message-dispatcher.spec.ts` | 23 | 0 |
| `session-lifecycle-manager.spec.ts` | 0 | 0 (suite blocked at compilation) |

- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` passed on rerun after the concurrent permission batch implemented `cancelRequest`. The out-of-scope manager spec fixture still lacked the new method during its final run. All 53 manager tests passed before the interface change.
- `npx eslint <changed lifecycle sources and specs>` exited 0 with 0 errors and 11 warnings. ESLint also reported that it skipped the Nx module-boundary rule because the project graph was unavailable.
- Ptah diagnostics found zero errors in the changed sources and one sibling error in the manager spec fixture.
- The control suite passed and reported delayed Jest exit from open handles.

## Decisions

- **Classify the callback at the SDK boundary.** At the start of the batch the permission handler returned one of four host denial templates. The executor prefers structured origin, now returned by the concurrent permission batch, and retains exact template matching for the earlier return contract. It treats the handler's hard interrupt flag and its explicit user-denied-with-message template as human evidence. An alternative is a typed provenance observer in the handler and approval gates. The comparisons can be removed when every supported path forwards structured provenance.
- **Classify interrupts by caller.** The stop-intent UI path omits a cause, so the unqualified current-turn interrupt retains a human veto. Send Now and Subagent Stop are explicit human controls. The `parent-steer` caller is an agent-to-child delivery path, so recording that cause alone does not veto recovery. These mappings can be revised when callers carry richer origin.
- **Reuse the existing continuation lifecycle.** A recognized result still goes through the existing queue and current-record checks. The guard correlates callback closes by tool-use ID and interrupts by turn, and uses the ambiguous quota only when neither supplies evidence. This can be changed without modifying the SDK or persisted state.

## Follow-ups

- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.spec.ts:126` needs a mock for the concurrent permission batch's new `ISdkPermissionHandler.cancelRequest` interface.

- `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1628` still logs permission reasons, as do lines 1645 and 1666. Remove those payload fields in the permission-handler batch.
- `libs/backend/agent-sdk/src/lib/permission/gateway-approval-gate.ts:196` and `libs/backend/agent-sdk/src/lib/permission/cron-approval-gate.ts:148` reduce callback decisions to message-only hook denials. Carry the actual answer source before that conversion so arbitrary human reasons and policy messages can be distinguished. The executor labels these remaining cases `hook-deny` and retains the ordinary tool-error veto.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2252` should pass explicit human provenance for stop-intent follow-ups if new unqualified interrupt callers are introduced.
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts:232` is the later delivery batch's turn-admission boundary. Confirm the original incidents through the Electron host with the controlled repro described in the research report. A controller-aborted query needs a live or resumed accepting session for a continuation.

## Extra reads

- Read the task carrier, the requested research ranges, the incident context, the lifecycle guard and its changed callers/specs, the existing interruption and queue admission logic, and the shared stop-cause definitions.
- Read the existing permission result formatter, permission handler and question/plan paths, host hook wiring in the SDK options builder, cron/gateway approval gates, stop/task RPC callers, and parent-steer delivery to verify origin and return contracts.
- `ptah_search_files` returned zero hits for the named task folder and AGENTS.md. A scoped native listing and file search confirmed the task carrier and available documents and found no workspace AGENTS.md. `ptah_read_symbol` identified the UTF-16 Jest log as binary, so the failed assertion was inspected with a ranged PowerShell read.
