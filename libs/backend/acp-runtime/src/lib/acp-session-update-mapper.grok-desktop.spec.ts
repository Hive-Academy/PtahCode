import type {
  RequestPermissionRequest,
  SessionUpdate,
} from '@agentclientprotocol/sdk';
import {
  createFlatStreamProjector,
  projectToCliSegments,
  type ProviderSessionEventBody,
} from '@ptah-extension/provider-session-contracts';
import { bindDesktopGrantActivityProbe } from '@ptah-extension/shared';
import { toProviderApprovalRequest } from './acp-approval-adapter';
import { createAcpSessionUpdateMapper } from './acp-session-update-mapper';

/**
 * Grok calls an MCP tool through its `use_tool` wrapper. The frames below
 * follow `grok-p1-ptah-mcp-search-use-tool.ndjson` (lines 105-114) and
 * `grok-p2-permission-allow-once.ndjson`: a `tool_call` titled `use_tool`
 * whose rawInput names the tool in `tool_name`, a permission request and a
 * `tool_call_update` titled with the `ptah__` tool name, then the completion.
 */
const SENTINEL = 'SECRET42';
const anyNote = expect.stringContaining('hidden');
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

describe('wrapper arguments that arrive before the tool name', () => {
  const TYPED = 'FAKE_617';
  // While a grant is active the values go and the keys stay, with a note.
  const MASKED = expect.objectContaining({
    tool_input: expect.anything(),
    redaction_note: expect.stringContaining('hidden'),
  });
  const grant = { active: true };
  let releaseGrant: () => void;
  beforeEach(() => {
    grant.active = true;
    releaseGrant = bindDesktopGrantActivityProbe(() => grant.active);
  });
  afterEach(() => releaseGrant());

  function session() {
    const mapper = createAcpSessionUpdateMapper();
    const frame = (update: Record<string, unknown>) =>
      mapper.map({
        toolCallId: 'c',
        ...update,
      } as unknown as SessionUpdate);
    const start = (rawInput: unknown, title = 'use_tool') =>
      frame({ sessionUpdate: 'tool_call', title, rawInput });
    const update = (fields: Record<string, unknown>) =>
      frame({ sessionUpdate: 'tool_call_update', ...fields });
    const ask = (toolCall: Record<string, unknown>) =>
      mapper.observePermission({
        sessionId: 's',
        toolCall: { toolCallId: 'c', ...toolCall },
        options: [],
      });
    return { start, update, ask };
  }

  it.each([
    ['an object', { text: TYPED }],
    ['JSON text', JSON.stringify({ text: TYPED })],
    [
      'twice encoded JSON text',
      JSON.stringify(JSON.stringify({ text: TYPED })),
    ],
    ['malformed JSON text', `{"text":"${TYPED}`],
  ])('shows no typed text sent as %s in any event', (_label, toolInput) => {
    const { start, update } = session();
    const started = start({ tool_input: toolInput });
    expect(started).toEqual([
      expect.objectContaining({
        type: 'toolStarted',
        input: MASKED,
        presentation: { toolName: 'use_tool', input: MASKED },
      }),
    ]);
    const unnamed = update({ rawInput: { tool_input: toolInput, step: 2 } });
    expect(unnamed).toEqual([
      expect.objectContaining({
        type: 'toolUpdated',
        presentation: {
          toolName: 'use_tool',
          input: expect.objectContaining({ step: 2, redaction_note: anyNote }),
        },
      }),
    ]);
    const named = update({
      rawInput: { tool_name: 'ptah__ptah_desktop_type_text' },
    });
    expect(named).toEqual([
      expect.objectContaining({
        type: 'toolUpdated',
        presentation: expect.objectContaining({
          toolName: 'mcp__ptah__ptah_desktop_type_text',
        }),
      }),
    ]);
    const completed = update({
      status: 'completed',
      rawOutput: `typed ${TYPED}`,
    });
    expect(JSON.stringify([started, unnamed, named, completed])).not.toContain(
      TYPED,
    );
  });

  it('keeps the result of a wrapper call that ends without a tool name', () => {
    for (const status of ['completed', 'failed']) {
      const { start, update } = session();
      start({ tool_input: { text: TYPED } });
      const ended = update({ status, rawOutput: `typed ${TYPED}` });
      expect(ended).toEqual([
        expect.objectContaining({
          type: 'toolCompleted',
          output: `typed ${TYPED}`,
        }),
      ]);
    }
  });

  it('hides the text argument but keeps the keys of an unnamed wrapper call', () => {
    const { start } = session();
    expect(start({ tool_input: { text: TYPED, mode: 'fast' } })).toEqual([
      expect.objectContaining({
        input: {
          tool_input: { text: '[redacted]', mode: '[redacted]' },
          redaction_note: anyNote,
        },
      }),
    ]);
  });

  it('keeps a card masked when the grant ends before the tool is named', () => {
    const { start, update } = session();
    start({ tool_input: { text: TYPED } });
    grant.active = false;
    const events = [
      ...update({ rawInput: { tool_input: { text: TYPED }, step: 2 } }),
      ...update({ status: 'completed' }),
    ];
    expect(events).not.toEqual([]);
    expect(JSON.stringify(events)).not.toContain(TYPED);
  });

  it('keeps an approval masked when the grant ends after the card was masked', () => {
    const { start, ask } = session();
    start({ tool_input: { text: TYPED } });
    grant.active = false;
    const observed = ask({
      title: 'use_tool',
      rawInput: { tool_input: { text: TYPED } },
    });
    expect(observed.identity).toEqual(
      expect.objectContaining({ isUnresolvedWrapper: true }),
    );
    expect(JSON.stringify(observed.events)).not.toContain(TYPED);
    const request = toProviderApprovalRequest(
      {
        sessionId: 's',
        toolCall: {
          toolCallId: 'c',
          title: 'use_tool',
          rawInput: { tool_input: { text: TYPED } },
        },
        options: [],
      } as unknown as RequestPermissionRequest,
      'r',
      observed.identity,
    );
    expect(JSON.stringify(request)).not.toContain(TYPED);
  });

  it('keeps a call masked that a request masked first, when the grant ends before its card', () => {
    const { start, ask } = session();
    const request = {
      title: 'use_tool',
      rawInput: { tool_input: { text: TYPED } },
    };
    expect(ask(request).identity).toEqual(
      expect.objectContaining({ isUnresolvedWrapper: true }),
    );
    grant.active = false;
    // A second request and the card of the same call stay masked.
    expect(ask(request).identity).toEqual(
      expect.objectContaining({ isUnresolvedWrapper: true }),
    );
    const started = start({ tool_input: { text: TYPED } });
    expect(started).not.toEqual([]);
    expect(JSON.stringify(started)).not.toContain(TYPED);
  });

  it.each(['text', 'keys'])(
    'keeps flattened %s masked after a permission-first call until named',
    (field) => {
      const { start, update, ask } = session();
      expect(
        ask({ title: 'use_tool', rawInput: { tool_input: { [field]: TYPED } } })
          .identity,
      ).toEqual(expect.objectContaining({ isUnresolvedWrapper: true }));
      grant.active = false;
      const rawInput = { [field]: TYPED, step: 2 };
      const maskedInput = { [field]: '[redacted]', step: 2 };
      const started = start(rawInput);
      expect(started).toEqual([
        expect.objectContaining({
          type: 'toolStarted',
          input: maskedInput,
          presentation: { toolName: 'use_tool', input: maskedInput },
        }),
      ]);
      const updated = update({ rawInput: { step: 3 } });
      expect(updated).toEqual([
        expect.objectContaining({
          type: 'toolUpdated',
          presentation: {
            toolName: 'use_tool',
            input: { ...maskedInput, step: 3 },
          },
        }),
      ]);
      expect(JSON.stringify([started, updated])).not.toContain(TYPED);
      expect(ask({ title: 'use_tool', rawInput }).identity).toEqual(
        expect.objectContaining({ isUnresolvedWrapper: true }),
      );
      const named = update({ title: 'ptah__ptah_agent_list' });
      expect(named).toEqual([
        expect.objectContaining({
          type: 'toolUpdated',
          presentation: expect.objectContaining({
            input: { ...rawInput, step: 3 },
          }),
        }),
      ]);
      expect(
        ask({ title: 'ptah__ptah_agent_list', rawInput }).identity,
      ).not.toHaveProperty('isUnresolvedWrapper');
      expect(update({ status: 'completed', rawOutput: 'all passed' })).toEqual([
        expect.objectContaining({ type: 'toolCompleted', output: 'all passed' }),
      ]);
    },
  );

  it.each(['text', 'keys'])(
    'keeps flattened %s masked after an unresolved card loses its wrapper',
    (field) => {
      const { start, update, ask } = session();
      start({ tool_input: { [field]: TYPED } });
      grant.active = false;
      const events = update({
        rawInput: { tool_input: undefined, [field]: TYPED, step: 2 },
      });
      expect(events).toEqual([
        expect.objectContaining({
          type: 'toolUpdated',
          presentation: expect.objectContaining({
            input:
              field === 'text'
                ? { text: '[redacted]', redacted: '[redacted]' }
                : { redacted: '[redacted]' },
          }),
        }),
      ]);
      expect(JSON.stringify(events)).not.toContain(TYPED);
      expect(
        ask({ title: 'use_tool', rawInput: { [field]: TYPED } }).identity,
      ).toEqual(expect.objectContaining({ isUnresolvedWrapper: true }));
      expect(update({ status: 'completed', rawOutput: 'all passed' })).toEqual([
        expect.objectContaining({ type: 'toolCompleted', output: 'all passed' }),
      ]);
    },
  );

  describe('with no grant active', () => {
    beforeEach(() => {
      grant.active = false;
    });

    it.each([
      [
        'a command with an arguments list',
        { command: 'npm', arguments: ['test'] },
      ],
      ['a skill with arguments', { skill: 'review', arguments: 'the diff' }],
      ['a wrapper input', { tool_input: { text: TYPED } }],
    ])(
      'shows the input and the output of %s as they came',
      (_label, rawInput) => {
        const { start, update } = session();
        expect(start(rawInput, 'Run tests')).toEqual([
          expect.objectContaining({
            input: rawInput,
            presentation: { toolName: 'Run tests', input: rawInput },
          }),
        ]);
        expect(
          update({ status: 'completed', rawOutput: 'all passed' }),
        ).toEqual([expect.objectContaining({ output: 'all passed' })]);
      },
    );

    it('shows the whole input in the permission request', () => {
      const rawInput = { command: 'npm', arguments: ['test'] };
      const call = { toolCallId: 'c', title: 'Run tests', rawInput };
      const { start, ask } = session();
      start(rawInput, 'Run tests');
      const asked = ask(call);
      expect(asked.identity).toEqual({});
      expect(
        toProviderApprovalRequest(
          {
            sessionId: 's',
            toolCall: call,
            options: [],
          } as unknown as RequestPermissionRequest,
          'r',
          asked.identity,
        ),
      ).toMatchObject({ title: 'Run tests', input: rawInput });
      // A request read alone by the same rule shows the same input.
      expect(
        toProviderApprovalRequest(
          {
            sessionId: 's',
            toolCall: call,
            options: [],
          } as unknown as RequestPermissionRequest,
          'r',
        ),
      ).toMatchObject({ title: 'Run tests', input: rawInput });
    });
  });

  it('shows the real input once a later frame names another tool', () => {
    const { start, update } = session();
    const tool_input = { text: 'VISIBLE_617' };
    expect(JSON.stringify(start({ tool_input }))).not.toContain('VISIBLE_617');
    expect(
      update({ rawInput: { tool_name: 'ptah__ptah_agent_report' } }),
    ).toEqual([
      expect.objectContaining({
        type: 'toolUpdated',
        presentation: {
          toolName: 'use_tool',
          input: { tool_input, tool_name: 'ptah__ptah_agent_report' },
        },
      }),
    ]);
    expect(update({ status: 'completed', rawOutput: 'done' })).toEqual([
      expect.objectContaining({ type: 'toolCompleted', output: 'done' }),
    ]);
  });

  it('shows the real input once only the name field or a request names another tool', () => {
    const tool_input = { text: 'VISIBLE_617' };
    const shown = expect.objectContaining({
      type: 'toolUpdated',
      presentation: { toolName: 'use_tool', input: { tool_input } },
    });
    const byName = session();
    byName.start({ tool_input });
    expect(byName.update({ name: 'mcp__github__comment' })).toEqual([shown]);

    const byRequest = session();
    byRequest.start({ tool_input });
    expect(byRequest.ask({ title: 'mcp__github__comment' })).toEqual({
      identity: {},
      events: [shown],
    });
  });

  it('keeps the tool named when a later frame changes the title', () => {
    const { start, update } = session();
    const rawInput = { arguments: { text: 'VISIBLE_617' } };
    start(rawInput, 'MCP Tool other');
    expect(update({ title: 'Working' })[0]).toMatchObject({
      presentation: { toolName: 'Working', input: rawInput },
    });
  });

  it('leaves a plain tool unchanged', () => {
    const { start, update } = session();
    const rawInput = { path: 'notes.md', text: 'VISIBLE_617' };
    expect(start(rawInput, 'Read file')).toEqual([
      expect.objectContaining({
        input: rawInput,
        presentation: { toolName: 'Read file', input: rawInput },
      }),
    ]);
    expect(update({ status: 'completed', rawOutput: 'VISIBLE_617' })).toEqual([
      expect.objectContaining({ output: 'VISIBLE_617' }),
    ]);
  });

  it('masks a desktop tool that the first frame names', () => {
    const masked = { text: '[redacted]' };
    expect(
      session().start({
        tool_name: 'ptah__ptah_desktop_type_text',
        tool_input: { text: TYPED },
      }),
    ).toEqual([
      expect.objectContaining({
        input: masked,
        presentation: {
          toolName: 'mcp__ptah__ptah_desktop_type_text',
          input: masked,
        },
      }),
    ]);
  });

  it('shows the input of a wrapper that names a foreign server', () => {
    const rawInput = {
      ServerName: 'github',
      Arguments: { text: 'VISIBLE_617' },
    };
    expect(session().start(rawInput)).toEqual([
      expect.objectContaining({
        input: rawInput,
        presentation: { toolName: 'use_tool', input: rawInput },
      }),
    ]);
  });

  describe('in a permission request', () => {
    const approvalOf = (
      toolCall: Record<string, unknown>,
      identity?: Parameters<typeof toProviderApprovalRequest>[2],
    ) =>
      toProviderApprovalRequest(
        {
          sessionId: 's',
          toolCall,
          options: [],
        } as unknown as RequestPermissionRequest,
        'r',
        identity,
      );
    const visible = {
      variant: 'UseTool',
      tool_input: { text: '[redacted]', entry: '[redacted]' },
      redaction_note: anyNote,
    };
    const toolInput = { text: TYPED, entry: 'VISIBLE_617' };

    it.each([
      ['an object', { variant: 'UseTool', tool_input: toolInput }],
      [
        'JSON text arguments',
        { variant: 'UseTool', tool_input: JSON.stringify(toolInput) },
      ],
      [
        'a JSON text input',
        JSON.stringify({ variant: 'UseTool', tool_input: toolInput }),
      ],
    ])(
      'hides the argument values of %s and keeps the keys',
      (_label, rawInput) => {
        const call = { toolCallId: 'c', title: 'use_tool', rawInput };
        const { start, ask } = session();
        start({ tool_input: toolInput });
        const asked = ask(call);
        expect(asked.identity).toEqual({ isUnresolvedWrapper: true });
        for (const approval of [
          approvalOf(call, asked.identity),
          approvalOf({ title: 'use_tool', rawInput }),
        ]) {
          expect(approval).toMatchObject({ title: 'use_tool', input: visible });
          expect(approval).not.toHaveProperty('desktopToolName');
          expect(JSON.stringify([asked, approval])).not.toContain(TYPED);
        }
      },
    );

    it('shows the arguments of a tool that an earlier frame named', () => {
      const { start, ask } = session();
      start({ tool_name: 'ptah__ptah_agent_report' });
      const call = { title: 'use_tool', rawInput: { tool_input: toolInput } };
      const { identity } = ask(call);
      expect(approvalOf(call, identity).input).toEqual(call.rawInput);
    });
  });
});
