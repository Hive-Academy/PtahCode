import type {
  FlatStreamEventUnion,
  MessageTokenUsage,
} from '@ptah-extension/shared';
import { createFlatStreamProjector } from './flat-stream-projector';
import type {
  ProviderSessionEvent,
  ProviderSessionEventBody,
} from './provider-session-events';

let sequence = 0;
function event(
  body: ProviderSessionEventBody,
  identity: Partial<ProviderSessionEvent> = {},
): ProviderSessionEvent {
  return {
    contextId: 'agent-1',
    processGeneration: 1,
    sessionId: 'sess-1',
    turnId: 'sess-1:agent-1:1',
    sequence: ++sequence,
    ...identity,
    ...body,
  } as ProviderSessionEvent;
}

function shapes(rows: FlatStreamEventUnion[]): unknown[] {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).filter(
        ([key]) => key !== 'id' && key !== 'timestamp',
      ),
    ),
  );
}

describe('createFlatStreamProjector', () => {
  beforeEach(() => {
    sequence = 0;
  });

  it('keeps the same tool start id and timestamp as late input arrives', () => {
    let timestamp = 1000;
    const projector = createFlatStreamProjector({ now: () => timestamp });
    const start = projector
      .project(
        event({
          type: 'toolStarted',
          toolId: 'shell',
          toolName: 'Execute',
          presentation: { toolName: 'Bash' },
        }),
      )
      .find((row) => row.eventType === 'tool_start');
    expect(start).toBeDefined();
    timestamp += 1000;

    const replacements = projector.project(
      event({
        type: 'toolUpdated',
        toolId: 'shell',
        presentation: { toolName: 'Bash', input: { command: 'exit 7' } },
      }),
    );
    expect(replacements).toEqual([
      { ...start, toolInput: { command: 'exit 7' } },
    ]);
  });

  it.each([
    [7, true],
    [0, false],
    [undefined, false],
  ])(
    'projects completed shell exit code %s with isError %s',
    (exitCode, isError) => {
      const projector = createFlatStreamProjector();
      const rows = projector.project(
        event({
          type: 'toolCompleted',
          toolId: 'shell',
          kind: 'execute',
          status: 'completed',
          exitCode,
          output: 'shell output',
        }),
      );
      expect(rows).toContainEqual(
        expect.objectContaining({
          eventType: 'tool_result',
          toolCallId: 'shell',
          isError,
          output: 'shell output',
        }),
      );
    },
  );

  it('opens one assistant message per turn and streams text, thinking and tools into it', () => {
    const projector = createFlatStreamProjector({ now: () => 1000 });
    const rows = [
      event({ type: 'reasoning', itemId: 't1', text: 'Plan', phase: 'delta' }),
      event({ type: 'textDelta', itemId: 'm1', delta: 'Hel' }),
      event({ type: 'textDelta', itemId: 'm1', delta: 'lo' }),
      event({
        type: 'toolStarted',
        toolId: 'read-1',
        toolName: 'Read file',
        input: { path: 'a.ts' },
      }),
      event({
        type: 'toolCompleted',
        toolId: 'read-1',
        status: 'failed',
        output: 'denied',
      }),
      event({
        type: 'usage',
        provider: 'Grok',
        turnId: 'sess-1:agent-1:1',
        usage: {
          inputTokens: 5,
          outputTokens: 2,
          model: 'grok-4.7',
          costUsd: 0.01,
        },
      }),
      event({ type: 'terminal', status: 'completed', disposition: 'reusable' }),
    ].flatMap((item) => projector.project(item));

    const messageId = 'sess-1:agent-1:1:assistant';
    const common = { messageId, sessionId: 'sess-1', source: 'stream' };
    expect(shapes(rows)).toEqual([
      { ...common, eventType: 'message_start', role: 'assistant' },
      { ...common, eventType: 'thinking_start', blockIndex: 0 },
      { ...common, eventType: 'thinking_delta', delta: 'Plan', blockIndex: 0 },
      { ...common, eventType: 'text_delta', delta: 'Hel', blockIndex: 0 },
      { ...common, eventType: 'text_delta', delta: 'lo', blockIndex: 0 },
      {
        ...common,
        eventType: 'tool_start',
        toolCallId: 'read-1',
        toolName: 'Read file',
        toolInput: { path: 'a.ts' },
        isTaskTool: false,
      },
      {
        ...common,
        eventType: 'tool_result',
        toolCallId: 'read-1',
        output: 'denied',
        isError: true,
      },
      {
        ...common,
        eventType: 'message_complete',
        tokenUsage: { input: 5, output: 2 },
        model: 'grok-4.7',
        cost: 0.01,
      },
    ]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect(rows.every((row) => row.timestamp === 1000)).toBe(true);
  });

  // Bug 5 (live test 2026-11-21): after an app restart the history read's
  // `session/load` replay and the next live turn shared context, generation
  // and a restarted sequence, so the live chunks carried the replayed rows'
  // ids and the reply never rendered.
  it('never gives a live turn the ids of the replay it follows', () => {
    const replay = createFlatStreamProjector().project(
      event(
        { type: 'textDelta', itemId: 'm1', delta: 'old reply' },
        { turnId: 'sess-1:replay:1', sequence: 1, replayed: true },
      ),
    );
    const live = createFlatStreamProjector().project(
      event(
        { type: 'textDelta', itemId: 'm1', delta: 'new reply' },
        { turnId: 'sess-1:agent-1:a1b2c3d4:1', sequence: 1 },
      ),
    );
    const replayIds = new Set(replay.map((row) => row.id));
    expect(live.length).toBeGreaterThan(0);
    expect(live.some((row) => replayIds.has(row.id))).toBe(false);
    expect(new Set(live.map((row) => row.messageId))).not.toEqual(
      new Set(replay.map((row) => row.messageId)),
    );
  });

  it('keeps setup rows of a replay and of a live process apart', () => {
    const projector = createFlatStreamProjector();
    const [replayed] = projector.project(
      event(
        { type: 'error', error: { code: 'turn-failed', message: 'x' } },
        { turnId: undefined, sequence: 1, replayed: true },
      ),
    );
    const [live] = createFlatStreamProjector().project(
      event(
        { type: 'error', error: { code: 'turn-failed', message: 'x' } },
        { turnId: undefined, sequence: 1 },
      ),
    );
    expect(replayed?.id).toBeDefined();
    expect(live?.id).toBeDefined();
    expect(live?.id).not.toBe(replayed?.id);
  });

  it('starts a new text block when the message item changes', () => {
    const projector = createFlatStreamProjector();
    const rows = [
      event({ type: 'textDelta', itemId: 'm1', delta: 'a' }),
      event({ type: 'textDelta', itemId: 'm2', delta: 'b' }),
    ].flatMap((item) => projector.project(item));
    expect(
      rows
        .filter((row) => row.eventType === 'text_delta')
        .map((row) => row.blockIndex),
    ).toEqual([0, 1]);
  });

  it('completes a turn without usage on its terminal event, and a new turn reopens', () => {
    const projector = createFlatStreamProjector();
    const first = [
      event({ type: 'textDelta', itemId: 'm1', delta: 'a' }),
      event({ type: 'terminal', status: 'failed', disposition: 'broken' }),
    ].flatMap((item) => projector.project(item));
    expect(first.map((row) => row.eventType)).toEqual([
      'message_start',
      'text_delta',
      'message_complete',
    ]);
    expect(first[2]).toMatchObject({ stopReason: 'failed' });

    const second = projector.project(
      event(
        { type: 'textDelta', itemId: 'm1', delta: 'b' },
        { turnId: 'sess-1:agent-1:2' },
      ),
    );
    expect(second.map((row) => row.eventType)).toEqual([
      'message_start',
      'text_delta',
    ]);
    expect(second[0].messageId).toBe('sess-1:agent-1:2:assistant');
  });

  it('projects a replayed user turn to the history user message the renderer rebuilds', () => {
    const projector = createFlatStreamProjector();
    const rows = projector.project(
      event(
        {
          type: 'userText',
          itemId: 'u1',
          text: 'Remember ZEBRA',
          attachments: [{ kind: 'image' }, { kind: 'file' }],
        },
        { replayed: true, turnId: undefined },
      ),
    );
    const common = {
      messageId: 'agent-1:user:u1',
      sessionId: 'sess-1',
      source: 'history',
    };
    expect(shapes(rows)).toEqual([
      { ...common, eventType: 'message_start', role: 'user', imageCount: 1 },
      {
        ...common,
        eventType: 'text_delta',
        delta: 'Remember ZEBRA',
        blockIndex: 0,
      },
      { ...common, eventType: 'message_complete' },
    ]);
  });

  it('omits the session id when neither the event nor the projector knows it', () => {
    const projector = createFlatStreamProjector();
    const [row] = projector.project(
      event(
        { type: 'textDelta', itemId: 'm1', delta: 'a' },
        { sessionId: undefined },
      ),
    );
    expect(row).not.toHaveProperty('sessionId');
    const fallback = createFlatStreamProjector({ sessionId: 'known' });
    expect(
      fallback.project(
        event(
          { type: 'textDelta', itemId: 'm1', delta: 'a' },
          { sessionId: undefined },
        ),
      )[0].sessionId,
    ).toBe('known');
  });

  it('keeps two replayed user turns apart by their turn ids', () => {
    const projector = createFlatStreamProjector();
    const ids = [
      event(
        { type: 'userText', itemId: 'user-message-1', text: 'one' },
        { replayed: true, turnId: 'sess-1:replay:1' },
      ),
      event(
        { type: 'userText', itemId: 'user-message-2', text: 'two' },
        { replayed: true, turnId: 'sess-1:replay:2' },
      ),
    ].map((item) => projector.project(item)[0].messageId);
    expect(ids).toEqual([
      'sess-1:replay:1:user:user-message-1',
      'sess-1:replay:2:user:user-message-2',
    ]);
  });

  it('shows an error as a text block and completes a failed turn that had no output', () => {
    const projector = createFlatStreamProjector();
    const rows = [
      event({
        type: 'error',
        error: { code: 'handshake-timeout', message: 'no reply' },
      }),
      event({ type: 'terminal', status: 'failed', disposition: 'broken' }),
    ].flatMap((item) => projector.project(item));
    expect(shapes(rows)).toEqual([
      expect.objectContaining({
        eventType: 'message_start',
        role: 'assistant',
      }),
      expect.objectContaining({
        eventType: 'text_delta',
        delta: 'Error: no reply',
        blockIndex: 0,
      }),
      expect.objectContaining({
        eventType: 'message_complete',
        stopReason: 'failed',
      }),
    ]);

    const silent = createFlatStreamProjector().project(
      event(
        { type: 'terminal', status: 'failed', disposition: 'reusable' },
        { turnId: 't-9' },
      ),
    );
    expect(shapes(silent)).toEqual([
      expect.objectContaining({
        eventType: 'message_start',
        role: 'assistant',
      }),
      expect.objectContaining({
        eventType: 'text_delta',
        delta: 'Error: the turn failed',
        blockIndex: 0,
      }),
      expect.objectContaining({
        eventType: 'message_complete',
        stopReason: 'failed',
      }),
    ]);

    const rejected = createFlatStreamProjector().project(
      event(
        {
          type: 'terminal',
          status: 'failed',
          disposition: 'reusable',
          error: { code: 'request-failed', message: 'Prompt rejected' },
        },
        { turnId: 't-10' },
      ),
    );
    expect(shapes(rejected)).toEqual([
      expect.objectContaining({ eventType: 'message_start' }),
      expect.objectContaining({
        eventType: 'text_delta',
        delta: 'Error: Prompt rejected',
      }),
      expect.objectContaining({
        eventType: 'message_complete',
        stopReason: 'failed',
      }),
    ]);
    expect(
      createFlatStreamProjector().project(
        event({
          type: 'terminal',
          status: 'interrupted',
          disposition: 'reusable',
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    [{}, {}],
    [{ cacheReadTokens: 0 }, { cacheRead: 0 }],
    [{ cacheWriteTokens: 0 }, { cacheCreation: 0 }],
  ] as const)(
    'keeps reported zeros and omits unreported cache counts for %j',
    (cache, expected) => {
      const projector = createFlatStreamProjector();
      projector.project(
        event({ type: 'textDelta', itemId: 'm1', delta: 'Hi' }),
      );
      const [complete] = projector.project(
        event({
          type: 'terminal',
          status: 'completed',
          disposition: 'reusable',
          usage: { inputTokens: 12, outputTokens: 3, ...cache },
        }),
      );
      if (complete.eventType !== 'message_complete')
        throw new Error('Expected a completion');
      const nodeUsage: MessageTokenUsage | undefined = complete.tokenUsage;
      expect(nodeUsage).toStrictEqual({ input: 12, output: 3, ...expected });
    },
  );

  it.each(['usage', 'terminal'] as const)(
    'projects cumulative progress and both cache classes on %s',
    (type) => {
      const projector = createFlatStreamProjector();
      const project = (body: ProviderSessionEventBody) =>
        projector.project(event(body));
      project({ type: 'textDelta', itemId: 'm1', delta: 'Hi' });
      const provider = 'Antigravity';
      const turnId = 'sess-1:agent-1:1';
      const usage = {
        inputTokens: 24537,
        outputTokens: 726,
        cacheReadTokens: 35859,
        cacheWriteTokens: 7,
      };
      expect(
        project({
          type: 'usageProgress',
          provider,
          turnId,
          usage,
          cumulative: true,
        }),
      ).toMatchObject([
        {
          eventType: 'message_delta',
          tokenUsage: { input: 24537, output: 726 },
        },
      ]);
      expect(
        project(
          type === 'usage'
            ? { type, provider, turnId, usage }
            : { type, status: 'interrupted', disposition: 'reusable', usage },
        ),
      ).toMatchObject([
        {
          eventType: 'message_complete',
          tokenUsage: {
            input: 24537,
            output: 726,
            cacheRead: 35859,
            cacheCreation: 7,
          },
        },
      ]);
    },
  );

  it('ignores mid-turn usage: the open message completes only on the turn usage', () => {
    const projector = createFlatStreamProjector();
    projector.project(event({ type: 'textDelta', itemId: 'm1', delta: 'Hi' }));
    expect(
      projector.project(
        event({
          type: 'usageProgress',
          provider: 'Grok',
          turnId: 'sess-1:agent-1:1',
          usage: { inputTokens: 5, outputTokens: 2 },
        }),
      ),
    ).toEqual([]);
    const completed = projector.project(
      event({
        type: 'usage',
        provider: 'Grok',
        turnId: 'sess-1:agent-1:1',
        usage: { inputTokens: 9, outputTokens: 4 },
      }),
    );
    expect(completed.map((row) => row.eventType)).toEqual(['message_complete']);
  });

  it('gives no stream row to infos, plans and stderr, and never throws', () => {
    const projector = createFlatStreamProjector();
    for (const body of [
      { type: 'info', message: 'n' },
      { type: 'plan', entries: [] },
      { type: 'diagnostic', stream: 'stderr', line: 'l' },
      { type: 'usage', provider: 'Grok', turnId: 'sess-1:agent-1:1' },
    ] as const) {
      expect(projector.project(event(body))).toEqual([]);
    }
    expect(
      projector.project(
        event({ type: 'unknown' } as unknown as ProviderSessionEventBody),
      ),
    ).toEqual([]);
  });
});

it('nests concurrent task messages without changing parent text blocks', () => {
  const p = createFlatStreamProjector();
  const delta = {
    type: 'textDelta' as const,
    itemId: 'part',
    delta: 'fixture',
  };
  const parent = p.project(event(delta))[0];
  for (const toolId of ['first', 'second']) {
    expect(
      p.project(
        event({
          type: 'toolStarted',
          toolName: 'Agent',
          toolId,
          isTaskTool: true,
          input: {
            description: 'fixture',
            subagent_type: 'review',
            prompt: 'inspect',
          },
        }),
      ),
    ).toMatchObject([
      { isTaskTool: true, agentDescription: 'fixture', agentType: 'review' },
      {
        eventType: 'agent_start',
        toolCallId: toolId,
        parentToolUseId: toolId,
        agentType: 'review',
        agentDescription: 'fixture',
        agentPrompt: 'inspect',
      },
    ]);
    const rows = p.project(event({ ...delta, parentToolUseId: toolId }));
    expect(rows).toMatchObject([
      { eventType: 'message_start', parentToolUseId: toolId },
      { eventType: 'text_delta', parentToolUseId: toolId, blockIndex: 0 },
    ]);
    expect(rows[0].messageId).not.toBe(parent.messageId);
  }
  expect(p.project(event(delta))).toMatchObject([
    { messageId: parent.messageId, blockIndex: 0 },
  ]);
  expect(
    p.project(
      event({
        type: 'toolCompleted',
        toolId: 'first',
        status: 'completed',
        output: 'ok',
      }),
    ),
  ).toMatchObject([
    { eventType: 'message_complete', parentToolUseId: 'first' },
    { eventType: 'tool_result', toolCallId: 'first' },
  ]);
});

it.each([true, false])(
  'links a completed task card to its messages (replay %s)',
  (replayed) => {
    const p = createFlatStreamProjector();
    const toolId = 'task';
    const rows = [
      ...p.project(
        event(
          { type: 'toolStarted', toolName: 'Agent', toolId, isTaskTool: true },
          replayed ? { replayed: true } : {},
        ),
      ),
      ...(replayed
        ? []
        : [
            ...p.project(
              event({
                type: 'toolStarted',
                toolName: 'Read',
                toolId: 'read',
                parentToolUseId: toolId,
              }),
            ),
            ...p.project(
              event({
                type: 'toolCompleted',
                toolId: 'read',
                status: 'completed',
                output: 'ok',
                parentToolUseId: toolId,
              }),
            ),
            ...p.project(
              event({
                type: 'textDelta',
                itemId: 'reply',
                delta: 'done',
                parentToolUseId: toolId,
              }),
            ),
          ]),
      ...p.project(
        event(
          {
            type: 'toolCompleted',
            toolId,
            status: 'completed',
            output: 'done',
          },
          replayed ? { replayed: true } : {},
        ),
      ),
    ];
    const agent = rows.find(
      (row) =>
        row.eventType === 'agent_start' && row.parentToolUseId === toolId,
    );
    expect(agent).toMatchObject({ toolCallId: toolId, agentType: 'general' });
    const child = rows.find(
      (row) =>
        row.eventType === 'message_start' &&
        row.parentToolUseId === agent?.parentToolUseId,
    );
    expect(
      rows
        .filter((row) => row.messageId === child?.messageId)
        .map((row) => row.eventType),
    ).toEqual([
      'message_start',
      ...(replayed ? [] : ['tool_start', 'tool_result']),
      'text_delta',
      'message_complete',
    ]);
    expect(rows.at(-1)).toMatchObject({
      eventType: 'tool_result',
      toolCallId: toolId,
    });
  },
);

it('keeps unflagged Agent tools unchanged and shows a task failure inside its card', () => {
  const p = createFlatStreamProjector();
  const start = {
    type: 'toolStarted',
    toolName: 'Agent',
    toolId: 'a',
  } as const;
  expect(p.project(event(start)).map((row) => row.eventType)).toEqual([
    'message_start',
    'tool_start',
  ]);
  p.project(event({ ...start, toolId: 'b', isTaskTool: true }));
  const errorText = 'Too large for the model window';
  expect(
    p.project(
      event({
        type: 'toolCompleted',
        toolId: 'b',
        status: 'failed',
        output: '',
        errorText,
      }),
    ),
  ).toMatchObject([
    { eventType: 'message_start', parentToolUseId: 'b' },
    { eventType: 'text_delta', delta: errorText, parentToolUseId: 'b' },
    { eventType: 'message_complete', parentToolUseId: 'b' },
    { eventType: 'tool_result', output: errorText, isError: true },
  ]);
});

it.each(['failed', 'cancelled'] as const)(
  'shows why a task tool ended as %s',
  (status) => {
    const p = createFlatStreamProjector();
    const toolId = 'task';
    p.project(
      event({
        type: 'toolStarted',
        toolName: 'Agent',
        toolId,
        isTaskTool: true,
      }),
    );
    expect(
      p.project(
        event({
          type: 'toolCompleted',
          toolId,
          status,
          output: '',
          errorText: 'reason',
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        eventType: 'text_delta',
        parentToolUseId: toolId,
        delta: 'reason',
      }),
    );
  },
);

it('ignores backgroundActivity and turnStalled without emitting stream events', () => {
  const p = createFlatStreamProjector();
  expect(
    p.project(
      event({
        type: 'backgroundActivity',
        active: true,
        tasks: [
          {
            taskId: 'bg-1',
            taskType: 'local_bash',
            description: 'Sleep',
            command: 'sleep 30',
          },
        ],
      }),
    ),
  ).toEqual([]);
  expect(
    p.project(
      event({
        type: 'turnStalled',
        active: true,
        reason: 'inactive',
        silentMs: 900_000,
      }),
    ),
  ).toEqual([]);
});

it('B4a rotates only the root and keeps surviving tool identity outside numeric child namespaces', () => {
  const projector = createFlatStreamProjector();
  const root = projector.project(
    event({
      type: 'toolStarted',
      toolId: 'shell',
      toolName: 'Bash',
      presentation: { toolName: 'Bash', input: {} },
    }),
  );
  const child = projector.project(
    event({
      type: 'textDelta',
      parentToolUseId: '1',
      itemId: 'c',
      delta: 'child',
    }),
  );
  const boundary = projector.project(
    event({
      type: 'steerInjected',
      clientMessageId: 'client-1',
      text: '',
      attachments: [{ kind: 'image' }, { kind: 'file', name: 'notes.md' }],
    }),
  );
  expect(boundary).toEqual([
    expect.objectContaining({
      eventType: 'message_start',
      messageId: 'client-1',
      clientMessageId: 'client-1',
      promptBoundary: 'steered',
      steeredText: '',
      imageCount: 1,
      attachmentNames: ['notes.md'],
      source: 'complete',
    }),
  ]);
  const next = projector.project(
    event({ type: 'textDelta', itemId: 'next', delta: 'after' }),
  );
  expect(next[0].messageId).not.toBe(child[0].messageId);
  expect(next[0].messageId).not.toBe(root[0].messageId);
  const update = projector.project(
    event({
      type: 'toolUpdated',
      toolId: 'shell',
      presentation: { toolName: 'Bash', input: { command: 'echo done' } },
    }),
  );
  expect(update[0]).toMatchObject({
    id: root[1].id,
    messageId: root[1].messageId,
  });
});

it('B4a closes the last assistant root when a steer ends without more output', () => {
  const projector = createFlatStreamProjector();
  const before = projector.project(
    event({ type: 'textDelta', itemId: 'first', delta: 'before' }),
  );
  projector.project(
    event({ type: 'steerInjected', clientMessageId: 's1', text: 'continue' }),
  );
  const done = projector.project(
    event({
      type: 'usage',
      turnId: 'sess-1:agent-1:1',
      provider: 'Antigravity',
      usage: { inputTokens: 12000, outputTokens: 1 },
    }),
  );
  expect(done).toEqual([
    expect.objectContaining({
      eventType: 'message_complete',
      messageId: before[0].messageId,
    }),
  ]);
  expect(
    projector.project(
      event({ type: 'terminal', status: 'completed', disposition: 'reusable' }),
    ),
  ).toEqual([]);
});

it('B4a keeps ignoring a late presentation of a tool that started without one', () => {
  const projector = createFlatStreamProjector();
  const started = projector.project(
    event({ type: 'toolStarted', toolId: 'plain', toolName: 'Bash' }),
  );
  expect(
    projector.project(
      event({
        type: 'toolUpdated',
        toolId: 'plain',
        presentation: { toolName: 'Bash', input: { command: 'ls' } },
      }),
    ),
  ).toEqual([]);
  // The owner is still known, so the result stays in its root after a steer.
  projector.project(
    event({ type: 'steerInjected', clientMessageId: 's1', text: 'next' }),
  );
  expect(
    projector.project(
      event({
        type: 'toolCompleted',
        toolId: 'plain',
        status: 'completed',
        output: 'done',
      }),
    ),
  ).toEqual([
    expect.objectContaining({
      eventType: 'tool_result',
      messageId: started[0].messageId,
    }),
  ]);
});

it('redacts desktop secret toolInput on toolStarted, toolUpdated, and rejected calls while preserving named keys and other tools', () => {
  const sentinel = 'SENTINEL-hunter2-xyz';
  const projector = createFlatStreamProjector();
  const events = [
    ...projector.project(
      event({
        type: 'toolStarted',
        toolId: 'd-1',
        toolName: 'mcp__ptah__ptah_desktop_type_text',
        presentation: {
          toolName: 'mcp__ptah__ptah_desktop_type_text',
          input: { text: sentinel },
        },
      }),
    ),
    ...projector.project(
      event({
        type: 'toolUpdated',
        toolId: 'd-1',
        presentation: {
          toolName: 'mcp__ptah__ptah_desktop_type_text',
          input: { text: sentinel },
        },
      }),
    ),
    ...projector.project(
      event({
        type: 'toolCompleted',
        toolId: 'd-1',
        status: 'failed',
        output: 'Rejected',
      }),
    ),
    ...projector.project(
      event({
        type: 'toolStarted',
        toolId: 'd-2',
        toolName: 'ptah_desktop_press_keys',
        presentation: {
          toolName: 'ptah_desktop_press_keys',
          input: { keys: ['Control', 'k', 'Enter'] },
        },
      }),
    ),
    ...projector.project(
      event({
        type: 'toolStarted',
        toolId: 'd-3',
        toolName: 'ptah_desktop_press_keys',
        presentation: {
          toolName: 'ptah_desktop_press_keys',
          input: { keys: ['Control', 'Enter'] },
        },
      }),
    ),
    ...projector.project(
      event({
        type: 'toolStarted',
        toolId: 'd-4',
        toolName: 'Bash',
        presentation: {
          toolName: 'Bash',
          input: { command: 'echo ok' },
        },
      }),
    ),
  ];

  const serialized = JSON.stringify(events);
  expect(serialized).not.toContain(sentinel);
  expect(serialized).not.toContain('"k"');
  expect(serialized).toContain('[redacted]');
  expect(serialized).toContain('echo ok');
  expect(
    events.find((e) => e.eventType === 'tool_start' && e.toolCallId === 'd-2'),
  ).toMatchObject({
    toolInput: { keys: '[redacted]' },
  });
  expect(
    events.find((e) => e.eventType === 'tool_start' && e.toolCallId === 'd-3'),
  ).toMatchObject({
    toolInput: { keys: ['Control', 'Enter'] },
  });

  // ACP display title wrapping MCP presentation name
  const wrappedEvents = projector.project(
    event({
      type: 'toolStarted',
      toolId: 'd-acp-wrap',
      toolName: 'MCP Tool ptah_desktop_type_text',
      input: {
        ServerName: 'ptah_lane',
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: sentinel },
      },
      presentation: {
        toolName: 'mcp__ptah__ptah_desktop_type_text',
        input: { text: sentinel },
      },
    }),
  );
  expect(JSON.stringify(wrappedEvents)).not.toContain(sentinel);
  expect(wrappedEvents[0]).toMatchObject({
    eventType: 'tool_start',
    toolName: 'mcp__ptah__ptah_desktop_type_text',
    toolInput: { text: '[redacted]' },
  });

  // The label of another tool names the card; the card stays masked.
  const renamed = [
    { toolName: 'mcp_other_deploy', input: { text: sentinel } },
    { toolName: 'mcp_other_deploy', input: { text: sentinel, submit: true } },
  ].flatMap((presentation) =>
    projector.project(
      event({ type: 'toolUpdated', toolId: 'd-acp-wrap', presentation }),
    ),
  );
  expect(JSON.stringify(renamed)).not.toContain(sentinel);
  expect(renamed).toEqual([
    expect.objectContaining({
      toolName: 'mcp_other_deploy',
      toolInput: { text: '[redacted]' },
    }),
    expect.objectContaining({
      toolName: 'mcp_other_deploy',
      toolInput: expect.objectContaining({ text: '[redacted]' }),
    }),
  ]);
});
