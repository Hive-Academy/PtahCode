import type {
  HookCallback,
  HookInput,
} from '../types/sdk-types/claude-sdk.types';
import {
  DESKTOP_SUBAGENT_DENY_MESSAGE,
  DESKTOP_SUBAGENT_HOOK_MATCHER,
  createDesktopSubagentGate,
} from './desktop-subagent-gate';

const DESKTOP_TOOL_NAMES = [
  'mcp__ptah__ptah_desktop_capabilities',
  'mcp__ptah__ptah_desktop_list_monitors',
  'mcp__ptah__ptah_desktop_capture_screen',
  'mcp__ptah__ptah_desktop_capture_region',
  'mcp__ptah__ptah_desktop_move_pointer',
  'mcp__ptah__ptah_desktop_click',
  'mcp__ptah__ptah_desktop_scroll',
  'mcp__ptah__ptah_desktop_drag',
  'mcp__ptah__ptah_desktop_press_keys',
  'mcp__ptah__ptah_desktop_type_text',
] as const;

function preToolUse(toolName: string, agentId?: string): HookInput {
  return {
    hook_event_name: 'PreToolUse',
    tool_name: toolName,
    tool_input: {},
    tool_use_id: 'tu-1',
    session_id: 'session-1',
    transcript_path: '',
    cwd: '/tmp/ws',
    ...(agentId === undefined ? {} : { agent_id: agentId }),
  } as unknown as HookInput;
}

function setup() {
  const gate = createDesktopSubagentGate();
  const hook = gate.hookMatcher.hooks[0] as HookCallback;
  const signal = new AbortController().signal;
  const runHook = (toolName: string, agentId?: string) =>
    hook(preToolUse(toolName, agentId), 'tu-1', { signal });
  return { gate, hook, signal, runHook };
}

describe('createDesktopSubagentGate', () => {
  it('matches every desktop MCP tool and excludes non-desktop tools', () => {
    const { gate } = setup();
    expect(gate.hookMatcher.matcher).toBe(DESKTOP_SUBAGENT_HOOK_MATCHER);
    const matcher = new RegExp(`^(?:${DESKTOP_SUBAGENT_HOOK_MATCHER})$`);
    for (const name of DESKTOP_TOOL_NAMES) {
      expect(matcher.test(name)).toBe(true);
    }
    expect(matcher.test('mcp__ptah__ptah_browser_navigate')).toBe(false);
    expect(matcher.test('mcp__ptah__ptah_cron_create')).toBe(false);
    expect(matcher.test('Bash')).toBe(false);
  });

  it('denies a desktop tool call when agent_id is non-empty', async () => {
    const { runHook } = setup();
    for (const name of DESKTOP_TOOL_NAMES) {
      await expect(runHook(name, 'agent-7')).resolves.toEqual({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: DESKTOP_SUBAGENT_DENY_MESSAGE,
        },
      });
    }
  });

  it('allows calls with a missing or blank agent_id (defense in depth only)', async () => {
    const { runHook } = setup();
    await expect(
      runHook('mcp__ptah__ptah_desktop_click', undefined),
    ).resolves.toEqual({});
    await expect(runHook('mcp__ptah__ptah_desktop_click', '')).resolves.toEqual(
      {},
    );
    await expect(
      runHook('mcp__ptah__ptah_desktop_click', '   '),
    ).resolves.toEqual({});
  });

  it('gives no decision for non-desktop tools or non-PreToolUse events', async () => {
    const { hook, signal, runHook } = setup();
    await expect(
      runHook('mcp__ptah__ptah_cron_create', 'agent-7'),
    ).resolves.toEqual({});
    await expect(runHook('Bash', 'agent-7')).resolves.toEqual({});
    await expect(
      hook(
        {
          hook_event_name: 'PostToolUse',
          tool_name: 'mcp__ptah__ptah_desktop_click',
          agent_id: 'agent-7',
        } as unknown as HookInput,
        'tu-1',
        { signal },
      ),
    ).resolves.toEqual({});
  });
});
