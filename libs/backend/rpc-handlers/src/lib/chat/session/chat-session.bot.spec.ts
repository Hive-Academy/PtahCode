import 'reflect-metadata';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
  SessionAdmissionRefusedError,
  SessionTurnStateRegistry,
} from '@ptah-extension/agent-sdk';
import type { IBotSessionAssociation } from '@ptah-extension/memory-contracts';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type {
  AgentSessionResumeConfig,
  AgentSessionStartConfig,
  AIMessageOptions,
  FlatStreamEventUnion,
  IAgentAdapter,
  SessionId,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { createMockModelSettings } from '../../../test-utils/mock-settings';
import { ChatStreamBroadcaster } from '../streaming/chat-stream-broadcaster.service';
import { ChatSessionService } from './chat-session.service';
import { LIVE_TURN_SETTINGS_TIMEOUT_MS } from './live-turn-settings';
import { SessionMcpStatusRegistry } from './session-mcp-status.registry';

const TEST_ROOT = mkdtempSync(join(tmpdir(), 'ptah-chat-session-bot-'));
afterAll(() => rmSync(TEST_ROOT, { recursive: true, force: true }));
mkdirSync(join(TEST_ROOT, 'project'), { recursive: true });
const WORKSPACE = join(TEST_ROOT, 'project');
const TAB_ID = '5b0f6c2e-1d7a-4f3b-8e9c-a1b2c3d4e5f6';
const SESSION_ID = '0d4c3f0e-6a51-4c55-9a8e-2d3f8c1b7a10' as SessionId;

async function* emptyStream() {
  // yields nothing
}

function makeHarness(
  options: {
    activeProviderId?: string;
    runtimeOverride?: 'claude-sdk' | 'codex-app-server' | 'provider-session';
    hasAssociation?: boolean;
    associationGet?: IBotSessionAssociation['get'];
    associationRekey?: IBotSessionAssociation['rekey'];
    liveStream?: boolean;
    sessionActive?: boolean;
    streamBroadcaster?: ChatStreamBroadcaster;
    omitSetSessionPermissionLevel?: boolean;
    omitSetSessionModel?: boolean;
    omitSetSessionEffort?: boolean;
    sessionMetadata?: Record<string, unknown> | undefined;
    handoffLifecycle?: {
      find: (id: string) => { permissionLevel?: string } | undefined;
    };
  } = {},
) {
  const logger = createMockLogger();
  const callOrder: string[] = [];
  let resolvedListener:
    | ((payload: {
        tabId?: string;
        realSessionId: string;
        previousSessionId?: string;
      }) => void)
    | undefined;

  const startChatSession = jest.fn<
    Promise<AsyncGenerator<FlatStreamEventUnion, void, unknown>>,
    [AgentSessionStartConfig]
  >(async () => {
    callOrder.push('startChatSession');
    return emptyStream();
  });
  const resumeSession = jest.fn<
    Promise<AsyncGenerator<FlatStreamEventUnion, void, unknown>>,
    [SessionId, AgentSessionResumeConfig | undefined]
  >(async () => {
    callOrder.push('resumeSession');
    return emptyStream();
  });
  const sendMessageToSession = jest.fn<
    Promise<void>,
    [SessionId, string, AIMessageOptions | undefined]
  >(async () => {
    callOrder.push('sendMessageToSession');
  });
  const setSessionPermissionLevel = jest.fn().mockResolvedValue(undefined);
  const setSessionModel = jest.fn().mockResolvedValue(undefined);
  const setSessionEffort = jest.fn().mockResolvedValue(undefined);
  const adapter = {
    startChatSession,
    resumeSession,
    sendMessageToSession,
    ...(options.omitSetSessionModel ? {} : { setSessionModel }),
    ...(options.omitSetSessionEffort ? {} : { setSessionEffort }),
    ...(options.omitSetSessionPermissionLevel
      ? {}
      : { setSessionPermissionLevel }),
    isSessionActive: jest
      .fn()
      .mockReturnValue(options.sessionActive ?? options.liveStream ?? false),
    interruptSession: jest.fn().mockResolvedValue(undefined),
    interruptCurrentTurn: jest.fn().mockResolvedValue(true),
    endSession: jest.fn().mockResolvedValue(undefined),
  };

  const association: IBotSessionAssociation = {
    registerRoot: jest.fn(() => {
      callOrder.push('registerRoot');
    }),
    registerChild: jest.fn(),
    markUnresolved: jest.fn(),
    rekey: jest.fn((...args: Parameters<IBotSessionAssociation['rekey']>) => {
      callOrder.push('rekey');
      options.associationRekey?.(...args);
    }),
    rekeyInTransaction: jest.fn(),
    get: jest.fn(options.associationGet ?? (() => null)),
  };

  const runtimeProfile = options.runtimeOverride
    ? {
        prepare: jest.fn(async () => {
          if (options.runtimeOverride === 'claude-sdk') {
            return {
              runtime: 'claude-sdk' as const,
              model: 'claude-sonnet-4-5',
              providerProfile: {
                providerId: options.activeProviderId ?? 'anthropic',
                model: 'claude-sonnet-4-5',
              },
            };
          }
          if (options.runtimeOverride === 'codex-app-server') {
            return {
              runtime: 'codex-app-server' as const,
              seed: { model: 'gpt-5', providerId: 'openai-codex' },
              workspacePath: WORKSPACE,
              cwd: WORKSPACE,
              config: {},
            };
          }
          return {
            runtime: 'provider-session' as const,
            seed: {
              model: 'gemini',
              providerId: 'antigravity-cli',
              profile: 'antigravity',
            },
            workspacePath: WORKSPACE,
            cwd: WORKSPACE,
            config: {},
          };
        }),
        publishRuntimeNotices: jest.fn(),
      }
    : undefined;

  const activeProviderId = options.activeProviderId;
  const activeProvider = activeProviderId
    ? {
        resolveActiveAuthForPath: jest.fn(() => ({
          authMethod: 'apiKey' as const,
          providerId: activeProviderId,
        })),
      }
    : undefined;

  const sessionIdResolvedEvents = {
    register: jest.fn((cb) => {
      resolvedListener = cb;
      return () => undefined;
    }),
  };

  const streamBroadcaster = (options.streamBroadcaster ?? {
    streamEventsToWebview: jest.fn(),
    isStreaming: jest.fn().mockReturnValue(options.liveStream ?? false),
  }) as ChatStreamBroadcaster;
  const driverLock = createFakeDriverLockCoordinator();

  // The switch is ON here: a bot session still must not read or carry it.
  const outputStyleActivation = {
    resolveSessionFields: jest.fn().mockResolvedValue({}),
    resolveVisualReports: jest.fn(() => ({
      enabled: true,
      selectedStyleName: null,
    })),
  };
  const service = new ChatSessionService(
    logger as never,
    { broadcastMessage: jest.fn().mockResolvedValue(undefined) } as never,
    { get: jest.fn(), getWithDefault: jest.fn((_k, f) => f) } as never,
    adapter as never,
    { captureException: jest.fn() } as never,
    {
      getPort: jest.fn().mockReturnValue(0),
      ensureRegisteredForSubagents: jest
        .fn()
        .mockResolvedValue({ registered: true }),
    } as never,
    {
      resolveSessionFolder: jest.fn().mockResolvedValue(WORKSPACE),
    } as never,
    {
      isResumeStateHydrated: jest.fn().mockReturnValue(true),
      hydrateResumeState: jest.fn(),
      getResumableBySession: jest.fn().mockReturnValue([]),
      getInterruptedBySession: jest.fn().mockReturnValue([]),
    } as never,
    {
      intercept: jest.fn().mockReturnValue({ action: 'passthrough' }),
    } as never,
    {
      get: jest
        .fn()
        .mockResolvedValue(
          'sessionMetadata' in options
            ? options.sessionMetadata
            : { botId: 'bot-1' },
        ),
      getCliSessionsForRestore: jest.fn().mockResolvedValue([]),
    } as never,
    createMockWorkspaceProvider({ folders: [WORKSPACE] }) as never,
    {
      type: 'cli',
      extensionPath: '/tmp/ptah',
      globalStoragePath: '/tmp/storage',
      workspaceStoragePath: '/tmp/workspace',
    } as never,
    {
      isMcpServerRunning: jest.fn().mockReturnValue(false),
      resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(undefined),
    } as never,
    {
      hasSession: jest.fn().mockReturnValue(false),
      handleContinue: jest
        .fn()
        .mockResolvedValue({ error: '__NOT_PTAH_CLI__' }),
    } as never,
    streamBroadcaster as never,
    {
      injectInterruptedAgentsContext: jest.fn(async (prompt: string) => ({
        prompt,
        injected: false,
        commit: jest.fn().mockResolvedValue(undefined),
        release: jest.fn(),
      })),
    } as never,
    {
      routeFollowUpSlashCommand: jest.fn().mockResolvedValue(null),
    } as never,
    createMockModelSettings() as never,
    { getProviderKey: jest.fn().mockResolvedValue(undefined) } as never,
    {
      resolveStoredModel: jest.fn((_p: string, m: string) => m || 'default'),
      resolveProviderProfileForWorkspace: jest.fn().mockResolvedValue({
        providerId: options.activeProviderId ?? 'anthropic',
        model: 'claude-sonnet-4-5',
      }),
    } as never,
    outputStyleActivation as never,
    new SessionMcpStatusRegistry(),
    { register: jest.fn().mockReturnValue(() => undefined) } as never,
    { register: jest.fn().mockReturnValue(() => undefined) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    activeProvider as never,
    runtimeProfile as never,
    undefined,
    undefined,
    sessionIdResolvedEvents as never,
    driverLock as never,
    undefined,
    null,
    undefined,
    undefined,
    options.handoffLifecycle as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    options.hasAssociation === false ? undefined : association,
  );

  return {
    service,
    logger,
    driverLock,
    streamBroadcaster,
    callOrder,
    startChatSession,
    resumeSession,
    outputStyleActivation,
    sendMessageToSession,
    setSessionPermissionLevel,
    setSessionModel,
    setSessionEffort,
    adapter,
    association,
    emitSessionIdResolved: (payload: {
      tabId?: string;
      realSessionId: string;
      previousSessionId?: string;
    }) => resolvedListener?.(payload),
  };
}

describe('ChatSessionService — bot start & continue', () => {
  it('skips watchdog recovery of a bot session before activating it', async () => {
    const h = makeHarness({
      associationGet: (id: string) =>
        id === SESSION_ID
          ? {
              state: 'active',
              sessionId: SESSION_ID,
              role: 'root',
              botId: 'bot-1',
              workspaceRoot: WORKSPACE,
              parentSessionId: null,
              viaAlias: null,
            }
          : null,
    });

    const result = await h.service.recoverAfterWatchdogStop({
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      prompt: 'continue',
      senderName: 'Ptah',
      endedAt: Date.now() - 1000,
    });

    expect(result).toEqual({
      recovered: false,
      reason: 'stopped',
      detail: expect.any(String),
    });
    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('skips watchdog recovery when the bot session association cannot be read', async () => {
    const h = makeHarness({
      associationGet: () => {
        throw new Error('database is locked');
      },
    });

    const result = await h.service.recoverAfterWatchdogStop({
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      prompt: 'continue',
      senderName: 'Ptah',
      endedAt: Date.now() - 1000,
    });

    expect(result).toMatchObject({ recovered: false, reason: 'stopped' });
    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('registers memory provenance BEFORE startChatSession, passes botId, and rekeys on session:id-resolved', async () => {
    const h = makeHarness({
      associationGet: (id) =>
        id === TAB_ID
          ? {
              state: 'active',
              sessionId: TAB_ID,
              role: 'root',
              botId: 'bot-1',
              workspaceRoot: WORKSPACE,
              parentSessionId: null,
              viaAlias: null,
            }
          : null,
    });

    const result = await h.service.startBotSession({
      botId: 'bot-1',
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Inspect repo',
      systemPrompt: 'Bot instructions',
      model: 'claude-sonnet-4-5',
      effort: 'high',
      name: 'Reviewer',
      clientMessageId: 'run-1',
      permissionLevel: 'ask',
    });

    expect(result).toEqual({ success: true });
    expect(h.callOrder).toEqual(['registerRoot', 'startChatSession']);
    expect(h.association.registerRoot).toHaveBeenCalledWith({
      sessionId: TAB_ID,
      botId: 'bot-1',
      workspaceRoot: WORKSPACE,
    });
    expect(h.startChatSession).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: 'bot-1',
        tabId: TAB_ID,
        workspaceId: WORKSPACE,
        projectPath: WORKSPACE,
        prompt: 'Inspect repo',
        systemPrompt: 'Bot instructions',
        permissionLevel: 'ask',
        runtime: 'claude-sdk',
      }),
    );
    // The visual reports switch never reaches a bot session.
    const startConfig = h.startChatSession.mock.calls[0]?.[0];
    expect(startConfig).not.toHaveProperty('answerAudience');
    expect(startConfig).not.toHaveProperty('visualReports');
    expect(h.outputStyleActivation.resolveVisualReports).not.toHaveBeenCalled();

    h.emitSessionIdResolved({ tabId: TAB_ID, realSessionId: SESSION_ID });
    expect(h.association.rekey).toHaveBeenCalledWith(TAB_ID, SESSION_ID);
  });

  it('hands bot run files and images to the start and to a live send', async () => {
    const image = { data: 'aGVsbG8=', mediaType: 'image/png' };
    const h = makeHarness({
      associationGet: (id) =>
        id === TAB_ID
          ? {
              state: 'active',
              sessionId: TAB_ID,
              role: 'root',
              botId: 'bot-1',
              workspaceRoot: WORKSPACE,
              parentSessionId: null,
              viaAlias: null,
            }
          : null,
    });
    await h.service.startBotSession({
      botId: 'bot-1',
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Inspect repo',
      files: ['/ws/a.ts'],
      images: [image],
      systemPrompt: 'Bot instructions',
      model: 'claude-sonnet-4-5',
      clientMessageId: 'run-1',
    });
    expect(h.startChatSession).toHaveBeenCalledWith(
      expect.objectContaining({ files: ['/ws/a.ts'], images: [image] }),
    );

    const live = makeHarness({ liveStream: true });
    await live.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-2',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'next step',
      files: ['/ws/b.ts'],
      images: [image],
      systemPrompt: 'Bot instructions',
      model: 'claude-sonnet-4-5',
      clientMessageId: 'run-2',
      permissionLevel: 'yolo',
    });
    expect(live.sendMessageToSession).toHaveBeenCalledWith(
      SESSION_ID,
      'next step',
      expect.objectContaining({ files: ['/ws/b.ts'], images: [image] }),
    );
  });

  it('refuses startBotSession with BOT_POLICY_UNAVAILABLE when memory association is missing', async () => {
    const h = makeHarness({ hasAssociation: false });
    const result = await h.service.startBotSession({
      botId: 'bot-1',
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'hello',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
    });

    expect(result).toEqual({
      success: false,
      errorCode: 'BOT_POLICY_UNAVAILABLE',
      error: 'Bot session memory association is unavailable.',
    });
    expect(h.startChatSession).not.toHaveBeenCalled();
  });

  it('enforces claude-sdk runtime and refuses non-claude-sdk workspace providers', async () => {
    const hCodex = makeHarness({
      activeProviderId: 'openai-codex',
      runtimeOverride: 'codex-app-server',
    });
    const res1 = await hCodex.service.startBotSession({
      botId: 'bot-1',
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'hello',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
    });
    expect(res1.success).toBe(false);
    if (!res1.success) {
      expect(res1.errorCode).toBe('BOT_RUNTIME_UNSUPPORTED');
    }
    expect(hCodex.startChatSession).not.toHaveBeenCalled();

    const hRuntime = makeHarness({
      activeProviderId: 'anthropic',
      runtimeOverride: 'provider-session',
    });
    const res2 = await hRuntime.service.startBotSession({
      botId: 'bot-1',
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'hello',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
    });
    expect(res2.success).toBe(false);
    if (!res2.success) {
      expect(res2.errorCode).toBe('BOT_RUNTIME_UNSUPPORTED');
    }
    expect(hRuntime.startChatSession).not.toHaveBeenCalled();
  });

  it('maps BotPolicyUnavailableError, BotRuntimeUnsupportedError, and MemoryOwnershipError by err.code', async () => {
    const h = makeHarness();

    h.startChatSession.mockRejectedValueOnce(
      Object.assign(new Error('policy missing'), {
        code: 'BOT_POLICY_UNAVAILABLE',
      }),
    );
    await expect(
      h.service.startBotSession({
        botId: 'bot-1',
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
        prompt: 'hi',
        systemPrompt: 'sys',
        model: 'claude-sonnet-4-5',
      }),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'BOT_POLICY_UNAVAILABLE',
    });

    h.startChatSession.mockRejectedValueOnce(
      Object.assign(new Error('unsupported runtime'), {
        code: 'BOT_RUNTIME_UNSUPPORTED',
      }),
    );
    await expect(
      h.service.startBotSession({
        botId: 'bot-1',
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
        prompt: 'hi',
        systemPrompt: 'sys',
        model: 'claude-sonnet-4-5',
      }),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'BOT_RUNTIME_UNSUPPORTED',
    });

    h.startChatSession.mockRejectedValueOnce(
      Object.assign(new Error('root mismatch'), {
        code: 'ROOT_RULE_VIOLATION',
      }),
    );
    await expect(
      h.service.startBotSession({
        botId: 'bot-1',
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
        prompt: 'hi',
        systemPrompt: 'sys',
        model: 'claude-sonnet-4-5',
      }),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'UNAUTHORIZED_WORKSPACE',
    });

    h.startChatSession.mockRejectedValueOnce(
      Object.assign(new Error('bot dead'), { code: 'OWNER_NOT_LIVE' }),
    );
    await expect(
      h.service.startBotSession({
        botId: 'bot-1',
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
        prompt: 'hi',
        systemPrompt: 'sys',
        model: 'claude-sonnet-4-5',
      }),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'BOT_NOT_FOUND',
    });
  });

  it('continues a live bot session without resuming, and resumes inactive sessions with botId', async () => {
    const hLive = makeHarness({ liveStream: true });
    const liveRes = await hLive.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-2',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'next step',
      systemPrompt: 'Bot instructions',
      model: 'claude-sonnet-4-5',
      effort: 'medium',
      clientMessageId: 'run-2',
      permissionLevel: 'yolo',
    });
    expect(liveRes).toEqual({ success: true });
    expect(hLive.resumeSession).not.toHaveBeenCalled();
    expect(hLive.sendMessageToSession).toHaveBeenCalledWith(
      SESSION_ID,
      'next step',
      expect.objectContaining({
        clientMessageId: 'run-2',
        botRunId: 'run-2',
        admission: 'require-idle',
      }),
    );

    const hInactive = makeHarness({ liveStream: false, sessionActive: false });
    const resumeRes = await hInactive.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'after restart',
      systemPrompt: 'Updated bot instructions',
      model: 'claude-sonnet-4-5',
      clientMessageId: 'run-3',
      permissionLevel: 'ask',
    });
    expect(resumeRes).toEqual({ success: true });
    expect(hInactive.callOrder).toEqual([
      'resumeSession',
      'sendMessageToSession',
    ]);
    expect(hInactive.resumeSession).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({
        botId: 'bot-1',
        systemPrompt: 'Updated bot instructions',
        permissionLevel: 'ask',
      }),
    );
    const passedResumeConfig = hInactive.resumeSession.mock.calls[0]?.[1];
    expect(passedResumeConfig?.continuationRedelivery).toBeUndefined();
    // The visual reports switch never reaches a resumed bot session.
    expect(passedResumeConfig).not.toHaveProperty('answerAudience');
    expect(passedResumeConfig).not.toHaveProperty('visualReports');
    expect(
      hInactive.outputStyleActivation.resolveVisualReports,
    ).not.toHaveBeenCalled();
  });

  it('maps TURN_IN_FLIGHT and mismatched provenance on continueBotSession', async () => {
    const hBusy = makeHarness({ liveStream: true });
    hBusy.sendMessageToSession.mockRejectedValueOnce(
      new SessionAdmissionRefusedError('busy', SESSION_ID),
    );
    await expect(
      hBusy.service.continueBotSession({
        botId: 'bot-1',
        botRunId: 'run-1',
        sessionId: SESSION_ID,
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
        prompt: 'hello',
        systemPrompt: 'sys',
        model: 'claude-sonnet-4-5',
      }),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'TURN_IN_FLIGHT',
    });

    const hMismatch = makeHarness({
      liveStream: true,
      associationGet: () => ({
        state: 'active',
        sessionId: SESSION_ID,
        role: 'root',
        botId: 'other-bot',
        workspaceRoot: WORKSPACE,
        parentSessionId: null,
        viaAlias: null,
      }),
    });
    await expect(
      hMismatch.service.continueBotSession({
        botId: 'bot-1',
        botRunId: 'run-1',
        sessionId: SESSION_ID,
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
        prompt: 'hello',
        systemPrompt: 'sys',
        model: 'claude-sonnet-4-5',
      }),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'BOT_POLICY_UNAVAILABLE',
    });

    const hLeak = makeHarness();
    hLeak.startChatSession.mockRejectedValueOnce(
      new Error('ENOENT /Users/alice/private/secret.json'),
    );
    const leakRes = await hLeak.service.startBotSession({
      botId: 'bot-1',
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'hi',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
    });
    expect(leakRes.success).toBe(false);
    if (!leakRes.success) {
      expect(leakRes.errorCode).toBe('PROVIDER_SESSION_RUNTIME_FAILED');
      expect(leakRes.error).not.toContain('/Users/alice');
    }
  });

  it('lowers permissionLevel on live query reuse and aborts delayed continueBotSession before send when cancelled', async () => {
    const hLive = makeHarness({ liveStream: true });
    let cancelled = false;
    hLive.setSessionPermissionLevel.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 10));
      cancelled = true;
    });
    const cancelledLive = await hLive.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'summary prompt',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'ask',
      noTools: true,
      isCancelled: () => cancelled,
    });
    expect(hLive.setSessionPermissionLevel).toHaveBeenCalledWith(
      SESSION_ID,
      'ask',
    );
    expect(cancelledLive).toMatchObject({
      success: false,
      errorCode: 'SESSION_ENDED',
    });
    expect(hLive.sendMessageToSession).not.toHaveBeenCalled();

    const hLiveOk = makeHarness({ liveStream: true });
    const okLive = await hLiveOk.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'summary prompt',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'ask',
      noTools: true,
      isCancelled: () => false,
    });
    expect(okLive).toEqual({ success: true });
    expect(hLiveOk.setSessionPermissionLevel).toHaveBeenCalledWith(
      SESSION_ID,
      'ask',
    );
    expect(hLiveOk.sendMessageToSession).toHaveBeenCalledTimes(1);

    const hResume = makeHarness({ liveStream: false, sessionActive: false });
    let resumeCancelled = false;
    (hResume.adapter.isSessionActive as jest.Mock).mockImplementation(() => {
      resumeCancelled = true;
      return false;
    });
    const cancelledResume = await hResume.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'summary prompt',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'ask',
      noTools: true,
      isCancelled: () => resumeCancelled,
    });
    expect(cancelledResume).toMatchObject({
      success: false,
      errorCode: 'SESSION_ENDED',
    });
    expect(hResume.resumeSession).not.toHaveBeenCalled();
    expect(hResume.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('N4: retires and rebuilds a live session resumed with noTools=true before an ordinary turn', async () => {
    let live = false;
    let sessionActive = false;
    const h = makeHarness();
    (h.adapter.isSessionActive as jest.Mock).mockImplementation(
      () => sessionActive,
    );
    // Access streamBroadcaster mock via service harness by mocking resumeSession side-effect:
    const streamingSpy = jest.spyOn(
      (
        h.service as unknown as {
          streamBroadcaster: { isStreaming: () => boolean };
        }
      ).streamBroadcaster,
      'isStreaming',
    );
    streamingSpy.mockImplementation(() => live);
    h.resumeSession.mockImplementation(async () => {
      h.callOrder.push('resumeSession');
      live = true;
      sessionActive = true;
      return emptyStream();
    });
    (h.adapter.interruptSession as jest.Mock).mockImplementation(async () => {
      h.callOrder.push('interruptSession');
      live = false;
      sessionActive = false;
    });

    // 1. Inactive old session resumes with summary noTools=true.
    const sumRes = await h.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Summarize state',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'ask',
      noTools: true,
    });
    expect(sumRes).toEqual({ success: true });
    expect(live).toBe(true);

    // 2. Subsequent ordinary turn (noTools omitted) detects live summary-only query, retires it, and rebuilds before send.
    const ordRes = await h.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Ordinary turn after failed kickoff',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'ask',
    });
    expect(ordRes).toEqual({ success: true });
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      SESSION_ID,
      'config-reinit',
    );
    expect(h.callOrder).toEqual([
      'resumeSession',
      'sendMessageToSession',
      'interruptSession',
      'resumeSession',
      'sendMessageToSession',
    ]);
  });

  it('CR-5076076230: aborts startBotSession before registerRoot and startChatSession when isCancelled fires during preparation', async () => {
    const h = makeHarness();
    let cancelled = false;
    (
      h.service as unknown as {
        sdkContext: { resolveEnhancedPromptsContent: jest.Mock };
      }
    ).sdkContext.resolveEnhancedPromptsContent.mockImplementationOnce(
      async () => {
        cancelled = true;
        return '';
      },
    );

    const res = await h.service.startBotSession({
      botId: 'bot-1',
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Hello',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      isCancelled: () => cancelled,
    });

    expect(res).toMatchObject({
      success: false,
      errorCode: 'SESSION_ENDED',
    });
    expect(h.association.registerRoot).not.toHaveBeenCalled();
    expect(h.startChatSession).not.toHaveBeenCalled();
  });

  it('CR-5076076251: tears down a newly resumed query by createdSessionToken, awaits teardown, ignores swaps before resolve, and skips reused streams', async () => {
    // 1. Inactive session resumed with noTools=true, cancelled immediately after resumeSession:
    //    awaits endSessionIfTokenMatches with the resumed token (staying pending until teardown resolves),
    //    clears summaryOnlyBotSessions, skips send.
    const h = makeHarness({ liveStream: false, sessionActive: false });
    const adapterWithToken = h.adapter as unknown as {
      getSessionToken: jest.Mock;
      endSessionIfTokenMatches: jest.Mock;
    };
    let currentToken: string | null = null;
    let resolveTeardown!: (value: boolean) => void;
    let teardownPending = false;
    adapterWithToken.getSessionToken = jest.fn(() => currentToken);
    adapterWithToken.endSessionIfTokenMatches = jest.fn(
      (_id: SessionId, token: string) => {
        teardownPending = true;
        return new Promise<boolean>((resolve) => {
          resolveTeardown = (ok) => {
            teardownPending = false;
            resolve(ok && token === currentToken);
          };
        });
      },
    );

    let cancelled = false;
    h.resumeSession.mockImplementationOnce(async () => {
      h.callOrder.push('resumeSession');
      currentToken = 'tok-resumed-1';
      cancelled = true;
      return Object.assign(emptyStream(), {
        createdSessionToken: 'tok-resumed-1',
      });
    });

    let settled = false;
    const res1Promise = h.service
      .continueBotSession({
        botId: 'bot-1',
        botRunId: 'run-1',
        sessionId: SESSION_ID,
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
        prompt: 'Summarize',
        systemPrompt: 'sys',
        model: 'claude-sonnet-4-5',
        noTools: true,
        isCancelled: () => cancelled,
      })
      .then((res) => {
        settled = true;
        return res;
      });

    for (let i = 0; i < 20 && !teardownPending; i++) {
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(teardownPending).toBe(true);
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveTeardown(true);
    const res1 = await res1Promise;
    expect(res1).toMatchObject({
      success: false,
      errorCode: 'SESSION_ENDED',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    expect(adapterWithToken.endSessionIfTokenMatches).toHaveBeenCalledWith(
      SESSION_ID,
      'tok-resumed-1',
      'parent-stop',
    );
    expect(
      (
        h.service as unknown as {
          summaryOnlyBotSessions: Set<string>;
        }
      ).summaryOnlyBotSessions.has(SESSION_ID),
    ).toBe(false);

    // 2. If a replacement query registers BEFORE resumeSession resolves (and sets its own summary marker),
    //    the cancelled resume receives its own createdSessionToken ('tok-resumed-2'), fails conditional teardown,
    //    and preserves both the replacement query and the replacement summary marker.
    const hSwap = makeHarness({ liveStream: false, sessionActive: false });
    const swapAdapter = hSwap.adapter as unknown as {
      getSessionToken: jest.Mock;
      endSessionIfTokenMatches: jest.Mock;
    };
    let activeToken = 'tok-resumed-2';
    let swapCancelled = false;
    swapAdapter.getSessionToken = jest.fn(() => activeToken);
    swapAdapter.endSessionIfTokenMatches = jest.fn(
      async (_id: SessionId, token: string) => token === activeToken,
    );
    const swapSummarySet = hSwap.service as unknown as {
      summaryOnlyBotSessions: Set<string>;
      summaryOnlyBotTokens: Record<string, string | null>;
    };
    hSwap.resumeSession.mockImplementationOnce(async () => {
      // Simulate stop retiring tok-resumed-2 and a newer summary resume registering tok-replacement
      // BEFORE this resumeSession call resolves.
      activeToken = 'tok-replacement';
      swapSummarySet.summaryOnlyBotSessions.add(SESSION_ID);
      swapSummarySet.summaryOnlyBotTokens[SESSION_ID] = 'tok-replacement';
      swapCancelled = true;
      return Object.assign(emptyStream(), {
        createdSessionToken: 'tok-resumed-2',
      });
    });
    const res2 = await hSwap.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Resume then replaced before resolve',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      noTools: true,
      isCancelled: () => swapCancelled,
    });
    expect(res2).toMatchObject({ success: false, errorCode: 'SESSION_ENDED' });
    expect(swapAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
      SESSION_ID,
      'tok-resumed-2',
      'parent-stop',
    );
    await expect(
      swapAdapter.endSessionIfTokenMatches.mock.results[0].value,
    ).resolves.toBe(false);
    expect(swapSummarySet.summaryOnlyBotSessions.has(SESSION_ID)).toBe(true);
    expect(swapSummarySet.summaryOnlyBotTokens[SESSION_ID]).toBe(
      'tok-replacement',
    );
    expect(hSwap.adapter.interruptSession).not.toHaveBeenCalled();

    // 3. Reused existing stream returned from resumeSession: cancellation leaves the existing stream and summary marker alone.
    const hReused = makeHarness({ liveStream: false, sessionActive: false });
    const reusedAdapter = hReused.adapter as unknown as {
      getSessionToken: jest.Mock;
      endSessionIfTokenMatches: jest.Mock;
    };
    reusedAdapter.getSessionToken = jest.fn(() => 'tok-existing');
    reusedAdapter.endSessionIfTokenMatches = jest.fn(async () => true);
    const reusedSummaryState = hReused.service as unknown as {
      summaryOnlyBotSessions: Set<string>;
      summaryOnlyBotTokens: Record<string, string | null>;
    };
    reusedSummaryState.summaryOnlyBotSessions.add(SESSION_ID);
    reusedSummaryState.summaryOnlyBotTokens[SESSION_ID] = 'tok-existing';
    let reusedCancelled = false;
    hReused.resumeSession.mockImplementationOnce(async () => {
      reusedCancelled = true;
      return Object.assign(emptyStream(), {
        reusedExistingStream: true as const,
      });
    });
    const resReused = await hReused.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Cancelled reuse',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      noTools: true,
      isCancelled: () => reusedCancelled,
    });
    expect(resReused).toMatchObject({
      success: false,
      errorCode: 'SESSION_ENDED',
    });
    expect(reusedAdapter.endSessionIfTokenMatches).not.toHaveBeenCalled();
    expect(hReused.adapter.interruptSession).not.toHaveBeenCalled();
    expect(reusedSummaryState.summaryOnlyBotSessions.has(SESSION_ID)).toBe(
      true,
    );
    expect(reusedSummaryState.summaryOnlyBotTokens[SESSION_ID]).toBe(
      'tok-existing',
    );

    // 4. Pre-existing live stream: cancellation before send leaves the live stream alone.
    const hLive = makeHarness({ liveStream: true, sessionActive: true });
    const liveAdapter = hLive.adapter as unknown as {
      getSessionToken: jest.Mock;
      endSessionIfTokenMatches: jest.Mock;
    };
    liveAdapter.getSessionToken = jest.fn(() => 'tok-preexisting');
    liveAdapter.endSessionIfTokenMatches = jest.fn(async () => true);
    let liveCancelled = false;
    (hLive.adapter.setSessionModel as jest.Mock).mockImplementationOnce(
      async () => {
        liveCancelled = true;
      },
    );
    const res3 = await hLive.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Ordinary turn',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      isCancelled: () => liveCancelled,
    });
    expect(res3).toMatchObject({ success: false, errorCode: 'SESSION_ENDED' });
    expect(liveAdapter.endSessionIfTokenMatches).not.toHaveBeenCalled();
    expect(hLive.adapter.interruptSession).not.toHaveBeenCalled();
    expect(hLive.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('Major 1: cancelled resume swapped for replacement before return never attaches to real broadcaster and never ends replacement when A exits', async () => {
    const logger = createMockLogger();
    let activeToken: string | null = null;
    const endCalls: Array<{ id: SessionId; token: string; cause: string }> = [];
    const turnState = new SessionTurnStateRegistry();

    const h = makeHarness({ liveStream: false, sessionActive: false });
    const adapterWithTokens = h.adapter as unknown as {
      getSessionToken: jest.Mock;
      endSessionIfTokenMatches: jest.Mock;
      isSessionActive: jest.Mock;
    };
    adapterWithTokens.getSessionToken = jest.fn(() => activeToken);
    adapterWithTokens.endSessionIfTokenMatches = jest.fn(
      async (id: SessionId, token: string, cause: string) => {
        endCalls.push({ id, token, cause });
        if (token !== activeToken) return false;
        activeToken = null;
        return true;
      },
    );
    adapterWithTokens.isSessionActive.mockImplementation(
      () => activeToken !== null,
    );

    type BroadcasterArgs = ConstructorParameters<typeof ChatStreamBroadcaster>;
    const realBroadcaster = new ChatStreamBroadcaster(
      logger as unknown as BroadcasterArgs[0],
      {
        broadcastMessage: jest.fn(async () => undefined),
        sendMessage: jest.fn(async () => undefined),
      },
      h.adapter as unknown as IAgentAdapter,
      {} as BroadcasterArgs[3],
      { captureException: jest.fn() } as unknown as BroadcasterArgs[4],
      {} as BroadcasterArgs[5],
      {
        hasSession: () => false,
        deleteSession: jest.fn(),
        handleAbort: jest.fn(async () => ({ success: true })),
      } as unknown as BroadcasterArgs[6],
      turnState,
    );
    const hReal = makeHarness({
      streamBroadcaster: realBroadcaster,
    });
    // Share the same adapter token behavior on hReal.
    const realAdapter = hReal.adapter as unknown as {
      getSessionToken: jest.Mock;
      endSessionIfTokenMatches: jest.Mock;
      isSessionActive: jest.Mock;
    };
    realAdapter.getSessionToken = adapterWithTokens.getSessionToken;
    realAdapter.endSessionIfTokenMatches =
      adapterWithTokens.endSessionIfTokenMatches;
    realAdapter.isSessionActive.mockImplementation(() => activeToken !== null);
    // Point realBroadcaster's sdkAdapter to realAdapter methods too (same refs).

    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    // eslint-disable-next-line require-yield
    async function* streamA(): AsyncGenerator<FlatStreamEventUnion> {
      await gateA;
    }

    let releaseB!: () => void;
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    // eslint-disable-next-line require-yield
    async function* streamB(): AsyncGenerator<FlatStreamEventUnion> {
      await gateB;
    }

    let loopB: Promise<void> | undefined;
    let cancelledA = false;
    hReal.resumeSession.mockImplementationOnce(async () => {
      // A creates tok-A, then Stop retires A and replacement B (tok-B) attaches to the real broadcaster
      // BEFORE A's resumeSession returns.
      activeToken = 'tok-A';
      activeToken = 'tok-B';
      cancelledA = true;
      loopB = realBroadcaster.streamEventsToWebview(
        SESSION_ID,
        Object.assign(streamB(), { createdSessionToken: 'tok-B' }),
        TAB_ID,
      );
      await new Promise((r) => setImmediate(r));
      return Object.assign(streamA(), { createdSessionToken: 'tok-A' });
    });

    const resA = await hReal.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Resume A',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      isCancelled: () => cancelledA,
    });

    expect(resA).toMatchObject({
      success: false,
      errorCode: 'SESSION_ENDED',
      confirmedNotDelivered: true,
    });
    expect(hReal.sendMessageToSession).not.toHaveBeenCalled();
    expect(realBroadcaster.isStreaming(SESSION_ID)).toBe(true);
    expect(activeToken).toBe('tok-B');

    // Now A's aborted stream exits AFTER the swap.
    releaseA();
    await new Promise((r) => setImmediate(r));
    expect(activeToken).toBe('tok-B');
    expect(realBroadcaster.isStreaming(SESSION_ID)).toBe(true);
    expect(endCalls.some((c) => c.token === 'tok-B')).toBe(false);

    releaseB();
    await loopB;
    expect(activeToken).toBeNull();
  });

  it('Major 3: Stop during SDK preparation after adapter entry prevents delivery and cleans up newly resumed record', async () => {
    // 1. startBotSession: Stop flips inside startChatSession preparation before checkBeforeDispatch runs.
    const hStart = makeHarness();
    let startCancelled = false;
    const startLaunchSpy = jest.fn();
    let startCheckThrew = false;
    hStart.startChatSession.mockImplementationOnce(async (config) => {
      startCancelled = true;
      try {
        (
          config as { checkBeforeDispatch?: () => void }
        ).checkBeforeDispatch?.();
      } catch (err) {
        startCheckThrew = true;
        throw err;
      }
      startLaunchSpy();
      return emptyStream();
    });
    const startRes = await hStart.service.startBotSession({
      botId: 'bot-1',
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Start prompt',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      isCancelled: () => startCancelled,
    });
    expect(startCheckThrew).toBe(true);
    expect(startLaunchSpy).not.toHaveBeenCalled();
    expect(startRes).toMatchObject({
      success: false,
      errorCode: 'SESSION_ENDED',
      confirmedNotDelivered: true,
    });

    // 2. continueBotSession (resume path): Stop flips inside resumeSession preparation before checkBeforeDispatch runs.
    const hResume = makeHarness({ liveStream: false, sessionActive: false });
    let resumeCancelled = false;
    const resumeLaunchSpy = jest.fn();
    let resumeCheckThrew = false;
    hResume.resumeSession.mockImplementationOnce(async (_id, config) => {
      resumeCancelled = true;
      try {
        config?.checkBeforeDispatch?.();
      } catch (err) {
        resumeCheckThrew = true;
        throw err;
      }
      resumeLaunchSpy();
      return emptyStream();
    });
    const resumeRes = await hResume.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Resume prompt',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      isCancelled: () => resumeCancelled,
    });
    expect(resumeCheckThrew).toBe(true);
    expect(resumeLaunchSpy).not.toHaveBeenCalled();
    expect(resumeRes).toMatchObject({
      success: false,
      errorCode: 'SESSION_ENDED',
      confirmedNotDelivered: true,
    });
    expect(hResume.sendMessageToSession).not.toHaveBeenCalled();

    // 3. continueBotSession (send path after fresh resume): Stop flips during message preparation before checkBeforeDispatch;
    //    refuses delivery and tears down the newly resumed record token-matched.
    const hSend = makeHarness({ liveStream: false, sessionActive: false });
    const sendAdapter = hSend.adapter as unknown as {
      getSessionToken: jest.Mock;
      endSessionIfTokenMatches: jest.Mock;
    };
    sendAdapter.getSessionToken = jest.fn(() => 'tok-fresh-resume');
    sendAdapter.endSessionIfTokenMatches = jest.fn(async () => true);
    hSend.resumeSession.mockResolvedValueOnce(
      Object.assign(emptyStream(), {
        createdSessionToken: 'tok-fresh-resume',
      }),
    );
    let sendCancelled = false;
    const sendDispatchSpy = jest.fn();
    let sendCheckThrew = false;
    hSend.sendMessageToSession.mockImplementationOnce(
      async (_id, _prompt, options) => {
        sendCancelled = true;
        try {
          (
            options as { checkBeforeDispatch?: () => void } | undefined
          )?.checkBeforeDispatch?.();
        } catch (err) {
          sendCheckThrew = true;
          throw err;
        }
        sendDispatchSpy();
      },
    );
    const sendRes = await hSend.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Send prompt',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      isCancelled: () => sendCancelled,
    });
    expect(sendCheckThrew).toBe(true);
    expect(sendDispatchSpy).not.toHaveBeenCalled();
    expect(sendRes).toMatchObject({
      success: false,
      errorCode: 'SESSION_ENDED',
      confirmedNotDelivered: true,
    });
    expect(sendAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
      SESSION_ID,
      'tok-fresh-resume',
      'parent-stop',
    );
  });

  it('P2: ordinary/degraded startSession uses the exact caller tabId with no minted routing identity', async () => {
    const h = makeHarness();
    const callerTabId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const res = await h.service.startSession({
      tabId: callerTabId,
      workspacePath: WORKSPACE,
      prompt: 'Fresh ordinary prompt',
    });

    expect(res).toEqual({ success: true });
    expect(h.startChatSession).toHaveBeenCalledTimes(1);
    const launchTabId = h.startChatSession.mock.calls[0]?.[0].tabId;
    expect(launchTabId).toBe(callerTabId);
    expect(h.driverLock.beginRecordAdmission).toHaveBeenCalledWith(callerTabId);
    expect(h.driverLock.assertRecordAdmission).toHaveBeenCalledWith(
      callerTabId,
    );
    expect(h.driverLock.endRecordAdmission).toHaveBeenCalledWith(callerTabId);
    expect(h.streamBroadcaster.streamEventsToWebview).toHaveBeenCalledWith(
      callerTabId,
      expect.anything(),
      callerTabId,
      undefined,
    );
  });

  it('P4: keeps role transfer, old role cleanup, and pendingLineage removal when provenance get or rekey throws during ID resolution', () => {
    const throwingGet = makeHarness({
      associationGet: () => {
        throw new Error('SQLITE_CORRUPT');
      },
    });
    const privGet = throwingGet.service as unknown as {
      appliedRoles: Map<string, string>;
      recoveryRoles?: Map<string, { tabId: string; role: string }>;
      pendingLineage: Map<string, unknown>;
    };
    privGet.appliedRoles.set(TAB_ID, 'page');
    (privGet.recoveryRoles ??= new Map()).set(TAB_ID, {
      tabId: TAB_ID,
      role: 'page',
    });
    privGet.pendingLineage.set(TAB_ID, {
      executionRoot: WORKSPACE,
      roots: [],
    });

    expect(() =>
      throwingGet.emitSessionIdResolved({
        tabId: TAB_ID,
        realSessionId: SESSION_ID,
      }),
    ).not.toThrow();
    expect(throwingGet.logger.warn).toHaveBeenCalled();
    expect(throwingGet.association.rekey).not.toHaveBeenCalled();
    expect(privGet.appliedRoles.get(SESSION_ID)).toBe('page');
    expect(privGet.appliedRoles.has(TAB_ID)).toBe(false);
    expect(privGet.recoveryRoles?.has(TAB_ID)).toBe(false);
    expect(privGet.pendingLineage.has(TAB_ID)).toBe(false);

    const throwingRekey = makeHarness({
      associationGet: () => ({
        state: 'active',
        sessionId: TAB_ID,
        role: 'root',
        botId: 'bot-1',
        workspaceRoot: WORKSPACE,
        parentSessionId: null,
        viaAlias: null,
      }),
      associationRekey: () => {
        throw new Error('SQLITE_BUSY');
      },
    });
    const privRekey = throwingRekey.service as unknown as {
      appliedRoles: Map<string, string>;
      recoveryRoles?: Map<string, { tabId: string; role: string }>;
      pendingLineage: Map<string, unknown>;
    };
    privRekey.appliedRoles.set(TAB_ID, 'page');
    (privRekey.recoveryRoles ??= new Map()).set(TAB_ID, {
      tabId: TAB_ID,
      role: 'page',
    });
    privRekey.pendingLineage.set(TAB_ID, {
      executionRoot: WORKSPACE,
      roots: [],
    });

    expect(() =>
      throwingRekey.emitSessionIdResolved({
        tabId: TAB_ID,
        realSessionId: SESSION_ID,
      }),
    ).not.toThrow();
    expect(throwingRekey.logger.warn).toHaveBeenCalled();
    expect(throwingRekey.association.rekey).toHaveBeenCalledWith(
      TAB_ID,
      SESSION_ID,
    );
    expect(privRekey.appliedRoles.get(SESSION_ID)).toBe('page');
    expect(privRekey.appliedRoles.has(TAB_ID)).toBe(false);
    expect(privRekey.recoveryRoles?.has(TAB_ID)).toBe(false);
    expect(privRekey.pendingLineage.has(TAB_ID)).toBe(false);
  });

  it('P6: fails closed on continueBotSession live permission reset failure or missing setter for ordinary (non-noTools) bot turns', async () => {
    // 1. Live session (e.g. previously raised to auto-edit), reset to ask rejects with noTools=false -> refused, zero sends.
    const hReject = makeHarness({ liveStream: true });
    hReject.setSessionPermissionLevel.mockRejectedValueOnce(
      new Error('SDK setPermissionMode rejected'),
    );
    const rejectedRes = await hReject.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Normal bot turn after live raise',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'ask',
      noTools: false,
    });
    expect(rejectedRes).toMatchObject({
      success: false,
      errorCode: 'PROVIDER_SESSION_RUNTIME_FAILED',
      confirmedNotDelivered: true,
    });
    expect(hReject.sendMessageToSession).not.toHaveBeenCalled();
    expect(hReject.driverLock.abandonDrive).toHaveBeenCalledWith(
      SESSION_ID,
      'drive-attempt',
    );
    expect(hReject.driverLock.settleDrive).toHaveBeenCalledWith(
      SESSION_ID,
      'drive-attempt',
    );

    // 2. Missing setter when current level cannot be proven equal -> refused with BOT_POLICY_UNAVAILABLE, zero sends.
    const hMissingUnknown = makeHarness({
      liveStream: true,
      omitSetSessionPermissionLevel: true,
    });
    const missingUnknownRes = await hMissingUnknown.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Normal bot turn without setter',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'ask',
      noTools: false,
    });
    expect(missingUnknownRes).toMatchObject({
      success: false,
      errorCode: 'BOT_POLICY_UNAVAILABLE',
      confirmedNotDelivered: true,
    });
    expect(hMissingUnknown.sendMessageToSession).not.toHaveBeenCalled();
    expect(hMissingUnknown.driverLock.abandonDrive).toHaveBeenCalledWith(
      SESSION_ID,
      'drive-attempt',
    );

    // 3. Missing setter when live record proves level already matches -> allowed as no-op.
    const hMissingMatched = makeHarness({
      liveStream: true,
      omitSetSessionPermissionLevel: true,
      handoffLifecycle: {
        find: (id: string) =>
          id === SESSION_ID ? { permissionLevel: 'ask' } : undefined,
      },
    });
    const missingMatchedRes = await hMissingMatched.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Normal bot turn with proven matching level',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'ask',
      noTools: false,
    });
    expect(missingMatchedRes).toEqual({ success: true });
    expect(hMissingMatched.sendMessageToSession).toHaveBeenCalledTimes(1);

    // 4. Successful reset on noTools=false -> succeeds and sends.
    const hOk = makeHarness({ liveStream: true });
    const okRes = await hOk.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Normal bot turn with working reset',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'ask',
      noTools: false,
    });
    expect(okRes).toEqual({ success: true });
    expect(hOk.setSessionPermissionLevel).toHaveBeenCalledWith(
      SESSION_ID,
      'ask',
    );
    expect(hOk.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('Finding B: fails closed on continueBotSession when live setSessionEffort or setSessionModel rejects or times out, while ordinary chat still sends', async () => {
    // 1. Bot continuation where setSessionEffort rejects -> refused, no send, drive abandoned.
    const hEffortReject = makeHarness({ liveStream: true });
    hEffortReject.setSessionEffort.mockRejectedValueOnce(
      new Error('SDK setSessionEffort rejected'),
    );
    const effortRes = await hEffortReject.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Bot turn with failing effort',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      effort: 'high',
      permissionLevel: 'ask',
    });
    expect(effortRes).toMatchObject({
      success: false,
      errorCode: 'PROVIDER_SESSION_RUNTIME_FAILED',
      confirmedNotDelivered: true,
    });
    expect(hEffortReject.sendMessageToSession).not.toHaveBeenCalled();
    expect(hEffortReject.driverLock.abandonDrive).toHaveBeenCalledWith(
      SESSION_ID,
      'drive-attempt',
    );
    expect(hEffortReject.driverLock.settleDrive).toHaveBeenCalledWith(
      SESSION_ID,
      'drive-attempt',
    );

    // 2. Bot continuation where setSessionModel rejects -> refused, no send, drive abandoned.
    const hModelReject = makeHarness({ liveStream: true });
    hModelReject.setSessionModel.mockRejectedValueOnce(
      new Error('SDK setSessionModel rejected'),
    );
    const modelRes = await hModelReject.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Bot turn with failing model',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      effort: 'medium',
      permissionLevel: 'ask',
    });
    expect(modelRes).toMatchObject({
      success: false,
      errorCode: 'PROVIDER_SESSION_RUNTIME_FAILED',
      confirmedNotDelivered: true,
    });
    expect(hModelReject.sendMessageToSession).not.toHaveBeenCalled();
    expect(hModelReject.driverLock.abandonDrive).toHaveBeenCalledWith(
      SESSION_ID,
      'drive-attempt',
    );
    expect(hModelReject.driverLock.settleDrive).toHaveBeenCalledWith(
      SESSION_ID,
      'drive-attempt',
    );

    // 3. Bot continuation where setSessionEffort times out -> refused with BOT_POLICY_UNAVAILABLE, no send, drive abandoned.
    jest.useFakeTimers();
    try {
      const hEffortTimeout = makeHarness({ liveStream: true });
      hEffortTimeout.setSessionEffort.mockReturnValueOnce(
        new Promise(() => undefined),
      );
      const timeoutPromise = hEffortTimeout.service.continueBotSession({
        botId: 'bot-1',
        botRunId: 'run-1',
        sessionId: SESSION_ID,
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
        prompt: 'Bot turn with hanging effort',
        systemPrompt: 'sys',
        model: 'claude-sonnet-4-5',
        effort: 'high',
        permissionLevel: 'ask',
      });
      await jest.advanceTimersByTimeAsync(LIVE_TURN_SETTINGS_TIMEOUT_MS);
      const timeoutRes = await timeoutPromise;
      expect(timeoutRes).toMatchObject({
        success: false,
        errorCode: 'BOT_POLICY_UNAVAILABLE',
        confirmedNotDelivered: true,
      });
      expect(hEffortTimeout.sendMessageToSession).not.toHaveBeenCalled();
      expect(hEffortTimeout.driverLock.abandonDrive).toHaveBeenCalledWith(
        SESSION_ID,
        'drive-attempt',
      );
    } finally {
      jest.useRealTimers();
    }

    // 4. Missing setters or no saved model/effort -> no-op, still sends.
    const hOmittedSetters = makeHarness({
      liveStream: true,
      omitSetSessionModel: true,
      omitSetSessionEffort: true,
    });
    const omittedRes = await hOmittedSetters.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Bot turn without model/effort setters',
      systemPrompt: 'sys',
      model: 'claude-sonnet-4-5',
      effort: 'low',
      permissionLevel: 'ask',
    });
    expect(omittedRes).toEqual({ success: true });
    expect(hOmittedSetters.sendMessageToSession).toHaveBeenCalledTimes(1);

    const hNoSettings = makeHarness({ liveStream: true });
    const noSettingsRes = await hNoSettings.service.continueBotSession({
      botId: 'bot-1',
      botRunId: 'run-1',
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Bot turn without model or effort',
      systemPrompt: 'sys',
      model: '',
      permissionLevel: 'ask',
    });
    expect(noSettingsRes).toEqual({ success: true });
    expect(hNoSettings.setSessionModel).not.toHaveBeenCalled();
    expect(hNoSettings.setSessionEffort).not.toHaveBeenCalled();
    expect(hNoSettings.sendMessageToSession).toHaveBeenCalledTimes(1);

    // 5. Ordinary chat with the same setSessionEffort/setSessionModel rejections still sends.
    const hChat = makeHarness({
      liveStream: true,
      sessionMetadata: undefined,
    });
    hChat.setSessionEffort.mockRejectedValueOnce(
      new Error('SDK setSessionEffort rejected'),
    );
    hChat.setSessionModel.mockRejectedValueOnce(
      new Error('SDK setSessionModel rejected'),
    );
    const chatRes = await hChat.service.continueSession({
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
      prompt: 'Ordinary chat turn',
      model: 'claude-sonnet-4-5',
      effort: 'high',
    });
    expect(chatRes).toMatchObject({ success: true, sessionId: SESSION_ID });
    expect(hChat.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('refuses a bot send when a live setter throws synchronously and leaves no orphan deadline', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    jest.useFakeTimers();
    try {
      for (const setter of ['setSessionEffort', 'setSessionModel'] as const) {
        const h = makeHarness({ liveStream: true });
        h[setter].mockImplementationOnce(() => {
          throw new Error(`${setter} threw synchronously`);
        });
        const res = await h.service.continueBotSession({
          botId: 'bot-1',
          botRunId: 'run-1',
          sessionId: SESSION_ID,
          tabId: TAB_ID,
          workspacePath: WORKSPACE,
          prompt: 'Bot turn with a throwing setter',
          systemPrompt: 'sys',
          model: 'claude-sonnet-4-5',
          effort: 'high',
          permissionLevel: 'ask',
        });
        expect(res).toMatchObject({
          success: false,
          confirmedNotDelivered: true,
        });
        expect(h.sendMessageToSession).not.toHaveBeenCalled();
        expect(h.driverLock.abandonDrive).toHaveBeenCalledTimes(1);
      }
      await jest.advanceTimersByTimeAsync(LIVE_TURN_SETTINGS_TIMEOUT_MS * 2);
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      jest.useRealTimers();
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
