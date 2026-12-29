# Map of the current sub-agent system

Source: `main` at `027fab21f7`. Paths are workspace-relative. "Owner" says who controls the
behaviour: **Ptah** (code in this repository) or **Provider** (a provider CLI or SDK that Ptah only
configures). The last column says what a bot can replace (see `implementation-plan.md`, section
"Migration").

Shorthand: `mcp-core/` = `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`;
`cli-agents/`, `ptah-cli/`, `session-children/` = folders of `libs/backend/cli-agent-runtime/src/lib/`;
`agent-generation/`, `harness-sync/`, `lane-outcomes/` = `libs/backend/<name>/`. A path with a
short folder (for example `canvas/`, `chat-ui/src/lib/`) is below that library; search the file name.

Legend for "Bot replaces": **Yes** = a bot covers it after G26. **Partly** = a bot covers the main
use, the item stays for other uses. **No** = it stays as it is.

## 1. How a sub-agent is defined

| Item | Where | Used by | Owner | Bot replaces |
|---|---|---|---|---|
| Workspace agent files with frontmatter `name`, `description`, `model`, `disallowedTools` | `.claude/agents/*.md` | Claude SDK sub-agents; the `role` of a lane | Ptah writes, provider reads | Yes for generated files; No for user-written files (stay, U-D13) |
| Copies per provider (`.codex/agents/*.toml`, `.github/agents/*.agent.md`, `.cursor/agents/*.md`, opencode) | `libs/backend/harness-sync/src/lib/targets/rival-targets.ts:13-16`; `harness-sync/src/lib/targets/transformers/*-agent-transformer.ts` | the matching CLI lanes | Ptah | Partly: stop the copies of a generated role only after its bot is accepted |
| User-layer agent source (`~/.ptah/user/agents/<workspace-key>/`) that harness-sync fans out | `libs/backend/harness-sync/src/lib/sources/harness-source.port.ts:21`; `libs/backend/user-layer-composition/src/lib/user-layer/user-layer-mirror.service.ts:425`; `libs/shared/src/lib/types/user-layer-agents.ts` | harness-sync, skill clones view | Ptah | Partly (same rule) |
| Generator (setup wizard) | `libs/backend/agent-generation/src/lib/services/orchestrator.service.ts:346` (`generateAgents` :393, `selectAgents` :789, `produceAgents` :877) | setup wizard | Ptah | Yes, at the last migration step (the wizard proposes bots) |
| Agent file writer | `libs/backend/agent-generation/src/lib/services/file-writer.service.ts:67` (`writeAgent` :101) | generator | Ptah | Yes (same step) |
| Templates downloaded to `~/.ptah/templates/agents/` | `libs/backend/agent-generation/src/lib/services/template-storage.service.ts:48-79`; `libs/backend/platform-core/src/content-download.service.ts:217` | generator | Ptah | Yes (become bot draft templates) |
| Selection and recommendation | `agent-generation/src/lib/services/agent-selection.service.ts:41`; `agent-recommendation.service.ts:57` | wizard | Ptah | Yes |
| Tool limits per generated agent | `agent-generation/src/lib/services/subagent-tool-allowlist.ts:57-90` | generator | Ptah | Yes: maps to the bot tool rules (`deny` list) |
| Generated or user-written: content hashes in `.ptah/setup-wizard/agent-origins.json`; no marker in the file; no entry means user-written | `libs/backend/harness-sync/src/lib/targets/agent-origins-file.ts:5-6`; `agent-generation/src/lib/services/wizard-agent-origin.store.ts:47`; `libs/backend/cli-agent-runtime/src/lib/roles/agent-role-resolver.service.ts:192-262` | role resolver, wizard | Ptah | No. The migration reads it to classify sources |
| Retired role hidden when its hash is unchanged; works only for a static list of built-in slugs (`libs/shared/src/lib/types/retired-roles.ts:39-64`) | `harness-sync/src/lib/targets/retired-agent-origin.ts:17,31`; `agent-role-resolver.service.ts:198,205` | `ptah_agent_list`, spawn | Ptah | No. A migrated role needs a new per-workspace retirement record (G26-5) |
| Ptah CLI agents (`ptahCliId`): provider connections, not roles | `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts:170` (`listAgents` :323) | spawn, list, Settings lanes | Ptah | No. A bot can name one as its lane runtime |
| Saved designer definitions (custom sub-agents from the designer) | `libs/shared/src/lib/types/rpc/rpc-harness.types.ts:69,77`; `libs/backend/rpc-handlers/src/lib/harness/ai/harness-subagent-design.service.ts:53` | user via the designer | Ptah | Yes, through the existing import preview (`libs/backend/bots/src/lib/bot-import-preview.service.ts`) |
| Bot records (manual, wizard-generated, legacy origin) | `libs/shared/src/lib/types/rpc-bots.schemas.ts:93` | Bots tab | Ptah | (target) |

## 2. How a sub-agent is listed

| Item | Where | Used by | Owner | Bot replaces |
|---|---|---|---|---|
| `ptah_agent_list` tool text | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:1317` | main agent | Ptah | Extended: adds a Bots section |
| `ptah_agent_list` dispatch (`agent.list()`, `listRoles()`, limits) | `mcp-core/protocol-dispatcher.ts:2404-2427` | main agent | Ptah | Extended |
| Agent namespace `list`, `listRoles`, `spawn` | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts:1654,1759,1444` | MCP, `execute_code` | Ptah | Extended |
| Roles = files in `.claude/agents` | `cli-agent-runtime/src/lib/roles/agent-role-resolver.service.ts:82,190` | list, `role` on spawn | Ptah | Partly: a migrated role shows "bot available" |
| "Available agent types" text of the Agent/Task tool | not in Ptah code; the SDK builds it from `.claude/agents` via `settingSources` (`libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2384-2417`) | main agent | Provider | No (see "Provider-owned items") |
| `@` and `/` picker agent discovery | `libs/backend/workspace-intelligence/src/autocomplete/agent-discovery.service.ts:99,209`; RPC `autocomplete:agents` `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.handlers.ts:89`; `libs/frontend/core/src/lib/services/agent-discovery.facade.ts` | user in the composer | Ptah | Extended: bots appear first in the `@` list (G25) |
| Task agent target picker | `libs/frontend/tasks-ui/src/lib/services/task-agent-discovery.service.ts`; `tasks-view.component.ts:292` | user | Ptah | Extended later (bots as targets) |
| Setup status counts | `agent-generation/src/lib/services/setup-status.service.ts:20,119` | wizard | Ptah | Partly |
| Settings: lanes table, orchestration config, routing | `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.ts:93`; `agent-orchestration-config.component.ts:42`; `settings/providers/agents-routing-settings.component.ts:51` | user | Ptah | No (lane runtimes stay) |

## 3. How a sub-agent is started

| Item | Where | Used by | Owner | Bot replaces |
|---|---|---|---|---|
| `ptah_agent_spawn` tool text and args | `mcp-core/tool-description.builder.ts:852`; `mcp-core/agent-spawn-args.schema.ts` | main agent | Ptah | Extended: `botId` selector |
| Spawn dispatch (dedupe, limits, role errors) | `mcp-core/protocol-dispatcher.ts:1614-2040` | main agent | Ptah | Extended |
| Route binding | `mcp-core/spawn-route-resolver.ts:72-109` | spawn | Ptah | Extended (route may name a bot) |
| Process manager `spawn` | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:1047` | spawn | Ptah | No. A bot lane does not start a CLI process |
| CLI adapters (claude, codex, copilot, cursor, grok, kimi, opencode, pi, antigravity) | `cli-agents/cli-adapters/*-cli.adapter.ts`; interface `cli-adapter.interface.ts:475` | CLI lanes | Ptah wraps provider CLIs | No (they stay; a bot may later run on one) |
| Role text condensed into the lane prompt | `cli-agents/cli-adapters/lane-role-condenser.ts` | role spawns | Ptah | Yes for migrated roles (bot instructions instead) |
| Ptah CLI lane on the Claude SDK | `ptah-cli/ptah-cli-registry.ts:1-10` | `ptahCliId` lanes | Ptah | No |
| `ptah_route_decide` | `mcp-core/route-tools.ts:13`; `protocol-dispatcher.ts:3347`; `libs/backend/lane-routing/src/lib/route-decide.service.ts:256,306` | main agent, skills | Ptah | Extended (bot candidates) |
| Child sessions `ptah_session_start/send/stop` | `mcp-core/session-tools.ts:28-35`; `protocol-dispatcher.ts:3328-3332`; `cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:509,715` | main agent | Ptah | No. A child session is a full tab with its own worktree role |
| Lane and child completion contracts | `cli-agents/lane-reporting-contract.ts:45`; `session-children/session-child-contract.ts:47` | lanes | Ptah | Reused for bot lanes |
| Claude built-in Agent/Task tool | protected name list `libs/backend/agent-sdk/src/lib/helpers/claude-builtin-catalog.ts:142-143` | main agent | Provider | No (see below) |
| Sub-agent hooks and registry | `agent-sdk/src/lib/helpers/subagent-hook-handler.ts:68,130`; `subagent-stop-hook-handler.ts`; `libs/backend/vscode-core/src/services/subagent-registry.service.ts:76` | SDK sessions | Ptah over provider | No |
| Desktop tool deny for sub-agents | `agent-sdk/src/lib/permission/desktop-subagent-gate.ts:18` | SDK | Ptah | No |
| Codex collab threads shown as a `Task` card | `agent-sdk/src/lib/codex-app-server/codex-chat-events.ts:435,599` | Codex main agent | Provider events, Ptah view | No |

## 4. How a sub-agent run is shown

| Item | Where | Used by | Owner | Bot replaces |
|---|---|---|---|---|
| `<agent-lane-completed>` envelope | `cli-agents/lane-completion-envelope.ts:156`; `lane-completion-notifier.service.ts:348,413`; parsed in `libs/shared/src/lib/utils/lane-envelope.ts:127` | main agent, renderer | Ptah | Reused for bot lanes |
| Sub-agent tile, agent execution, inline bubble | `libs/frontend/chat/src/lib/components/organisms/execution/subagent-tile.component.ts:40`; `agent-execution.component.ts:54`; `inline-agent-bubble.component.ts:77` | user | Ptah | Reused, with a bot identity |
| Agent card (lane card); lane result card | `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card.component.ts:45`; `libs/frontend/chat-ui/src/lib/lane-result/lane-result-card.component.ts:49` | user | Ptah | Reused, with a bot identity |
| Agent monitor panel, lane grid | `chat/src/lib/components/organisms/agent-monitor-panel.component.ts:163`; `agent-monitor/agent-lane-grid.component.ts:29` | user | Ptah | Reused |
| Sub-agent lane view, single-chat sub-agent view, background strip, canvas dock | `organisms/subagent-lane/subagent-lane.component.ts:51`; `transcript/single-chat-subagent-view.component.ts:37`; `chat-ui/src/lib/background-agent-strip.component.ts:169`; `canvas/agent-dock-card.component.ts:23` | user | Ptah | Reused |
| Execution tree agent nodes | `libs/frontend/chat-execution-tree/src/lib/builders/agent-node.fn.ts`; `chat/src/lib/services/agent-monitor-tree-builder.service.ts` | renderer | Ptah | Reused |
| Bots tab "Talk to bot" panel | `libs/frontend/bots-ui/src/lib/bot-conversation-panel.component.ts`; `bot-conversation.store.ts` | user | Ptah | Removed in G25 (last PR) |

## 5. How Ptah learns from sub-agent runs

| Item | Where | Used by | Owner | Bot replaces |
|---|---|---|---|---|
| Lane outcome recorder (start, completion, sub-agent stop, deliverables) | `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:189` | runtime | Ptah | Reused: a bot lane writes a lane outcome and a bot run |
| Outcome reader, sub-agent join, verdict parser | `lane-outcomes/src/lib/lane-outcome-reader.service.ts:38`; `subagent-join.ts:8-16`; `review-verdict.parser.ts:60` | routing, UI | Ptah | Reused |
| `ptah_outcome_report`, `ptah_lane_usage` | `mcp-core/tools/outcome-report.tool.ts:21`; `tools/lane-usage.tool.ts:8` | main agent | Ptah | Reused |
| Ranking, rotation, routing evidence | `libs/backend/lane-routing/src/lib/ranking/score.ts:139`; `ranking/rotation.store.ts:162`; `evidence/routing-evidence.service.ts:69` | `ptah_route_decide` | Ptah | Extended: bot as a candidate key |
| Skill synthesis (trajectory, sub-agent metrics, judge) | `libs/backend/skill-synthesis/src/lib/trajectory-extractor.ts:109`; `subagent-metrics-extractor.ts:102`; `skill-judge.service.ts:148` | background | Ptah | No change (bot runs are sessions too) |
| Memory with bot ownership | `libs/backend/memory-curator/src/lib/memory-search.service.ts`; `bot-memory-access.ts` | memory tools | Ptah | Bot memory stays private to the bot |

## 6. Prompts and skills that steer the main agent

| Item | Where | Used by | Owner | Bot replaces |
|---|---|---|---|---|
| "Agents & CLI Lanes" system prompt section | `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.ts:76` (pattern at :59) | main agent | Ptah | Edited in the coexistence step |
| Lane MCP tool guidance | `cli-agents/ptah-mcp-tool-guidance.constant.ts:6-14` | lanes | Ptah | Edited |
| Skills `agent-lanes`, `orchestration`, `tribunal`; command `/orchestrate` | `plugins/ptah-core/skills/{agent-lanes,orchestration,tribunal}/SKILL.md`; `plugins/ptah-core/commands/orchestrate.md`; workspace copies under `.claude/skills/` and `.claude/commands/` | main agent | Ptah | Edited: name bots as a lane target |

## Bots today (facts the plans build on)

- Runtime kinds `default`, `main`, `lane`; a lane target is `system` + `cli` or `ptah-cli` + id:
  `libs/shared/src/lib/types/rpc-bots.schemas.ts:20-50`.
- A lane runtime is refused at run time: `libs/backend/bots/src/lib/bot-run-config.ts:284`,
  `libs/backend/rpc-handlers/src/lib/bots/bot-session-host-resolution.ts:45`.
- A bot session cannot delegate: `Task`, `Agent`, `SendMessage`, `Workflow` and all lane and child
  session tools are in the host deny list (`libs/backend/agent-sdk/src/lib/permission/bot-host-denied-tools.ts:19-65`),
  added to `disallowedTools` and checked by `decideBotToolCall`
  (`agent-sdk/src/lib/permission/bot-run-policy-gate.ts:143`). `ptah_agent_list` stays allowed.
- Run sources are `ui`, `cli`, `internal` (`libs/shared/src/lib/types/rpc-bots-conversation.schemas.ts:45`).

## Provider-owned items and what happens to them

| Item | How Ptah feeds it today | Plan |
|---|---|---|
| Claude built-in Agent/Task tool and its "Available agent types" list | No `agents:` option is passed. The SDK reads `.claude/agents/*.md` through `settingSources` (`sdk-query-options-builder.ts:2384`). Ptah adds `disallowedTools`, hooks and the background rule. | Stays. Ptah cannot remove a provider tool; it can only deny it per session. In the main chat it remains for quick, unnamed helpers. When a generated role is retired (last step), the SDK no longer sees that file. User-written files stay visible to it. Bot sessions keep denying it. |
| Codex, Copilot, Cursor, opencode native agents | harness-sync writes their agent folders from the user layer | Stay for user-written agents. Copies of a retired generated role stop with the role. |
| Codex collab sub-threads | provider events shown as `Task` cards | No change. |
| Claude bundled skills and tools | catalog only (`claude-builtin-catalog.ts`) | No change. |

Not found in the code: a template source folder in this repository, any "Available agent types" text
in Ptah code, a "FleetView" component, and any `agents:` option passed to the SDK.
