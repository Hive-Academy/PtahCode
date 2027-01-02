import 'reflect-metadata';
import {
  LIMITED_CHILD_FREE_PTAH_TOOLS,
  LIMITED_CHILD_PROMPTED_PTAH_TOOLS,
  limitedChildPtahToolClass,
} from '@ptah-extension/agent-sdk';
import { buildToolDefinitions } from './effective-tool-list';
import { DESKTOP_TOOL_NAMES } from './desktop-tools';
import { isDesktopControlDenied, toolClass } from './mcp-caller-policy';
import { MCP_MVP_TOOL_NAMES } from '../mcp-stdio/tool-builders';

const prefix = 'mcp__ptah__';
const workflowTools = new Set([
  'ptah_agent_report',
  'ptah_agent_message_ack',
  'ptah_session_handoff',
  'ptah_session_handoff_ack',
  'ptah_agent_spawn',
  'ptah_agent_message_status',
  'ptah_route_decide',
  'ptah_outcome_report',
  'ptah_task_create',
  'ptah_task_update',
  'ptah_session_link_task',
  'ptah_session_unlink_task',
  'ptah_run_check',
  'ptah_run_check_wait',
]);

describe('limited child Ptah tool classification', () => {
  it('classifies every registered host name', () => {
    const tools = buildToolDefinitions({ hasIDECapabilities: true });
    const names = [...tools.map((tool) => tool.name), ...MCP_MVP_TOOL_NAMES];
    expect(
      names.filter((name) => !limitedChildPtahToolClass(prefix + name)),
    ).toEqual([]);
  });

  it('keeps free and prompted names disjoint', () => {
    expect(
      [...LIMITED_CHILD_FREE_PTAH_TOOLS].filter((name) =>
        LIMITED_CHILD_PROMPTED_PTAH_TOOLS.has(name),
      ),
    ).toEqual([]);
  });

  it('allows only reads and explicitly approved workflow tools without a prompt', () => {
    for (const tool of LIMITED_CHILD_FREE_PTAH_TOOLS) {
      expect(tool.startsWith(prefix)).toBe(true);
      const name = tool.slice(prefix.length);
      if (!workflowTools.has(name)) {
        expect({ name, classification: toolClass(name) }).toEqual({
          name,
          classification: 'read',
        });
      }
    }
  });

  it('prompts for lane steering tools and keeps ack and status free', () => {
    for (const name of [
      'ptah_agent_message',
      'ptah_agent_stop',
      'ptah_agent_message_control',
    ]) {
      expect(limitedChildPtahToolClass(prefix + name)).toBe('prompt');
    }
    for (const name of [
      'ptah_agent_message_ack',
      'ptah_agent_message_status',
      'ptah_agent_report',
    ]) {
      expect(limitedChildPtahToolClass(prefix + name)).toBe('free');
    }
  });

  it('classifies desktop tools as desktop-control and leaves limitedChildPtahToolClass undefined', () => {
    for (const name of DESKTOP_TOOL_NAMES) {
      expect(toolClass(name)).toBe('desktop-control');
      expect(limitedChildPtahToolClass(prefix + name)).toBeUndefined();
      expect(
        isDesktopControlDenied(name, {
          kind: 'agent',
          agentId: 'child-1',
          capability: 'privileged',
        }),
      ).toBe(true);
    }
  });
});
