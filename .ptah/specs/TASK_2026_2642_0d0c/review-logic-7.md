# APPROVED

| Item | Status | Evidence |
|---|---|---|
| 1. Transcript and assistant replies | Pass | `bots-rpc.handlers.ts:235-264` validates and authorizes the request. `bot-transcript-reader.ts:268-330,451-469` checks bot scope and selects session IDs from the authorized conversation. Lines 106-159 exclude nested events and tool payloads. Literal user and assistant text remains visible, including any secrets written directly in that text. `remote-capability-registry.ts:173` specifies HOST_ONLY. `bot-conversation-panel.component.html:323-330` renders the reply as text. |
| 2. Prompts in bot runs | Pass | `sdk-permission-handler.ts:903-915,978-985,1033-1090,1176-1218` preserves explicit tool approvals and safe reads. Active bots receive a denial at the prompt boundary, including questions and plan exit. Ordinary calls retain interactive handling. |
| 3. Degraded ownership checks | Pass | `sdk-agent-adapter.ts:2577-2596` forwards bot identity and stops a bot on marker write failure. `session-metadata-store.ts:3840-3853,3917-3921` marks new records and preserves existing provenance. `bot-session-ownership.guard.ts:172-255,415-492` checks both IDs. Unmarked ordinary sessions without other positive evidence can fail closed during an outage. |
| 4. RPC deadlines | Pass | `bots-client.ts:24,102-110,130` uses the shared admission timeout for start and message and 210 seconds for rollover. |
| 5. Tombstoned session deletion | Pass | `session-rpc.handlers.ts:1132-1140` enables the exception for deletion. `bot-session-ownership.guard.ts:285-339,351-400` rejects live runs, ambiguous owners and failed checks. `sqlite-bot-repository.ts:155-162` requires a deletion timestamp, excluding archived bots. |
| 6. Delegation and scheduling | Pass | `bot-host-denied-tools.ts:19-28` includes SendMessage, Workflow and ScheduleWakeup. `bot-run-policy-gate.ts:203-224` checks host denials before explicit approvals. |
| 7. Cross-session agent output | Pass | `bot-host-denied-tools.ts:47-48,62-63,72-75` covers agent status and read, including stdio aliases and Ptah MCP prefixes. |
| 8. Reconciliation | Pass | `bot-conversation.service.ts:402-448` shares pending scans, throttles successful scans and clears the promise on settlement. `bot-reconcile.ts:67-78,88-101` preserves live owners. |
| 9. Idle polling | Pass | `bot-conversation-store.helpers.ts:13-15,72-88` selects five-second idle and two-second active polling. `bot-conversation.store.ts:766-789` refreshes idle runs and detects turns completed between polls. |
| 10. Ordinary callbacks during outages | Pass | `claude-sdk-lane-options.ts:418-430` and `codex-chat-user-questions.ts:60-69` pass explicit false. `bot-run-policy-gate.ts:165-188` passes unavailable lookups through for known ordinary callers and retains refusals. |

## Findings

No confirmed blockers or majors in the uncommitted changes against `d66aea7c40`, including the new files identified by Git status. Static review only. No tests were run.
