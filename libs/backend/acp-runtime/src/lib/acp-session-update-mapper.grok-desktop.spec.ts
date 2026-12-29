import type { SessionUpdate } from '@agentclientprotocol/sdk';
import {
  createFlatStreamProjector,
  projectToCliSegments,
  type ProviderSessionEventBody,
} from '@ptah-extension/provider-session-contracts';
import { createAcpSessionUpdateMapper } from './acp-session-update-mapper';

/**
 * Grok calls an MCP tool through its `use_tool` wrapper. The frames below
 * follow `grok-p1-ptah-mcp-search-use-tool.ndjson` (lines 105-114) and
 * `grok-p2-permission-allow-once.ndjson`: a `tool_call` titled `use_tool`
 * whose rawInput names the tool in `tool_name`, a permission request and a
 * `tool_call_update` titled with the `ptah__` tool name, then the completion.
 */
const SENTINEL = 'SECRET42';
const CALL_ID = 'call-00000000-0000-7000-8000-000000000009-2';
const GROK_META = {
  'x.ai/tool': {
    version: 1,
    name: 'use_tool',
    kind: 'use_tool',
    namespace: 'grok_build',
    label: 'Use Tool',
    read_only: false,
  },
};

function grokFrames(toolName: string, toolInput: Record<string, unknown>) {
  return {
    started: {
      sessionUpdate: 'tool_call',
      toolCallId: CALL_ID,
      title: 'use_tool',
      rawInput: { tool_name: toolName, tool_input: toolInput },
      _meta: GROK_META,
    },
    permission: {
      sessionId: 's',
      toolCall: {
        toolCallId: CALL_ID,
        kind: 'other',
        title: toolName,
        rawInput: {
          variant: 'UseTool',
          tool_name: toolName,
          tool_input: toolInput,
        },
        _meta: GROK_META,
      },
      options: [{ optionId: 'allow-once', name: 'allow', kind: 'allow_once' }],
    },
    updated: {
      sessionUpdate: 'tool_call_update',
      toolCallId: CALL_ID,
      kind: 'other',
      title: toolName,
      locations: [],
      rawInput: {
        variant: 'UseTool',
        tool_name: toolName,
        tool_input: toolInput,
      },
      _meta: GROK_META,
    },
    completed: {
      sessionUpdate: 'tool_call_update',
      toolCallId: CALL_ID,
      status: 'completed',
      rawOutput: {
        type: 'MCP',
        tool_name: toolName.replace(/^ptah__/, ''),
        server_name: 'ptah',
        output: { OkayOutput: `typed ${JSON.stringify(toolInput)}` },
      },
      content: [
        {
          type: 'content',
          content: { type: 'text', text: `typed ${JSON.stringify(toolInput)}` },
        },
      ],
    },
  };
}

/** Runs the frames in Grok's order through the mapper and both projectors. */
function runGrokCall(toolName: string, toolInput: Record<string, unknown>) {
  const frames = grokFrames(toolName, toolInput);
  const mapper = createAcpSessionUpdateMapper();
  const map = (update: Record<string, unknown>) =>
    mapper.map(update as unknown as SessionUpdate);
  const started = map(frames.started);
  const permission = mapper.observePermission(frames.permission);
  const updated = map(frames.updated);
  const completed = map(frames.completed);
  const bodies: ProviderSessionEventBody[] = [
    ...started,
    ...permission.events,
    ...updated,
    ...completed,
  ];
  const projector = createFlatStreamProjector();
  let sequence = 0;
  const flat = bodies.flatMap((body) =>
    projector.project({
      contextId: 'agent',
      processGeneration: 1,
      turnId: 'turn',
      sequence: ++sequence,
      ...body,
    }),
  );
  const segments = bodies.flatMap(projectToCliSegments);
  return { started, permission, updated, completed, flat, segments };
}

describe('Grok use_tool desktop calls', () => {
  it.each([
    [
      'ptah__ptah_desktop_type_text',
      { text: SENTINEL },
      { text: '[redacted]' },
      'mcp__ptah__ptah_desktop_type_text',
    ],
    [
      'ptah__ptah_desktop_press_keys',
      { keys: ['Control', SENTINEL] },
      { keys: '[redacted]' },
      'mcp__ptah__ptah_desktop_press_keys',
    ],
  ])(
    'masks %s from the first frame through both projectors',
    (toolName, toolInput, masked, desktopTool) => {
      const run = runGrokCall(toolName, toolInput);
      expect(JSON.stringify(run)).not.toContain(SENTINEL);

      expect(run.started).toEqual([
        expect.objectContaining({
          type: 'toolStarted',
          toolId: CALL_ID,
          input: masked,
          presentation: { toolName: desktopTool, input: masked },
        }),
      ]);
      expect(run.permission.identity).toEqual({ desktopToolName: desktopTool });
      expect(run.updated).toEqual([
        expect.objectContaining({
          type: 'toolUpdated',
          presentation: { toolName: desktopTool, input: masked },
        }),
      ]);
      expect(run.completed).toEqual([
        expect.objectContaining({
          type: 'toolCompleted',
          status: 'completed',
          output: '',
        }),
      ]);

      const toolRows = run.flat.filter(
        (row) =>
          row.eventType === 'tool_start' || row.eventType === 'tool_delta',
      );
      expect(toolRows[0]).toMatchObject({
        eventType: 'tool_start',
        toolName: desktopTool,
        toolInput: masked,
      });
      for (const row of toolRows) {
        if ('toolInput' in row && row.toolInput !== undefined) {
          expect(row.toolInput).toEqual(masked);
        }
      }

      expect(run.segments[0]).toMatchObject({
        type: 'tool-call',
        toolInput: masked,
        toolArgs: JSON.stringify(masked),
      });
    },
  );

  it('keeps the input of a use_tool call of another Ptah tool', () => {
    const toolInput = { message: 'b0 probe nohint attempt 5' };
    const run = runGrokCall('ptah__ptah_agent_report', toolInput);
    const rawInput = {
      tool_name: 'ptah__ptah_agent_report',
      tool_input: toolInput,
    };
    expect(run.started).toEqual([
      expect.objectContaining({
        type: 'toolStarted',
        toolName: 'use_tool',
        input: rawInput,
        presentation: { toolName: 'use_tool', input: rawInput },
      }),
    ]);
    expect(run.permission.identity).toEqual({});
    expect(run.completed[0]).toMatchObject({
      type: 'toolCompleted',
      output: expect.stringContaining(toolInput.message),
    });
    expect(run.flat).toContainEqual(
      expect.objectContaining({
        eventType: 'tool_start',
        toolName: 'use_tool',
        toolInput: rawInput,
      }),
    );
    expect(JSON.stringify(run.segments)).toContain(toolInput.message);
  });

  it('keeps the empty input of ptah__ptah_agent_list', () => {
    const run = runGrokCall('ptah__ptah_agent_list', {});
    expect(run.started[0]).toMatchObject({
      type: 'toolStarted',
      input: { tool_name: 'ptah__ptah_agent_list', tool_input: {} },
    });
    expect(run.updated[0]).toMatchObject({
      type: 'toolUpdated',
      presentation: {
        toolName: 'ptah__ptah_agent_list',
        input: {
          tool_name: 'ptah__ptah_agent_list',
          tool_input: {},
          variant: 'UseTool',
        },
      },
    });
    expect(run.permission.identity).toEqual({});
  });
});
