import type { SDKMessage } from '../../types/sdk-types/claude-sdk.types';
import { SubagentStartTap } from './subagent-start-tap';

const assistant = (name: string, id: string) => ({
  type: 'assistant',
  parent_tool_use_id: 'parent-tool',
  message: { content: [{ type: 'tool_use', name, id }] },
}) as SDKMessage;

const started = (id?: string) => ({
  type: 'system', subtype: 'task_started', tool_use_id: id,
  session_id: 'parent-session', is_backgrounded: false,
}) as SDKMessage;

it('emits a foreground Agent start once at task_started under the parent session', () => {
  const emit = jest.fn();
  const tap = new SubagentStartTap('/workspace', emit);
  tap.observe(assistant('Agent', 'agent'));
  expect(emit).not.toHaveBeenCalled();
  tap.observe(started('agent'));
  tap.observe(started('agent'));
  expect(emit).toHaveBeenCalledTimes(1);
  expect(emit).toHaveBeenCalledWith({
    toolUseId: 'agent', sessionId: 'parent-session', workspaceRoot: '/workspace', timestamp: expect.any(Number),
  });
});

it('ignores unstarted, cleared, resumed, evicted and Bash calls', () => {
  const emit = jest.fn();
  const tap = new SubagentStartTap('/workspace', emit);
  tap.observe(assistant('Task', 'cleared'));
  tap.clear();
  tap.observe(started('cleared'));
  for (let index = 0; index < 513; index++) tap.observe(assistant('Task', String(index)));
  tap.observe(started('0'));
  tap.observe(assistant('Bash', 'bash'));
  tap.observe(started('bash'));
  tap.observe(started());
  expect(emit).not.toHaveBeenCalled();
});
