/**
 * The permission level is copied at child start. A parent's stored Always Allow
 * rules never pass to a child.
 */
import { PLAN_LANE_PTAH_TOOLS } from './plan-lane-tool-policy';

export const LIMITED_CHILD_FREE_PTAH_TOOLS: ReadonlySet<string> = new Set([
  ...PLAN_LANE_PTAH_TOOLS,
  ...[
    'ptah_inspect',
    'ptah_knowledge_search',
    'ptah_task_check',
    'ptah_task_close_out_status',
    'ptah_git_worktree_list',
    'ptah_harness_list_installed_mcp',
    'ptah_cron_list',
    'ptah_cron_get',
    'ptah_cron_runs',
    'ptah_cron_next_fire',
    'ptah_surface_get_state',
    'ptah_session_handoff',
    'ptah_session_handoff_ack',
    'ptah_agent_spawn',
    'ptah_route_decide',
    'ptah_outcome_report',
    'ptah_task_create',
    'ptah_task_update',
    'ptah_session_link_task',
    'ptah_session_unlink_task',
    'ptah_run_check',
    'ptah_run_check_wait',
  ].map((name) => `mcp__ptah__${name}`),
]);

export const LIMITED_CHILD_PROMPTED_PTAH_TOOLS: ReadonlySet<string> = new Set(
  [
    'execute_code',
    'approval_prompt',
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
    'ptah_harness_create_skill',
    'ptah_harness_install_mcp_server',
    'ptah_harness_propose_config',
    'ptah_harness_search_skills',
    'ptah_harness_search_mcp_registry',
    'ptah_artifact_publish',
    'ptah_dashboard_propose_spec',
    'ptah_surface_update',
    'ptah_space_get_state',
    'ptah_space_navigate',
    'ptah_code_reindex',
    'ptah_git_worktree_add',
    'ptah_git_worktree_remove',
    'ptah_task_cleanup_completed',
    'ptah_task_close_out',
    'ptah_json_validate',
    // Writes the project state file of the workspace, like ptah_json_validate.
    'ptah_project_state_update',
    'ptah_web_search',
    'ptah_lane_usage',
    // Steering tools take any lane id of the workspace and have no owner check
    // yet, so a child must ask first. A child gives its lane a complete brief at
    // the start and reads the result. To steer, it starts a new lane or asks.
    'ptah_agent_message',
    'ptah_agent_stop',
    'ptah_agent_message_control',
    'ptah_session_start',
    'ptah_session_send',
    'ptah_session_stop',
    'ptah_session_close',
    'ptah_session_clear_finished',
    'ptah_cron_create',
    'ptah_cron_update',
    'ptah_cron_toggle',
    'ptah_cron_delete',
    'ptah_cron_run_now',
    // Stdio advertises these names without the internal ptah_ prefix.
    'agent_spawn',
    'agent_status',
    'agent_read',
    'agent_message',
    'agent_message_status',
    'agent_report',
    'agent_stop',
    'agent_list',
    'run_check',
    'route_decide',
    'outcome_report',
    'session_submit',
  ].map((name) => `mcp__ptah__${name}`),
);

export function isLimitedChildFreePtahTool(name: string): boolean {
  return LIMITED_CHILD_FREE_PTAH_TOOLS.has(name);
}

export function limitedChildPtahToolClass(
  name: string,
): 'free' | 'prompt' | undefined {
  if (isLimitedChildFreePtahTool(name)) return 'free';
  if (LIMITED_CHILD_PROMPTED_PTAH_TOOLS.has(name)) return 'prompt';
  return undefined;
}

const PLAN_CHILD_HANDOFF_TOOLS: ReadonlySet<string> = new Set([
  'mcp__ptah__ptah_session_handoff',
  'mcp__ptah__ptah_session_handoff_ack',
]);

/**
 * Handoff tools stay available to a plan child. The successor session keeps
 * the plan level, so a handoff gives no more than the child has. The handoff
 * needs an existing absolute `handoffPath`, because a plan child cannot write
 * the file.
 */
export function isPlanChildHandoffTool(name: string): boolean {
  return PLAN_CHILD_HANDOFF_TOOLS.has(name);
}
