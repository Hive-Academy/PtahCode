/**
 * Class of each MCP tool while an agent holds the desktop.
 *
 * During a grant a tool call is either `allowed`, or refused with the kind
 * of approval that waits. A tool name without a class is refused (fail
 * closed), so a new tool cannot be called during a grant before it gets a
 * class here. With no grant nothing is refused.
 *
 * One source of truth: the refused tools and their kinds are
 * `DESKTOP_GRANT_REFUSED_TOOLS` of `@ptah-extension/vscode-core`, the list
 * that `desktopApprovalGuard.assert` checks. This file only adds the allowed
 * names; a name in both lists is a spec failure. `vscode-core` cannot import
 * this library, so the refused names stay there.
 *
 * `allowed` covers reads, stops and closes, the notes of the calling agent
 * itself (tasks, project state, outcome and agent reports, links), the tools
 * of the grant holder (`ptah_desktop_*`) and `execute_code`, whose call
 * bridge checks each path (see `desktop-grant-api-policy.ts`).
 */

import {
  DESKTOP_GRANT_REFUSED_TOOLS,
  type DesktopControlWaitingApproval,
} from '@ptah-extension/vscode-core';
import type { McpMvpToolName } from '../mcp-stdio/tool-builders';

/** `allowed`, or the kind of approval that a refused call waits as. */
export type DesktopGrantToolClass = 'allowed' | DesktopControlWaitingApproval;

/** Tools that run during a grant. */
const ALLOWED_TOOL_NAMES = [
  // The call bridge of `execute_code` classifies each API path.
  'execute_code',
  // Reads of the workspace, the code and the index.
  'ptah_workspace_analyze',
  'ptah_search_files',
  'ptah_read_symbol',
  'ptah_grep',
  'ptah_inspect',
  'ptah_get_diagnostics',
  'ptah_count_tokens',
  'ptah_web_search',
  'ptah_lsp_references',
  'ptah_lsp_definitions',
  'ptah_get_dirty_files',
  'ptah_ast_analyze',
  'ptah_context_enrich_file',
  'ptah_get_dependents',
  'ptah_get_dependencies',
  'ptah_get_symbol_index',
  'ptah_code_search_symbols',
  'ptah_memory_search',
  'ptah_relevance_rank_files',
  'ptah_project_detect_monorepo',
  'ptah_knowledge_search',
  'ptah_json_validate',
  'ptah_skill_read',
  'ptah_harness_search_skills',
  'ptah_harness_search_mcp_registry',
  'ptah_harness_list_installed_mcp',
  'ptah_git_worktree_list',
  // Reads of bots and of bot drafts. The proposals are refused.
  'ptah_bot_list',
  'ptah_bot_get',
  'ptah_bot_draft_status',
  // Notes of the calling agent: the grant does not widen them.
  'ptah_task_create',
  'ptah_task_update',
  'ptah_task_get',
  'ptah_task_list',
  'ptah_task_check',
  'ptah_task_close_out_status',
  'ptah_session_link_task',
  'ptah_project_state_update',
  'ptah_outcome_report',
  'ptah_agent_report',
  'ptah_artifact_publish',
  'ptah_route_decide',
  'ptah_lane_usage',
  // Reads, stops and closes of agents and child sessions.
  'ptah_agent_status',
  'ptah_agent_read',
  'ptah_agent_message_status',
  'ptah_agent_message_ack',
  'ptah_agent_stop',
  'ptah_agent_list',
  'ptah_session_status',
  'ptah_session_read',
  'ptah_session_stop',
  'ptah_session_close',
  'ptah_session_clear_finished',
  // It closes the predecessor session after a handoff.
  'ptah_session_handoff_ack',
  // Repository checks the agent could run itself; they start no agent.
  'ptah_run_check',
  'ptah_run_check_wait',
  // Reads of the scheduler and removal of a job.
  'ptah_cron_list',
  'ptah_cron_get',
  'ptah_cron_runs',
  'ptah_cron_next_fire',
  'ptah_cron_delete',
  // The page and the browser of the agent.
  'ptah_dashboard_propose_spec',
  'ptah_surface_update',
  'ptah_surface_get_state',
  'ptah_space_get_state',
  'ptah_space_navigate',
  'ptah_browser_navigate',
  'ptah_browser_screenshot',
  'ptah_browser_evaluate',
  'ptah_browser_click',
  'ptah_browser_type',
  'ptah_browser_content',
  'ptah_browser_network',
  'ptah_browser_close',
  'ptah_browser_status',
  'ptah_browser_record_start',
  'ptah_browser_record_stop',
  // The grant holder uses them.
  'ptah_desktop_capabilities',
  'ptah_desktop_list_monitors',
  'ptah_desktop_capture_screen',
  'ptah_desktop_capture_region',
  'ptah_desktop_move_pointer',
  'ptah_desktop_click',
  'ptah_desktop_drag',
  'ptah_desktop_scroll',
  'ptah_desktop_type_text',
  'ptah_desktop_press_keys',
] as const;

/**
 * Each tool of the stdio server (`ptah mcp-serve`) and the tool of the
 * in-process server whose class and guard it uses.
 */
export const DESKTOP_GRANT_STDIO_TOOL_GUARD_NAMES: Readonly<
  Record<McpMvpToolName, string>
> = Object.freeze({
  agent_spawn: 'ptah_agent_spawn',
  agent_status: 'ptah_agent_status',
  agent_read: 'ptah_agent_read',
  agent_message: 'ptah_agent_message',
  agent_message_status: 'ptah_agent_message_status',
  agent_report: 'ptah_agent_report',
  agent_stop: 'ptah_agent_stop',
  agent_list: 'ptah_agent_list',
  run_check: 'ptah_run_check',
  route_decide: 'ptah_route_decide',
  outcome_report: 'ptah_outcome_report',
  // It starts a session with a task.
  session_submit: 'ptah_session_start',
});

/** The class of each tool name of the in-process server. */
export const DESKTOP_GRANT_TOOL_POLICY: Readonly<
  Record<string, DesktopGrantToolClass>
> = Object.freeze({
  ...Object.fromEntries(
    ALLOWED_TOOL_NAMES.map((name) => [name, 'allowed' as const]),
  ),
  ...DESKTOP_GRANT_REFUSED_TOOLS,
});

/** The class of each tool of the stdio server: that of its guard name. */
export const DESKTOP_GRANT_STDIO_TOOL_POLICY: Readonly<
  Record<McpMvpToolName, DesktopGrantToolClass>
> = Object.freeze(
  Object.fromEntries(
    Object.entries(DESKTOP_GRANT_STDIO_TOOL_GUARD_NAMES).map(
      ([name, guardName]) => [name, DESKTOP_GRANT_TOOL_POLICY[guardName]],
    ),
  ) as Record<McpMvpToolName, DesktopGrantToolClass>,
);

/** Names in the allowed list, for the spec that keeps the lists apart. */
export const DESKTOP_GRANT_ALLOWED_TOOL_NAMES: readonly string[] =
  Object.freeze([...ALLOWED_TOOL_NAMES]);

/** True for a tool name of the in-process server that has a class. */
export function isClassifiedDesktopGrantTool(name: string): boolean {
  return Object.hasOwn(DESKTOP_GRANT_TOOL_POLICY, name);
}
