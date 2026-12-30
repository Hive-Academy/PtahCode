import 'reflect-metadata';
import { StreamEventTransformer } from './stream-event.transformer';
import type { TransformerState } from './transformer-state';
import type { TransformerHelpers } from './transformer-helpers';

function makeState(): jest.Mocked<TransformerState> {
  return {
    getMessageId: jest.fn().mockReturnValue(undefined),
    getCurrentModel: jest.fn().mockReturnValue(undefined),
    getToolCallId: jest.fn().mockReturnValue(undefined),
    isMessageSynthesized: jest.fn().mockReturnValue(false),
    markMessageSynthesized: jest.fn(),
    clearMessageSynthesized: jest.fn(),
    hasBackgroundTaskToolUseId: jest.fn().mockReturnValue(false),
    getBackgroundTaskInfo: jest.fn().mockReturnValue(undefined),
    getTaskParentToolUseId: jest.fn().mockReturnValue(undefined),
    isTaskTerminalEmitted: jest.fn().mockReturnValue(false),
    markTaskTerminalEmitted: jest.fn(),
    isTaskStartedEmitted: jest.fn().mockReturnValue(false),
    isBackgroundAnnounced: jest.fn().mockReturnValue(false),
    getBackgroundAnnounceOrigin: jest.fn().mockReturnValue(undefined),
    isNonAgentTask: jest.fn().mockReturnValue(false),
    isBackgroundShellToolUse: jest.fn().mockReturnValue(false),
    getShellTaskToolUseId: jest.fn().mockReturnValue(undefined),
    getBackgroundTaskCommand: jest.fn().mockReturnValue(undefined),
    hasActiveSkillToolUseId: jest.fn().mockReturnValue(false),
    activeSkillToolUseIdsCount: jest.fn().mockReturnValue(0),
    snapshotActiveSkillToolUseIds: jest.fn().mockReturnValue([]),
    getWorkflowRun: jest.fn().mockReturnValue(undefined),
    registerWorkflowRunRoot: jest.fn(),
    associateWorkflowRunChild: jest.fn(),
    setMessageId: jest.fn(),
    clearMessageId: jest.fn(),
    setCurrentModel: jest.fn(),
    clearCurrentModel: jest.fn(),
    setToolCallId: jest.fn(),
    clearToolCallIdsForContext: jest.fn(),
    addBackgroundTaskToolUseId: jest.fn(),
    removeBackgroundTaskToolUseId: jest.fn(),
    setTaskParent: jest.fn(),
    clearTaskParent: jest.fn(),
    markTaskStartedEmitted: jest.fn(),
    markBackgroundAnnounced: jest.fn(),
    clearBackgroundAnnounced: jest.fn(),
    markNonAgentTask: jest.fn(),
    recordBackgroundBashCommand: jest.fn(),
    retainBackgroundTaskCommands: jest.fn(),
    cacheBackgroundTasksSnapshot: jest.fn(),
    addActiveSkillToolUseId: jest.fn(),
    clearActiveSkillToolUseIds: jest.fn(),
    clearStreamingState: jest.fn(),
  } as jest.Mocked<TransformerState>;
}

function makeHelpers(): jest.Mocked<TransformerHelpers> {
  return {
    logger: {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    },
    subagentRegistry: {
      markPendingBackground: jest.fn(),
      setTaskId: jest.fn(),
      pruneSession: jest.fn(),
    },
    modelResolver: { resolveForPricing: jest.fn() },
    sessionLifecycle: { getActiveSessionIds: jest.fn().mockReturnValue([]) },
    usageTracker: {
      recordSessionUsage: jest.fn(),
      getCumulativeTokens: jest.fn().mockReturnValue(0),
      clearSessionTokenSnapshot: jest.fn(),
    },
    turnState: {
      markGenerating: jest.fn().mockReturnValue(null),
      settleTurn: jest.fn(),
      applySnapshot: jest.fn().mockReturnValue(null),
      get: jest.fn().mockReturnValue(undefined),
    },
  } as unknown as jest.Mocked<TransformerHelpers>;
}

describe('StreamEventTransformer', () => {
  let transformer: StreamEventTransformer;
  let state: jest.Mocked<TransformerState>;
  let helpers: jest.Mocked<TransformerHelpers>;

  beforeEach(() => {
    transformer = new StreamEventTransformer();
    state = makeState();
    helpers = makeHelpers();
  });

  it('message_start sets message id and model via state mutators and records usage', () => {
    const sdk = {
      uuid: 'stream-u-1',
      event: {
        type: 'message_start',
        message: {
          id: 'gen-1',
          model: 'claude-opus',
          usage: {
            input_tokens: 100,
            output_tokens: 0,
            cache_read_input_tokens: 50,
            cache_creation_input_tokens: 25,
          },
        },
      },
    } as never;

    const events = transformer.transform(
      sdk,
      state,
      helpers,
      'sess-1' as never,
    );

    expect(events).toHaveLength(1);
    expect(events[0].eventType).toBe('message_start');
    expect(state.setMessageId).toHaveBeenCalledWith('', 'gen-1');
    expect(state.setCurrentModel).toHaveBeenCalledWith('', 'claude-opus');
    expect(state.clearToolCallIdsForContext).toHaveBeenCalledWith('');
    expect(helpers.usageTracker.recordSessionUsage).toHaveBeenCalledWith(
      'sess-1',
      {
        input: 100,
        output: 0,
        cacheRead: 50,
        cacheCreation: 25,
      },
    );
  });

  it('content_block_start tool_use sets the toolCallId in state', () => {
    state.getMessageId.mockReturnValue('msg-1');
    const sdk = {
      uuid: 'u-2',
      event: {
        type: 'content_block_start',
        index: 3,
        content_block: {
          type: 'tool_use',
          id: 'tool-x',
          name: 'Bash',
        },
      },
    } as never;

    const events = transformer.transform(sdk, state, helpers);
    expect(state.setToolCallId).toHaveBeenCalledWith('', 3, 'tool-x');
    expect(events[0].eventType).toBe('tool_start');
  });

  it('content_block_delta input_json_delta uses state.getToolCallId for the toolCallId', () => {
    state.getMessageId.mockReturnValue('msg-2');
    state.getToolCallId.mockReturnValue('tool-real');
    transformer.transform(
      {
        uuid: 'u-3-start',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tool-real', name: 'Bash' },
        },
      } as never,
      state,
      helpers,
    );
    const sdk = {
      uuid: 'u-3',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"a":1}' },
      },
    } as never;

    const events = transformer.transform(sdk, state, helpers);
    expect(events[0].eventType).toBe('tool_delta');
    expect(state.getToolCallId).toHaveBeenCalledWith('', 0);
    expect((events[0] as { toolCallId: string }).toolCallId).toBe('tool-real');
  });

  it('suppresses orphan input_json_delta fragments when block tool name is unknown', () => {
    state.getMessageId.mockReturnValue('msg-orphan');
    state.getToolCallId.mockReturnValue(undefined);
    const sdk = {
      uuid: 'u-orphan',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: {
          type: 'input_json_delta',
          partial_json: '{"text":"SENTINEL-hunter2-xyz"}',
        },
      },
    } as never;

    expect(transformer.transform(sdk, state, helpers)).toEqual([]);
  });

  it('isolates interleaved tool calls by session, parent, message, and block index, and clears on abort and reuse', () => {
    const sentinel = 'SENTINEL-hunter2-xyz';
    const messageIds = new Map<string, string>();
    const toolIds = new Map<string, string>();
    state.getMessageId.mockImplementation((ctx) => messageIds.get(ctx));
    state.setMessageId.mockImplementation((ctx, id) => {
      messageIds.set(ctx, id);
    });
    state.clearMessageId.mockImplementation((ctx) => {
      messageIds.delete(ctx);
    });
    state.getToolCallId.mockImplementation((ctx, idx) =>
      toolIds.get(`${ctx}:${idx}`),
    );
    state.setToolCallId.mockImplementation((ctx, idx, id) => {
      toolIds.set(`${ctx}:${idx}`, id);
    });
    state.clearToolCallIdsForContext.mockImplementation((ctx) => {
      for (const k of toolIds.keys()) {
        if (k.startsWith(`${ctx}:`)) toolIds.delete(k);
      }
    });

    const out: unknown[] = [];
    // Session 1 root: block 0 is desktop type_text, block 1 is Bash (interleaved)
    out.push(
      ...transformer.transform(
        {
          uuid: 's1-m',
          event: { type: 'message_start', message: { id: 'msg-s1' } },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
      ...transformer.transform(
        {
          uuid: 's1-b0',
          event: {
            type: 'content_block_start',
            index: 0,
            content_block: {
              type: 'tool_use',
              id: 'tu-secret',
              name: 'ptah_desktop_type_text',
            },
          },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
      ...transformer.transform(
        {
          uuid: 's1-b1',
          event: {
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'tool_use', id: 'tu-bash', name: 'Bash' },
          },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
      // Interleaved fragments: Bash passes, desktop secret malformed/partial JSON is suppressed.
      ...transformer.transform(
        {
          uuid: 's1-d0',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: `{"text":"${sentinel}`,
            },
          },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
      ...transformer.transform(
        {
          uuid: 's1-d1',
          event: {
            type: 'content_block_delta',
            index: 1,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"command":"echo ok"}',
            },
          },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
    );

    const dump = JSON.stringify(out);
    expect(dump).not.toContain(sentinel);
    expect(dump).toContain('echo ok');

    // Same blockIndex 0 under a different parentToolUseId (subagent) has its own Bash block.
    const subEvents = [
      ...transformer.transform(
        {
          uuid: 'sub-m',
          parent_tool_use_id: 'parent-1',
          event: { type: 'message_start', message: { id: 'msg-sub' } },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
      ...transformer.transform(
        {
          uuid: 'sub-b0',
          parent_tool_use_id: 'parent-1',
          event: {
            type: 'content_block_start',
            index: 0,
            content_block: {
              type: 'tool_use',
              id: 'tu-sub-bash',
              name: 'Bash',
            },
          },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
      ...transformer.transform(
        {
          uuid: 'sub-d0',
          parent_tool_use_id: 'parent-1',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"command":"pwd"}',
            },
          },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
    ];
    expect(subEvents.find((e) => e.eventType === 'tool_delta')).toMatchObject({
      toolCallId: 'tu-sub-bash',
      delta: '{"command":"pwd"}',
    });

    // Block reuse at index 1 from Bash -> text clears the block's tool association.
    transformer.transform(
      {
        uuid: 's1-b1-reuse',
        event: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'text', text: '' },
        },
      } as never,
      state,
      helpers,
      'sess-1' as never,
    );
    expect(
      transformer.transform(
        {
          uuid: 's1-d1-after-reuse',
          event: {
            type: 'content_block_delta',
            index: 1,
            delta: {
              type: 'input_json_delta',
              partial_json: `{"text":"${sentinel}"}`,
            },
          },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
    ).toEqual([]);

    // Abort (stream error) and clearState() clear active tool blocks.
    transformer.transform(
      {
        uuid: 'sub-err',
        parent_tool_use_id: 'parent-1',
        event: {
          type: 'error',
          error: { type: 'api_error', message: 'aborted' },
        },
      } as never,
      state,
      helpers,
      'sess-1' as never,
    );
    expect(
      transformer.transform(
        {
          uuid: 'sub-d0-after-err',
          parent_tool_use_id: 'parent-1',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"command":"after"}',
            },
          },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
    ).toEqual([]);

    transformer.clearState();
    expect(
      transformer.transform(
        {
          uuid: 's1-d0-after-clear',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: `{"text":"${sentinel}"}`,
            },
          },
        } as never,
        state,
        helpers,
        'sess-1' as never,
      ),
    ).toEqual([]);
  });

  it('rejects missing or invalid delta indices and clears synthesized start state on error and message replacement', () => {
    const sentinel = 'SECRET42';
    const messageIds = new Map<string, string>();
    const synthesized = new Set<string>();
    const toolIds = new Map<string, string>();
    state.getMessageId.mockImplementation((ctx) => messageIds.get(ctx));
    state.setMessageId.mockImplementation((ctx, id) => {
      messageIds.set(ctx, id);
    });
    state.clearMessageId.mockImplementation((ctx) => {
      messageIds.delete(ctx);
      synthesized.delete(ctx);
    });
    state.isMessageSynthesized.mockImplementation((ctx) =>
      synthesized.has(ctx),
    );
    state.markMessageSynthesized.mockImplementation((ctx) => {
      synthesized.add(ctx);
    });
    state.clearMessageSynthesized.mockImplementation((ctx) => {
      synthesized.delete(ctx);
    });
    state.getToolCallId.mockImplementation((ctx, idx) =>
      toolIds.get(`${ctx}:${idx}`),
    );
    state.setToolCallId.mockImplementation((ctx, idx, id) => {
      toolIds.set(`${ctx}:${idx}`, id);
    });
    state.clearToolCallIdsForContext.mockImplementation((ctx) => {
      for (const k of toolIds.keys()) {
        if (k.startsWith(`${ctx}:`)) toolIds.delete(k);
      }
    });

    // Synthesized content_block_start before message_start opens Bash at index 0
    const synthStart = transformer.transform(
      {
        uuid: 'syn-1',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tu-bash-0', name: 'Bash' },
        },
      } as never,
      state,
      helpers,
      'sess-idx' as never,
    );
    expect(synthStart.map((e) => e.eventType)).toEqual([
      'message_start',
      'tool_start',
    ]);

    // Missing index and invalid indices must NOT default to 0 and attach to Bash block 0
    expect(
      transformer.transform(
        {
          uuid: 'bad-missing-idx',
          event: {
            type: 'content_block_delta',
            delta: {
              type: 'input_json_delta',
              partial_json: `{"text":"${sentinel}"}`,
            },
          },
        } as never,
        state,
        helpers,
        'sess-idx' as never,
      ),
    ).toEqual([]);
    expect(
      transformer.transform(
        {
          uuid: 'bad-neg-idx',
          event: {
            type: 'content_block_delta',
            index: -1,
            delta: {
              type: 'input_json_delta',
              partial_json: `{"text":"${sentinel}"}`,
            },
          },
        } as never,
        state,
        helpers,
        'sess-idx' as never,
      ),
    ).toEqual([]);

    // Error clears synthesized state & active blocks so next message_start starts clean
    transformer.transform(
      {
        uuid: 'syn-err',
        event: {
          type: 'error',
          error: { type: 'api_error', message: sentinel },
        },
      } as never,
      state,
      helpers,
      'sess-idx' as never,
    );
    expect(synthesized.has('')).toBe(false);
    expect(
      JSON.stringify((helpers.logger.error as jest.Mock).mock.calls),
    ).not.toContain(sentinel);

    // After error, an orphan delta at index 0 is dropped
    expect(
      transformer.transform(
        {
          uuid: 'after-err-delta',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"command":"leak"}',
            },
          },
        } as never,
        state,
        helpers,
        'sess-idx' as never,
      ),
    ).toEqual([]);

    // Message replacement without message_stop clears prior active block
    transformer.transform(
      {
        uuid: 'm-1',
        event: { type: 'message_start', message: { id: 'msg-1' } },
      } as never,
      state,
      helpers,
      'sess-idx' as never,
    );
    transformer.transform(
      {
        uuid: 'm-1-b0',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tu-m1', name: 'Bash' },
        },
      } as never,
      state,
      helpers,
      'sess-idx' as never,
    );
    transformer.transform(
      {
        uuid: 'm-2',
        event: { type: 'message_start', message: { id: 'msg-2' } },
      } as never,
      state,
      helpers,
      'sess-idx' as never,
    );
    expect(
      transformer.transform(
        {
          uuid: 'm-2-d0',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"command":"stale"}',
            },
          },
        } as never,
        state,
        helpers,
        'sess-idx' as never,
      ),
    ).toEqual([]);
  });

  it('message_stop clears state and emits message_complete with model', () => {
    state.getMessageId.mockReturnValue('msg-3');
    state.getCurrentModel.mockReturnValue('claude-sonnet');
    const sdk = {
      uuid: 'u-4',
      event: { type: 'message_stop' },
    } as never;

    const events = transformer.transform(
      sdk,
      state,
      helpers,
      'sess-4' as never,
    );
    expect(events[0].eventType).toBe('message_complete');
    expect((events[0] as { model?: string }).model).toBe('claude-sonnet');
    expect(state.clearMessageId).toHaveBeenCalledWith('');
    expect(state.clearCurrentModel).toHaveBeenCalledWith('');
    expect(state.clearToolCallIdsForContext).toHaveBeenCalledWith('');
  });

  it('text_delta emits text_delta only when a current message id exists', () => {
    state.getMessageId.mockReturnValue('msg-5');
    const sdk = {
      uuid: 'u-5',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'hello' },
      },
    } as never;
    const events = transformer.transform(sdk, state, helpers);
    expect(events[0].eventType).toBe('text_delta');
    expect((events[0] as { delta: string }).delta).toBe('hello');
  });

  it('returns empty array for ping events', () => {
    const sdk = { uuid: 'u-6', event: { type: 'ping' } } as never;
    expect(transformer.transform(sdk, state, helpers)).toEqual([]);
  });

  it('clears active skill ids on message_start when set is non-empty', () => {
    state.activeSkillToolUseIdsCount.mockReturnValue(1);
    state.snapshotActiveSkillToolUseIds.mockReturnValue(['s1']);
    const sdk = {
      uuid: 'u-7',
      event: {
        type: 'message_start',
        message: { id: 'gen-2', model: 'claude-opus' },
      },
    } as never;
    transformer.transform(sdk, state, helpers);
    expect(state.clearActiveSkillToolUseIds).toHaveBeenCalled();
  });
});

describe('StreamEventTransformer - turn_state (TASK_2026_360)', () => {
  const GENERATING = {
    phase: 'generating',
    revision: 1,
    backgroundTasks: [],
    sessionCrons: [],
    terminalReason: null,
    timestamp: 1,
  };

  function rootMessageStart(parentToolUseId?: string): never {
    return {
      uuid: 'stream-u-1',
      parent_tool_use_id: parentToolUseId ?? null,
      event: {
        type: 'message_start',
        message: { id: 'gen-1', model: 'claude-opus' },
      },
    } as never;
  }

  it('PREPENDS a turn_state to the root message_start when the registry reports a new turn', () => {
    const transformer = new StreamEventTransformer();
    const helpers = makeHelpers();
    (helpers.turnState.markGenerating as jest.Mock).mockReturnValue(GENERATING);

    const events = transformer.transform(
      rootMessageStart(),
      makeState(),
      helpers,
      'sess-1' as never,
    );

    expect(events.map((e) => e.eventType)).toEqual([
      'turn_state',
      'message_start',
    ]);
    expect(events[0]).toMatchObject({
      phase: 'generating',
      revision: 1,
      sessionId: 'sess-1',
      messageId: 'turn-state-sess-1',
    });
    expect(helpers.turnState.markGenerating).toHaveBeenCalledWith('sess-1');
  });

  it('emits generating once per turn - a second root message_start carries no turn_state', () => {
    const transformer = new StreamEventTransformer();
    const state = makeState();
    const helpers = makeHelpers();
    (helpers.turnState.markGenerating as jest.Mock)
      .mockReturnValueOnce(GENERATING)
      .mockReturnValue(null);

    const first = transformer.transform(
      rootMessageStart(),
      state,
      helpers,
      'sess-1' as never,
    );
    const second = transformer.transform(
      rootMessageStart(),
      state,
      helpers,
      'sess-1' as never,
    );

    expect(first.map((e) => e.eventType)).toEqual([
      'turn_state',
      'message_start',
    ]);
    expect(second.map((e) => e.eventType)).toEqual(['message_start']);
  });

  it('does not consult the registry for a subagent message_start', () => {
    const transformer = new StreamEventTransformer();
    const helpers = makeHelpers();

    const events = transformer.transform(
      rootMessageStart('toolu_parent'),
      makeState(),
      helpers,
      'sess-1' as never,
    );

    expect(events.map((e) => e.eventType)).toEqual(['message_start']);
    expect(helpers.turnState.markGenerating).not.toHaveBeenCalled();
  });

  it('does not consult the registry when the session id is unknown', () => {
    const transformer = new StreamEventTransformer();
    const helpers = makeHelpers();

    const events = transformer.transform(
      rootMessageStart(),
      makeState(),
      helpers,
    );

    expect(events.map((e) => e.eventType)).toEqual(['message_start']);
    expect(helpers.turnState.markGenerating).not.toHaveBeenCalled();
  });

  it('N1: fails closed on an unindexable desktop tool_start without leaking index 0 deltas into open Bash or affecting siblings/normal Bash blocks', () => {
    const sentinel = 'SECRET42';
    const transformer = new StreamEventTransformer();
    const helpers = makeHelpers();
    const messageIds = new Map<string, string>();
    const synthesized = new Set<string>();
    const toolIds = new Map<string, string>();
    const state = Object.assign(makeState(), {
      getMessageId: jest.fn((ctx: string) => messageIds.get(ctx)),
      setMessageId: jest.fn((ctx: string, id: string) => {
        messageIds.set(ctx, id);
      }),
      clearMessageId: jest.fn((ctx: string) => {
        messageIds.delete(ctx);
        synthesized.delete(ctx);
      }),
      isMessageSynthesized: jest.fn((ctx: string) => synthesized.has(ctx)),
      markMessageSynthesized: jest.fn((ctx: string) => {
        synthesized.add(ctx);
      }),
      clearMessageSynthesized: jest.fn((ctx: string) => {
        synthesized.delete(ctx);
      }),
      getToolCallId: jest.fn((ctx: string, idx: number) =>
        toolIds.get(`${ctx}:${idx}`),
      ),
      setToolCallId: jest.fn((ctx: string, idx: number, id: string) => {
        toolIds.set(`${ctx}:${idx}`, id);
      }),
      clearToolCallIdsForContext: jest.fn((ctx: string) => {
        for (const k of toolIds.keys()) {
          if (k.startsWith(`${ctx}:`)) toolIds.delete(k);
        }
      }),
    });

    // Open Bash block b at index 0 under root parent
    transformer.transform(
      {
        uuid: 'n1-m1',
        event: { type: 'message_start', message: { id: 'msg-n1' } },
      } as never,
      state,
      helpers,
      'sess-n1' as never,
    );
    transformer.transform(
      {
        uuid: 'n1-b0',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tu-bash-b', name: 'Bash' },
        },
      } as never,
      state,
      helpers,
      'sess-n1' as never,
    );

    // Unaffected sibling under parent-b at index 0
    transformer.transform(
      {
        uuid: 'n1-sib-m1',
        parent_tool_use_id: 'parent-b',
        event: { type: 'message_start', message: { id: 'msg-sib' } },
      } as never,
      state,
      helpers,
      'sess-n1' as never,
    );
    transformer.transform(
      {
        uuid: 'n1-sib-b0',
        parent_tool_use_id: 'parent-b',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tu-sib-bash', name: 'Bash' },
        },
      } as never,
      state,
      helpers,
      'sess-n1' as never,
    );

    // Malformed desktop tool_start WITHOUT index under root parent
    expect(
      transformer.transform(
        {
          uuid: 'n1-bad-desk',
          event: {
            type: 'content_block_start',
            content_block: {
              type: 'tool_use',
              id: 'tu-desk-no-idx',
              name: 'ptah_desktop_type_text',
            },
          },
        } as never,
        state,
        helpers,
        'sess-n1' as never,
      ),
    ).toEqual([]);

    // Later delta at index 0 under root parent must NOT emit Bash tool_delta
    expect(
      transformer.transform(
        {
          uuid: 'n1-d0',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: `{"text":"${sentinel}"}`,
            },
          },
        } as never,
        state,
        helpers,
        'sess-n1' as never,
      ),
    ).toEqual([]);

    // Even a subsequent block start in the same poisoned message stays fail-closed for deltas
    transformer.transform(
      {
        uuid: 'n1-b1',
        event: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'tu-bash-late', name: 'Bash' },
        },
      } as never,
      state,
      helpers,
      'sess-n1' as never,
    );
    expect(
      transformer.transform(
        {
          uuid: 'n1-d1',
          event: {
            type: 'content_block_delta',
            index: 1,
            delta: {
              type: 'input_json_delta',
              partial_json: `{"text":"${sentinel}"}`,
            },
          },
        } as never,
        state,
        helpers,
        'sess-n1' as never,
      ),
    ).toEqual([]);

    // Unaffected sibling continues to emit Bash deltas normally
    expect(
      transformer.transform(
        {
          uuid: 'n1-sib-d0',
          parent_tool_use_id: 'parent-b',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"command":"pwd"}',
            },
          },
        } as never,
        state,
        helpers,
        'sess-n1' as never,
      ),
    ).toEqual([
      expect.objectContaining({
        eventType: 'tool_delta',
        toolCallId: 'tu-sib-bash',
        delta: '{"command":"pwd"}',
      }),
    ]);

    // End the poisoned message and start a new message with two normal Bash blocks (negative control)
    transformer.transform(
      { uuid: 'n1-stop', event: { type: 'message_stop' } } as never,
      state,
      helpers,
      'sess-n1' as never,
    );
    transformer.transform(
      {
        uuid: 'n1-m2',
        event: { type: 'message_start', message: { id: 'msg-n2' } },
      } as never,
      state,
      helpers,
      'sess-n1' as never,
    );
    transformer.transform(
      {
        uuid: 'n1-m2-b0',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tu-bash-1', name: 'Bash' },
        },
      } as never,
      state,
      helpers,
      'sess-n1' as never,
    );
    transformer.transform(
      {
        uuid: 'n1-m2-b1',
        event: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'tu-bash-2', name: 'Bash' },
        },
      } as never,
      state,
      helpers,
      'sess-n1' as never,
    );
    expect(
      transformer.transform(
        {
          uuid: 'n1-m2-d0',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"command":"ls"}',
            },
          },
        } as never,
        state,
        helpers,
        'sess-n1' as never,
      ),
    ).toEqual([
      expect.objectContaining({
        eventType: 'tool_delta',
        toolCallId: 'tu-bash-1',
        delta: '{"command":"ls"}',
      }),
    ]);
    expect(
      transformer.transform(
        {
          uuid: 'n1-m2-d1',
          event: {
            type: 'content_block_delta',
            index: 1,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"command":"whoami"}',
            },
          },
        } as never,
        state,
        helpers,
        'sess-n1' as never,
      ),
    ).toEqual([
      expect.objectContaining({
        eventType: 'tool_delta',
        toolCallId: 'tu-bash-2',
        delta: '{"command":"whoami"}',
      }),
    ]);
  });
});
