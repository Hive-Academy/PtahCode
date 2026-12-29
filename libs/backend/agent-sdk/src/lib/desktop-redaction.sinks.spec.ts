import 'reflect-metadata';
import {
  DESKTOP_REDACTED_TEXT,
  MESSAGE_TYPES,
  SessionId,
  findModelPricing,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type {
  Logger,
  SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import { SdkMessageTransformer } from './sdk-message-transformer';
import { LiveUsageTracker } from './helpers/live-usage-tracker';
import { SessionTurnStateRegistry } from './helpers/session-turn-state.registry';
import { CompactionBoundaryGenerationRegistry } from './helpers/compaction-boundary-generation-registry';
import { SubagentStopNotices } from './helpers/compaction/subagent-stop-notices';
import { HistoryEventFactory } from './helpers/history/history-event-factory';
import { AgentCorrelationService } from './helpers/history/agent-correlation.service';
import { SessionReplayService } from './helpers/history/session-replay.service';
import { PostToolUseCallbackRegistry } from './helpers/post-tool-use-callback-registry';
import { PostToolUseHookHandler } from './helpers/post-tool-use-hook-handler';
import { ToolFailureCallbackRegistry } from './helpers/tool-failure-callback-registry';
import { ToolFailureHookHandler } from './helpers/tool-failure-hook-handler';
import { sanitizeToolInput } from './permission/permission-description';
import { SdkPermissionHandler } from './sdk-permission-handler';
import type {
  PostToolUseHookInput,
  PostToolUseFailureHookInput,
  SDKAssistantMessage,
  SDKPartialAssistantMessage,
} from './types/sdk-types/claude-sdk.types';

const SENTINEL = 'SENTINEL-hunter2-xyz';
const SESSION_ID = '11111111-2222-4333-8444-555555555555';

function makeTransformer(): {
  transformer: SdkMessageTransformer;
  logger: ReturnType<typeof createMockLogger>;
} {
  const logger = createMockLogger();
  const subagentRegistry = {
    pruneSession: jest.fn(),
    markPendingBackground: jest.fn(),
    markPendingTeammateName: jest.fn(),
    setTaskId: jest.fn(),
    reconcileBackground: jest.fn(),
    get: jest.fn().mockReturnValue(undefined),
    hasHeldUnboundStarts: jest.fn().mockReturnValue(false),
    bindHeldStartToToolCall: jest.fn().mockReturnValue('no-held-start'),
  } as unknown as SubagentRegistryService;
  const modelResolver = {
    resolveForPricing: jest.fn((m: string) => m),
    isSubscriptionCovered: jest.fn().mockReturnValue(false),
    resolveForCost: jest.fn((m: string) => ({
      modelId: m,
      pricing: findModelPricing(m),
      subscriptionCovered: false,
    })),
  };
  const sessionLifecycle = {
    getActiveSessionIds: jest.fn().mockReturnValue([SESSION_ID]),
    find: jest.fn().mockReturnValue(undefined),
  };
  const transformer = new SdkMessageTransformer(
    logger as unknown as Logger,
    subagentRegistry,
    modelResolver as never,
    sessionLifecycle as never,
    new LiveUsageTracker(),
    new SessionTurnStateRegistry(),
    new CompactionBoundaryGenerationRegistry(),
    new SubagentStopNotices(),
  );
  return { transformer, logger };
}

describe('Desktop control redaction across agent-sdk sinks', () => {
  it('redacts typed text and single-char keys in AssistantMessageTransformer and StreamEventTransformer (including tool_delta)', () => {
    const { transformer, logger } = makeTransformer();

    const streamStart: SDKPartialAssistantMessage = {
      type: 'stream_event',
      uuid: 'stream-1',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      event: {
        type: 'message_start',
        message: { id: 'msg-1', model: 'claude-sonnet-4-6' },
      },
    } as never;
    const blockStartType: SDKPartialAssistantMessage = {
      type: 'stream_event',
      uuid: 'stream-2',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: 'tu-type-1',
          name: 'mcp__ptah__ptah_desktop_type_text',
        },
      },
    } as never;
    const deltaType1: SDKPartialAssistantMessage = {
      type: 'stream_event',
      uuid: 'stream-3',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"text":"SENTINEL' },
      },
    } as never;
    const deltaType2: SDKPartialAssistantMessage = {
      type: 'stream_event',
      uuid: 'stream-4',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '-hunter2-xyz"}' },
      },
    } as never;
    const blockStartBash: SDKPartialAssistantMessage = {
      type: 'stream_event',
      uuid: 'stream-5',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      event: {
        type: 'content_block_start',
        index: 1,
        content_block: {
          type: 'tool_use',
          id: 'tu-bash-1',
          name: 'Bash',
        },
      },
    } as never;
    const deltaBash: SDKPartialAssistantMessage = {
      type: 'stream_event',
      uuid: 'stream-6',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 1,
        delta: {
          type: 'input_json_delta',
          partial_json: '{"command":"echo ok"}',
        },
      },
    } as never;

    const streamEvents = [
      ...transformer.transform(streamStart, SessionId.from(SESSION_ID)),
      ...transformer.transform(blockStartType, SessionId.from(SESSION_ID)),
      ...transformer.transform(deltaType1, SessionId.from(SESSION_ID)),
      ...transformer.transform(deltaType2, SessionId.from(SESSION_ID)),
      ...transformer.transform(blockStartBash, SessionId.from(SESSION_ID)),
      ...transformer.transform(deltaBash, SessionId.from(SESSION_ID)),
    ];

    const streamDump = JSON.stringify(streamEvents);
    expect(streamDump).not.toContain(SENTINEL);
    expect(streamDump).not.toContain('SENTINEL');
    expect(streamDump).not.toContain('hunter2');
    expect(
      streamEvents.filter(
        (e) => e.eventType === 'tool_delta' && e.toolCallId === 'tu-type-1',
      ),
    ).toHaveLength(0);
    expect(
      streamEvents.find(
        (e) => e.eventType === 'tool_start' && e.toolCallId === 'tu-type-1',
      ),
    ).toMatchObject({
      toolInput: { redacted: DESKTOP_REDACTED_TEXT },
    });
    expect(
      streamEvents.find(
        (e) => e.eventType === 'tool_delta' && e.toolCallId === 'tu-bash-1',
      ),
    ).toMatchObject({ delta: '{"command":"echo ok"}' });

    const assistantMsg: SDKAssistantMessage = {
      type: 'assistant',
      uuid: 'asst-1',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      message: {
        id: 'msg-1',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [
          {
            type: 'tool_use',
            id: 'tu-type-1',
            name: 'mcp__ptah__ptah_desktop_type_text',
            input: { text: SENTINEL },
          },
          {
            type: 'tool_use',
            id: 'tu-keys-1',
            name: 'ptah_desktop_press_keys',
            input: { keys: ['Control', 'a', 'Enter'] },
          },
          {
            type: 'tool_use',
            id: 'tu-bash-2',
            name: 'Bash',
            input: { command: 'ls -la' },
          },
        ],
      },
    } as never;

    const assistantEvents = transformer.transform(
      assistantMsg,
      SessionId.from(SESSION_ID),
    );
    const assistantDump = JSON.stringify(assistantEvents);
    expect(assistantDump).not.toContain(SENTINEL);
    expect(assistantDump).toContain(DESKTOP_REDACTED_TEXT);
    expect(assistantDump).not.toContain('Control');
    expect(assistantDump).toContain('ls -la');

    const keysStart = assistantEvents.find(
      (e) => e.eventType === 'tool_start' && e.toolCallId === 'tu-keys-1',
    );
    expect(keysStart).toMatchObject({
      toolInput: { keys: DESKTOP_REDACTED_TEXT },
    });

    // Force malformed, non-object, unsupported, and unknown-message warnings + throwing getter error log
    const throwingBlock = { type: 'tool_use', id: 'tu-throw', name: 'Bash' };
    Object.defineProperty(throwingBlock, 'input', {
      enumerable: true,
      get() {
        throw new Error(`getter boom ${SENTINEL}`);
      },
    });
    transformer.transform(
      {
        type: 'assistant',
        uuid: 'asst-warn',
        session_id: SESSION_ID,
        parent_tool_use_id: null,
        message: {
          id: 'msg-warn',
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [
            { name: 'ptah_desktop_type_text', input: { text: SENTINEL } },
            {
              type: 'tool_use',
              id: 'tu-bad-in',
              name: 'ptah_desktop_type_text',
              input: SENTINEL,
            },
            { type: SENTINEL, payload: { text: SENTINEL } },
            { type: 'custom_unknown_block', payload: { text: SENTINEL } },
          ],
        },
      } as never,
      SessionId.from(SESSION_ID),
    );
    transformer.transform(
      {
        type: 'assistant',
        uuid: 'asst-throw',
        session_id: SESSION_ID,
        parent_tool_use_id: null,
        message: {
          id: 'msg-throw',
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [throwingBlock],
        },
      } as never,
      SessionId.from(SESSION_ID),
    );
    const sentinelErr = new Error('boom');
    sentinelErr.name = `Err_${SENTINEL}`;
    const throwingMsg = {
      type: 'assistant',
      uuid: 'asst-throw-name',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
    };
    Object.defineProperty(throwingMsg, 'message', {
      enumerable: true,
      get() {
        throw sentinelErr;
      },
    });
    transformer.transform(throwingMsg as never, SessionId.from(SESSION_ID));
    transformer.transform(
      {
        type: `unknown_${SENTINEL}`,
        subtype: `sub_${SENTINEL}`,
        uuid: `uuid_${SENTINEL}`,
        session_id: SESSION_ID,
        secret: SENTINEL,
      } as never,
      SessionId.from(SESSION_ID),
    );
    transformer.transform(
      {
        type: 'stream_event',
        uuid: 'stream-unknown-ev',
        session_id: SESSION_ID,
        parent_tool_use_id: null,
        event: {
          type: `ev_${SENTINEL}`,
          error: { type: `err_${SENTINEL}` },
        },
      } as never,
      SessionId.from(SESSION_ID),
    );
    transformer.transform(
      {
        type: 'stream_event',
        uuid: 'stream-err-ev',
        session_id: SESSION_ID,
        parent_tool_use_id: null,
        event: {
          type: 'error',
          error: { type: `err_${SENTINEL}` },
        },
      } as never,
      SessionId.from(SESSION_ID),
    );
    transformer.transform(
      {
        type: 'stream_event',
        uuid: 'stream-msg-for-delta',
        session_id: SESSION_ID,
        parent_tool_use_id: null,
        event: {
          type: 'message_start',
          message: { id: 'msg-bad-delta', model: 'claude-sonnet-4-6' },
        },
      } as never,
      SessionId.from(SESSION_ID),
    );
    transformer.transform(
      {
        type: 'stream_event',
        uuid: 'stream-bad-delta',
        session_id: SESSION_ID,
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: `delta_${SENTINEL}` },
        },
      } as never,
      SessionId.from(SESSION_ID),
    );
    expect(logger.warn).toHaveBeenCalledTimes(5);
    expect(logger.error).toHaveBeenCalledTimes(3);
    const logDump = JSON.stringify([
      logger.debug.mock.calls,
      logger.warn.mock.calls,
      logger.error.mock.calls,
    ]);
    expect(logDump).not.toContain(SENTINEL);
    expect(logDump).toContain('MALFORMED_CONTENT_BLOCK');
    expect(logDump).toContain('TOOL_USE_NON_OBJECT_INPUT');
    expect(logDump).toContain('UNSUPPORTED_CONTENT_BLOCK');
    expect(logDump).toContain('UNKNOWN_SDK_MESSAGE');
    expect(logDump).toContain('TRANSFORM_FAILED');
    expect(logDump).toContain('STREAM_ERROR');
    expect(logDump).toContain('UNKNOWN_STREAM_EVENT');
    expect(logDump).toContain('UNKNOWN_STREAM_DELTA');
  });

  it('suppresses orphan deltas, handles interleaved tool calls, malformed JSON, and clears state on abort/reuse', () => {
    const { transformer } = makeTransformer();
    const sid = SessionId.from(SESSION_ID);

    // 1. Missing content_block_start: orphan input_json_delta must be suppressed.
    const orphanStartMsg: SDKPartialAssistantMessage = {
      type: 'stream_event',
      uuid: 's-msg',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      event: {
        type: 'message_start',
        message: { id: 'm-orphan', model: 'claude-sonnet-4-6' },
      },
    } as never;
    const orphanDelta: SDKPartialAssistantMessage = {
      type: 'stream_event',
      uuid: 's-orphan-delta',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: {
          type: 'input_json_delta',
          partial_json: `{"text":"${SENTINEL}"}`,
        },
      },
    } as never;
    const orphanEvents = [
      ...transformer.transform(orphanStartMsg, sid),
      ...transformer.transform(orphanDelta, sid),
    ];
    expect(JSON.stringify(orphanEvents)).not.toContain(SENTINEL);
    expect(
      orphanEvents.filter((e) => e.eventType === 'tool_delta'),
    ).toHaveLength(0);

    // 2. Interleaving of two tool calls (index 0 Bash, index 1 ptah_desktop_type_text) + malformed JSON.
    const interleaved = [
      ...transformer.transform(
        {
          type: 'stream_event',
          uuid: 's-i-1',
          session_id: SESSION_ID,
          parent_tool_use_id: null,
          event: {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: 'tu-bash-i', name: 'Bash' },
          },
        } as never,
        sid,
      ),
      ...transformer.transform(
        {
          type: 'stream_event',
          uuid: 's-i-2',
          session_id: SESSION_ID,
          parent_tool_use_id: null,
          event: {
            type: 'content_block_start',
            index: 1,
            content_block: {
              type: 'tool_use',
              id: 'tu-type-i',
              name: 'ptah_desktop_type_text',
            },
          },
        } as never,
        sid,
      ),
      ...transformer.transform(
        {
          type: 'stream_event',
          uuid: 's-i-3',
          session_id: SESSION_ID,
          parent_tool_use_id: null,
          event: {
            type: 'content_block_delta',
            index: 1,
            delta: {
              type: 'input_json_delta',
              partial_json: `{"text":"${SENTINEL}`,
            },
          },
        } as never,
        sid,
      ),
      ...transformer.transform(
        {
          type: 'stream_event',
          uuid: 's-i-4',
          session_id: SESSION_ID,
          parent_tool_use_id: null,
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: '{"command":"ls"}',
            },
          },
        } as never,
        sid,
      ),
    ];
    expect(JSON.stringify(interleaved)).not.toContain(SENTINEL);
    expect(interleaved.filter((e) => e.eventType === 'tool_delta')).toEqual([
      expect.objectContaining({
        toolCallId: 'tu-bash-i',
        delta: '{"command":"ls"}',
      }),
    ]);

    // 3. Clear state on abort/reset and reuse block index 0: prior tool name must not survive.
    transformer.clearStreamingState();
    const afterAbort = [
      ...transformer.transform(
        {
          type: 'stream_event',
          uuid: 's-r-1',
          session_id: SESSION_ID,
          parent_tool_use_id: null,
          event: {
            type: 'message_start',
            message: { id: 'm-reuse', model: 'claude-sonnet-4-6' },
          },
        } as never,
        sid,
      ),
      ...transformer.transform(
        {
          type: 'stream_event',
          uuid: 's-r-2',
          session_id: SESSION_ID,
          parent_tool_use_id: null,
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'input_json_delta',
              partial_json: `{"text":"${SENTINEL}"}`,
            },
          },
        } as never,
        sid,
      ),
    ];
    expect(JSON.stringify(afterAbort)).not.toContain(SENTINEL);
    expect(afterAbort.filter((e) => e.eventType === 'tool_delta')).toHaveLength(
      0,
    );
  });

  it('redacts history replay, agent tool starts, curation, and carry-over transcripts', () => {
    const logger = createMockLogger();
    const factory = new HistoryEventFactory();
    const replay = new SessionReplayService(
      logger as unknown as Logger,
      new AgentCorrelationService(logger as unknown as Logger),
      factory,
      {
        resolveForCost: (modelId: string) => ({
          modelId,
          pricing: findModelPricing(modelId),
          subscriptionCovered: false,
        }),
      } as never,
    );

    const historyEvents = replay.replayToStreamEvents(
      SESSION_ID,
      [
        {
          type: 'assistant',
          uuid: 'h-1',
          timestamp: '2026-11-07T10:00:00.000Z',
          message: {
            id: 'm-h1',
            role: 'assistant',
            model: 'claude-sonnet-4-6',
            content: [
              {
                type: 'tool_use',
                id: 'tu-h-type',
                name: 'ptah_desktop_type_text',
                input: { text: SENTINEL },
              },
              {
                type: 'tool_use',
                id: 'tu-h-keys',
                name: 'mcp__ptah__ptah_desktop_press_keys',
                input: { keys: ['Control', 'k', 'Enter'] },
              },
              {
                type: 'tool_use',
                id: 'tu-h-keys-named',
                name: 'mcp__ptah__ptah_desktop_press_keys',
                input: { keys: ['Control', 'Enter'] },
              },
              {
                type: 'tool_use',
                id: 'tu-h-bash',
                name: 'Bash',
                input: { command: 'git status' },
              },
            ],
          },
        } as never,
      ],
      [],
    );
    const replayDump = JSON.stringify(historyEvents);
    expect(replayDump).not.toContain(SENTINEL);
    expect(replayDump).toContain(DESKTOP_REDACTED_TEXT);
    expect(replayDump).toContain('Control');
    expect(replayDump).toContain('Enter');
    expect(replayDump).toContain('git status');
    expect(
      historyEvents.find(
        (e) => e.eventType === 'tool_start' && e.toolCallId === 'tu-h-keys',
      ),
    ).toMatchObject({ toolInput: { keys: DESKTOP_REDACTED_TEXT } });
    expect(
      historyEvents.find(
        (e) =>
          e.eventType === 'tool_start' && e.toolCallId === 'tu-h-keys-named',
      ),
    ).toMatchObject({ toolInput: { keys: ['Control', 'Enter'] } });

    const agentToolEvent = factory.createAgentToolStart(
      SESSION_ID,
      'm-agent',
      'tu-agent-type',
      'mcp__ptah__ptah_desktop_type_text',
      { text: SENTINEL },
      0,
      1000,
      'parent-tu',
    );
    expect(JSON.stringify(agentToolEvent)).not.toContain(SENTINEL);
    expect(agentToolEvent.toolInput).toEqual({ text: DESKTOP_REDACTED_TEXT });

    const blocks = [
      {
        type: 'tool_use',
        id: 'tu-c1',
        name: 'ptah_desktop_type_text',
        input: { text: SENTINEL },
      },
      {
        type: 'tool_result',
        tool_use_id: 'tu-c1',
        content: `echoed ${SENTINEL}`,
      },
      {
        type: 'tool_use',
        id: 'tu-c2',
        name: 'ptah_desktop_press_keys',
        input: { keys: ['Control', 's', 'Enter'] },
      },
      {
        type: 'tool_use',
        id: 'tu-c2-named',
        name: 'ptah_desktop_press_keys',
        input: { keys: ['Control', 'Enter'] },
      },
      {
        type: 'tool_use',
        id: 'tu-c3',
        name: 'Bash',
        input: { command: 'echo visible' },
      },
      {
        type: 'tool_result',
        tool_use_id: 'tu-c3',
        content: 'bash result ok',
      },
    ];
    const curationText = factory.extractContentForCuration(blocks);
    expect(curationText).not.toContain(SENTINEL);
    expect(curationText).toContain(`[tool_result] ${DESKTOP_REDACTED_TEXT}`);
    expect(curationText).toContain('[tool_result] bash result ok');
    expect(curationText).toContain('Control');
    expect(curationText).toContain('Enter');
    expect(curationText).toContain('echo visible');

    const carryOverText = factory.extractContentForCarryOver(blocks, new Map());
    expect(carryOverText).not.toContain(SENTINEL);
    expect(carryOverText).toContain('[tool: ptah_desktop_type_text]');
    expect(carryOverText).toContain('[tool: ptah_desktop_press_keys]');
    expect(carryOverText).toContain('[tool: Bash]');
    expect(carryOverText).toContain('[tool result]');
  });

  it('redacts PostToolUse and PostToolUseFailure hook fan-out payloads', async () => {
    const logger = createMockLogger();
    const postRegistry = new PostToolUseCallbackRegistry(
      logger as unknown as Logger,
    );
    const postReceived: unknown[] = [];
    postRegistry.register((payload) => {
      postReceived.push(payload);
    });
    const postHandler = new PostToolUseHookHandler(
      logger as unknown as Logger,
      postRegistry,
    );
    const postHook = postHandler.createHooks(SESSION_ID, '/ws').PostToolUse?.[0]
      .hooks[0];

    await postHook?.(
      {
        hook_event_name: 'PostToolUse',
        session_id: SESSION_ID,
        transcript_path: '/tmp/t.jsonl',
        cwd: '/ws',
        tool_name: 'mcp__ptah__ptah_desktop_type_text',
        tool_use_id: 'tu-post-1',
        tool_input: { text: SENTINEL },
        tool_response: { ok: true, echoed: SENTINEL },
      } as PostToolUseHookInput,
      'tu-post-1',
      { signal: new AbortController().signal },
    );
    await postHook?.(
      {
        hook_event_name: 'PostToolUse',
        session_id: SESSION_ID,
        transcript_path: '/tmp/t.jsonl',
        cwd: '/ws',
        tool_name: 'ptah_desktop_press_keys',
        tool_use_id: 'tu-post-2',
        tool_input: { keys: ['Control', 'p', 'Enter'] },
        tool_response: { ok: true },
      } as PostToolUseHookInput,
      'tu-post-2',
      { signal: new AbortController().signal },
    );
    await postHook?.(
      {
        hook_event_name: 'PostToolUse',
        session_id: SESSION_ID,
        transcript_path: '/tmp/t.jsonl',
        cwd: '/ws',
        tool_name: 'Bash',
        tool_use_id: 'tu-post-3',
        tool_input: { command: 'pwd' },
        tool_response: { exit_code: 0 },
      } as PostToolUseHookInput,
      'tu-post-3',
      { signal: new AbortController().signal },
    );

    expect(postReceived).toHaveLength(3);
    const postDump = JSON.stringify(postReceived);
    expect(postDump).not.toContain(SENTINEL);
    expect(postDump).toContain(DESKTOP_REDACTED_TEXT);
    expect(postDump).toContain('pwd');
    expect(postReceived[0]).toMatchObject({
      toolName: 'mcp__ptah__ptah_desktop_type_text',
      toolInput: { text: DESKTOP_REDACTED_TEXT },
      toolOutput: { ok: true },
    });
    expect(postReceived[1]).toMatchObject({
      toolName: 'ptah_desktop_press_keys',
      toolInput: { keys: DESKTOP_REDACTED_TEXT },
      toolOutput: { ok: true },
    });

    const failRegistry = new ToolFailureCallbackRegistry(
      logger as unknown as Logger,
    );
    const failReceived: unknown[] = [];
    failRegistry.register((payload) => {
      failReceived.push(payload);
    });
    const failHandler = new ToolFailureHookHandler(
      logger as unknown as Logger,
      failRegistry,
    );
    const failHook = failHandler.createHooks(SESSION_ID, '/ws')
      .PostToolUseFailure?.[0].hooks[0];

    await failHook?.(
      {
        hook_event_name: 'PostToolUseFailure',
        session_id: SESSION_ID,
        transcript_path: '/tmp/t.jsonl',
        cwd: '/ws',
        tool_name: 'ptah_desktop_type_text',
        tool_use_id: 'tu-fail-1',
        tool_input: { text: SENTINEL },
        error: `failed typing ${SENTINEL}`,
      } as PostToolUseFailureHookInput,
      'tu-fail-1',
      { signal: new AbortController().signal },
    );

    expect(failReceived).toHaveLength(1);
    const failDump = JSON.stringify(failReceived);
    expect(failDump).not.toContain(SENTINEL);
    expect(failDump).toContain(DESKTOP_REDACTED_TEXT);
    expect(failReceived[0]).toMatchObject({
      toolName: 'ptah_desktop_type_text',
      toolInput: { text: DESKTOP_REDACTED_TEXT },
      error: 'Desktop control tool failed',
    });
  });

  it('redacts permission descriptions, webview permission cards, and CLI agent permission relay payloads', async () => {
    expect(
      JSON.stringify(
        sanitizeToolInput(
          { text: SENTINEL },
          'mcp__ptah__ptah_desktop_type_text',
        ),
      ),
    ).not.toContain(SENTINEL);
    expect(
      sanitizeToolInput(
        { keys: ['Control', 'x', 'Enter'] },
        'ptah_desktop_press_keys',
      ),
    ).toEqual({ keys: DESKTOP_REDACTED_TEXT });
    expect(
      sanitizeToolInput(
        { keys: ['Control', 'Enter'] },
        'ptah_desktop_press_keys',
      ),
    ).toEqual({ keys: ['Control', 'Enter'] });
    expect(sanitizeToolInput({ command: 'ls' }, 'Bash')).toEqual({
      command: 'ls',
    });

    const logger = createMockLogger();
    const sent: Array<{ viewType: string; type: string; payload: unknown }> =
      [];
    const webviewManager = {
      sendMessage: jest.fn(
        async (viewType: string, type: string, payload: unknown) => {
          sent.push({ viewType, type, payload });
          return true;
        },
      ),
    };
    const subagentRegistry = {
      getToolCallIdByAgentId: jest.fn().mockReturnValue(null),
      getToolCallIdByName: jest.fn().mockReturnValue(null),
      get: jest.fn().mockReturnValue(undefined),
    };
    const agentOwnerLookup = {
      findAgentInfo: jest.fn().mockReturnValue({
        parentSessionId: SESSION_ID,
        startedAt: '2026-11-07T10:00:00.000Z',
        status: 'running',
      }),
    };

    const handler = new SdkPermissionHandler(
      logger as unknown as Logger,
      subagentRegistry as never,
      webviewManager as never,
      undefined,
      undefined,
      agentOwnerLookup,
    );

    const callback = handler.createCallback(
      SessionId.from(SESSION_ID),
      undefined,
      undefined,
      () => 'ask',
    );
    const ac1 = new AbortController();
    const p1 = callback(
      'mcp__ptah__ptah_desktop_type_text',
      { text: SENTINEL },
      { signal: ac1.signal, toolUseID: 'tu-perm-1', requestId: 'req-1' },
    );
    await new Promise((r) => setTimeout(r, 10));
    const chatCard = sent.find(
      (m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST,
    );
    expect(chatCard).toBeDefined();
    const cardPayload = chatCard?.payload as Record<string, unknown>;
    expect(JSON.stringify(cardPayload)).not.toContain(SENTINEL);
    expect(JSON.stringify(cardPayload)).toContain(DESKTOP_REDACTED_TEXT);
    expect(cardPayload['canAlwaysAllow']).toBe(false);
    handler.handleResponse(String(cardPayload['id']), {
      id: String(cardPayload['id']),
      decision: 'always_allow',
    });
    const res1 = await p1;
    expect(res1).toEqual({
      behavior: 'allow',
      updatedInput: { text: SENTINEL },
    });

    // Distinct second call must NOT be auto-approved by previous always_allow.
    const ac1b = new AbortController();
    const p1b = callback(
      'mcp__ptah__ptah_desktop_type_text',
      { text: `${SENTINEL}-second` },
      { signal: ac1b.signal, toolUseID: 'tu-perm-1b', requestId: 'req-1b' },
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(
      sent.filter((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST).length,
    ).toBeGreaterThanOrEqual(2);
    ac1b.abort();
    await p1b;

    const laneCallback = handler.createCallback(
      SessionId.from(SESSION_ID),
      () => 'lane-agent-1',
      undefined,
      () => 'ask',
    );
    const ac2 = new AbortController();
    const p2 = laneCallback(
      'ptah_desktop_press_keys',
      { keys: ['Control', 'z', 'Enter'] },
      { signal: ac2.signal, toolUseID: 'tu-perm-2', requestId: 'req-2' },
    );
    await new Promise((r) => setTimeout(r, 10));
    ac2.abort();
    await p2;
    const laneCard = sent.find(
      (m) => m.type === MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
    );
    expect(laneCard).toBeDefined();
    const laneDump = JSON.stringify(laneCard?.payload);
    expect(laneDump).not.toContain('"z"');
    expect(laneDump).toContain(DESKTOP_REDACTED_TEXT);
    expect(laneCard?.payload).toMatchObject({
      toolName: 'ptah_desktop_press_keys',
      toolArgs: JSON.stringify({ keys: DESKTOP_REDACTED_TEXT }),
    });

    const logDump = JSON.stringify([
      logger.debug.mock.calls,
      logger.info.mock.calls,
      logger.warn.mock.calls,
      logger.error.mock.calls,
    ]);
    expect(logDump).not.toContain(SENTINEL);
  });
});
