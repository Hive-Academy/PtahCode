# Parity inventory — `ptah_agent_wait` / `agent_wait`

Old code before design starts, per the orchestration skill's inventory rule for a removal.

| Capability | Where today (file:line) | Backing RPC/API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| Block until named lanes end, HTTP transport | `agent-wait.tool.ts` (whole file); dispatch case `protocol-dispatcher.ts:1996` | `AgentProcessManager.waitForAgents` (`cli-agent-runtime`) | remove-proposed (user-approved: user said "delete it completely"; recommended option chosen because AskUserQuestion is unavailable in this session) | none — caller re-checks with `ptah_agent_status` / `ptah_agent_read` | `agent-spawn-surface-parity.spec.ts` asserts `ptah_agent_wait` is absent from the HTTP tool list and the HTTP dispatcher returns "unknown tool" for it |
| Block until named lanes end, stdio transport | `agent-tool.dispatcher.ts` `handleWait` (~1049-1106), dispatch case `'agent_wait'` (~330); `tool-builders.ts` `buildMcpAgentWaitTool` (~131) | same | remove-proposed, same reason | none | `agent-spawn-surface-parity.spec.ts` asserts `agent_wait` is absent from the stdio tool list |
| Tool-call validation schema | `wait-tools-args.schema.ts` `AgentWaitArgsSchema`/`AgentWaitArgs`/`MAX_WAIT_AGENT_IDS`/`MAX_AGENT_ID_LENGTH`/`WAIT_SUMMARY_MAX_CHARS`/`DEFAULT_AGENT_WAIT_TIMEOUT_SEC` | zod | remove-proposed | none | `wait-tools-args.schema.spec.ts` keeps only the run-check-related exports |
| Caller allow-list entry | `mcp-caller-policy.ts:96` | n/a | remove-proposed | none | policy spec (if any) drops the entry |
| "Use ptah_agent_wait" guidance strings | `protocol-dispatcher.ts:1559-1560,1673-1674,3549`; `agent-namespace.builder.ts:380,522`; `agent-spawn-limits.transport.spec.ts:475-476`; `tool-description.builder.ts:817`; `system-namespace.builders.ts:599` | n/a | replace text with "`ptah_agent_status` / `ptah_agent_read`, re-check at most 5 times, >= 60 s apart" | same files | `protocol-dispatcher.spec.ts`, `agent-namespace.builder.spec.ts`, `tool-description.builder.spec.ts` updated assertions |
| System-prompt mention | `ptah-core-prompt.ts:59` (`CLI_DELEGATION_PATTERN`) | n/a | replace text, same rule | same file | `ptah-core-prompt.spec.ts:45` updated |
| Docs | `apps/ptah-docs/.../cli-agents.md:48`, `.../ptah-tools.md:30` | n/a | remove the bullet / list entry | same files | n/a (docs) |
| Skill text | `plugins/ptah-core/skills/session-handoff/SKILL.md:22`; `.claude/skills/agent-lanes/**`, `.claude/skills/orchestration/**` wherever they name the tool | n/a | replace text, same rule | same files | n/a (skill prose) |
| Tool-count / snapshot fixtures | `mcp-contract.sweep.spec.ts:487,1601,2149,2277,2744,3369`; `__snapshots__/effective-tool-list.spec.ts.snap:61,144,226`; `agent-spawn-surface-parity.spec.ts` (~20 refs); `protocol-dispatcher.spec.ts:371,413,535,1770,8839,9482` | n/a | update counts/snapshots down by one tool per transport | same files | the specs themselves, re-run |
| Execute-code JS method `ptah.agent.waitForAgents` | `agent-namespace.builder.ts` (`buildAgentNamespace`, ~1073-1076) | `AgentProcessManager.waitForAgents` | **keep** — this is a scripted function call inside `execute_code`, not a tool ToolSearch loads or an agent can poll with on its own; it is a different capability from the standalone tool. Flagged as an assumption, not a user-approved removal. | unchanged | existing `agent-namespace.builder.spec.ts` coverage, untouched |
| `MAX_AGENT_WAIT_MS` constant and `AgentProcessManager.waitForAgents` | `agent-process-manager.service.ts`, `cli-agent-runtime/index.ts` | n/a | **keep** — shared with `ptah_run_check_wait`'s timeout clamp (`wait-tools-args.schema.ts` imports `MAX_AGENT_WAIT_MS`) and with the kept `ptah.agent.waitForAgents` JS method | unchanged | `agent-process-manager.wait.spec.ts` stays green |

## Open item flagged to the user (not asked live — session has no AskUserQuestion)
Whether the execute_code JS method `ptah.agent.waitForAgents` should also be removed, since it
reaches the same underlying wait. Kept for now because it is not a ToolSearch-discoverable,
model-polled surface. Reported to the parent for override.
