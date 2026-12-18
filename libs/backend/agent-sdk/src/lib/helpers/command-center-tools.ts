import type { HookCallback } from '../types/sdk-types/claude-sdk.types';

export const COMMAND_CENTER_DISALLOWED_TOOLS = [
  'Edit', 'Write', 'NotebookEdit', 'MultiEdit', 'Bash', 'PowerShell', 'Monitor',
  'Workflow', 'EnterWorktree', 'ExitWorktree', 'DesignSync',
  'CronCreate', 'CronDelete', 'RemoteTrigger',
  ...[
    'ptah_run_check', 'ptah_run_check_wait',
    'ptah_git_worktree_add', 'ptah_git_worktree_remove',
    'ptah_browser_navigate', 'ptah_browser_click', 'ptah_browser_type',
    'ptah_browser_evaluate', 'ptah_browser_content', 'ptah_browser_screenshot',
    'ptah_browser_network', 'ptah_browser_record_start', 'ptah_browser_record_stop',
    'ptah_browser_close', 'ptah_browser_status',
    'execute_code', 'ptah_harness_create_skill', 'ptah_harness_install_mcp_server',
    'ptah_harness_propose_config', 'ptah_cron_create', 'ptah_cron_update',
    'ptah_cron_delete', 'ptah_cron_toggle', 'ptah_cron_run_now', 'ptah_code_reindex',
    'ptah_task_cleanup_completed',
    'ptah_dashboard_propose_spec', 'ptah_surface_update',
  ].map((name) => `mcp__ptah__${name}`),
] as const;

const disallowedTools = new Set<string>(COMMAND_CENTER_DISALLOWED_TOOLS);

const lookups = new Set([
  'Read', 'Grep', 'Glob', 'mcp__ptah__ptah_grep', 'mcp__ptah__ptah_read_symbol',
  'mcp__ptah__ptah_inspect', 'mcp__ptah__ptah_code_search_symbols',
  'mcp__ptah__ptah_search_files', 'mcp__ptah__ptah_relevance_rank_files',
  'mcp__ptah__ptah_ast_analyze', 'mcp__ptah__ptah_context_enrich_file',
  'mcp__ptah__ptah_get_dependents', 'mcp__ptah__ptah_get_dependencies',
  'mcp__ptah__ptah_get_symbol_index', 'mcp__ptah__ptah_workspace_analyze',
  'mcp__ptah__ptah_get_diagnostics',
]);

function requiresBackground(tool: string, input: unknown): boolean {
  return (tool === 'Agent' || tool === 'Task') &&
    input !== null && typeof input === 'object' && 'run_in_background' in input &&
    input.run_in_background !== true;
}

export function createCommandCenterHooks() {
  let reads = 0;
  const reset: HookCallback = async (input) => {
    if (input.hook_event_name === 'UserPromptSubmit' && !input.agent_id) reads = 0;
    return {};
  };
  const gate: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const tool = input.tool_name;
    if (typeof tool !== 'string') return {};
    let reason: string;
    if (requiresBackground(tool, input.tool_input)) {
      reason = 'Run subagents with run_in_background: true.';
    } else if (!input.agent_id && tool.startsWith('mcp__ptah__ptah_browser_')) {
      reason = 'Browser work must be delegated.';
    } else if (disallowedTools.has(tool)) {
      // S-3: Enforce the list even if SDK subagents don't inherit disallowedTools.
      reason = 'That tool is not available in this role.';
    } else if (!input.agent_id && (lookups.has(tool) || tool.startsWith('mcp__ptah__ptah_lsp_'))) {
      if (++reads <= 5) return {};
      reason = 'Read budget used (5 per turn). Put your question in the brief.';
    } else {
      return {};
    }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `Command Center orchestrator: ${reason} Delegate with ptah_session_start or ptah_agent_spawn.`,
      },
    };
  };
  return { gate, reset };
}
