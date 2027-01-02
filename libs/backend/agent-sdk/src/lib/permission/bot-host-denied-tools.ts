/**
 * Host-denied tools for bot sessions (Bots phase 2b, B3a).
 *
 * In PR 1, delegation, memory/corpus, `execute_code`, and cron/trigger write
 * tools are unconditionally denied for bot sessions at every permission level
 * (including `yolo`), over SDK allow rules, and for subagents. Ptah desktop
 * control tools are denied the same way. Matching is by literal tool name
 * (plus `Task`/`Agent` equivalence and `mcp__ptah__` prefix normalization), and
 * by the `ptah_desktop_` name prefix for desktop tools, never by
 * `claude-builtin-catalog` membership (`Bash` is not in that catalog).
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
 * Bare name prefixes of Ptah MCP tools denied for bot sessions. A desktop
 * control tool added later is denied by {@link isBotHostDeniedTool} before it
 * is listed in {@link BOT_HOST_DENIED_DESKTOP_TOOL_BASE_NAMES}.
 */
export const BOT_HOST_DENIED_MCP_BASE_NAME_PREFIXES = [
  'ptah_desktop_',
] as const;

/**
 * Ptah desktop control tools, listed by full name because the SDK
 * `disallowedTools` list is literal. Must cover every name in
 * `DESKTOP_TOOL_NAMES` of `@ptah-extension/vscode-lm-tools`; the spec
 * `bot-host-denied-desktop-tools.spec.ts` in that project checks this.
 */
export const BOT_HOST_DENIED_DESKTOP_TOOL_BASE_NAMES = [
  'ptah_desktop_capabilities',
  'ptah_desktop_list_monitors',
  'ptah_desktop_capture_screen',
  'ptah_desktop_capture_region',
  'ptah_desktop_move_pointer',
  'ptah_desktop_click',
  'ptah_desktop_scroll',
  'ptah_desktop_drag',
  'ptah_desktop_press_keys',
  'ptah_desktop_type_text',
] as const;

/**
 * Bare MCP tool names unconditionally denied for bot sessions in PR 1:
 * `execute_code`, memory/corpus tools, delegation/lane/child-session control
 * and cross-session inspection tools (`ptah_agent_spawn`, `ptah_agent_message*`,
 * `ptah_agent_stop`, `ptah_agent_status`, `ptah_agent_read`,
 * `ptah_session_start/send/stop/close/clear_finished/status/read/handoff*`,
 * stdio equivalents), cron writes, and desktop control tools.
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
  ...BOT_HOST_DENIED_DESKTOP_TOOL_BASE_NAMES,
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

function hasHostDeniedMcpBasePrefix(baseName: string): boolean {
  return BOT_HOST_DENIED_MCP_BASE_NAME_PREFIXES.some((prefix) =>
    baseName.startsWith(prefix),
  );
}

/**
 * True when `toolName` is unconditionally host-denied for bot sessions (accepts
 * full SDK names like `mcp__ptah__execute_code`, built-ins like `CronCreate`,
 * and bare Ptah MCP names like `execute_code`; any `ptah_desktop_*` or
 * `mcp__ptah__ptah_desktop_*` name is denied by prefix; rejects third-party
 * `mcp__other__*` names).
 */
export function isBotHostDeniedTool(toolName: string): boolean {
  if (HOST_DENIED_BUILTIN_SET.has(toolName)) return true;
  if (HOST_DENIED_FULL_SET.has(toolName)) return true;
  if (HOST_DENIED_MCP_BASE_SET.has(toolName)) return true;
  if (hasPtahMcpToolPrefix(toolName)) {
    return hasHostDeniedMcpBasePrefix(stripPtahMcpToolPrefix(toolName));
  }
  return !toolName.includes('__') && hasHostDeniedMcpBasePrefix(toolName);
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
