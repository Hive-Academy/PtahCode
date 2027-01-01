import 'reflect-metadata';
import {
  BOT_HOST_DENIED_TOOLS,
  SessionTurnStateRegistry,
  type BotTurnDispatchListener,
  type SessionEndCause,
  type SessionIdResolvedPayload,
  type StopCallback,
} from '@ptah-extension/agent-sdk';
import type { BotHostEvent } from '@ptah-extension/bots';
import type { SessionId, SessionTurnState } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockModelSettings } from '../../test-utils/mock-settings';
import type { TurnStateListener } from '../chat/streaming/chat-stream-broadcaster.service';
import {
  BotSessionHostAdapter,
  type BotSessionHostDependencies,
} from './bot-session-host.adapter';
import { BotRunAttendanceRegistry } from './bot-run-attendance.registry';

function createHarness(overrides: Partial<BotSessionHostDependencies> = {}) {
  let idResolvedCb: ((payload: SessionIdResolvedPayload) => void) | undefined;
  let sessionEndCb:
    | ((payload: {
        sessionId: string;
        workspaceRoot: string;
        cause: SessionEndCause;
      }) => void)
    | undefined;
  let turnStateCb: TurnStateListener | undefined;
  let generatingChangeCb: (() => void) | undefined;
  let dispatchCb: BotTurnDispatchListener | undefined;
  let generatingList: Array<{ sessionId: string; since: number }> = [];
  const turnStates = new Map<string, SessionTurnState>();
  // Models the registry's turn-end sequence: a real turn end advances it, a
  // snapshot re-commit (`recommit`) does not.
  let turnEndCounter = 0;
  const turnEnds = new Map<
    string,
    { sequence: number; clientMessageId: string | null; unattributed: boolean }
  >();
  const noteTurnEnd = (id: string, origin: TurnEndOriginInput = {}) => {
    turnEndCounter += 1;
    turnEnds.set(id, {
      sequence: turnEndCounter,
      clientMessageId: origin.clientMessageId ?? null,
      unattributed: origin.unattributed === true,
    });
  };

  const deps: BotSessionHostDependencies = {
    logger: createMockLogger(),
    chatSession: {
      startBotSession: jest.fn().mockResolvedValue({ success: true }),
      continueBotSession: jest.fn().mockResolvedValue({ success: true }),
    },
    sdkAdapter: {
      isSessionActive: jest.fn().mockReturnValue(true),
      interruptSession: jest.fn().mockResolvedValue(undefined),
      interruptCurrentTurn: jest.fn().mockResolvedValue(true),
    },
    activeProvider: {
      resolveActiveAuthForPath: jest.fn(() => ({
        authMethod: 'apiKey' as const,
        providerId: 'anthropic',
      })),
    },
    workspaceProviderProfileResolver: {
      resolveStoredModel: jest.fn((_ws, model) => model || 'default'),
      resolveProviderProfileForWorkspace: jest.fn().mockResolvedValue({
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
      } as never),
    },
    modelSettings: (() => {
      const s = createMockModelSettings();
      s.selectedModel.get.mockReturnValue('claude-sonnet-4-5');
      return s;
    })(),
    catalog: {
      read: jest.fn().mockResolvedValue({
        status: 'available',
        mainProviders: [],
        lanes: [],
        skills: [{ id: 'code-review' }],
        toolIds: [],
        diagnostics: [],
      }),
    },
    streamBroadcaster: {
      onTurnState: jest.fn((cb) => {
        turnStateCb = cb;
        return () => {
          turnStateCb = undefined;
        };
      }),
    },
    sessionIdResolvedEvents: {
      register: jest.fn((cb) => {
        idResolvedCb = cb;
        return () => {
          idResolvedCb = undefined;
        };
      }),
    },
    sessionEndEvents: {
      register: jest.fn((cb) => {
        sessionEndCb = cb;
        return () => {
          sessionEndCb = undefined;
        };
      }),
    },
    turnStateRegistry: {
      get: jest.fn((id: string) => turnStates.get(id)),
      generatingSessions: jest.fn(() => generatingList),
      lastTurnEnd: jest.fn((id: string) => turnEnds.get(id)),
      onGeneratingChange: jest.fn((cb) => {
        generatingChangeCb = cb;
        return () => {
          generatingChangeCb = undefined;
        };
      }),
    },
    sessionLifecycle: {
      find: jest.fn().mockReturnValue(undefined),
      onBotTurnDispatched: jest.fn((cb: BotTurnDispatchListener) => {
        dispatchCb = cb;
        return () => {
          dispatchCb = undefined;
        };
      }),
    },
    contextUsagePort: {
      getLast: jest.fn().mockReturnValue({
        totalTokens: 1500,
        maxTokens: 2000,
        source: 'sdk-getContextUsage',
      }),
    },
    historyRouter: {
      readSessionHistory: jest.fn().mockResolvedValue({
        events: [
          {
            id: 'e1',
            eventType: 'message_start',
            role: 'assistant',
            messageId: 'm1',
            timestamp: 1,
            source: 'history',
          },
          {
            id: 'e2',
            eventType: 'text_delta',
            messageId: 'm1',
            blockIndex: 0,
            delta: 'Full summary ',
            timestamp: 2,
            source: 'history',
          },
          {
            id: 'e3',
            eventType: 'text_delta',
            messageId: 'm1',
            blockIndex: 0,
            delta: 'across chunks.',
            timestamp: 3,
            source: 'history',
          },
        ],
        stats: null,
      }),
    },
    ...overrides,
  };

  return {
    adapter: new BotSessionHostAdapter(deps),
    deps,
    emitIdResolved: (tabId: string, realSessionId: string) =>
      idResolvedCb?.({
        tabId,
        realSessionId,
        isNewSession: true,
        timestamp: 1,
      }),
    emitSessionEnd: (sessionId: string, cause: SessionEndCause = 'user-stop') =>
      sessionEndCb?.({ sessionId, workspaceRoot: '/ws', cause }),
    emitTurnState: (
      tabId: string,
      sessionId: string | undefined,
      state: SessionTurnState,
      options: { recommit?: boolean; origin?: TurnEndOriginInput } = {},
    ) => {
      turnStates.set(sessionId ?? tabId, state);
      if (state.phase !== 'generating' && !options.recommit) {
        noteTurnEnd(sessionId ?? tabId, options.origin);
      }
      turnStateCb?.({
        tabId,
        sessionId,
        event: {
          ...state,
          id: 'ts-1',
          eventType: 'turn_state',
          messageId: `turn-state-${sessionId ?? tabId}`,
          source: 'stream',
        },
      });
    },
    /** The stream hands an admitted bot turn of `botRunId` to the SDK. */
    emitDispatch: (
      sessionId: string,
      botRunId: string,
      realSessionId: string | null = sessionId,
      tabId = 'tab-1',
      previousEndRetirementId: string | null = null,
    ) =>
      dispatchCb?.({
        sessionId,
        tabId,
        realSessionId,
        botRunId,
        previousEndRetirementId,
      }),
    seedTurnState: (sessionId: string, state: SessionTurnState) => {
      turnStates.set(sessionId, state);
    },
    clearTurnState: (sessionId: string) => {
      turnStates.delete(sessionId);
    },
    setGenerating: (
      ids: string[],
      settled?: {
        id: string;
        state: SessionTurnState;
        origin?: TurnEndOriginInput;
      },
    ) => {
      if (settled) {
        turnStates.set(settled.id, settled.state);
        noteTurnEnd(settled.id, settled.origin);
      }
      generatingList = ids.map((sessionId) => ({ sessionId, since: 100 }));
      generatingChangeCb?.();
    },
  };
}

/** What a turn end's caller knew about the turn, as the registry records it. */
interface TurnEndOriginInput {
  readonly clientMessageId?: string;
  readonly unattributed?: boolean;
}

describe('BotSessionHostAdapter', () => {
  it('resolves default runtime on claude-sdk provider with hostDeny', async () => {
    const { adapter } = createHarness();
    const res = await adapter.resolve({
      botId: 'bot-1',
      workspaceRoot: '/ws',
      runtime: { kind: 'default' },
      skills: [],
    });

    expect(res).toEqual({
      ok: true,
      runtime: 'claude-sdk',
      providerId: 'anthropic',
      model: 'claude-sonnet-4-5',
      hostDeny: [...BOT_HOST_DENIED_TOOLS],
    });
  });

  it('refuses lane runtimes and mismatched main providers with visible reasons', async () => {
    const { adapter } = createHarness();

    const laneRes = await adapter.resolve({
      botId: 'bot-1',
      workspaceRoot: '/ws',
      runtime: { kind: 'lane', target: { kind: 'system', cli: 'codex' } },
      skills: [],
    });
    expect(laneRes).toEqual({
      ok: false,
      code: 'BOT_RUNTIME_UNSUPPORTED',
      reason: expect.stringMatching(/lane/i),
    });

    const mismatchRes = await adapter.resolve({
      botId: 'bot-1',
      workspaceRoot: '/ws',
      runtime: {
        kind: 'main',
        providerId: 'zai',
        model: 'glm-4.7',
      },
      skills: [],
    });
    expect(mismatchRes).toEqual({
      ok: false,
      code: 'BOT_RUNTIME_UNSUPPORTED',
      reason: expect.stringContaining('zai'),
    });

    const codexWorkspace = createHarness({
      activeProvider: {
        resolveActiveAuthForPath: jest.fn(() => ({
          authMethod: 'apiKey' as const,
          providerId: 'openai-codex',
        })),
      },
    });
    const nonSdkRes = await codexWorkspace.adapter.resolve({
      botId: 'bot-1',
      workspaceRoot: '/ws',
      runtime: { kind: 'default' },
      skills: [],
    });
    expect(nonSdkRes).toEqual({
      ok: false,
      code: 'BOT_RUNTIME_UNSUPPORTED',
      reason: expect.stringContaining('claude-sdk'),
    });
  });

  it('refuses missing skills or unavailable models with BOT_RESOURCE_MISSING', async () => {
    const { adapter } = createHarness({
      catalog: {
        read: jest.fn().mockResolvedValue({
          status: 'available',
          mainProviders: [],
          lanes: [],
          skills: [],
          toolIds: [],
          diagnostics: [
            {
              code: 'SKILL_UNRESOLVED',
              field: 'skills',
              message: 'Selected skill is unavailable.',
              severity: 'warning',
            },
          ],
        }),
      },
    });

    const res = await adapter.resolve({
      botId: 'bot-1',
      workspaceRoot: '/ws',
      runtime: { kind: 'default' },
      skills: [{ id: 'missing-skill' }],
    });
    expect(res).toEqual({
      ok: false,
      code: 'BOT_RESOURCE_MISSING',
      reason: 'Selected skill is unavailable.',
    });
  });

  it('uses interruptCurrentTurn for interruptTurn (never endSession/interruptSession) and interruptSession for retireForRevision/end', async () => {
    const { adapter, deps } = createHarness();

    await expect(adapter.interruptTurn('sdk-1')).resolves.toBe(true);
    expect(deps.sdkAdapter.interruptCurrentTurn).toHaveBeenCalledWith(
      'sdk-1' as SessionId,
      'user-stop',
    );
    expect(deps.sdkAdapter.interruptSession).not.toHaveBeenCalled();

    await adapter.retireForRevision('tab-1', 'sdk-1');
    expect(deps.sdkAdapter.interruptSession).toHaveBeenCalledWith(
      'sdk-1' as SessionId,
      'config-reinit',
    );

    await adapter.end('sdk-1');
    expect(deps.sdkAdapter.interruptSession).toHaveBeenCalledWith(
      'sdk-1' as SessionId,
      'parent-stop',
    );
  });

  it('emits session-bound, turn-settled (completed/failed/aborted), and session-ended events without duplicates', () => {
    const h = createHarness();
    const events: BotHostEvent[] = [];
    const unsub = h.adapter.subscribe((e) => events.push(e));

    h.emitIdResolved('tab-1', 'sdk-1');
    h.emitTurnState('tab-1', 'sdk-1', {
      phase: 'idle',
      revision: 2,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'completed',
      timestamp: 10,
    });
    // Duplicate revision via generating change should not re-emit.
    h.setGenerating(['sdk-1']);
    h.setGenerating([], {
      id: 'sdk-1',
      state: {
        phase: 'idle',
        revision: 2,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'completed',
        timestamp: 10,
      },
    });
    // Failed turn with prompt_too_long
    h.emitTurnState('tab-1', 'sdk-1', {
      phase: 'failed',
      revision: 3,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'prompt_too_long',
      error: 'invalid_request',
      timestamp: 20,
    });
    // Aborted turn via generating registry alone
    h.setGenerating(['sdk-2']);
    h.setGenerating([], {
      id: 'sdk-2',
      state: {
        phase: 'idle',
        revision: 4,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'aborted_streaming',
        stopCause: 'user-stop',
        timestamp: 30,
      },
    });
    h.emitSessionEnd('sdk-1', 'stream-exit');
    unsub();

    expect(events).toEqual([
      { type: 'session-bound', tabId: 'tab-1', sessionId: 'sdk-1' },
      {
        type: 'turn-settled',
        tabId: 'tab-1',
        sessionId: 'sdk-1',
        outcome: 'completed',
        contextUsage: { usedTokens: 1500, limitTokens: 2000 },
      },
      {
        type: 'turn-settled',
        tabId: 'tab-1',
        sessionId: 'sdk-1',
        outcome: 'failed',
        errorCode: 'PROVIDER_SESSION_RUNTIME_FAILED',
        error: 'invalid_request',
        promptTooLong: true,
        contextUsage: { usedTokens: 1500, limitTokens: 2000 },
      },
      {
        type: 'turn-settled',
        sessionId: 'sdk-2',
        outcome: 'stopped',
        contextUsage: { usedTokens: 1500, limitTokens: 2000 },
      },
      {
        type: 'session-ended',
        sessionId: 'sdk-1',
        reason: 'stream-exit',
        errorCode: 'SESSION_ENDED',
      },
    ]);
  });

  it('classifies aborted_tools without stopCause as interrupted across both event sources while preserving user-stop, completed, and failed outcomes', () => {
    const h = createHarness();
    const events: BotHostEvent[] = [];
    const unsub = h.adapter.subscribe((e) => events.push(e));

    // 1) streamBroadcaster.onTurnState: aborted_tools without stopCause -> interrupted
    h.emitTurnState('tab-1', 'sdk-stream-abort', {
      phase: 'idle',
      revision: 1,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'aborted_tools',
      timestamp: 10,
    });

    // 2) turnStateRegistry.onGeneratingChange: aborted_tools without stopCause -> interrupted
    h.setGenerating(['sdk-reg-abort']);
    h.setGenerating([], {
      id: 'sdk-reg-abort',
      state: {
        phase: 'idle',
        revision: 1,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'aborted_tools',
        timestamp: 20,
      },
    });

    // 3) streamBroadcaster.onTurnState: aborted_tools with user-stop -> stopped
    h.emitTurnState('tab-2', 'sdk-stream-stop', {
      phase: 'idle',
      revision: 1,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'aborted_tools',
      stopCause: 'user-stop',
      timestamp: 30,
    });

    // 4) turnStateRegistry.onGeneratingChange: aborted_tools with user-stop -> stopped
    h.setGenerating(['sdk-reg-stop']);
    h.setGenerating([], {
      id: 'sdk-reg-stop',
      state: {
        phase: 'idle',
        revision: 1,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'aborted_tools',
        stopCause: 'user-stop',
        timestamp: 40,
      },
    });

    // 5) Normal completion stays completed
    h.emitTurnState('tab-3', 'sdk-completed', {
      phase: 'idle',
      revision: 1,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'completed',
      timestamp: 50,
    });

    // 6) Failed phase stays failed (even if stopCause or aborted_tools is present)
    h.emitTurnState('tab-4', 'sdk-failed', {
      phase: 'failed',
      revision: 1,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'aborted_tools',
      stopCause: 'user-stop',
      error: 'server_error',
      timestamp: 60,
    });

    unsub();

    expect(events).toEqual([
      {
        type: 'turn-settled',
        tabId: 'tab-1',
        sessionId: 'sdk-stream-abort',
        outcome: 'interrupted',
        errorCode: 'SESSION_ENDED',
        contextUsage: { usedTokens: 1500, limitTokens: 2000 },
      },
      {
        type: 'turn-settled',
        sessionId: 'sdk-reg-abort',
        outcome: 'interrupted',
        errorCode: 'SESSION_ENDED',
        contextUsage: { usedTokens: 1500, limitTokens: 2000 },
      },
      {
        type: 'turn-settled',
        tabId: 'tab-2',
        sessionId: 'sdk-stream-stop',
        outcome: 'stopped',
        contextUsage: { usedTokens: 1500, limitTokens: 2000 },
      },
      {
        type: 'turn-settled',
        sessionId: 'sdk-reg-stop',
        outcome: 'stopped',
        contextUsage: { usedTokens: 1500, limitTokens: 2000 },
      },
      {
        type: 'turn-settled',
        tabId: 'tab-3',
        sessionId: 'sdk-completed',
        outcome: 'completed',
        contextUsage: { usedTokens: 1500, limitTokens: 2000 },
      },
      {
        type: 'turn-settled',
        tabId: 'tab-4',
        sessionId: 'sdk-failed',
        outcome: 'failed',
        errorCode: 'PROVIDER_SESSION_RUNTIME_FAILED',
        error: 'server_error',
        contextUsage: { usedTokens: 1500, limitTokens: 2000 },
      },
    ]);
  });

  it('summarizes by sending a prompt, waiting for turn settlement, and reading full text from history', async () => {
    const h = createHarness();
    (h.deps.chatSession.continueBotSession as jest.Mock).mockImplementation(
      async () => {
        queueMicrotask(() => {
          h.emitDispatch('sdk-1', 'run-summary-1');
          h.emitTurnState('tab-1', 'sdk-1', {
            phase: 'generating',
            revision: 4,
            backgroundTasks: [],
            sessionCrons: [],
            terminalReason: null,
            timestamp: 40,
          });
          h.emitTurnState('tab-1', 'sdk-1', {
            phase: 'idle',
            revision: 5,
            backgroundTasks: [],
            sessionCrons: [],
            terminalReason: 'completed',
            lastAssistantMessage: 'Truncated',
            timestamp: 50,
          });
        });
        return { success: true };
      },
    );

    const res = await h.adapter.summarize({
      botId: 'bot-1',
      botName: 'Reviewer',
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-summary-1',
      prompt: 'Summarize state',
      systemPrompt: 'sys',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'deny',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
          noTools: true,
        },
      },
      maxChars: 8000,
      timeoutMs: 5000,
    });

    expect(h.deps.chatSession.continueBotSession).toHaveBeenCalledWith(
      expect.objectContaining({
        clientMessageId: 'run-summary-1',
        botRunId: 'run-summary-1',
        permissionLevel: 'ask',
        noTools: true,
      }),
    );
    expect(res).toEqual({
      ok: true,
      text: 'Full summary across chunks.',
    });
  });

  it('refuses summarize unless policy mode is deny with noTools=true, and maps effort strictly at the SDK boundary', async () => {
    const h = createHarness();

    const nonDeny = await h.adapter.summarize({
      botId: 'bot-1',
      botName: 'Reviewer',
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-summary-bad',
      prompt: 'Summarize state',
      systemPrompt: 'sys',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
        },
      },
      maxChars: 8000,
      timeoutMs: 5000,
    });
    expect(nonDeny).toEqual({
      ok: false,
      code: 'BOT_POLICY_UNAVAILABLE',
      reason: 'Rollover summary requires a tool-free deny policy.',
    });
    expect(h.deps.chatSession.continueBotSession).not.toHaveBeenCalled();

    const denyWithoutNoTools = await h.adapter.summarize({
      botId: 'bot-1',
      botName: 'Reviewer',
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-summary-missing-notools',
      prompt: 'Summarize state',
      systemPrompt: 'sys',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'deny',
          initialLevel: 'ask',
          allow: [],
          deny: ['Read'],
          hostDeny: [],
        },
      },
      maxChars: 8000,
      timeoutMs: 5000,
    });
    expect(denyWithoutNoTools).toEqual({
      ok: false,
      code: 'BOT_POLICY_UNAVAILABLE',
      reason: 'Rollover summary requires a tool-free deny policy.',
    });
    expect(h.deps.chatSession.continueBotSession).not.toHaveBeenCalled();

    const badStartEffort = await h.adapter.start({
      botId: 'bot-1',
      botName: 'Reviewer',
      botRevision: 1,
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      workspaceRoot: '/ws',
      runId: 'run-1',
      prompt: 'hi',
      systemPrompt: 'sys',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        effort: 'ultra',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
        },
      },
    });
    expect(badStartEffort).toEqual({
      started: false,
      code: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      reason: 'Unsupported effort level for claude-sdk.',
      confirmedNotDelivered: true,
    });

    const badSendEffort = await h.adapter.send({
      botId: 'bot-1',
      botName: 'Reviewer',
      botRevision: 1,
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-2',
      prompt: 'hi',
      systemPrompt: 'sys',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        effort: 'turbo',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'ask',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
        },
      },
    });
    expect(badSendEffort).toEqual({
      sent: false,
      code: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      reason: 'Unsupported effort level for claude-sdk.',
      confirmedNotDelivered: true,
    });

    const badSummaryEffort = await h.adapter.summarize({
      botId: 'bot-1',
      botName: 'Reviewer',
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-summary-2',
      prompt: 'Summarize state',
      systemPrompt: 'sys',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        effort: 'turbo',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'deny',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
          noTools: true,
        },
      },
      maxChars: 8000,
      timeoutMs: 5000,
    });
    expect(badSummaryEffort).toEqual({
      ok: false,
      code: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      reason: 'Unsupported effort level for claude-sdk.',
    });
  });

  it('forwards retirementId on config-reinit session-ended and retires unbound sessions by tabId', async () => {
    const h = createHarness();
    const events: BotHostEvent[] = [];
    const unsub = h.adapter.subscribe((e) => events.push(e));

    await h.adapter.retireForRevision('tab-1', 'sdk-1', 'ret-42');
    h.emitSessionEnd('sdk-1', 'config-reinit');
    // Unrelated stream-exit must not reuse an already-consumed or stale retirementId.
    h.emitSessionEnd('sdk-1', 'stream-exit');
    unsub();

    expect(events).toEqual([
      {
        type: 'session-ended',
        sessionId: 'sdk-1',
        reason: 'config-reinit',
        errorCode: 'SESSION_ENDED',
        retirementId: 'ret-42',
      },
      {
        type: 'session-ended',
        sessionId: 'sdk-1',
        reason: 'stream-exit',
        errorCode: 'SESSION_ENDED',
      },
    ]);

    await expect(h.adapter.retireUnboundSession('tab-unbound')).resolves.toBe(
      true,
    );
    expect(h.deps.sdkAdapter.interruptSession).toHaveBeenCalledWith(
      'tab-unbound' as SessionId,
      'user-stop',
    );

    (h.deps.sdkAdapter.isSessionActive as jest.Mock).mockReturnValueOnce(false);
    await expect(h.adapter.retireUnboundSession('tab-missing')).resolves.toBe(
      false,
    );
  });

  it('accepts an inactive tab during idle cleanup but retries an unreadable tab', async () => {
    const h = createHarness();
    (h.deps.sdkAdapter.isSessionActive as jest.Mock)
      .mockReturnValueOnce(false)
      .mockImplementationOnce(() => {
        throw new Error('Session state unavailable');
      });
    await expect(
      h.adapter.retireUnboundSession('tab-missing', 'idle'),
    ).resolves.toBe(true);
    await expect(
      h.adapter.retireUnboundSession('tab-unknown', 'idle'),
    ).resolves.toBe(false);
    expect(h.deps.sdkAdapter.interruptSession).not.toHaveBeenCalled();
  });

  it('sanitizes raw exception messages containing local paths and logs timeout cleanup failures', async () => {
    const secretPath = '/Users/alice/private/secret-workspace/auth.json';
    const h = createHarness({
      activeProvider: {
        resolveActiveAuthForPath: jest.fn(() => {
          throw new Error(`EACCES reading ${secretPath}`);
        }),
      },
    });

    const resolved = await h.adapter.resolve({
      botId: 'bot-1',
      workspaceRoot: '/ws',
      runtime: { kind: 'default' },
      skills: [],
    });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.reason).not.toContain(secretPath);
    }

    (h.deps.chatSession.continueBotSession as jest.Mock).mockRejectedValueOnce(
      new Error(`ENOENT ${secretPath}`),
    );
    const summaryErr = await h.adapter.summarize({
      botId: 'bot-1',
      botName: 'Reviewer',
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-sum-err',
      prompt: 'Summarize state',
      systemPrompt: 'sys',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'deny',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
          noTools: true,
        },
      },
      maxChars: 8000,
      timeoutMs: 5000,
    });
    expect(summaryErr).toEqual({
      ok: false,
      code: 'PROVIDER_SESSION_RUNTIME_FAILED',
      reason: 'Provider session failed.',
    });
    expect(h.deps.logger.warn).toHaveBeenCalled();

    // Timeout cleanup logs a sanitized diagnostic on interruptTurn rejection.
    (h.deps.chatSession.continueBotSession as jest.Mock).mockResolvedValueOnce({
      success: true,
    });
    (h.deps.sdkAdapter.interruptCurrentTurn as jest.Mock).mockRejectedValueOnce(
      new Error(`Interrupt failed at ${secretPath}`),
    );
    const timedOut = await h.adapter.summarize({
      botId: 'bot-1',
      botName: 'Reviewer',
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-sum-timeout',
      prompt: 'Summarize state',
      systemPrompt: 'sys',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'deny',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
          noTools: true,
        },
      },
      maxChars: 8000,
      timeoutMs: 5,
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(timedOut).toEqual({
      ok: false,
      code: 'SEND_TIMEOUT',
      reason: 'Rollover summary timed out.',
    });
    expect(h.deps.logger.warn).toHaveBeenCalledWith(
      '[BotSessionHostAdapter] Rollover summary timeout interrupt failed',
      expect.objectContaining({
        sessionId: 'sdk-1',
        errorKind: 'Error',
      }),
    );

    // M1: delayed preparation cancelled via interruptTurn marks isCancelled=true and timeout retires on false interrupt.
    let resolveDelayedPrep!: (res: { success: true }) => void;
    let capturedIsCancelled: (() => boolean) | undefined;
    (h.deps.chatSession.continueBotSession as jest.Mock).mockImplementationOnce(
      (params: { isCancelled?: () => boolean }) => {
        capturedIsCancelled = params.isCancelled;
        return new Promise<{ success: true }>((resolve) => {
          resolveDelayedPrep = resolve;
        });
      },
    );
    (h.deps.sdkAdapter.interruptCurrentTurn as jest.Mock).mockResolvedValueOnce(
      false,
    );

    const delayedSummaryPromise = h.adapter.summarize({
      botId: 'bot-1',
      botName: 'Reviewer',
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-sum-delayed',
      prompt: 'Summarize state',
      systemPrompt: 'sys',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'deny',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: [],
          noTools: true,
        },
      },
      maxChars: 8000,
      timeoutMs: 15,
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(capturedIsCancelled?.()).toBe(false);
    await h.adapter.interruptTurn('sdk-1');
    expect(capturedIsCancelled?.()).toBe(true);

    const delayedRes = await delayedSummaryPromise;
    expect(delayedRes).toEqual({
      ok: false,
      code: 'SEND_TIMEOUT',
      reason: 'Rollover summary timed out.',
    });
    expect(h.deps.sdkAdapter.interruptSession).toHaveBeenCalledWith(
      'sdk-1' as SessionId,
      'parent-stop',
    );
    resolveDelayedPrep({ success: true });
    await new Promise((r) => setTimeout(r, 5));
  });

  it('probes process liveness and rollover owner liveness', async () => {
    const probeTimes = new Map<number, number | null>([[999_991, 1000]]);
    const h = createHarness({
      processStartTimeProbe: {
        supported: true,
        toleranceMs: 2_000,
        probe: jest.fn(async () => probeTimes),
      },
      runRepository: {
        listActiveRollovers: jest.fn(() => [
          {
            id: 'conv-live',
            botId: 'bot-1',
            workspaceRoot: '/ws',
            kind: 'direct',
            spawnId: null,
            callerCap: null,
            runtimeKey: null,
            rolloverToken: 'tok-live',
            rolloverStartedAt: 100,
            rolloverOwnerPid: process.pid,
            rolloverOwnerStartedAt: h.adapter.hostIdentity().startedAt,
            lastRolloverFailure: null,
            createdAt: 100,
            updatedAt: 100,
          },
          {
            id: 'conv-stale',
            botId: 'bot-1',
            workspaceRoot: '/ws',
            kind: 'direct',
            spawnId: null,
            callerCap: null,
            runtimeKey: null,
            rolloverToken: 'tok-stale',
            rolloverStartedAt: 100,
            rolloverOwnerPid: 999_999_999,
            rolloverOwnerStartedAt: 100,
            lastRolloverFailure: null,
            createdAt: 100,
            updatedAt: 100,
          },
        ]),
      },
    });

    const id = h.adapter.hostIdentity();
    await expect(h.adapter.isProcessAlive(id.pid, id.startedAt)).resolves.toBe(
      true,
    );
    await expect(h.adapter.isProcessAlive(id.pid, 1)).resolves.toBe(false);
    await expect(h.adapter.isProcessAlive(999_999_999, 100)).resolves.toBe(
      false,
    );

    await expect(
      h.adapter.isRolloverOwnerAlive('conv-live', 'tok-live'),
    ).resolves.toBe(true);
    await expect(
      h.adapter.isRolloverOwnerAlive('conv-stale', 'tok-stale'),
    ).resolves.toBe(false);
    await expect(
      h.adapter.isRolloverOwnerAlive('conv-live', 'wrong-tok'),
    ).resolves.toBe(false);
  });

  it('maps contextUsage and isTurnActive accurately', () => {
    const h = createHarness();
    expect(h.adapter.contextUsage('sdk-1')).toEqual({
      usedTokens: 1500,
      limitTokens: 2000,
    });

    expect(h.adapter.isTurnActive('sdk-1')).toBe(false);
    h.emitTurnState('tab-1', 'sdk-1', {
      phase: 'generating',
      revision: 1,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: null,
      timestamp: 10,
    });
    expect(h.adapter.isTurnActive('sdk-1')).toBe(true);
    expect(h.adapter.hostIdentity()).toEqual({
      pid: process.pid,
      startedAt: expect.any(Number),
    });
  });

  it('CR-5076076230: propagates AbortSignal to startBotSession and continueBotSession and short-circuits when already aborted', async () => {
    const h = createHarness();
    const aborted = new AbortController();
    aborted.abort();

    const baseConfig = {
      schemaVersion: 1 as const,
      runtime: 'claude-sdk' as const,
      providerId: 'anthropic',
      model: 'claude-sonnet-4-5',
      skills: [],
      memoryScope: { kind: 'private' as const },
      policy: {
        mode: 'ask' as const,
        initialLevel: 'ask' as const,
        allow: [],
        deny: [],
        hostDeny: [],
      },
    };

    const preAbortedStart = await h.adapter.start({
      botId: 'bot-1',
      botName: 'Reviewer',
      botRevision: 1,
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      workspaceRoot: '/ws',
      runId: 'run-1',
      prompt: 'hi',
      systemPrompt: 'sys',
      config: baseConfig,
      signal: aborted.signal,
    });
    expect(preAbortedStart).toEqual({
      started: false,
      code: 'SESSION_ENDED',
      reason: 'Bot session ended.',
      confirmedNotDelivered: true,
    });
    expect(h.deps.chatSession.startBotSession).not.toHaveBeenCalled();

    const preAbortedSend = await h.adapter.send({
      botId: 'bot-1',
      botName: 'Reviewer',
      botRevision: 1,
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-2',
      prompt: 'hi',
      systemPrompt: 'sys',
      config: baseConfig,
      signal: aborted.signal,
    });
    expect(preAbortedSend).toEqual({
      sent: false,
      code: 'SESSION_ENDED',
      reason: 'Bot session ended.',
      confirmedNotDelivered: true,
    });
    expect(h.deps.chatSession.continueBotSession).not.toHaveBeenCalled();

    const liveController = new AbortController();
    let capturedStartCancelled: (() => boolean) | undefined;
    (h.deps.chatSession.startBotSession as jest.Mock).mockImplementationOnce(
      async (params: { isCancelled?: () => boolean }) => {
        capturedStartCancelled = params.isCancelled;
        return { success: true };
      },
    );
    await h.adapter.start({
      botId: 'bot-1',
      botName: 'Reviewer',
      botRevision: 1,
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      workspaceRoot: '/ws',
      runId: 'run-3',
      prompt: 'hi',
      systemPrompt: 'sys',
      config: baseConfig,
      signal: liveController.signal,
    });
    expect(capturedStartCancelled?.()).toBe(false);

    let capturedSendCancelled: (() => boolean) | undefined;
    (h.deps.chatSession.continueBotSession as jest.Mock).mockImplementationOnce(
      async (params: { isCancelled?: () => boolean }) => {
        capturedSendCancelled = params.isCancelled;
        return { success: true };
      },
    );
    await h.adapter.send({
      botId: 'bot-1',
      botName: 'Reviewer',
      botRevision: 1,
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-4',
      prompt: 'hi',
      systemPrompt: 'sys',
      config: baseConfig,
      signal: liveController.signal,
    });
    expect(capturedSendCancelled?.()).toBe(false);
    liveController.abort();
    expect(capturedStartCancelled?.()).toBe(true);
    expect(capturedSendCancelled?.()).toBe(true);

    // Minor 1: exception paths never return confirmedNotDelivered: true.
    (h.deps.chatSession.startBotSession as jest.Mock).mockRejectedValueOnce(
      new Error('IPC lost after launch'),
    );
    const threwStart = await h.adapter.start({
      botId: 'bot-1',
      botName: 'Reviewer',
      botRevision: 1,
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      workspaceRoot: '/ws',
      runId: 'run-5',
      prompt: 'hi',
      systemPrompt: 'sys',
      config: baseConfig,
    });
    expect(threwStart.started).toBe(false);
    if (!threwStart.started) {
      expect(threwStart.confirmedNotDelivered).not.toBe(true);
    }

    (h.deps.chatSession.continueBotSession as jest.Mock).mockRejectedValueOnce(
      new Error('IPC lost after send'),
    );
    const threwSend = await h.adapter.send({
      botId: 'bot-1',
      botName: 'Reviewer',
      botRevision: 1,
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId: 'run-6',
      prompt: 'hi',
      systemPrompt: 'sys',
      config: baseConfig,
    });
    expect(threwSend.sent).toBe(false);
    if (!threwSend.sent) {
      expect(threwSend.confirmedNotDelivered).not.toBe(true);
    }
  });
  describe('run ids', () => {
    const runConfig = {
      schemaVersion: 1 as const,
      runtime: 'claude-sdk' as const,
      providerId: 'anthropic',
      model: 'claude-sonnet-4-5',
      skills: [],
      memoryScope: { kind: 'private' as const },
      policy: {
        mode: 'ask' as const,
        initialLevel: 'ask' as const,
        allow: [],
        deny: [],
        hostDeny: [],
      },
    };
    const sendInput = (runId: string) => ({
      botId: 'bot-1',
      botName: 'Reviewer',
      botRevision: 1,
      conversationId: 'conv-1',
      linkId: 'link-1',
      tabId: 'tab-1',
      sessionId: 'sdk-1',
      workspaceRoot: '/ws',
      runId,
      prompt: 'next',
      systemPrompt: 'sys',
      config: runConfig,
    });
    const idleState = (revision: number): SessionTurnState => ({
      phase: 'idle',
      revision,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'completed',
      timestamp: revision,
    });
    const settledRunIds = (events: BotHostEvent[]) =>
      events
        .filter((e) => e.type === 'turn-settled')
        .map((e) => (e.type === 'turn-settled' ? e.runId : undefined));

    it('passes the run id to the send seam as botRunId', async () => {
      const h = createHarness();

      await h.adapter.send(sendInput('run-7'));

      expect(h.deps.chatSession.continueBotSession).toHaveBeenCalledWith(
        expect.objectContaining({
          clientMessageId: 'run-7',
          botRunId: 'run-7',
        }),
      );
    });

    it('forwards the run attachments to the bot session start and send', async () => {
      const h = createHarness();
      const image = { data: 'aGVsbG8=', mediaType: 'image/png' };
      const { sessionId: _unused, ...startBase } = sendInput('run-8');
      void _unused;
      await h.adapter.start({
        ...startBase,
        files: ['/ws/a.ts'],
        images: [image],
      });
      expect(h.deps.chatSession.startBotSession).toHaveBeenCalledWith(
        expect.objectContaining({ files: ['/ws/a.ts'], images: [image] }),
      );

      await h.adapter.send({
        ...sendInput('run-9'),
        files: ['/ws/b.ts'],
        images: [image],
      });
      expect(h.deps.chatSession.continueBotSession).toHaveBeenCalledWith(
        expect.objectContaining({ files: ['/ws/b.ts'], images: [image] }),
      );

      await h.adapter.send(sendInput('run-10'));
      const last = (
        h.deps.chatSession.continueBotSession as jest.Mock
      ).mock.calls.at(-1)?.[0];
      expect(last).not.toHaveProperty('files');
      expect(last).not.toHaveProperty('images');
    });

    describe('attendance binding (R11)', () => {
      const attended = (registry: BotRunAttendanceRegistry, runId: string) =>
        registry.isAttended({ runId, routingId: 'tab-1' });

      it('binds a continued run to its tab before the send, so an open tab attends it', async () => {
        const attendance = new BotRunAttendanceRegistry();
        attendance.setTabAttended('tab-1', true);
        let attendedDuringSend = false;
        const h = createHarness({ attendance });
        (h.deps.chatSession.continueBotSession as jest.Mock).mockImplementation(
          async () => {
            attendedDuringSend = attended(attendance, 'run-7');
            return { success: true };
          },
        );

        await h.adapter.send(sendInput('run-7'));

        expect(attendedDuringSend).toBe(true);
        expect(attended(attendance, 'run-7')).toBe(true);
      });

      it('leaves a bound run unattended while no tab is marked open', async () => {
        const attendance = new BotRunAttendanceRegistry();
        const h = createHarness({ attendance });

        await h.adapter.send(sendInput('run-7'));

        expect(attended(attendance, 'run-7')).toBe(false);
      });

      it('releases the run when its turn settles', async () => {
        const attendance = new BotRunAttendanceRegistry();
        attendance.setTabAttended('tab-1', true);
        const h = createHarness({ attendance });
        const events: BotHostEvent[] = [];
        h.adapter.subscribe((e) => events.push(e));

        await h.adapter.send(sendInput('run-a'));
        h.emitDispatch('sdk-1', 'run-a');
        expect(attended(attendance, 'run-a')).toBe(true);
        h.emitTurnState('tab-1', 'sdk-1', idleState(2));

        expect(settledRunIds(events)).toEqual(['run-a']);
        expect(attended(attendance, 'run-a')).toBe(false);
      });

      it('releases the run when the send fails or throws', async () => {
        const attendance = new BotRunAttendanceRegistry();
        attendance.setTabAttended('tab-1', true);
        const h = createHarness({ attendance });
        const send = h.deps.chatSession.continueBotSession as jest.Mock;

        send.mockResolvedValueOnce({ success: false, error: 'nope' });
        await h.adapter.send(sendInput('run-f'));
        expect(attended(attendance, 'run-f')).toBe(false);

        send.mockRejectedValueOnce(new Error('boom'));
        await h.adapter.send(sendInput('run-t'));
        expect(attended(attendance, 'run-t')).toBe(false);
      });

      it('binds a started run and releases it when the start fails', async () => {
        const attendance = new BotRunAttendanceRegistry();
        attendance.setTabAttended('tab-1', true);
        const h = createHarness({ attendance });
        const start = h.deps.chatSession.startBotSession as jest.Mock;
        let attendedDuringStart = false;
        start.mockImplementationOnce(async () => {
          attendedDuringStart = attended(attendance, 'run-s');
          return { success: true };
        });

        const { sessionId, ...startInput } = sendInput('run-s');
        expect(sessionId).toBe('sdk-1');
        await h.adapter.start(startInput);
        expect(attendedDuringStart).toBe(true);
        expect(attended(attendance, 'run-s')).toBe(true);

        start.mockResolvedValueOnce({ success: false, error: 'nope' });
        await h.adapter.start({ ...startInput, runId: 'run-x' });
        expect(attended(attendance, 'run-x')).toBe(false);
      });
    });

    const generatingState = (revision: number): SessionTurnState => ({
      ...idleState(revision),
      phase: 'generating',
      terminalReason: null,
    });
    const failedState = (revision: number): SessionTurnState => ({
      ...idleState(revision),
      phase: 'failed',
      error: 'unknown',
    });

    it('tags each settled turn with the run that started it, also when a steer is sent mid-turn', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.seedTurnState('sdk-1', generatingState(1));
      h.setGenerating(['sdk-1']);
      // A steer hands the next prompt over before the interrupted turn settles.
      await h.adapter.send(sendInput('run-b'));
      h.setGenerating([], { id: 'sdk-1', state: idleState(2) });
      h.emitDispatch('sdk-1', 'run-b');
      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(3) });

      expect(settledRunIds(events)).toEqual(['run-a', 'run-b']);
    });

    it('settles a dispatched run whose own result ends idle without a generating phase', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.emitTurnState('tab-1', 'sdk-1', idleState(2));

      expect(settledRunIds(events)).toEqual(['run-a']);
    });

    it('settles a dispatched run whose turn fails before it generated', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-c'));
      h.emitDispatch('sdk-1', 'run-c');
      h.emitTurnState('tab-1', 'sdk-1', failedState(2));

      expect(settledRunIds(events)).toEqual(['run-c']);
    });

    it('settles a dispatched run on generating then idle, and on generating then failed', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.emitTurnState('tab-1', 'sdk-1', generatingState(2));
      h.emitTurnState('tab-1', 'sdk-1', idleState(3));
      await h.adapter.send(sendInput('run-b'));
      h.emitDispatch('sdk-1', 'run-b');
      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: failedState(4) });

      expect(settledRunIds(events)).toEqual(['run-a', 'run-b']);
      expect(events.filter((e) => e.type === 'turn-settled')).toEqual([
        expect.objectContaining({ runId: 'run-a', outcome: 'completed' }),
        expect.objectContaining({ runId: 'run-b', outcome: 'failed' }),
      ]);
    });

    it('settles a stopped dispatched run with the stopped outcome', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.setGenerating(['sdk-1']);
      await expect(h.adapter.interruptTurn('sdk-1')).resolves.toBe(true);
      h.setGenerating([], {
        id: 'sdk-1',
        state: {
          ...idleState(2),
          terminalReason: 'aborted_tools',
          stopCause: 'user-stop',
        },
      });

      expect(events.filter((e) => e.type === 'turn-settled')).toEqual([
        expect.objectContaining({ runId: 'run-a', outcome: 'stopped' }),
      ]);
    });

    it('does not tag the next run with late terminal events of the previous turn before its dispatch', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(2) });
      await h.adapter.send(sendInput('run-b'));
      h.emitTurnState('tab-1', 'sdk-1', idleState(3));
      h.emitTurnState('tab-1', 'sdk-1', failedState(4));

      expect(settledRunIds(events)).toEqual(['run-a', undefined, undefined]);

      h.emitDispatch('sdk-1', 'run-b');
      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(5) });

      expect(settledRunIds(events)).toEqual([
        'run-a',
        undefined,
        undefined,
        'run-b',
      ]);
    });

    it('does not settle the next run with a late failed state of a failed turn that has a higher revision', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.emitTurnState('tab-1', 'sdk-1', generatingState(1));
      h.emitTurnState('tab-1', 'sdk-1', failedState(2));
      await h.adapter.send(sendInput('run-b'));
      // A level signal re-commits turn A's failed phase after B was sent.
      h.emitTurnState('tab-1', 'sdk-1', failedState(7), { recommit: true });

      expect(settledRunIds(events)).toEqual(['run-a', undefined]);

      h.emitDispatch('sdk-1', 'run-b');
      // The same re-commit after B's dispatch is not a turn end either.
      h.emitTurnState('tab-1', 'sdk-1', failedState(8), { recommit: true });

      expect(settledRunIds(events)).toEqual(['run-a', undefined, undefined]);

      // B's own turn fails.
      h.emitTurnState('tab-1', 'sdk-1', failedState(9));

      expect(settledRunIds(events)).toEqual([
        'run-a',
        undefined,
        undefined,
        'run-b',
      ]);
    });

    it('does not settle a steer run with the late interrupt settle of the previous turn', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.seedTurnState('sdk-1', generatingState(1));
      h.setGenerating(['sdk-1']);
      await h.adapter.send(sendInput('run-s'));
      // The interrupt acknowledgement released the pump; S is dispatched
      // while the retirement of A's turn is still waiting in the stream.
      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-a');
      h.setGenerating([], {
        id: 'sdk-1',
        state: { ...idleState(2), terminalReason: 'aborted_streaming' },
        origin: { clientMessageId: 'msg-a' },
      });

      expect(settledRunIds(events)).toEqual([undefined]);

      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(3) });

      expect(settledRunIds(events)).toEqual([undefined, 'run-s']);
    });

    it('does not settle a dispatched run with a snapshot re-commit before its turn generates', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(2) });
      await h.adapter.send(sendInput('run-b'));
      h.emitDispatch('sdk-1', 'run-b');
      h.emitTurnState('tab-1', 'sdk-1', idleState(3), { recommit: true });
      h.emitTurnState('tab-1', 'sdk-1', failedState(4), { recommit: true });

      expect(settledRunIds(events)).toEqual(['run-a', undefined, undefined]);

      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(5) });

      expect(settledRunIds(events)).toEqual([
        'run-a',
        undefined,
        undefined,
        'run-b',
      ]);
    });

    it('binds the dispatched run under the tab id as well', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-old', 'run-a', null, 'tab-1');
      h.emitTurnState('tab-1', undefined, idleState(2));

      expect(settledRunIds(events)).toEqual(['run-a']);
    });

    it('settles only real turn ends with the real turn-state registry', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      registry.markGenerating('sdk-1');
      registry.settleTurn('sdk-1', 'completed');
      await h.adapter.send(sendInput('run-b'));
      h.emitDispatch('sdk-1', 'run-b');
      const recommit = registry.applySnapshot('sdk-1', [], {
        levelSignal: true,
      });
      if (!recommit) throw new Error('expected a re-committed state');
      h.emitTurnState('tab-1', 'sdk-1', recommit, { recommit: true });
      registry.markGenerating('sdk-1');
      // Steer: S is dispatched while B's interrupt retirement is pending.
      await h.adapter.send(sendInput('run-s'));
      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-b');
      registry.settleTurn('sdk-1', 'aborted_streaming', {
        clientMessageId: 'msg-b',
      });
      registry.markGenerating('sdk-1');
      registry.settleTurn('sdk-1', 'completed');

      expect(settledRunIds(events)).toEqual([
        'run-a',
        undefined,
        undefined,
        'run-s',
      ]);
    });

    it('settles a run dispatched over a stale generating state when no previous end is pending', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.seedTurnState('sdk-1', generatingState(1));
      h.setGenerating(['sdk-1']);
      await h.adapter.send(sendInput('run-s'));
      // The interrupt of A timed out, or a trailing chunk of A re-marked
      // generating after its retirement: no end of A is still to come.
      h.emitDispatch('sdk-1', 'run-s');
      h.setGenerating([], { id: 'sdk-1', state: idleState(2) });

      expect(settledRunIds(events)).toEqual(['run-s']);
    });

    it('skips the pending retirement of a previous turn that never generated', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-s'));
      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-a');
      // The retirement of the interrupted turn settles first.
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        { ...idleState(2), terminalReason: 'aborted_streaming' },
        { origin: { clientMessageId: 'msg-a' } },
      );
      h.emitTurnState('tab-1', 'sdk-1', idleState(3));

      expect(settledRunIds(events)).toEqual([undefined, 'run-s']);
    });

    it('stops skipping once the run starts generating, so an abandoned retirement cannot strand it', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-s'));
      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-a');
      // The pending retirement is never drained; S's own turn starts.
      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(2) });

      expect(settledRunIds(events)).toEqual(['run-s']);
    });

    it('keeps the next run bound over an unattributed late result of the interrupted turn, and settles it once on its own end', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      registry.markGenerating('sdk-1');
      await h.adapter.send(sendInput('run-s'));
      // The acknowledged interrupt of A is drained before S is dispatched.
      registry.settleTurn('sdk-1', 'aborted_streaming', {
        clientMessageId: 'msg-a',
      });
      h.emitDispatch('sdk-1', 'run-s');
      // A's late result carries no message id: it may close either turn.
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'aborted_streaming', {
          unattributed: true,
        }),
      );

      expect(settledRunIds(events)).toEqual(['run-a', undefined]);

      registry.markGenerating('sdk-1');
      registry.settleTurn('sdk-1', 'completed');

      expect(settledRunIds(events)).toEqual(['run-a', undefined, 'run-s']);
      expect(
        events.filter((e) => e.type === 'turn-settled' && e.runId === 'run-s'),
      ).toEqual([expect.objectContaining({ outcome: 'completed' })]);
    });

    it('settles a run whose pending previous retirement was abandoned, on its only end without a generating phase', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-s'));
      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-a');
      // The cleanup of A's interrupt was abandoned: its retirement never
      // drains, and S's only end comes without a generating phase.
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'completed'),
      );

      expect(settledRunIds(events)).toEqual(['run-s']);
    });

    it('settles a run over an abandoned retirement while the previous turn still reads generating', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      registry.markGenerating('sdk-1');
      await h.adapter.send(sendInput('run-s'));
      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-a');
      // A's retirement is abandoned while A still reads generating, so S's
      // turn shows no new generating edge before its end.
      registry.markGenerating('sdk-1');
      registry.settleTurn('sdk-1', 'completed');

      expect(settledRunIds(events)).toEqual(['run-s']);
    });

    it('settles a run whose own interrupt retirement replaced the pending one', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-s'));
      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-a');
      // A second interrupt, of S, replaced A's retirement before the drain.
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'aborted_streaming', {
          clientMessageId: 'msg-s',
        }),
      );

      expect(settledRunIds(events)).toEqual(['run-s']);
    });

    it('keeps skipping the pending retirement when a trailing chunk of the previous turn marks generating', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-s'));
      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-a');
      // A had not generated; its first message passes after S's dispatch
      // and before the stream drains A's retirement.
      registry.markGenerating('sdk-1');
      registry.settleTurn('sdk-1', 'aborted_streaming', {
        clientMessageId: 'msg-a',
      });

      expect(settledRunIds(events)).toEqual([undefined]);

      registry.markGenerating('sdk-1');
      registry.settleTurn('sdk-1', 'completed');

      expect(settledRunIds(events)).toEqual([undefined, 'run-s']);
    });

    it('settles each run once through an acknowledged interrupt, the dispatch and the drain with the real registry', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      registry.markGenerating('sdk-1');
      await h.adapter.send(sendInput('run-s'));
      // The interrupt is acknowledged: A's retirement is queued and the pump
      // dispatches S before the stream drains it.
      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-a');
      // The drain settles A's turn under A's prompt id.
      registry.settleTurn('sdk-1', 'aborted_streaming', {
        clientMessageId: 'msg-a',
      });
      // A's late result, without a message id.
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'aborted_streaming', {
          unattributed: true,
        }),
      );
      registry.markGenerating('sdk-1');
      registry.settleTurn('sdk-1', 'completed');
      await h.adapter.send(sendInput('run-t'));
      h.emitDispatch('sdk-1', 'run-t');
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'completed'),
      );

      expect(settledRunIds(events)).toEqual([
        undefined,
        undefined,
        'run-s',
        'run-t',
      ]);
    });

    it('does not settle the next run on an unattributed end that comes before the pending retirement drains', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      h.emitDispatch('sdk-1', 'run-s', 'sdk-1', 'tab-1', 'msg-a');
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'aborted_streaming', {
          unattributed: true,
        }),
      );
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'aborted_streaming', {
          clientMessageId: 'msg-a',
        }),
      );

      expect(settledRunIds(events)).toEqual([undefined, undefined]);

      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'completed'),
      );

      expect(settledRunIds(events)).toEqual([undefined, undefined, 'run-s']);
    });

    it('does not settle a run twice when an unattributed end follows its own end', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      h.emitDispatch('sdk-1', 'run-s');
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'completed'),
      );
      h.emitTurnState(
        'tab-1',
        'sdk-1',
        registry.settleTurn('sdk-1', 'aborted_streaming', {
          unattributed: true,
        }),
      );

      expect(settledRunIds(events)).toEqual(['run-s', undefined]);
    });

    it('skips a retirement still pending across a rekey to the real session id', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      h.emitDispatch('tab-9', 'run-s', null, 'tab-9', 'msg-a');
      registry.markGenerating('tab-9');
      h.emitIdResolved('tab-9', 'sdk-9');
      registry.rekey('tab-9', 'sdk-9');
      h.emitTurnState(
        'tab-9',
        'sdk-9',
        registry.settleTurn('sdk-9', 'aborted_streaming', {
          clientMessageId: 'msg-a',
        }),
      );

      expect(settledRunIds(events)).toEqual([undefined]);

      h.emitTurnState(
        'tab-9',
        'sdk-9',
        registry.settleTurn('sdk-9', 'completed'),
      );

      expect(settledRunIds(events)).toEqual([undefined, 'run-s']);
    });

    it('settles the start run across a registry rekey to the real session id', async () => {
      const registry = new SessionTurnStateRegistry();
      const h = createHarness({ turnStateRegistry: registry });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.start({
        botId: 'bot-1',
        botName: 'Reviewer',
        botRevision: 1,
        conversationId: 'conv-1',
        linkId: 'link-1',
        tabId: 'tab-9',
        workspaceRoot: '/ws',
        runId: 'run-start',
        prompt: 'hi',
        systemPrompt: 'sys',
        config: runConfig,
      });
      h.emitDispatch('tab-9', 'run-start', null, 'tab-9');
      registry.markGenerating('tab-9');
      h.emitIdResolved('tab-9', 'sdk-9');
      registry.rekey('tab-9', 'sdk-9');
      // A level snapshot after the rekey is not a turn end.
      const recommit = registry.applySnapshot('sdk-9', [], {
        levelSignal: true,
      });
      if (recommit)
        h.emitTurnState('tab-9', 'sdk-9', recommit, { recommit: true });
      const settled = registry.settleTurn('sdk-9', 'completed');
      h.emitTurnState('tab-9', 'sdk-9', settled);

      expect(settledRunIds(events)).toEqual(['run-start']);
    });

    it('does not tag a sent run with an idle settle that arrives before its dispatch', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-b'));
      h.emitTurnState('tab-1', 'sdk-1', idleState(2));

      expect(settledRunIds(events)).toEqual([undefined]);
    });

    it('drops the bound run of a session that ended, so the next run binds its own turn', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.setGenerating(['sdk-1']);
      // The turn of run A never delivers a terminal event.
      h.setGenerating([]);
      h.emitSessionEnd('sdk-1', 'user-stop');
      await h.adapter.send(sendInput('run-b'));
      h.emitTurnState('tab-1', 'sdk-1', failedState(2));
      h.emitDispatch('sdk-1', 'run-b');
      h.emitTurnState('tab-1', 'sdk-1', generatingState(3));
      h.emitTurnState('tab-1', 'sdk-1', idleState(4));

      expect(settledRunIds(events)).toEqual([undefined, 'run-b']);
    });

    it('lets a dispatched run replace a binding whose turn ended without a terminal event', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.seedTurnState('sdk-1', generatingState(1));
      h.setGenerating(['sdk-1']);
      // The registry still reports turn A as generating when B is sent.
      await h.adapter.send(sendInput('run-b'));
      // A's loop exits without a terminal state; `clear` drops its record.
      h.clearTurnState('sdk-1');
      h.setGenerating([]);
      h.emitDispatch('sdk-1', 'run-b');
      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(3) });

      expect(settledRunIds(events)).toEqual(['run-b']);
    });

    it('drops a binding kept across a config-reinit retirement when the next run is sent', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      h.seedTurnState('sdk-1', generatingState(1));
      h.setGenerating(['sdk-1']);
      // The query of run A is retired without a terminal state of its turn.
      h.clearTurnState('sdk-1');
      h.setGenerating([]);
      h.emitSessionEnd('sdk-1', 'config-reinit');
      await h.adapter.send(sendInput('run-b'));
      // A terminal state that arrives before B is dispatched.
      h.emitTurnState('tab-1', 'sdk-1', failedState(3));

      expect(settledRunIds(events)).toEqual([undefined]);

      h.emitDispatch('sdk-1', 'run-b');
      h.emitTurnState('tab-1', 'sdk-1', failedState(4));

      expect(settledRunIds(events)).toEqual([undefined, 'run-b']);
    });

    it('keeps the bound run of a turn that is still in flight when the next run is sent', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));
      (h.deps.sessionLifecycle?.find as jest.Mock).mockReturnValue({
        turnInFlight: true,
        nativeTurnActive: false,
      });

      await h.adapter.send(sendInput('run-a'));
      h.emitDispatch('sdk-1', 'run-a');
      await h.adapter.send(sendInput('run-b'));
      h.emitTurnState('tab-1', 'sdk-1', idleState(2));

      expect(settledRunIds(events)).toEqual(['run-a']);
    });

    it('drops the run of a session that ended before its turn was dispatched', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.emitSessionEnd('sdk-1', 'user-stop');
      h.emitTurnState('tab-1', 'sdk-1', failedState(2));

      expect(settledRunIds(events)).toEqual([undefined]);
    });

    it('carries no run id for a turn that no bot run started', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-d'));
      h.emitDispatch('sdk-1', 'run-d');
      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(2) });
      // A second turn with no new dispatch of a bot turn.
      h.setGenerating(['sdk-1']);
      h.emitTurnState('tab-1', 'sdk-1', idleState(3));

      expect(settledRunIds(events)).toEqual(['run-d', undefined]);
    });

    it('carries no run id when the host reports no dispatches', async () => {
      const h = createHarness({
        sessionLifecycle: { find: jest.fn().mockReturnValue(undefined) },
      });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.send(sendInput('run-a'));
      h.setGenerating(['sdk-1']);
      h.setGenerating([], { id: 'sdk-1', state: idleState(2) });

      expect(settledRunIds(events)).toEqual([undefined]);
    });

    it('carries the start run id across the session id binding', async () => {
      const h = createHarness();
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((e) => events.push(e));

      await h.adapter.start({
        botId: 'bot-1',
        botName: 'Reviewer',
        botRevision: 1,
        conversationId: 'conv-1',
        linkId: 'link-1',
        tabId: 'tab-9',
        workspaceRoot: '/ws',
        runId: 'run-start',
        prompt: 'hi',
        systemPrompt: 'sys',
        config: runConfig,
      });
      h.emitDispatch('tab-9', 'run-start', null, 'tab-9');
      h.emitIdResolved('tab-9', 'sdk-9');
      h.setGenerating(['sdk-9']);
      h.setGenerating([], { id: 'sdk-9', state: idleState(2) });

      expect(settledRunIds(events)).toEqual(['run-start']);
    });

    it('refuses a rollover summary without a run id before sending', async () => {
      const h = createHarness();

      const res = await h.adapter.summarize({
        botId: 'bot-1',
        botName: 'Reviewer',
        conversationId: 'conv-1',
        linkId: 'link-1',
        tabId: 'tab-1',
        sessionId: 'sdk-1',
        workspaceRoot: '/ws',
        prompt: 'Summarize state',
        systemPrompt: 'sys',
        config: {
          ...runConfig,
          policy: { ...runConfig.policy, mode: 'deny', noTools: true },
        },
        maxChars: 8000,
        timeoutMs: 5000,
      });

      expect(res).toMatchObject({ ok: false, code: 'BOT_POLICY_UNAVAILABLE' });
      expect(h.deps.chatSession.continueBotSession).not.toHaveBeenCalled();
    });
  });

  describe('usage and result text of a turn', () => {
    const settled = (revision: number): SessionTurnState => ({
      phase: 'idle',
      revision,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'completed',
      timestamp: revision,
    });

    function stats(input: number, output: number, totalCost: number | null) {
      return {
        tokens: { input, output, cacheRead: 9, cacheCreation: 9 },
        totalCost,
      };
    }

    function usageHarness(costSource: 'reported' | 'unreported' = 'reported') {
      let current: ReturnType<typeof stats> | null = null;
      let stop: StopCallback | undefined;
      const h = createHarness({
        sessionStats: { snapshot: () => current },
        stopEvents: {
          register: (callback) => {
            stop = callback;
            return () => undefined;
          },
        },
      });
      (h.deps.sessionLifecycle?.find as jest.Mock).mockReturnValue({
        usageCostSource: costSource,
      });
      const events: BotHostEvent[] = [];
      h.adapter.subscribe((event) => events.push(event));
      return {
        ...h,
        /** The totals after the stream accepted an SDK result message. */
        acceptResult: (next: ReturnType<typeof stats>) => {
          current = next;
        },
        stopHook: (lastAssistantMessage: string | null) =>
          stop?.({
            sessionId: 'sdk-1',
            workspaceRoot: '/ws',
            lastAssistantMessage,
            effortLevel: null,
            hasBackgroundWork: false,
            timestamp: 1,
          }),
        lastSettled: () =>
          events.filter((event) => event.type === 'turn-settled').at(-1),
      };
    }

    it('forwards the usage of a first turn and the difference of a later one', () => {
      const h = usageHarness();
      h.emitDispatch('tab-1', 'run-a', null);
      h.emitIdResolved('tab-1', 'sdk-1');
      h.acceptResult(stats(100, 20, 0.5));
      h.stopHook('First answer');
      h.emitTurnState('tab-1', 'sdk-1', settled(1));
      expect(h.lastSettled()).toMatchObject({
        runId: 'run-a',
        usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.5 },
        resultText: 'First answer',
      });

      h.emitDispatch('sdk-1', 'run-b');
      h.acceptResult(stats(130, 25, 0.6));
      h.emitTurnState('tab-1', 'sdk-1', settled(2));
      expect(h.lastSettled()).toMatchObject({
        runId: 'run-b',
        usage: { inputTokens: 30, outputTokens: 5, costUsd: 0.1 },
      });
      expect(h.lastSettled()).not.toHaveProperty('resultText');
    });

    it('leaves absent usage and result text absent', () => {
      const h = usageHarness();
      h.acceptResult(stats(100, 20, 0.5));
      h.emitDispatch('sdk-1', 'run-a');
      h.stopHook(null);
      h.emitTurnState('tab-1', 'sdk-1', settled(1));
      expect(h.lastSettled()).toMatchObject({ runId: 'run-a' });
      expect(h.lastSettled()).not.toHaveProperty('usage');
      expect(h.lastSettled()).not.toHaveProperty('resultText');
    });

    it('sends no usage when the earlier totals of a resumed session are unknown', () => {
      const h = usageHarness();
      h.emitDispatch('sdk-1', 'run-a');
      h.acceptResult(stats(100, 20, 0.5));
      h.emitTurnState('tab-1', 'sdk-1', settled(1));
      expect(h.lastSettled()).not.toHaveProperty('usage');
    });

    it('leaves the cost out when the provider did not report it', () => {
      const h = usageHarness('unreported');
      h.emitDispatch('tab-1', 'run-a', null);
      h.emitIdResolved('tab-1', 'sdk-1');
      h.acceptResult(stats(100, 20, 0.5));
      h.emitTurnState('tab-1', 'sdk-1', settled(1));
      expect(h.lastSettled()).toMatchObject({
        usage: { inputTokens: 100, outputTokens: 20 },
      });
      expect(h.lastSettled()).not.toHaveProperty('usage.costUsd');
    });

    it('does not give a run the usage and text of the interrupted previous turn', () => {
      const h = usageHarness();
      h.acceptResult(stats(10, 1, 0.1));
      h.emitDispatch('sdk-1', 'run-b', 'sdk-1', 'tab-1', 'prompt-a');
      h.stopHook('Old answer');
      h.acceptResult(stats(50, 5, 0.4));
      h.emitTurnState('tab-1', 'sdk-1', settled(1), {
        origin: { clientMessageId: 'prompt-a' },
      });
      h.acceptResult(stats(60, 7, 0.5));
      h.emitTurnState('tab-1', 'sdk-1', settled(2));
      expect(h.lastSettled()).toMatchObject({
        runId: 'run-b',
        usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.1 },
      });
      expect(h.lastSettled()).not.toHaveProperty('resultText');
    });

    it('bounds the result text', () => {
      const h = usageHarness();
      h.emitDispatch('sdk-1', 'run-a');
      h.stopHook('x'.repeat(100_005));
      h.emitTurnState('tab-1', 'sdk-1', settled(1));
      expect(h.lastSettled()).toMatchObject({
        resultText: 'x'.repeat(100_000),
      });
    });
  });
});
