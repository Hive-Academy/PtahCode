import 'reflect-metadata';
/**
 * Follow-up slash commands on a provider session (P6, B-1): `/compact` is
 * refused as unsupported before any reservation or adapter call; other
 * commands relaunch through the adapter with the seed model and no Codex
 * notice; a coded adapter failure keeps its PROVIDER_SESSION_* code. The
 * Codex cases live unchanged in chat-slash-command-router.native.spec.ts.
 */
// The CLI runtime barrel reaches the ESM TreeSitter bundle during this CJS Jest run.
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  ProjectType: {},
  Framework: {},
  MonorepoType: {},
  FileType: {},
  TreeSitterParserService: class TreeSitterParserServiceStub {},
  AstAnalysisService: class AstAnalysisServiceStub {},
  DependencyGraphService: class DependencyGraphServiceStub {},
  WorkspaceAnalyzerService: class WorkspaceAnalyzerServiceStub {},
  ContextService: class ContextServiceStub {},
  ContextOrchestrationService: class ContextOrchestrationServiceStub {},
  WorkspaceService: class WorkspaceServiceStub {},
  TokenCounterService: class TokenCounterServiceStub {},
  FileSystemService: class FileSystemServiceStub {},
  FileSystemError: class FileSystemErrorStub extends Error {},
  ProjectDetectorService: class ProjectDetectorServiceStub {},
  FrameworkDetectorService: class FrameworkDetectorServiceStub {},
  DependencyAnalyzerService: class DependencyAnalyzerServiceStub {},
  MonorepoDetectorService: class MonorepoDetectorServiceStub {},
  PatternMatcherService: class PatternMatcherServiceStub {},
  IgnorePatternResolverService: class IgnorePatternResolverServiceStub {},
  WorkspaceIndexerService: class WorkspaceIndexerServiceStub {},
  FileTypeClassifierService: class FileTypeClassifierServiceStub {},
  FileRelevanceScorerService: class FileRelevanceScorerServiceStub {},
  ContextSizeOptimizerService: class ContextSizeOptimizerServiceStub {},
  ContextEnrichmentService: class ContextEnrichmentServiceStub {},
}));
import {
  SlashCommandInterceptor,
  ProviderSessionChatAdapter,
  ProviderSessionChatAdapterError,
  SessionTurnStateRegistry,
  type ProviderSessionChatPorts,
} from '@ptah-extension/agent-sdk';
import type {
  ProviderApprovalSink,
  ProviderModelInfo,
  ProviderSession,
  ProviderSessionCapabilities,
  ProviderSessionEvent,
  ProviderSessionEventBody,
  ProviderTurnInput,
} from '@ptah-extension/provider-session-contracts';
import {
  MESSAGE_TYPES,
  SessionId,
  type AppliedSettings,
  type SessionRuntimeIdentity,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type {
  Logger,
  SentryService,
  SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import { ChatFollowUpQueueService } from '../follow-up/chat-follow-up-queue.service';
import type { ChatPtahCliService } from '../ptah-cli/chat-ptah-cli.service';
import { ChatStreamBroadcaster } from '../streaming/chat-stream-broadcaster.service';
import {
  ChatSlashCommandRouterService,
  PROVIDER_SESSION_COMPACT_UNSUPPORTED,
} from './chat-slash-command-router.service';
import type { ResolvedChatExecution } from './chat-runtime-profile.service';

const sessionId = 'provider-session' as SessionId;
const identity: SessionRuntimeIdentity = {
  version: 1,
  sessionId,
  runtime: 'provider-session',
  providerId: 'antigravity-cli',
  workspaceId: '/workspace',
  providerSession: { profile: 'antigravity' },
};
const execution: ResolvedChatExecution = {
  runtime: 'provider-session',
  seed: {
    providerId: 'antigravity-cli',
    profile: 'antigravity',
    consumer: 'chat',
    workspacePath: '/workspace',
    workspaceId: '/workspace',
    model: 'gemini-pro',
  },
  workspacePath: '/workspace',
  cwd: '/workspace',
  config: {},
};

function harness(commandName: string) {
  const prepare = jest.fn().mockResolvedValue(execution);
  const publishRuntimeNotices = jest.fn().mockResolvedValue(undefined);
  const compact = jest.fn().mockResolvedValue(undefined);
  const executeSlashCommand = jest.fn().mockResolvedValue([]);
  const resumeSession = jest.fn().mockResolvedValue([]);
  const streamEventsToWebview = jest.fn();
  const admitManualCompact = jest.fn().mockReturnValue({
    decision: { action: 'send' },
    reservationId: 'reservation',
  });
  const requestManualCompact = jest.fn(() => ({ action: 'send' }));
  const releaseManualReservation = jest.fn();
  const service: ChatSlashCommandRouterService = Object.assign(
    Object.create(ChatSlashCommandRouterService.prototype),
    {
      logger: { info: jest.fn(), warn: jest.fn() },
      modelSettings: { selectedModel: { get: () => 'default' } },
      sdkAdapter: {
        executeSlashCommand,
        resumeSession,
        interruptSession: jest.fn(),
        isSessionActive: () => false,
      },
      nativeAdapter: null,
      webviewManager: { broadcastMessage: jest.fn() },
      slashCommandInterceptor: {
        intercept: () => ({
          action: 'new-query',
          commandName,
          rawCommand: '/' + commandName,
        }),
      },
      sdkContext: {
        isMcpServerRunning: () => false,
        resolveEnhancedPromptsContent: async () => 'instructions',
      },
      streamBroadcaster: { streamEventsToWebview },
      workspaceProviderProfileResolver: {
        resolveProviderProfileForWorkspace: jest.fn(() => {
          throw new Error('Old resolver must not run');
        }),
      },
      metadata: { get: async () => ({ providerSessionExecution: identity }) },
      runtimeProfile: { prepare, publishRuntimeNotices },
      runtimeControls: { compact },
      manualCompactAdmission: {
        requestManualCompact,
        admitManualCompact,
        releaseManualReservation,
      },
    },
  );
  const route = () =>
    service.routeFollowUpSlashCommand(
      '/' + commandName,
      sessionId,
      'tab',
      '/workspace',
      { prompt: '/' + commandName, sessionId, tabId: 'tab' },
      identity.providerId,
    );
  return {
    service,
    requestManualCompact,
    route,
    prepare,
    publishRuntimeNotices,
    compact,
    executeSlashCommand,
    resumeSession,
    streamEventsToWebview,
    admitManualCompact,
    releaseManualReservation,
  };
}

describe('provider-session slash routing', () => {
  it('settles coalesced compact without starting the broadcaster', async () => {
    const h = harness('compact');
    const coalesced = jest
      .spyOn(ProviderSessionChatAdapter, 'isCompactCoalesced')
      .mockReturnValue(true);
    h.resumeSession.mockRejectedValue(new Error('coalesced'));
    try {
      await expect(h.route()).resolves.toEqual({
        sessionId,
        success: true,
        settled: true,
      });
      expect(h.streamEventsToWebview).not.toHaveBeenCalled();
    } finally {
      coalesced.mockRestore();
    }
  });
  it.each(['usage', 'compact'])(
    'resumes Antigravity /%s without early admission',
    async (name) => {
      const h = harness(name);
      await expect(h.route()).resolves.toMatchObject({ startedQuery: true });
      expect(h.resumeSession).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ prompt: '/' + name, userTypedSlash: true }),
      );
      expect(h.requestManualCompact).not.toHaveBeenCalled();
      expect(h.admitManualCompact).not.toHaveBeenCalled();
    },
  );
  it('refuses /compact as unsupported before any reservation or adapter call', async () => {
    const h = harness('compact');
    h.prepare.mockResolvedValue({
      ...execution,
      seed: { ...execution.seed, profile: 'grok' },
    });

    await expect(h.route()).resolves.toEqual({
      success: false,
      sessionId,
      errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      error: PROVIDER_SESSION_COMPACT_UNSUPPORTED,
    });
    expect(h.prepare).toHaveBeenCalledWith(expect.any(Object), identity, true);
    expect(h.admitManualCompact).not.toHaveBeenCalled();
    expect(h.compact).not.toHaveBeenCalled();
    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });

  it('marks a user command from chat:continue on the resumed Pi turn', async () => {
    const h = harness('orchestrate');
    h.prepare.mockResolvedValue({
      ...execution,
      seed: { ...execution.seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    await expect(h.route()).resolves.toMatchObject({ startedQuery: true });
    expect(h.resumeSession).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({
        prompt: '/orchestrate',
        userTypedSlash: true,
      }),
    );
    expect(h.streamEventsToWebview).toHaveBeenCalledTimes(1);
  });

  it('reopens an idle Pi chat and compacts through its native controls', async () => {
    const h = harness('compact');
    h.prepare.mockResolvedValue({
      ...execution,
      seed: { ...execution.seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    await expect(h.route()).resolves.toEqual({
      success: true,
      sessionId,
      settled: true,
    });
    expect(h.resumeSession).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({ prompt: '' }),
    );
    expect(h.compact).toHaveBeenCalledWith(sessionId);
    expect(h.releaseManualReservation).toHaveBeenCalled();
  });

  it('relaunches another command with the seed model and no Codex notice', async () => {
    const h = harness('review');
    h.prepare.mockResolvedValue({
      ...execution,
      seed: { ...execution.seed, profile: 'grok' },
    });

    await expect(h.route()).resolves.toEqual({
      success: true,
      sessionId,
      startedQuery: true,
    });

    expect(h.executeSlashCommand).toHaveBeenCalledTimes(1);
    const [, command, options] = h.executeSlashCommand.mock.calls[0];
    expect(command).toBe('/review');
    expect(options.sessionConfig.model).toBe('gemini-pro');
    expect(options).not.toHaveProperty('providerProfile');
    expect(h.streamEventsToWebview).toHaveBeenCalledTimes(1);
    expect(h.publishRuntimeNotices).not.toHaveBeenCalled();
  });

  it.each([
    ['busy', 'PROVIDER_SESSION_BUSY'],
    ['unavailable', 'PROVIDER_SESSION_UNAVAILABLE'],
    ['runtime-failed', 'PROVIDER_SESSION_RUNTIME_FAILED'],
  ] as const)('maps a %s adapter failure to %s', async (code, errorCode) => {
    const h = harness('review');
    h.resumeSession.mockRejectedValue(
      new ProviderSessionChatAdapterError(code, 'slash', {
        cause: new Error('/home/dev/private'),
      }),
    );

    const result = await h.route();

    expect(result).toMatchObject({ success: false, sessionId, errorCode });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(h.streamEventsToWebview).not.toHaveBeenCalled();
  });
});

describe('visual reports fields on the provider-session slash resume (TASK_2026_2652)', () => {
  const visualReports = { enabled: true, selectedStyleName: null };
  function withActivation(
    h: ReturnType<typeof harness>,
    childMetadata = false,
  ) {
    const resolveVisualReports = jest.fn(() => visualReports);
    Object.assign(h.service, {
      outputStyleActivation: {
        resolveVisualReports,
        resolveSessionFields: jest.fn(),
      },
      ...(childMetadata
        ? {
            metadata: {
              get: async () => ({
                providerSessionExecution: identity,
                isChildSession: true,
              }),
            },
          }
        : {}),
    });
    return resolveVisualReports;
  }
  const routeWithFence = (h: ReturnType<typeof harness>) =>
    h.service.routeFollowUpSlashCommand(
      '/orchestrate',
      sessionId,
      'tab',
      '/workspace',
      {
        prompt: '/orchestrate',
        sessionId,
        tabId: 'tab',
        ptahUiFence: true,
      },
      identity.providerId,
    );

  it.each(['pi', 'antigravity'] as const)(
    'carries the answer audience and the switch on a main chat %s resume',
    async (profile) => {
      const h = harness('orchestrate');
      h.prepare.mockResolvedValue({
        ...execution,
        seed: { ...execution.seed, profile },
      });
      const read = withActivation(h);

      await expect(routeWithFence(h)).resolves.toMatchObject({
        startedQuery: true,
      });

      expect(h.resumeSession).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({
          ptahUiFence: true,
          answerAudience: 'user',
          visualReports,
          userTypedSlash: true,
        }),
      );
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a known child provider resume as agent', async () => {
    const h = harness('orchestrate');
    h.prepare.mockResolvedValue({
      ...execution,
      seed: { ...execution.seed, profile: 'pi' },
    });
    const read = withActivation(h, true);

    await routeWithFence(h);

    const config = h.resumeSession.mock.calls[0][1];
    expect(config).toMatchObject({ ptahUiFence: true });
    expect(config).not.toHaveProperty('answerAudience');
    expect(config).not.toHaveProperty('visualReports');
    expect(read).not.toHaveBeenCalled();
  });
});

describe('provider-session /clear (P6 review M-1)', () => {
  function clearHarness(owner: 'provider-session' | 'codex' | 'none') {
    const calls: string[] = [];
    const interruptSession = jest.fn(async () => {
      calls.push('interrupt');
    });
    const adapter = (kind: 'provider-session' | 'codex') => ({
      owns: jest.fn(() => owner === kind),
      closeSession: jest.fn(async () => {
        calls.push(`close:${kind}`);
      }),
    });
    const codex = adapter('codex');
    const providerSessions = adapter('provider-session');
    const broadcastMessage = jest.fn();
    const service: ChatSlashCommandRouterService = Object.assign(
      Object.create(ChatSlashCommandRouterService.prototype),
      {
        logger: { info: jest.fn(), warn: jest.fn() },
        sdkAdapter: { interruptSession },
        nativeAdapter: codex,
        providerSessionAdapter: providerSessions,
        webviewManager: { broadcastMessage },
        slashCommandInterceptor: new SlashCommandInterceptor(
          createMockLogger() as unknown as Logger,
        ),
      },
    );
    const route = () =>
      service.routeFollowUpSlashCommand(
        owner === 'provider-session' ? '/ClEaR' : '/clear',
        sessionId,
        'tab',
        '/workspace',
        {
          prompt: '/clear',
          sessionId,
          tabId: 'tab',
        },
        owner === 'provider-session' ? 'gemini-api' : undefined,
      );
    return {
      route,
      calls,
      codex,
      providerSessions,
      interruptSession,
      broadcastMessage,
    };
  }

  it('interrupts, then closes the provider session so its pool slot is released', async () => {
    const h = clearHarness('provider-session');
    await expect(h.route()).resolves.toEqual({ success: true, sessionId });
    expect(h.calls).toEqual(['interrupt', 'close:provider-session']);
    expect(h.providerSessions.closeSession).toHaveBeenCalledWith(sessionId);
    expect(h.codex.closeSession).not.toHaveBeenCalled();
    expect(h.broadcastMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ command: 'clear', sessionId, tabId: 'tab' }),
    );
  });

  it('still closes the provider session when the interrupt fails', async () => {
    const h = clearHarness('provider-session');
    h.interruptSession.mockRejectedValueOnce(new Error('interrupt refused'));
    await expect(h.route()).rejects.toThrow('interrupt refused');
    expect(h.providerSessions.closeSession).toHaveBeenCalledWith(sessionId);
  });

  it('keeps the Codex close path for a Codex session', async () => {
    const h = clearHarness('codex');
    await h.route();
    expect(h.calls).toEqual(['interrupt', 'close:codex']);
    expect(h.providerSessions.closeSession).not.toHaveBeenCalled();
  });

  it('only interrupts a Claude session', async () => {
    const h = clearHarness('none');
    await h.route();
    expect(h.calls).toEqual(['interrupt']);
  });
});

describe('Pi busy slash command through real adapter, queue and broadcaster', () => {
  class EventQueue implements AsyncIterator<ProviderSessionEvent> {
    private readonly buffered: ProviderSessionEvent[] = [];
    private waiting?: (result: IteratorResult<ProviderSessionEvent>) => void;
    private ended = false;

    push(event: ProviderSessionEvent): void {
      if (this.ended) return;
      if (this.waiting) {
        const resolve = this.waiting;
        this.waiting = undefined;
        resolve({ done: false, value: event });
      } else this.buffered.push(event);
    }
    end(): void {
      this.ended = true;
      this.waiting?.({ done: true, value: undefined });
      this.waiting = undefined;
    }
    next(): Promise<IteratorResult<ProviderSessionEvent>> {
      const event = this.buffered.shift();
      if (event) return Promise.resolve({ done: false, value: event });
      if (this.ended) return Promise.resolve({ done: true, value: undefined });
      return new Promise((resolve) => (this.waiting = resolve));
    }
    async return(): Promise<IteratorResult<ProviderSessionEvent>> {
      this.end();
      return { done: true, value: undefined };
    }
  }

  class FakePiSession implements ProviderSession {
    readonly restoredContext = false;
    readonly replay: readonly ProviderSessionEvent[] = [];
    readonly queues = new Set<EventQueue>();
    sequence = 0;
    turns = 0;
    currentTurn?: string;
    readonly prompt = jest.fn(async (_input: ProviderTurnInput) => {
      this.currentTurn = `turn-${++this.turns}`;
      return { turnId: this.currentTurn };
    });
    readonly interrupt = jest.fn(async (turnId: string) => {
      this.emit(
        { type: 'terminal', status: 'interrupted', disposition: 'reusable' },
        turnId,
      );
      return true;
    });
    readonly setModel = jest.fn(async (): Promise<AppliedSettings> => ({
      timing: 'nextTurn',
      revision: 1,
    }));
    readonly setEffort = jest.fn(async (): Promise<AppliedSettings> => ({
      timing: 'nextTurn',
      revision: 1,
    }));
    readonly setPermission = jest.fn(async (): Promise<AppliedSettings> => ({
      timing: 'nextTurn',
      revision: 1,
    }));
    readonly getPermission = jest.fn(() => undefined);
    readonly listModels = jest.fn(
      async (): Promise<readonly ProviderModelInfo[]> => [
        { id: 'pi-model', isDefault: true },
      ],
    );
    readonly close = jest.fn(async () => undefined);

    constructor(
      readonly nativeSessionId: string,
      readonly processGeneration: number,
      readonly approvals: ProviderApprovalSink,
    ) {}

    capabilities(): ProviderSessionCapabilities {
      return {
        steer: true,
        interrupt: true,
        setModel: true,
        setMode: true,
        images: false,
        resume: true,
        load: true,
        modes: [],
      };
    }
    events(signal: AbortSignal): AsyncIterable<ProviderSessionEvent> {
      const queue = new EventQueue();
      this.queues.add(queue);
      signal.addEventListener('abort', () => queue.end(), { once: true });
      return { [Symbol.asyncIterator]: () => queue };
    }
    isTurnRunning(): boolean {
      return this.currentTurn !== undefined;
    }
    getPid(): number | undefined {
      return 4242;
    }
    emit(body: ProviderSessionEventBody, turnId = this.currentTurn): void {
      const event = {
        contextId: 'ctx',
        processGeneration: this.processGeneration,
        sessionId: this.nativeSessionId,
        ...(turnId && body.type !== 'sessionUsage' ? { turnId } : {}),
        sequence: ++this.sequence,
        ...body,
      } as ProviderSessionEvent;
      if (body.type === 'terminal') this.currentTurn = undefined;
      for (const queue of this.queues) queue.push(event);
    }
  }

  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  it('refuses a busy Pi slash command without starting after Stop or completing the active turn early', async () => {
    const piExecution: ResolvedChatExecution = {
      ...execution,
      seed: { ...execution.seed, profile: 'pi', providerId: 'ptah-pi' },
    };
    const logger = createMockLogger() as unknown as Logger;
    const pool = new Map<SessionId, FakePiSession>();
    const lives: FakePiSession[] = [];
    const ports: ProviderSessionChatPorts = {
      info: {
        id: 'provider-session',
        name: 'Pi',
        vendor: 'Ptah',
        version: '1',
        description: 'Pi',
        capabilities: {
          streaming: true,
          fileAttachments: false,
          contextManagement: false,
          sessionPersistence: true,
          multiTurn: true,
          codeGeneration: true,
          imageAnalysis: false,
          functionCalling: true,
        },
      },
      prepare: jest.fn(async () => ({ seed: piExecution.seed })),
      acquire: jest.fn(async (request) => {
        const existing = pool.get(request.sessionId);
        if (existing) return existing;
        const live = new FakePiSession(
          'native-pi',
          lives.length + 1,
          request.approvals,
        );
        lives.push(live);
        pool.set(request.sessionId, live);
        return live;
      }),
      release: jest.fn(async (id: SessionId) => {
        pool.delete(id);
      }),
      releaseAll: jest.fn(async () => {
        pool.clear();
      }),
      holds: (id, live) => pool.get(id) === live,
      identity: { save: jest.fn(async () => undefined) },
      presentation: { present: jest.fn(), cancelPrompt: jest.fn() },
      publish: jest.fn(async () => undefined),
      publishNotice: jest.fn(async () => undefined),
    };
    const turnState = new SessionTurnStateRegistry();
    const adapter = new ProviderSessionChatAdapter(
      {
        ...ports,
        logger,
        approvals: { register: jest.fn(), cancelPrompt: jest.fn() },
        realpath: async (p) => p,
      },
      turnState,
    );
    let resolvedId!: SessionId;
    adapter.setSessionIdResolvedCallback((_tabId, realId) => {
      resolvedId = SessionId.from(realId);
    });

    const broadcastMessage = jest.fn().mockResolvedValue(undefined);
    const webviewManager = {
      sendMessage: jest.fn().mockResolvedValue(undefined),
      broadcastMessage,
    };
    const ptahCli = {
      hasSession: () => false,
      deleteSession: jest.fn(),
    } as unknown as ChatPtahCliService;
    const broadcaster = new ChatStreamBroadcaster(
      logger,
      webviewManager,
      adapter as unknown as ConstructorParameters<
        typeof ChatStreamBroadcaster
      >[2],
      {
        getInterruptedBySession: () => [],
        getResumableBySession: () => [],
        update: jest.fn(),
      } as unknown as SubagentRegistryService,
      { captureException: jest.fn() } as unknown as SentryService,
      {
        updateProviderSessionExecution: jest.fn(),
      } as unknown as ConstructorParameters<typeof ChatStreamBroadcaster>[5],
      ptahCli,
      turnState,
    );
    const followUpQueue = new ChatFollowUpQueueService(
      logger,
      webviewManager,
      adapter as unknown as ConstructorParameters<
        typeof ChatFollowUpQueueService
      >[2],
    );

    const router: ChatSlashCommandRouterService = Object.assign(
      Object.create(ChatSlashCommandRouterService.prototype),
      {
        logger,
        modelSettings: { selectedModel: { get: () => 'default' } },
        sdkAdapter: adapter,
        nativeAdapter: null,
        webviewManager,
        slashCommandInterceptor: {
          intercept: () => ({
            action: 'new-query',
            commandName: 'orchestrate',
            rawCommand: '/orchestrate',
          }),
        },
        sdkContext: {
          isMcpServerRunning: () => false,
          resolveEnhancedPromptsContent: async () => 'instructions',
        },
        streamBroadcaster: broadcaster,
        workspaceProviderProfileResolver: {
          resolveProviderProfileForWorkspace: jest.fn(),
        },
        metadata: { get: async () => ({ providerSessionExecution: identity }) },
        runtimeProfile: {
          prepare: jest.fn().mockResolvedValue(piExecution),
          publishRuntimeNotices: jest.fn().mockResolvedValue(undefined),
        },
      },
    );

    const turn1Stream = await adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
      clientMessageId: 'turn-1-msg',
    });
    const live = lives[0];
    for (let i = 0; i < 50 && live.turns < 1; i++) await flush();
    expect(live.turns).toBe(1);

    const streaming = broadcaster.streamEventsToWebview(
      resolvedId,
      turn1Stream,
      'tab',
    );
    live.emit({ type: 'textDelta', itemId: 'item-1', delta: 'working...' });
    for (
      let i = 0;
      i < 50 && turnState.get(resolvedId)?.phase !== 'generating';
      i++
    )
      await flush();
    expect(turnState.get(resolvedId)?.phase).toBe('generating');

    const streamSpy = jest.spyOn(broadcaster, 'streamEventsToWebview');
    const slashResult = await router.routeFollowUpSlashCommand(
      '/orchestrate',
      resolvedId,
      'tab',
      '/workspace',
      {
        prompt: '/orchestrate',
        sessionId: resolvedId,
        tabId: 'tab',
        clientMessageId: 'cmd-1',
      },
    );

    expect(slashResult).toMatchObject({
      success: false,
      sessionId: resolvedId,
      errorCode: 'PROVIDER_SESSION_BUSY',
    });
    expect(streamSpy).not.toHaveBeenCalled();
    const completedMessages = broadcastMessage.mock.calls.filter(
      ([type]) => type === MESSAGE_TYPES.CHAT_COMPLETE,
    );
    expect(completedMessages).toHaveLength(0);
    expect(turnState.get(resolvedId)?.phase).toBe('generating');
    expect(broadcaster.isStreaming(resolvedId)).toBe(true);

    const withdrawn = await followUpQueue.withdrawAllForStop(resolvedId);
    expect(withdrawn).toEqual([]);
    await adapter.interruptSession(resolvedId, 'user-stop');
    await streaming;
    await flush();

    expect(live.prompt).toHaveBeenCalledTimes(1);
    followUpQueue.dispose();
    await adapter.dispose();
  });
});
