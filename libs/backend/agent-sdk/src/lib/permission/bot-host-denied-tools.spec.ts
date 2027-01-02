import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  BOT_HOST_DENIED_BUILTIN_TOOLS,
  BOT_HOST_DENIED_DESKTOP_TOOL_BASE_NAMES,
  BOT_HOST_DENIED_MCP_BASE_NAMES,
  BOT_HOST_DENIED_TOOLS,
  isBotHostDeniedTool,
  matchesBotToolEntry,
  matchesBotToolList,
} from './bot-host-denied-tools';
import {
  CLAUDE_BUILTIN_TOOL_IDS,
  PROTECTED_CLAUDE_TOOLS,
} from '../helpers/claude-builtin-catalog';
import { CRON_MUTATING_TOOL_BASE_NAMES } from './cron-tool-policy';

function repoRoot(): string {
  let dir = __dirname;
  while (!existsSync(join(dir, 'nx.json'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error('repo root not found');
    dir = parent;
  }
  return dir;
}

function* nonSpecTsFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* nonSpecTsFiles(full);
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      yield full;
    }
  }
}

function collectRegisteredMcpToolNames(): Set<string> {
  const root = repoRoot();
  const names = new Set<string>();

  const mcpCoreDir = join(
    root,
    'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core',
  );
  for (const file of nonSpecTsFiles(mcpCoreDir)) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(
      /_TOOL_NAME\s*=\s*['"]([a-z0-9_]+)['"]/g,
    )) {
      names.add(match[1]);
    }
    for (const match of source.matchAll(
      /\bname:\s*['"]((?:ptah_[a-z0-9_]+)|execute_code|approval_prompt)['"]/g,
    )) {
      names.add(match[1]);
    }
  }

  const stdioBuilders = readFileSync(
    join(
      root,
      'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/tool-builders.ts',
    ),
    'utf8',
  );
  const mvpBlock = stdioBuilders.match(
    /export const MCP_MVP_TOOL_NAMES\s*=\s*\[([\s\S]*?)\]\s*as const/,
  );
  if (!mvpBlock) {
    throw new Error('Could not locate MCP_MVP_TOOL_NAMES in tool-builders.ts');
  }
  for (const match of mvpBlock[1].matchAll(/['"]([a-z0-9_]+)['"]/g)) {
    names.add(match[1]);
  }

  return names;
}

const NON_DELEGATION_AGENT_SESSION_CRON_READS = new Set<string>([
  'ptah_agent_list',
  'ptah_agent_report',
  'ptah_session_link_task',
  'ptah_cron_list',
  'ptah_cron_get',
  'ptah_cron_runs',
  'ptah_cron_next_fire',
  'agent_list',
  'agent_report',
]);

const NON_DELEGATION_BUILTIN_TOOLS = new Set<string>([
  'AskUserQuestion',
  'Bash',
  'Read',
  'Edit',
  'Write',
  'Skill',
  'ToolSearch',
  'TodoWrite',
  'WebFetch',
  'WebSearch',
  'EnterPlanMode',
  'ExitPlanMode',
  'CronList',
  'ReportFindings',
  'PushNotification',
  'DesignSync',
  'EnterWorktree',
  'ExitWorktree',
]);

describe('bot-host-denied-tools', () => {
  const registeredMcpTools = collectRegisteredMcpToolNames();
  const hostDeniedMcpSet = new Set<string>(BOT_HOST_DENIED_MCP_BASE_NAMES);

  it('includes all required built-in, execution, memory, delegation, and cron write tools', () => {
    expect([...BOT_HOST_DENIED_BUILTIN_TOOLS]).toEqual([
      'Task',
      'Agent',
      'SendMessage',
      'Workflow',
      'ScheduleWakeup',
      'CronCreate',
      'CronDelete',
      'RemoteTrigger',
      'Monitor',
    ]);
    for (const builtin of [
      'Task',
      'Agent',
      'SendMessage',
      'Workflow',
      'ScheduleWakeup',
      'CronCreate',
      'CronDelete',
      'RemoteTrigger',
      'Monitor',
    ]) {
      expect(BOT_HOST_DENIED_TOOLS).toContain(builtin);
      expect(isBotHostDeniedTool(builtin)).toBe(true);
    }
    const expectedMcpNames = [
      'execute_code',
      'ptah_memory_search',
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
      'agent_spawn',
      'agent_message',
      'agent_message_status',
      'agent_stop',
      'agent_status',
      'agent_read',
      'session_submit',
      ...BOT_HOST_DENIED_DESKTOP_TOOL_BASE_NAMES,
    ];
    expect([...hostDeniedMcpSet].sort()).toEqual([...expectedMcpNames].sort());
    for (const base of expectedMcpNames) {
      expect(BOT_HOST_DENIED_TOOLS).toContain(`mcp__ptah__${base}`);
      expect(isBotHostDeniedTool(`mcp__ptah__${base}`)).toBe(true);
      expect(isBotHostDeniedTool(base)).toBe(true);
    }
  });

  it('covers every registered delegation, memory, corpus, execute_code, and cron-write MCP tool (drift guard)', () => {
    expect(registeredMcpTools.size).toBeGreaterThan(20);

    const missingDenied: string[] = [];
    const unclassifiedAgentSessionCron: string[] = [];

    for (const name of registeredMcpTools) {
      const mustDeny =
        name === 'execute_code' ||
        /memory|corpus/i.test(name) ||
        /^(?:ptah_)?agent_(?:spawn|message|stop|status|read)/.test(name) ||
        /^ptah_session_(?:start|send|stop|close|clear_finished|handoff|status|read)/.test(
          name,
        ) ||
        name === 'session_submit' ||
        name.startsWith('ptah_desktop_') ||
        (CRON_MUTATING_TOOL_BASE_NAMES as readonly string[]).includes(name);

      if (mustDeny && !hostDeniedMcpSet.has(name)) {
        missingDenied.push(name);
      }

      const isAgentSessionOrCron =
        /^(?:ptah_)?(?:agent|session)_/.test(name) ||
        name.startsWith('ptah_cron_');
      if (
        isAgentSessionOrCron &&
        !hostDeniedMcpSet.has(name) &&
        !NON_DELEGATION_AGENT_SESSION_CRON_READS.has(name)
      ) {
        unclassifiedAgentSessionCron.push(name);
      }
    }

    expect(missingDenied).toEqual([]);
    expect(unclassifiedAgentSessionCron).toEqual([]);
  });

  it('classifies every built-in Claude tool explicitly and denies delegation, messaging, and scheduling built-ins (drift guard)', () => {
    const knownBuiltins = new Set([
      ...CLAUDE_BUILTIN_TOOL_IDS,
      ...PROTECTED_CLAUDE_TOOLS,
    ]);
    const hostDeniedBuiltins = new Set<string>(BOT_HOST_DENIED_BUILTIN_TOOLS);

    const missingDenied: string[] = [];
    const unclassifiedBuiltins: string[] = [];
    const overlapping: string[] = [];

    for (const name of knownBuiltins) {
      const mustDeny =
        name === 'Task' ||
        name === 'Agent' ||
        name === 'SendMessage' ||
        name === 'Workflow' ||
        name === 'ScheduleWakeup' ||
        name === 'RemoteTrigger' ||
        /^Cron(?:Create|Delete)/.test(name);

      if (mustDeny && !hostDeniedBuiltins.has(name)) {
        missingDenied.push(name);
      }
      if (
        hostDeniedBuiltins.has(name) &&
        NON_DELEGATION_BUILTIN_TOOLS.has(name)
      ) {
        overlapping.push(name);
      }
      if (
        !hostDeniedBuiltins.has(name) &&
        !NON_DELEGATION_BUILTIN_TOOLS.has(name)
      ) {
        unclassifiedBuiltins.push(name);
      }
    }

    expect(missingDenied).toEqual([]);
    expect(overlapping).toEqual([]);
    expect(unclassifiedBuiltins).toEqual([]);
  });

  it('matches host-denied tools by name and rejects unrelated tools', () => {
    expect(isBotHostDeniedTool('Task')).toBe(true);
    expect(isBotHostDeniedTool('Agent')).toBe(true);
    expect(isBotHostDeniedTool('SendMessage')).toBe(true);
    expect(isBotHostDeniedTool('Workflow')).toBe(true);
    expect(isBotHostDeniedTool('ScheduleWakeup')).toBe(true);
    expect(isBotHostDeniedTool('CronCreate')).toBe(true);
    expect(isBotHostDeniedTool('CronDelete')).toBe(true);
    expect(isBotHostDeniedTool('RemoteTrigger')).toBe(true);
    expect(isBotHostDeniedTool('Monitor')).toBe(true);
    expect(isBotHostDeniedTool('ptah_agent_status')).toBe(true);
    expect(isBotHostDeniedTool('mcp__ptah__ptah_agent_status')).toBe(true);
    expect(isBotHostDeniedTool('ptah_agent_read')).toBe(true);
    expect(isBotHostDeniedTool('mcp__ptah__ptah_agent_read')).toBe(true);
    expect(isBotHostDeniedTool('agent_status')).toBe(true);
    expect(isBotHostDeniedTool('mcp__ptah__agent_status')).toBe(true);
    expect(isBotHostDeniedTool('agent_read')).toBe(true);
    expect(isBotHostDeniedTool('mcp__ptah__agent_read')).toBe(true);
    expect(isBotHostDeniedTool('mcp__ptah__ptah_session_read')).toBe(true);
    expect(isBotHostDeniedTool('mcp__ptah__ptah_session_status')).toBe(true);
    expect(isBotHostDeniedTool('CronList')).toBe(false);
    expect(isBotHostDeniedTool('Bash')).toBe(false);
    expect(isBotHostDeniedTool('mcp__ptah__ptah_agent_list')).toBe(false);
    expect(isBotHostDeniedTool('mcp__ptah__ptah_agent_report')).toBe(false);
    expect(isBotHostDeniedTool('mcp__ptah__ptah_cron_list')).toBe(false);
    expect(isBotHostDeniedTool('mcp__other__execute_code')).toBe(false);
    expect(isBotHostDeniedTool('mcp__other__ptah_memory_search')).toBe(false);
    expect(isBotHostDeniedTool('mcp__other__ptah_agent_status')).toBe(false);
    expect(isBotHostDeniedTool('mcp__other__ptah_agent_read')).toBe(false);
    expect(isBotHostDeniedTool('mcp__other__ptah_session_read')).toBe(false);
  });

  it('lists every desktop control tool by full name for disallowedTools', () => {
    expect([...BOT_HOST_DENIED_DESKTOP_TOOL_BASE_NAMES]).toEqual([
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
    ]);
    for (const base of BOT_HOST_DENIED_DESKTOP_TOOL_BASE_NAMES) {
      expect(hostDeniedMcpSet.has(base)).toBe(true);
      expect(BOT_HOST_DENIED_TOOLS).toContain(`mcp__ptah__${base}`);
      expect(isBotHostDeniedTool(base)).toBe(true);
      expect(isBotHostDeniedTool(`mcp__ptah__${base}`)).toBe(true);
    }
  });

  it('denies any Ptah desktop tool by name prefix, bare or with the mcp__ptah__ prefix', () => {
    expect(isBotHostDeniedTool('ptah_desktop_future_tool')).toBe(true);
    expect(isBotHostDeniedTool('mcp__ptah__ptah_desktop_future_tool')).toBe(
      true,
    );
    expect(isBotHostDeniedTool('mcp__other__ptah_desktop_click')).toBe(false);
    expect(isBotHostDeniedTool('mcp__other__ptah_desktop_future_tool')).toBe(
      false,
    );
    expect(isBotHostDeniedTool('ptah_desktop')).toBe(false);
    expect(isBotHostDeniedTool('mcp__ptah__ptah_browser_click')).toBe(false);
    expect(isBotHostDeniedTool('desktop_click')).toBe(false);
  });

  it('matches literal tool names including Bash and Task/Agent equivalence without catalog checks', () => {
    expect(matchesBotToolEntry('Bash', 'Bash')).toBe(true);
    expect(matchesBotToolEntry('Task', 'Agent')).toBe(true);
    expect(matchesBotToolEntry('Agent', 'Task')).toBe(true);
    expect(
      matchesBotToolEntry(
        'ptah_memory_search',
        'mcp__ptah__ptah_memory_search',
      ),
    ).toBe(true);
    expect(
      matchesBotToolEntry('execute_code', 'mcp__other__execute_code'),
    ).toBe(false);
    expect(matchesBotToolList(['Bash', 'Task'], 'Agent')).toBe(true);
    expect(matchesBotToolList(['Read'], 'Write')).toBe(false);
  });
});
