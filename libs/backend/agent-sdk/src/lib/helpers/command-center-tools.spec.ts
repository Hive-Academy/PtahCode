import { createCommandCenterHooks } from './command-center-tools';

function query() {
  const { gate, reset } = createCommandCenterHooks();
  const options = { signal: new AbortController().signal };
  const base = { session_id: 's', transcript_path: '/tmp/log', cwd: '/tmp' };
  return {
    use: (tool_name: string, tool_input: unknown = {}, agent_id?: string) =>
      gate({ ...base, hook_event_name: 'PreToolUse', tool_name, tool_input, agent_id, tool_use_id: 't' }, 't', options),
    submit: () => reset({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'next' }, undefined, options),
  };
}

const denial = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: expect.stringMatching(/ptah_session_start.*ptah_agent_spawn/),
  },
};

describe('Command Center gate', () => {
  it.each(['Agent', 'Task'])('requires a background %s', async (name) => {
    const { use } = query();
    expect(await use(name, {})).toEqual({});
    for (const input of [{ run_in_background: false }, { run_in_background: 'true' }]) {
      expect(await use(name, input)).toEqual(denial);
    }
    expect(await use(name, { run_in_background: true })).toEqual({});
  });

  it('limits the browser gate to the main agent', async () => {
    const { use } = query();
    expect(await use('mcp__ptah__ptah_browser_click')).toEqual(denial);
    expect(await use('mcp__ptah__ptah_browser_click', {}, 'child')).toEqual({});
  });

  it('counts dependency, symbol, workspace and diagnostics lookups', async () => {
    const { use } = query();
    for (const name of ['get_dependencies', 'get_symbol_index', 'workspace_analyze', 'get_diagnostics']) {
      expect(await use('mcp__ptah__ptah_' + name)).toEqual({});
    }
    expect(await use('Read')).toEqual({});
    expect(await use('Read')).toEqual(denial);
  });

  it('isolates the five main-agent lookups by query and user turn', async () => {
    const { use, submit } = query();
    for (const name of ['Read', 'Grep', 'Glob', 'mcp__ptah__ptah_grep', 'mcp__ptah__ptah_lsp_references']) {
      expect(await use(name)).toEqual({});
      expect(await use('Read', {}, 'child')).toEqual({});
      for (const free of ['session_status', 'agent_read', 'task_get', 'memory_search']) {
        expect(await use('mcp__ptah__ptah_' + free)).toEqual({});
      }
    }
    expect(await use('mcp__ptah__ptah_inspect')).toEqual(denial);
    expect(await use('Read')).toEqual(denial);
    expect(await query().use('Read')).toEqual({});
    await submit();
    expect(await use('Read')).toEqual({});
  });
});
