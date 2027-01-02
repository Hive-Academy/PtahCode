import { isBotDraftTool } from './bot-draft-tools';
import { isDesktopTool } from './desktop-tools';
import { isSpaceTool } from './space-tools';
/**
 * Tool privilege for an MCP caller.
 *
 * One table for `tools/list` and `tools/call`. A name that is not listed is
 * class `agent-control`, so a new tool stays denied to read-only callers
 * until it is added here. `privileged` permits every class.
 *
 * A name that is not a host tool name is class `gateway`: one of the user's
 * own MCP servers served through `ptah` (`IMcpGateway`). Only `privileged`
 * callers may list or call it, and `isGatewayCallerPermitted`
 * (`@ptah-extension/platform-core`) narrows that further by credential kind.
 *
 * `MCP_LEGACY_UNTOKENED_READ_ONLY` is false: the grace period for callers from
 * a Ptah version that wrote token-free config files is over. A request with no
 * token fails closed at the gate, before any tool name is read.
 */

import type {
  McpCallerBinding,
  McpCallerCapability,
} from '@ptah-extension/platform-core';

/**
 * Every HTTP caller must present a token. Kept as a named constant because
 * two gates read it: `McpCallerTokenRegistry.authorize` and
 * `authenticateWithoutRegistry`.
 *
 * Nothing that Ptah starts is affected. Each session and lane path either
 * attaches the `ptah` server with its credential or omits the server
 * completely; no path attaches a token-free Ptah server (TASK_2026_2498).
 */
export const MCP_LEGACY_UNTOKENED_READ_ONLY = false;

export type McpToolClass =
  | 'read'
  | 'agent-control'
  | 'file-mutation'
  | 'task-git-mutation'
  | 'browser-control'
  | 'desktop-control'
  | 'BOT_DRAFT_TOOLS'
  | 'harness-mutation'
  | 'approval'
  | 'execute-code'
  | 'network'
  | 'gateway';

/**
 * Where a tool name comes from: Ptah's own definitions (`host`) or the
 * gateway (`gateway`, any name that is not a host tool name).
 */
export const MCP_REQUEST_BYTE_LIMIT = 1024 * 1024;

export type McpToolOrigin = 'host' | 'gateway';

/**
 * Read tools. `ptah_task_check` is included because its handler only lists
 * validation issues (`tasks-namespace.builder.ts` `check`); it does not write.
 */
const READ_TOOLS: ReadonlySet<string> = new Set([
  'ptah_workspace_analyze',
  'ptah_search_files',
  'ptah_read_symbol',
  'ptah_grep',
  'ptah_inspect',
  'ptah_get_diagnostics',
  'ptah_count_tokens',
  'ptah_ast_analyze',
  'ptah_context_enrich_file',
  'ptah_get_dependents',
  'ptah_get_dependencies',
  'ptah_get_symbol_index',
  'ptah_code_search_symbols',
  'ptah_memory_search',
  'ptah_knowledge_search',
  'ptah_relevance_rank_files',
  'ptah_project_detect_monorepo',
  'ptah_lsp_references',
  'ptah_lsp_definitions',
  'ptah_get_dirty_files',
  'ptah_task_get',
  'ptah_task_list',
  'ptah_task_check',
  'ptah_task_close_out_status',
  'ptah_git_worktree_list',
  'ptah_agent_list',
  'ptah_agent_status',
  'ptah_agent_read',
  'ptah_agent_message_status',
  'ptah_session_status',
  'ptah_session_read',
  'ptah_harness_list_installed_mcp',
  'ptah_surface_get_state',
  'ptah_cron_list',
  'ptah_cron_get',
  'ptah_cron_runs',
  'ptah_cron_next_fire',
]);

/**
 * Tools that write a file. `ptah_json_validate` reads like a check, but its
 * handler repairs the JSON and writes the file back
 * (`json-namespace.builder.ts`, `fileOverwritten: true`), so it belongs here
 * and not in `READ_TOOLS` (TASK_2026_2498).
 */
const FILE_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  'ptah_json_validate',
  // Writes `.ptah/project-state.json` in the caller session's own workspace.
  'ptah_project_state_update',
]);

/**
 * Tools that make the host send an outbound request carrying a string the
 * caller chose. `ptah_harness_search_skills` reaches the skills API and
 * `ptah_harness_search_mcp_registry` reaches the MCP registry, the same reach
 * that already put `ptah_web_search` in this class (TASK_2026_2498).
 */
const NETWORK_TOOLS: ReadonlySet<string> = new Set([
  'ptah_web_search',
  'ptah_harness_search_skills',
  'ptah_harness_search_mcp_registry',
]);

const AGENT_CONTROL_TOOLS: ReadonlySet<string> = new Set([
  'ptah_agent_spawn',
  'ptah_agent_message',
  'ptah_agent_message_control',
  'ptah_agent_message_ack',
  'ptah_agent_report',
  'ptah_agent_stop',
  'ptah_session_start',
  'ptah_session_send',
  'ptah_session_stop',
  'ptah_session_close',
  'ptah_session_clear_finished',
  'ptah_session_handoff',
  'ptah_route_decide',
  'ptah_outcome_report',
  // Lane usage (TASK_2026_2405): refresh may run a paid provider probe.
  'ptah_lane_usage',
  'ptah_run_check',
  'ptah_run_check_wait',
  // Cron write tools: privileged callers only, and the permission handler
  // asks the user before each call (agent-sdk CRON_MUTATING_TOOL_NAMES).
  'ptah_cron_create',
  'ptah_cron_update',
  'ptah_cron_toggle',
  'ptah_cron_delete',
  'ptah_cron_run_now',
]);

const TASK_GIT_TOOLS: ReadonlySet<string> = new Set([
  'ptah_task_create',
  'ptah_task_update',
  'ptah_task_close_out',
  'ptah_task_cleanup_completed',
  'ptah_session_link_task',
  'ptah_session_unlink_task',
  'ptah_git_worktree_add',
  'ptah_git_worktree_remove',
]);

const HARNESS_TOOLS: ReadonlySet<string> = new Set([
  'ptah_harness_create_skill',
  'ptah_harness_install_mcp_server',
  'ptah_harness_propose_config',
  'ptah_code_reindex',
  'ptah_artifact_publish',
  'ptah_dashboard_propose_spec',
  'ptah_surface_update',
]);

/**
 * Cron tools that change scheduler state. A scheduled job runs a prompt later
 * with nobody watching, so each of these calls needs a user approval.
 */
const CRON_WRITE_TOOLS: ReadonlySet<string> = new Set([
  'ptah_cron_create',
  'ptah_cron_update',
  'ptah_cron_toggle',
  'ptah_cron_delete',
  'ptah_cron_run_now',
]);

/** Space tools require a credential bound to the chat routing identity. */
export function isSpaceToolDenied(
  name: string,
  binding: McpCallerBinding | undefined,
  callerSessionId: string | undefined,
): boolean {
  return (
    isSpaceTool(name) &&
    (binding?.kind !== 'session' ||
      binding.capability !== 'privileged' ||
      !callerSessionId ||
      binding.sessionId !== callerSessionId)
  );
}

export const MCP_CRON_WRITE_DENIED_MESSAGE =
  'Scheduled jobs can only be created or changed from an interactive Ptah ' +
  'chat session, where the user approves each change. This caller cannot ' +
  'ask the user, so the call was not run.';

export const MCP_DESKTOP_CONTROL_DENIED_MESSAGE =
  'Desktop control is only available to an authorized interactive Ptah ' +
  'chat session. This caller is not permitted to invoke desktop tools.';

/**
 * True when `name` is a `ptah_desktop_*` tool and the caller's credential does
 * not prove an authorized interactive session (`kind === 'session'`, non-blank
 * `sessionId`, `capability === 'privileged'`, and `desktopControl === true`).
 */
export function isDesktopControlDenied(
  name: string,
  binding: McpCallerBinding | undefined,
): boolean {
  if (!isDesktopTool(name)) return false;
  return (
    binding?.kind !== 'session' ||
    typeof binding.sessionId !== 'string' ||
    binding.sessionId.trim().length === 0 ||
    binding.capability !== 'privileged' ||
    binding.desktopControl !== true
  );
}

/**
 * True when `name` is a cron write tool and the caller's credential does not
 * prove a host that asks the user first (`cronWriteApproval`). One-shot
 * queries, CLI lanes, external clients and untokened callers are all denied,
 * whatever their capability.
 */
export function isCronWriteDenied(
  name: string,
  binding: McpCallerBinding | undefined,
): boolean {
  return CRON_WRITE_TOOLS.has(name) && binding?.cronWriteApproval !== true;
}

/**
 * Class of one tool name. Unknown host names are `agent-control`; every
 * gateway name is `gateway`.
 */
export function toolClass(
  name: string,
  origin: McpToolOrigin = 'host',
): McpToolClass {
  if (origin === 'gateway') return 'gateway';
  if (name.startsWith('ptah_browser_')) return 'browser-control';
  if (isDesktopTool(name)) return 'desktop-control';
  if (isBotDraftTool(name)) return 'BOT_DRAFT_TOOLS';
  if (name === 'execute_code') return 'execute-code';
  if (name === 'approval_prompt') return 'approval';
  if (NETWORK_TOOLS.has(name)) return 'network';
  if (FILE_MUTATION_TOOLS.has(name)) return 'file-mutation';
  if (READ_TOOLS.has(name)) return 'read';
  if (AGENT_CONTROL_TOOLS.has(name)) return 'agent-control';
  if (TASK_GIT_TOOLS.has(name)) return 'task-git-mutation';
  if (HARNESS_TOOLS.has(name)) return 'harness-mutation';
  return 'agent-control';
}

/**
 * Tools a `lane-report` caller may call beyond the read class: its own report,
 * message status, and the ack of a message delivered to it. Each one acts only
 * as the bound lane. Sending (`ptah_agent_message`) and retry or cancel
 * (`ptah_agent_message_control`) stay privileged.
 */
const LANE_REPORT_TOOLS: ReadonlySet<string> = new Set([
  'ptah_agent_report',
  'ptah_agent_message_status',
  'ptah_agent_message_ack',
]);

/**
 * Read-only permits class `read`. Lane-report also permits
 * `LANE_REPORT_TOOLS`. Privileged permits every class. Class `gateway` is
 * privileged only.
 */
export function isToolPermitted(
  name: string,
  capability: McpCallerCapability,
  origin: McpToolOrigin = 'host',
): boolean {
  if (capability === 'privileged') return true;
  const cls = toolClass(name, origin);
  if (cls === 'gateway') return false;
  if (cls === 'read') return true;
  return capability === 'lane-report' && LANE_REPORT_TOOLS.has(name);
}

const PI_CHILD_SESSION_WRITES: ReadonlySet<string> = new Set([
  'ptah_session_start',
  'ptah_session_send',
  'ptah_session_stop',
  'ptah_session_close',
]);

// Browser methods can start a session, and screenshots can also write files.
// Keep the whole family behind the effect gate, including future methods.
export function piChatTool(name: string) {
  return name === 'execute_code' || name.startsWith('ptah_browser_');
}

/** Explicit Pi classification. Unknown host names have no native executor. */
export function nativeToolKind(name: string) {
  if (name === 'execute_code') return 'shell';
  if (name.startsWith('ptah_browser_')) return 'ordinary';
  if (PI_CHILD_SESSION_WRITES.has(name)) return 'session';
  if (name.startsWith('ptah_session_') && !READ_TOOLS.has(name))
    return undefined;
  if (READ_TOOLS.has(name) || name === 'ptah_skill_read') return 'read';
  if (name === 'ptah_agent_spawn' || name === 'ptah_agent_message')
    return 'lane';
  if (FILE_MUTATION_TOOLS.has(name)) return 'file';
  if (
    NETWORK_TOOLS.has(name) ||
    (TASK_GIT_TOOLS.has(name) && name !== 'ptah_task_close_out') ||
    (HARNESS_TOOLS.has(name) && name !== 'ptah_harness_install_mcp_server') ||
    [
      'ptah_agent_stop',
      'ptah_route_decide',
      'ptah_agent_message_control',
      'ptah_outcome_report',
      'ptah_run_check',
      'ptah_run_check_wait',
      'ptah_lane_usage',
    ].includes(name)
  )
    return 'ordinary';
  return undefined;
}
