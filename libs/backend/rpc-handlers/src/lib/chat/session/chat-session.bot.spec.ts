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

import { SessionAdmissionRefusedError } from '@ptah-extension/agent-sdk';
import type { IBotSessionAssociation } from '@ptah-extension/memory-contracts';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type {
  AgentSessionResumeConfig,
  SessionId,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { createMockModelSettings } from '../../../test-utils/mock-settings';
import { ChatSessionService } from './chat-session.service';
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
    liveStream?: boolean;
    sessionActive?: boolean;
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

  const startChatSession = jest.fn(async () => {
    callOrder.push('startChatSession');
    return emptyStream();
  });
  const resumeSession = jest.fn<
    Promise<AsyncGenerator<never, void, unknown>>,
    [SessionId, AgentSessionResumeConfig | undefined]
  >(async () => {
    callOrder.push('resumeSession');
    return emptyStream();
  });
  const sendMessageToSession = jest.fn(async () => {
    callOrder.push('sendMessageToSession');
  });
  const setSessionPermissionLevel = jest.fn().mockResolvedValue(undefined);
  const adapter = {
    startChatSession,
    resumeSession,
    sendMessageToSession,
    setSessionModel: jest.fn().mockResolvedValue(undefined),
    setSessionEffort: jest.fn().mockResolvedValue(undefined),
    setSessionPermissionLevel,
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
    rekey: jest.fn(() => {
      callOrder.push('rekey');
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
      hydrateResumeState: jest.fn(),
      getResumableBySession: jest.fn().mockReturnValue([]),
      getInterruptedBySession: jest.fn().mockReturnValue([]),
    } as never,
    {
      intercept: jest.fn().mockReturnValue({ action: 'passthrough' }),
    } as never,
    {
      get: jest.fn().mockResolvedValue({ botId: 'bot-1' }),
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
    { hasSession: jest.fn().mockReturnValue(false) } as never,
    {
      streamEventsToWebview: jest.fn(),
      isStreaming: jest.fn().mockReturnValue(options.liveStream ?? false),
    } as never,
    {} as never,
    {} as never,
    createMockModelSettings() as never,
    { getProviderKey: jest.fn().mockResolvedValue(undefined) } as never,
    {
      resolveStoredModel: jest.fn((_p: string, m: string) => m || 'default'),
      resolveProviderProfileForWorkspace: jest.fn().mockResolvedValue({
        providerId: options.activeProviderId ?? 'anthropic',
        model: 'claude-sonnet-4-5',
      }),
    } as never,
    { resolveSessionFields: jest.fn().mockResolvedValue({}) } as never,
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
    createFakeDriverLockCoordinator() as never,
    undefined,
    null,
    undefined,
    undefined,
    undefined,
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
    callOrder,
    startChatSession,
    resumeSession,
    sendMessageToSession,
    setSessionPermissionLevel,
    adapter,
    association,
    emitSessionIdResolved: (payload: {
      tabId?: string;
      realSessionId: string;
    }) => resolvedListener?.(payload),
  };
}

describe('ChatSessionService — bot start & continue', () => {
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

    h.emitSessionIdResolved({ tabId: TAB_ID, realSessionId: SESSION_ID });
    expect(h.association.rekey).toHaveBeenCalledWith(TAB_ID, SESSION_ID);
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
        admission: 'require-idle',
      }),
    );

    const hInactive = makeHarness({ liveStream: false, sessionActive: false });
    const resumeRes = await hInactive.service.continueBotSession({
      botId: 'bot-1',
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
  });

  it('maps TURN_IN_FLIGHT and mismatched provenance on continueBotSession', async () => {
    const hBusy = makeHarness({ liveStream: true });
    hBusy.sendMessageToSession.mockRejectedValueOnce(
      new SessionAdmissionRefusedError('busy', SESSION_ID),
    );
    await expect(
      hBusy.service.continueBotSession({
        botId: 'bot-1',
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
});
