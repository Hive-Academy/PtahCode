import 'reflect-metadata';
import { attributeProviderToolResults, UserMessageTransformer } from './user-message.transformer';
import { FalseCancellationGuard } from '../helpers/session-lifecycle/false-cancellation-guard';
import type { SDKUserMessage } from '../types/sdk-types/claude-sdk.types';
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
      get: jest.fn().mockReturnValue(undefined),
      hasHeldUnboundStarts: jest.fn().mockReturnValue(false),
      bindHeldStartToToolCall: jest.fn().mockReturnValue('no-held-start'),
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

describe('UserMessageTransformer', () => {
  let transformer: UserMessageTransformer;
  let state: jest.Mocked<TransformerState>;
  let helpers: jest.Mocked<TransformerHelpers>;

  beforeEach(() => {
    transformer = new UserMessageTransformer();
    state = makeState();
    helpers = makeHelpers();
  });

  it('replaces exact stock cancellation copy on the correlated live root tool only', () => {
    const stock = "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.";
    const content = [
      { type: 'tool_result', tool_use_id: 'owned', is_error: true, content: stock },
      { type: 'tool_result', tool_use_id: 'unrelated', is_error: true, content: stock },
      { type: 'tool_result', tool_use_id: 'owned', is_error: true, content: `Prefix: ${stock}` },
    ];
    const frame = { parent_tool_use_id: null, message: { content } };
    expect(transformer.transform(frame as never, state, helpers)[0]).toMatchObject({ output: stock });

    const explanation = 'The provider input channel closed. Ptah ended the affected turn for recovery.';
    attributeProviderToolResults(frame as never, new Set(['owned']), explanation);
    expect(transformer.transform(frame as never, state, helpers)).toEqual([
      expect.objectContaining({ output: explanation }),
      expect.objectContaining({ output: stock }),
      expect.objectContaining({ output: `Prefix: ${stock}` }),
    ]);
    expect(content[0].content).toBe(stock);
    expect(transformer.transform({ ...frame } as never, state, helpers)[0]).toMatchObject({ output: stock });
  });

  it('renders live Shape A during host shutdown with shutdown text', () => {
    const stock = "The user doesn't want to take this action right now. STOP.";
    const frame = {
      type: 'user',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_result', tool_use_id: 'tool', is_error: true, content: stock }] },
    } as SDKUserMessage;
    const guard = new FalseCancellationGuard({ debug: jest.fn(), info: jest.fn() }, Date.now);
    const query = { tabId: 'tab', realSessionId: null, yieldSequence: 1 };
    guard.recordAbort(query, 'tab', 'host.shutdown', 'host-shutdown');
    guard.observe(query, frame);

    expect(transformer.transform(frame, state, helpers)[0]).toMatchObject({
      output: 'The tool call stopped because the app was shutting down.',
    });
  });

  it('extracts tool_result blocks and returns them without text events', () => {
    const msg = {
      uuid: 'u-1',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tool-1',
            content: 'output',
            is_error: false,
          },
        ],
      },
    } as never;

    const events = transformer.transform(
      msg,
      state,
      helpers,
      'sess-1' as never,
    );

    expect(events).toHaveLength(1);
    expect(events[0].eventType).toBe('tool_result');
    expect((events[0] as { toolCallId: string }).toolCallId).toBe('tool-1');
  });

  it('emits background_agent_started when tool_result matches a tracked background task', () => {
    state.hasBackgroundTaskToolUseId.mockReturnValue(true);
    const msg = {
      uuid: 'u-2',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tool-bg-2',
            content: 'started\noutput_file: /tmp/x.log\n',
            is_error: false,
          },
        ],
      },
    } as never;

    const events = transformer.transform(msg, state, helpers);
    expect(state.removeBackgroundTaskToolUseId).toHaveBeenCalledWith(
      'tool-bg-2',
    );
    expect(events.some((e) => e.eventType === 'background_agent_started')).toBe(
      true,
    );
  });

  it('reads agentId from the placeholder when SubagentStart has not registered it yet', () => {
    state.hasBackgroundTaskToolUseId.mockReturnValue(true);
    const msg = {
      uuid: 'u-2b',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tool-bg-3',
            content:
              'Async agent launched successfully.\nagentId: a26543235eb9de974 (internal ID)\noutput_file: /tmp/y.log\n',
            is_error: false,
          },
        ],
      },
    } as never;

    const events = transformer.transform(msg, state, helpers);
    const started = events.find(
      (e) => e.eventType === 'background_agent_started',
    ) as { agentId?: string; outputFilePath?: string } | undefined;
    expect(started?.agentId).toBe('a26543235eb9de974');
    expect(started?.outputFilePath).toBe('/tmp/y.log');
  });

  it('emits message_start + text_delta + message_complete for a string text message', () => {
    const msg = {
      uuid: 'u-3',
      message: { content: 'hello world' },
    } as never;

    const events = transformer.transform(
      msg,
      state,
      helpers,
      'sess-3' as never,
    );
    expect(events.map((e) => e.eventType)).toEqual([
      'message_start',
      'text_delta',
      'message_complete',
    ]);
    expect((events[1] as { delta: string }).delta).toBe('hello world');
  });

  it('skips the SDK interrupt sentinel message (string content)', () => {
    const msg = {
      uuid: 'u-int-1',
      message: { content: '[Request interrupted by user]' },
    } as never;
    const events = transformer.transform(msg, state, helpers);
    expect(events).toEqual([]);
  });

  it('skips the SDK interrupt sentinel message (text block content)', () => {
    const msg = {
      uuid: 'u-int-2',
      message: {
        content: [{ type: 'text', text: '[Request interrupted by user]' }],
      },
    } as never;
    const events = transformer.transform(msg, state, helpers);
    expect(events).toEqual([]);
  });

  it('skips empty user messages (no text, no tool_result)', () => {
    const msg = {
      uuid: 'u-4',
      message: { content: '   ' },
    } as never;
    const events = transformer.transform(msg, state, helpers);
    expect(events).toEqual([]);
  });

  it('concatenates text blocks with newlines and includes parentToolUseId', () => {
    const msg = {
      uuid: 'u-5',
      parent_tool_use_id: 'parent-tool',
      message: {
        content: [
          { type: 'text', text: 'line1' },
          { type: 'text', text: 'line2' },
        ],
      },
    } as never;
    const events = transformer.transform(msg, state, helpers);
    expect((events[1] as { delta: string }).delta).toBe('line1\nline2');
    expect((events[0] as { parentToolUseId?: string }).parentToolUseId).toBe(
      'parent-tool',
    );
  });
  it('stamps the inbound peer label onto message_start only when one is given', () => {
    const msg = {
      uuid: 'u-peer-1',
      message: { content: 'status please' },
    } as never;

    const labelled = transformer.transform(msg, state, helpers, undefined, {
      label: 'reviewer',
    });
    expect(labelled[0]).toMatchObject({
      eventType: 'message_start',
      inboundPeer: { label: 'reviewer' },
    });
    // The label belongs to the message, not to each event.
    expect(labelled[1]).not.toHaveProperty('inboundPeer');

    const plain = transformer.transform(msg, state, helpers);
    expect(plain[0]).not.toHaveProperty('inboundPeer');
  });

  it('stamps ordering and client identity only on message_start', () => {
    const msg = { uuid: 'u-order-1', message: { content: 'status please' } } as never;
    const peer = transformer.transform(msg, state, helpers, undefined, {
      label: 'reviewer', beforeClientMessageId: 'Q',
    });
    expect(peer[0]).toMatchObject({ inboundPeer: { label: 'reviewer', beforeClientMessageId: 'Q' } });
    expect(peer[1]).not.toHaveProperty('inboundPeer');
    const human = transformer.transform(msg, state, helpers, undefined, undefined, 'P');
    expect(human[0]).toMatchObject({ clientMessageId: 'P' });
    expect(human[1]).not.toHaveProperty('clientMessageId');
    expect(transformer.transform(msg, state, helpers)[0]).not.toHaveProperty('clientMessageId');
  });
});
