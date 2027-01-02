/**
 * Host-denied tools for bot sessions (Bots phase 2b, B3a).
 *
 * In PR 1, delegation, memory/corpus, `execute_code`, and cron/trigger write
 * tools are unconditionally denied for bot sessions at every permission level
 * (including `yolo`), over SDK allow rules, and for subagents. Matching is by
 * literal tool name (plus `Task`/`Agent` equivalence and `mcp__ptah__` prefix
 * normalization), never by `claude-builtin-catalog` membership (`Bash` is not
 * in that catalog).
 */
import {
  hasPtahMcpToolPrefix,
  stripPtahMcpToolPrefix,
  withPtahMcpToolPrefix,
} from '@ptah-extension/platform-core';
import { CRON_MUTATING_TOOL_BASE_NAMES } from './cron-tool-policy';

/** Built-in Claude tools unconditionally denied for bot sessions in PR 1. */
export const BOT_HOST_DENIED_BUILTIN_TOOLS = [
  'Task',
  'Agent',
  'SendMessage',
  'Workflow',
  'ScheduleWakeup',
  'CronCreate',
  'CronDelete',
  'RemoteTrigger',
  'Monitor',
] as const;

/**
 * Bare MCP tool names unconditionally denied for bot sessions in PR 1:
 * `execute_code`, memory/corpus tools, delegation/lane/child-session control
 * and cross-session inspection tools (`ptah_agent_spawn`, `ptah_agent_message*`,
 * `ptah_agent_stop`, `ptah_agent_status`, `ptah_agent_read`,
 * `ptah_session_start/send/stop/close/clear_finished/status/read/handoff*`,
 * stdio equivalents), and cron writes.
 */
export const BOT_HOST_DENIED_MCP_BASE_NAMES = [
  'execute_code',
  'ptah_memory_search',
  // A bot cannot propose bots: the draft tools are for sessions the user watches.
  'ptah_bot_list',
  'ptah_bot_get',
  'ptah_bot_propose',
  'ptah_bot_propose_update',
  'ptah_bot_draft_status',
  'ptah_agent_spawn',
  'ptah_agent_message',
  'ptah_agent_message_status',
  'ptah_agent_message_control',
  'ptah_agent_message_ack',
  'ptah_agent_stop',
  'ptah_agent_status',
  'ptah_agent_read',
  'ptah_session_start',
  'ptah_session_send',
  'ptah_session_stop',
  'ptah_session_close',
  'ptah_session_clear_finished',
  'ptah_session_handoff',
  'ptah_session_handoff_ack',
  'ptah_session_status',
  'ptah_session_read',
  ...CRON_MUTATING_TOOL_BASE_NAMES,
  // Stdio MCP wire equivalents (mcp-stdio/tool-builders.ts)
  'agent_spawn',
  'agent_message',
  'agent_message_status',
  'agent_stop',
  'agent_status',
  'agent_read',
  'session_submit',
] as const;

/**
 * Full SDK tool names (built-in delegation/messaging/scheduling tools plus
 * `mcp__ptah__`-prefixed MCP tools) denied by the host in bot sessions and
 * appended to `disallowedTools`.
 */
export const BOT_HOST_DENIED_TOOLS: readonly string[] = [
  ...BOT_HOST_DENIED_BUILTIN_TOOLS,
  ...BOT_HOST_DENIED_MCP_BASE_NAMES.map(withPtahMcpToolPrefix),
];

const HOST_DENIED_BUILTIN_SET: ReadonlySet<string> = new Set(
  BOT_HOST_DENIED_BUILTIN_TOOLS,
);
const HOST_DENIED_MCP_BASE_SET: ReadonlySet<string> = new Set(
  BOT_HOST_DENIED_MCP_BASE_NAMES,
);
const HOST_DENIED_FULL_SET: ReadonlySet<string> = new Set(
  BOT_HOST_DENIED_TOOLS,
);

/**
 * True when `toolName` is unconditionally host-denied for bot sessions (accepts
 * full SDK names like `mcp__ptah__execute_code`, built-ins like `CronCreate`,
 * and bare Ptah MCP names like `execute_code`; rejects third-party
 * `mcp__other__*` names).
 */
export function isBotHostDeniedTool(toolName: string): boolean {
  if (HOST_DENIED_BUILTIN_SET.has(toolName)) return true;
  if (HOST_DENIED_FULL_SET.has(toolName)) return true;
  return HOST_DENIED_MCP_BASE_SET.has(toolName);
}

function isTaskAgentAlias(a: string, b: string): boolean {
  return (a === 'Task' && b === 'Agent') || (a === 'Agent' && b === 'Task');
}

/**
 * Literal tool-name match between a policy entry (`allow`, `deny`, `hostDeny`)
 * and an invoked SDK tool name. Treats `Task` and `Agent` as one tool and
 * aligns bare Ptah MCP tool names with `mcp__ptah__<name>` without stripping
 * third-party `mcp__<server>__` prefixes.
 */
export function matchesBotToolEntry(entry: string, toolName: string): boolean {
  if (entry === toolName) return true;
  if (isTaskAgentAlias(entry, toolName)) return true;
  if (
    hasPtahMcpToolPrefix(toolName) &&
    !hasPtahMcpToolPrefix(entry) &&
    !entry.includes('__')
  ) {
    return stripPtahMcpToolPrefix(toolName) === entry;
  }
  if (!hasPtahMcpToolPrefix(toolName) && hasPtahMcpToolPrefix(entry)) {
    return stripPtahMcpToolPrefix(entry) === toolName;
  }
  return false;
}

/** True when any entry in `entries` matches `toolName`. */
export function matchesBotToolList(
  entries: readonly string[],
  toolName: string,
): boolean {
  return entries.some((entry) => matchesBotToolEntry(entry, toolName));
}
