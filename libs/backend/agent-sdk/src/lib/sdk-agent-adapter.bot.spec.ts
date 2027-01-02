/**
 * SdkAgentAdapter — bot session wiring, runtime refusal, steer/stop turn
 * interrupt keeping the session, and optional DI compatibility (Bots phase 2b, B3b).
 */
import 'reflect-metadata';
import { container as rootContainer } from 'tsyringe';
import {
  TOKENS,
  type ConfigManager,
  type Logger,
  type SentryService,
} from '@ptah-extension/vscode-core';
import {
  PlatformType,
  PLATFORM_TOKENS,
  type IPlatformInfo,
} from '@ptah-extension/platform-core';
import {
  createMockLogger,
  createFakeAsyncGenerator,
} from '@ptah-extension/shared/testing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import {
  type AuthEnv,
  type BotRunPolicySnapshot,
  type ProviderProfile,
  type SessionId,
} from '@ptah-extension/shared';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers-tokens';
import { MEMORY_CONTRACT_TOKENS } from '@ptah-extension/memory-contracts';
import { SDK_TOKENS } from './di/tokens';
import { registerSdkServices } from './di/register';
import {
  BotRuntimeUnsupportedError,
  SdkAgentAdapter,
} from './sdk-agent-adapter';
import { BotPolicyUnavailableError } from './helpers/sdk-query-options-builder';
import { BOT_HOST_DENIED_TOOLS } from './permission/bot-host-denied-tools';
import type {
  BotRunPolicyLookup,
  BotRunPolicyProvider,
} from './permission/bot-run-policy.provider';
import { SdkRuntimeStateService } from './helpers/sdk-runtime-state.service';
import { SdkAdapterEvents } from './helpers/sdk-adapter-events.service';
import { SessionActivityRegistry } from './helpers/session-activity-registry';
import { SessionIdResolvedCallbackRegistry } from './helpers/session-id-resolved-callback-registry';
import { AgentNoticeCallbackRegistry } from './helpers/agent-notice-callback-registry';
import { SessionStatsOwnerService } from './session-stats/session-stats-owner.service';
import { SdkPermissionHandler } from './sdk-permission-handler';
import type {
  SessionMetadata,
  SessionMetadataStore,
} from './session-metadata-store';
import type { SessionHistoryReaderService } from './session-history-reader.service';
import type { SessionLifecycleManager } from './helpers/session-lifecycle-manager';
import type { ClaudeCliDetector } from './detector/claude-cli-detector';
import type {
  ExecuteQueryResult,
  SdkModelService,
  SdkModuleLoader,
  SessionForkService,
  StreamTransformer,
} from './helpers';
import type { IAuthEnvProvider } from './auth-env.port';
import type { SDKMessage } from './types/sdk-types/claude-sdk.types';

const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const REAL_SESSION_ID = '11111111-2222-4333-8444-555555555555' as SessionId;
const WORKSPACE = '/workspace/bot-adapter';
const BOT_ID = 'bot-1';

const ENHANCED_PROMPTS_SERVICE = Symbol.for('SdkEnhancedPromptsService');

function makePolicy(
  overrides: Partial<BotRunPolicySnapshot> = {},
): BotRunPolicySnapshot {
  return {
    mode: 'ask',
    initialLevel: 'ask',
    allow: [],
    deny: [],
    hostDeny: [...BOT_HOST_DENIED_TOOLS],
    ...overrides,
  };
}

function makeAdapterHarness(
  options: {
    botRunPolicies?: BotRunPolicyProvider;
    activeProviderId?: string;
    storedMetadata?: SessionMetadata | null;
    createMetadataError?: Error;
    interruptResult?: boolean;
    accountingAuthEnv?: AuthEnv;
    ownerResolver?: {
      ownerForSession: jest.Mock;
    };
  } = {},
) {
  const logger = createMockLogger();
  const config = {
    get: jest.fn(),
    set: jest.fn(async () => undefined),
  };
  const runtimeState = new SdkRuntimeStateService(logger as unknown as Logger);
  runtimeState.setCliJsPath('/mock/cli.js');
  runtimeState.setHealth({
    status: 'available',
    lastCheck: Date.now(),
  });

  const metadataStore = {
    create: jest.fn(async () => {
      if (options.createMetadataError) throw options.createMetadataError;
      return {
        sessionId: REAL_SESSION_ID,
        name: 'Bot Session',
        workspaceId: WORKSPACE,
        createdAt: 1,
        lastActiveAt: 1,
        totalCost: 0,
        totalTokens: { input: 0, output: 0 },
      };
    }),
    touch: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue(options.storedMetadata ?? null),
    updateProvider: jest.fn().mockResolvedValue(undefined),
    setChildUserLevel: jest.fn().mockResolvedValue('written'),
    getChildUserLevel: jest.fn().mockResolvedValue(undefined),
  };

  const authManager = {
    configureAuthentication: jest.fn().mockResolvedValue({
      configured: true,
      details: [],
    }),
    clearAuthentication: jest.fn(),
    resolveActiveAuth: jest.fn().mockReturnValue({
      authMethod: 'apiKey',
      providerId: options.activeProviderId ?? 'anthropic',
    }),
    resolveActiveAuthWithDefault: jest.fn().mockResolvedValue({
      authMethod: 'apiKey',
      providerId: options.activeProviderId ?? 'anthropic',
    }),
    resolveActiveAuthForPath: jest.fn().mockReturnValue({
      authMethod: 'apiKey',
      providerId: options.activeProviderId ?? 'anthropic',
    }),
  };

  let sessionActive = true;
  let capturedOnSessionIdResolved:
    ((tabId: string | undefined, realSessionId: string) => void) | undefined;

  const sessionLifecycle = {
    executeQuery: jest.fn<
      Promise<ExecuteQueryResult>,
      [
        Parameters<SessionLifecycleManager['executeQuery']>[0] & {
          checkBeforeDispatch?: () => void;
        },
      ]
    >(async (): Promise<ExecuteQueryResult> => ({
      sdkQuery: createFakeAsyncGenerator<SDKMessage>(
        [],
      ) as unknown as ExecuteQueryResult['sdkQuery'],
      initialModel: 'claude-sonnet-4',
      abortController: new AbortController(),
      activityWatchdog: {
        beginTurn: jest.fn(),
        endTurn: jest.fn(),
        hold: jest.fn(),
        release: jest.fn(),
      } as unknown as ExecuteQueryResult['activityWatchdog'],
      onMessage: jest.fn(),
      onStreamEnd: jest.fn(),
      beforeLiveStatsDispose: jest.fn(),
      sessionToken: 'tok-1',
      usageCostSource: 'reported',
      accountingAuthEnv: options.accountingAuthEnv ?? ({} as AuthEnv),
      capacityRoute: { kind: 'native', providerId: 'anthropic' },
    })),
    find: jest.fn(() =>
      sessionActive
        ? { tabId: TAB_ID, realSessionId: REAL_SESSION_ID }
        : undefined,
    ),
    bindRealSessionId: jest.fn().mockReturnValue('bound'),
    getSessionToken: jest.fn().mockReturnValue('tok-1'),
    endSession: jest.fn(async () => {
      sessionActive = false;
      return 'ended' as const;
    }),
    endSessionIfTokenMatches: jest.fn().mockResolvedValue(true),
    sendMessage: jest.fn(async () => undefined),
    executeSlashCommandQuery: jest.fn(async () => ({
      sdkQuery: createFakeAsyncGenerator<SDKMessage>(
        [],
      ) as unknown as ExecuteQueryResult['sdkQuery'],
      initialModel: 'claude-sonnet-4',
      abortController: new AbortController(),
      activityWatchdog: {
        beginTurn: jest.fn(),
        endTurn: jest.fn(),
        hold: jest.fn(),
        release: jest.fn(),
      } as unknown as ExecuteQueryResult['activityWatchdog'],
      onMessage: jest.fn(),
      onStreamEnd: jest.fn(),
      beforeLiveStatsDispose: jest.fn(),
      sessionToken: 'tok-slash',
      usageCostSource: 'reported',
      accountingAuthEnv: options.accountingAuthEnv ?? ({} as AuthEnv),
      capacityRoute: { kind: 'native', providerId: 'anthropic' },
    })),
    interruptCurrentTurn: jest.fn(async () => options.interruptResult ?? true),
    isSessionActive: jest.fn(() => sessionActive),
    onSessionEvicted: jest.fn().mockReturnValue(() => undefined),
    onRecordRemoved: jest.fn().mockReturnValue(() => undefined),
    getLiveSessionIds: jest.fn().mockReturnValue([]),
  };

  const streamTransformer = {
    transform: jest.fn(
      (args: { onSessionIdResolved?: typeof capturedOnSessionIdResolved }) => {
        capturedOnSessionIdResolved = args.onSessionIdResolved;
        return createFakeAsyncGenerator([]);
      },
    ),
  };

  const adapter = new SdkAgentAdapter(
    logger as unknown as Logger,
    config as unknown as ConfigManager,
    runtimeState,
    metadataStore as unknown as SessionMetadataStore,
    authManager as unknown as IAuthEnvProvider,
    sessionLifecycle as unknown as SessionLifecycleManager,
    {
      findExecutable: jest.fn(),
      configure: jest.fn(),
      clearCache: jest.fn(),
    } as unknown as ClaudeCliDetector,
    streamTransformer as unknown as StreamTransformer,
    {
      getQueryFunction: jest.fn(),
      preloadSdk: jest.fn(),
    } as unknown as SdkModuleLoader,
    { resolveModelId: jest.fn((m: string) => m) } as unknown as SdkModelService,
    {
      type: PlatformType.VSCode,
      extensionPath: '/fake/ext',
      globalStoragePath: '/fake/global',
      workspaceStoragePath: '/fake/ws',
    } as unknown as IPlatformInfo,
    {} as unknown as SessionForkService,
    { captureException: jest.fn() } as unknown as SentryService,
    new SdkAdapterEvents(logger as unknown as Logger),
    new SessionActivityRegistry(logger as unknown as Logger),
    createMockWorkspaceProvider({
      getWorkspaceRoot: () => WORKSPACE,
      getWorkspaceFolders: () => [WORKSPACE],
    }),
    new SessionIdResolvedCallbackRegistry(logger as unknown as Logger),
    new SessionStatsOwnerService(),
    {
      readSessionUsagePrefix: jest.fn().mockResolvedValue(null),
      readLastSavedCostState: jest.fn().mockResolvedValue(null),
    } as unknown as SessionHistoryReaderService,
    {
      observe: jest.fn(),
      observeLive: jest.fn(),
      observeInTurn: jest.fn(),
      observeToolUses: jest.fn(),
      onBudgetStreamEnd: jest.fn(),
      recordCompaction: jest.fn(),
      release: jest.fn(),
      clearAll: jest.fn(),
      setBoundaryPublisher: jest.fn(),
    },
    { active: jest.fn().mockReturnValue(null) },
    null,
    new AgentNoticeCallbackRegistry(logger as unknown as Logger),
    (options.ownerResolver ?? null) as never,
    null,
    undefined,
    options.botRunPolicies,
  );
  // Mark initialized cleanly via runtimeState + private flag used in unit specs
  (adapter as unknown as { initialized: boolean }).initialized = true;

  return {
    adapter,
    authManager,
    metadataStore,
    sessionLifecycle,
    triggerInit: async (realId: string = REAL_SESSION_ID) => {
      await capturedOnSessionIdResolved?.(TAB_ID, realId);
    },
  };
}

function activeProvider(
  policy: BotRunPolicySnapshot = makePolicy(),
): BotRunPolicyProvider {
  return {
    lookup: jest.fn((): BotRunPolicyLookup => ({
      kind: 'active',
      botId: BOT_ID,
      runId: 'run-1',
      policy,
    })),
  };
}

describe('SdkAgentAdapter — bot sessions & runtime enforcement', () => {
  afterEach(() => {
    rootContainer.clearInstances();
  });

  it('passes sessionConfig.botId through startChatSession and persists the botId marker on init', async () => {
    const h = makeAdapterHarness({ botRunPolicies: activeProvider() });

    await h.adapter.startChatSession({
      tabId: TAB_ID,
      projectPath: WORKSPACE,
      model: 'claude-sonnet-4',
      botId: BOT_ID,
      prompt: 'Hello bot',
    });

    expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionConfig: expect.objectContaining({
          botId: BOT_ID,
          tabId: TAB_ID,
        }),
      }),
    );

    await h.triggerInit(REAL_SESSION_ID);

    expect(h.metadataStore.create).toHaveBeenCalledWith(
      REAL_SESSION_ID,
      WORKSPACE,
      expect.any(String),
      'created',
      undefined,
      'anthropic',
      undefined,
      undefined,
      undefined,
      undefined,
      BOT_ID,
    );
  });

  it('fails closed (ends session) if persisting the botId marker fails on init', async () => {
    const h = makeAdapterHarness({
      botRunPolicies: activeProvider(),
      createMetadataError: new Error('disk full'),
    });

    await h.adapter.startChatSession({
      tabId: TAB_ID,
      projectPath: WORKSPACE,
      model: 'claude-sonnet-4',
      botId: BOT_ID,
    });

    await h.triggerInit(REAL_SESSION_ID);

    expect(h.sessionLifecycle.endSession).toHaveBeenCalledWith(
      TAB_ID,
      'internal-abort',
    );
  });

  it('passes botId from stored metadata marker through resumeSession and uses policy level', async () => {
    const h = makeAdapterHarness({
      botRunPolicies: activeProvider(
        makePolicy({ mode: 'ask', initialLevel: 'ask' }),
      ),
      storedMetadata: {
        sessionId: REAL_SESSION_ID,
        name: 'Bot Session',
        workspaceId: WORKSPACE,
        createdAt: 1,
        lastActiveAt: 1,
        totalCost: 0,
        totalTokens: { input: 0, output: 0 },
        botId: BOT_ID,
      },
    });

    await h.adapter.resumeSession(REAL_SESSION_ID, {
      projectPath: WORKSPACE,
      model: 'claude-sonnet-4',
      tabId: TAB_ID,
    });

    expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        resumeSessionId: REAL_SESSION_ID,
        permissionLevel: 'ask',
        sessionConfig: expect.objectContaining({
          botId: BOT_ID,
        }),
      }),
    );
  });

  it('refuses BOT_RUNTIME_UNSUPPORTED on start and resume when runtime is not claude-sdk', async () => {
    const h = makeAdapterHarness({ botRunPolicies: activeProvider() });

    await expect(
      h.adapter.startChatSession({
        tabId: TAB_ID,
        projectPath: WORKSPACE,
        model: 'gpt-5',
        botId: BOT_ID,
        runtime: 'codex-app-server',
      }),
    ).rejects.toMatchObject({
      code: 'BOT_RUNTIME_UNSUPPORTED',
    });
    expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();

    const nonSdkProfile = {
      providerId: 'openai-codex',
      model: 'gpt-5',
      authEnv: {} as AuthEnv,
    } as unknown as ProviderProfile;

    await expect(
      h.adapter.startChatSession({
        tabId: TAB_ID,
        projectPath: WORKSPACE,
        model: 'gpt-5',
        botId: BOT_ID,
        providerProfile: nonSdkProfile,
      }),
    ).rejects.toBeInstanceOf(BotRuntimeUnsupportedError);

    const hCodexStored = makeAdapterHarness({
      botRunPolicies: activeProvider(),
      storedMetadata: {
        sessionId: REAL_SESSION_ID,
        name: 'Codex Session',
        workspaceId: WORKSPACE,
        createdAt: 1,
        lastActiveAt: 1,
        totalCost: 0,
        totalTokens: { input: 0, output: 0 },
        botId: BOT_ID,
        codexExecution: {
          version: 1,
          runtime: 'codex-app-server',
          providerId: 'openai-codex',
          sessionId: REAL_SESSION_ID,
          workspaceId: WORKSPACE,
          codex: { normalizedHome: '/tmp/codex' },
        } as unknown as SessionMetadata['codexExecution'],
      },
    });

    await expect(
      hCodexStored.adapter.resumeSession(REAL_SESSION_ID, {
        projectPath: WORKSPACE,
        model: 'gpt-5',
      }),
    ).rejects.toMatchObject({ code: 'BOT_RUNTIME_UNSUPPORTED' });
  });

  describe('a bot chat in a worktree', () => {
    const WORKTREE = `${WORKSPACE}/.worktrees/one`;
    const harness = (providers: { workspace: string; worktree: string }) => {
      const h = makeAdapterHarness({
        botRunPolicies: activeProvider(),
        storedMetadata: {
          sessionId: REAL_SESSION_ID,
          name: 'Bot Session',
          workspaceId: WORKSPACE,
          createdAt: 1,
          lastActiveAt: 1,
          totalCost: 0,
          totalTokens: { input: 0, output: 0 },
          botId: BOT_ID,
        },
      });
      h.authManager.resolveActiveAuthForPath.mockImplementation(
        (path: string) => ({
          authMethod: 'apiKey',
          providerId:
            path === WORKSPACE ? providers.workspace : providers.worktree,
        }),
      );
      const config = { projectPath: WORKTREE, model: 'claude-sonnet-4' };
      return {
        ...h,
        start: () =>
          h.adapter.startChatSession({
            ...config,
            tabId: TAB_ID,
            workspaceId: WORKSPACE,
            botId: BOT_ID,
          }),
        resume: () =>
          h.adapter.resumeSession(REAL_SESSION_ID, {
            ...config,
            tabId: TAB_ID,
          }),
      };
    };
    const live = (h: ReturnType<typeof harness>) =>
      h.sessionLifecycle.find.mockReturnValue({
        tabId: TAB_ID,
        realSessionId: REAL_SESSION_ID,
        query: createFakeAsyncGenerator<SDKMessage>([]),
        config: { projectPath: WORKTREE, workspaceId: WORKSPACE },
      } as never);

    it('is refused when the provider of its workspace is not supported', async () => {
      const providers = { workspace: 'openai-codex', worktree: 'anthropic' };
      const refused = { code: 'BOT_RUNTIME_UNSUPPORTED' };

      await expect(harness(providers).start()).rejects.toMatchObject(refused);
      await expect(harness(providers).resume()).rejects.toMatchObject(refused);
      const h = harness(providers);
      live(h);
      await expect(h.resume()).rejects.toMatchObject(refused);
    });

    it('checks a live chat for the workspace that it runs in', async () => {
      const h = harness({ workspace: 'openai-codex', worktree: 'anthropic' });
      live(h);
      await expect(
        h.adapter.resumeSession(REAL_SESSION_ID, {
          projectPath: WORKTREE,
          workspaceId: WORKTREE,
          model: 'claude-sonnet-4',
          tabId: TAB_ID,
        }),
      ).rejects.toMatchObject({ code: 'BOT_RUNTIME_UNSUPPORTED' });
    });

    it('is not refused for the provider of the worktree folder', async () => {
      const providers = { workspace: 'anthropic', worktree: 'openai-codex' };

      await expect(harness(providers).start()).resolves.toBeDefined();
      await expect(harness(providers).resume()).resolves.toBeDefined();
      const h = harness(providers);
      live(h);
      await expect(h.resume()).resolves.toBeDefined();
    });
  });

  it('refuses BOT_POLICY_UNAVAILABLE when botId is set without an active policy', async () => {
    const h = makeAdapterHarness({
      botRunPolicies: { lookup: jest.fn(() => ({ kind: 'none' })) },
    });

    await expect(
      h.adapter.startChatSession({
        tabId: TAB_ID,
        projectPath: WORKSPACE,
        model: 'claude-sonnet-4',
        botId: BOT_ID,
      }),
    ).rejects.toBeInstanceOf(BotPolicyUnavailableError);
    expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
  });

  it('interruptCurrentTurn interrupts the active turn for steer/stop and keeps the session alive', async () => {
    const h = makeAdapterHarness({
      botRunPolicies: activeProvider(),
      interruptResult: true,
    });

    const interrupted = await h.adapter.interruptCurrentTurn(
      REAL_SESSION_ID,
      'user-stop',
    );

    expect(interrupted).toBe(true);
    expect(h.sessionLifecycle.interruptCurrentTurn).toHaveBeenCalledWith(
      REAL_SESSION_ID,
      'user-stop',
    );
    expect(h.sessionLifecycle.endSession).not.toHaveBeenCalled();
    expect(h.adapter.isSessionActive(REAL_SESSION_ID)).toBe(true);
  });

  it('Major 2 / Minor 4: resumeSession returns createdSessionToken from executeQuery even if record swaps during billing await, and flags reusedExistingStream', async () => {
    // 1. New resume creates tok-1 via executeQuery; during runBillingMetadata's ownerForSession await,
    //    another record swaps in AFTER query creation and BEFORE resumeSession returns.
    const eventsOrder: string[] = [];
    let activeRecord:
      | { tabId: string; realSessionId: string; token: string; query?: object }
      | undefined;
    const ownerForSession = jest.fn(async () => {
      eventsOrder.push('billing-owner-start');
      // Query creation already happened before billing metadata runs.
      expect(hCreate.sessionLifecycle.executeQuery).toHaveBeenCalledTimes(1);
      expect(activeRecord?.token).toBe('tok-1');
      // Swap active record during billing metadata await.
      activeRecord = {
        tabId: TAB_ID,
        realSessionId: REAL_SESSION_ID,
        token: 'tok-replacement',
      };
      eventsOrder.push('billing-owner-swapped');
      return { key: 'owner-1', identityKind: 'api-key' as const };
    });
    const hCreate = makeAdapterHarness({
      botRunPolicies: activeProvider(),
      accountingAuthEnv: { ANTHROPIC_API_KEY: 'sk-ant-test' } as AuthEnv,
      ownerResolver: { ownerForSession },
      storedMetadata: {
        sessionId: REAL_SESSION_ID,
        name: 'Bot Session',
        workspaceId: WORKSPACE,
        createdAt: 1,
        lastActiveAt: 1,
        totalCost: 0,
        totalTokens: { input: 0, output: 0 },
        botId: BOT_ID,
      },
    });
    const defaultExecute =
      hCreate.sessionLifecycle.executeQuery.getMockImplementation();
    if (!defaultExecute) throw new Error('Expected default executeQuery mock');
    hCreate.sessionLifecycle.executeQuery.mockImplementationOnce(
      async (cfg) => {
        const res = await defaultExecute(cfg);
        activeRecord = {
          tabId: TAB_ID,
          realSessionId: REAL_SESSION_ID,
          token: res.sessionToken,
        };
        eventsOrder.push('query-created');
        return res;
      },
    );
    hCreate.sessionLifecycle.find.mockImplementation(
      () => activeRecord as never,
    );
    hCreate.sessionLifecycle.getSessionToken.mockImplementation(
      () => activeRecord?.token ?? null,
    );

    const createdStream = await hCreate.adapter.resumeSession(REAL_SESSION_ID, {
      projectPath: WORKSPACE,
      model: 'claude-sonnet-4',
    });
    eventsOrder.push('resume-returned');
    expect(eventsOrder).toEqual([
      'query-created',
      'billing-owner-start',
      'billing-owner-swapped',
      'resume-returned',
    ]);
    expect(ownerForSession).toHaveBeenCalledWith(REAL_SESSION_ID);
    expect(hCreate.adapter.getSessionToken(REAL_SESSION_ID)).toBe(
      'tok-replacement',
    );
    expect(createdStream.createdSessionToken).toBe('tok-1');
    expect(createdStream.reusedExistingStream).toBeUndefined();

    // 2. Active session with query returns reusedExistingStream: true and no createdSessionToken.
    const hReuse = makeAdapterHarness({
      botRunPolicies: activeProvider(),
    });
    hReuse.sessionLifecycle.find.mockReturnValue({
      tabId: TAB_ID,
      realSessionId: REAL_SESSION_ID,
      token: 'tok-existing',
      query: {},
      currentModel: 'claude-sonnet-4',
      usageCostSource: 'reported',
      accountingAuthEnv: {},
      capacityRoute: { kind: 'native', providerId: 'anthropic' },
    } as never);

    const reusedStream = await hReuse.adapter.resumeSession(REAL_SESSION_ID, {
      projectPath: WORKSPACE,
      model: 'claude-sonnet-4',
    });
    expect(reusedStream.reusedExistingStream).toBe(true);
    expect(reusedStream.createdSessionToken).toBeUndefined();
    expect(hReuse.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
  });

  it('Major 3: resumeSession forwards checkBeforeDispatch to executeQuery and omits it when absent', async () => {
    const hWith = makeAdapterHarness({
      botRunPolicies: activeProvider(),
    });
    const checkBeforeDispatch = jest.fn();
    await hWith.adapter.resumeSession(REAL_SESSION_ID, {
      projectPath: WORKSPACE,
      model: 'claude-sonnet-4',
      botId: BOT_ID,
      checkBeforeDispatch,
    });
    const callWith = hWith.sessionLifecycle.executeQuery.mock.calls[0]?.[0];
    expect(callWith?.checkBeforeDispatch).toBe(checkBeforeDispatch);
    expect(callWith?.sessionConfig).not.toHaveProperty('checkBeforeDispatch');

    const hWithout = makeAdapterHarness({
      botRunPolicies: activeProvider(),
    });
    await hWithout.adapter.resumeSession(REAL_SESSION_ID, {
      projectPath: WORKSPACE,
      model: 'claude-sonnet-4',
    });
    const callWithout =
      hWithout.sessionLifecycle.executeQuery.mock.calls[0]?.[0];
    expect(callWithout).not.toHaveProperty('checkBeforeDispatch');
  });

  it('Minor 1: ordinary startChatSession and resumeSession omit ownership metadata while explicit bot calls emit it', async () => {
    const hOrdinary = makeAdapterHarness({
      botRunPolicies: { lookup: jest.fn(() => ({ kind: 'none' })) },
    });
    const ordinaryStart = await hOrdinary.adapter.startChatSession({
      tabId: TAB_ID,
      projectPath: WORKSPACE,
      model: 'claude-sonnet-4',
    });
    expect(ordinaryStart.createdSessionToken).toBeUndefined();

    const ordinaryResume = await hOrdinary.adapter.resumeSession(
      REAL_SESSION_ID,
      {
        projectPath: WORKSPACE,
        model: 'claude-sonnet-4',
      },
    );
    expect(ordinaryResume.createdSessionToken).toBeUndefined();
    expect(ordinaryResume.reusedExistingStream).toBeUndefined();

    const hOrdinaryReuse = makeAdapterHarness({
      botRunPolicies: { lookup: jest.fn(() => ({ kind: 'none' })) },
    });
    hOrdinaryReuse.sessionLifecycle.find.mockReturnValue({
      tabId: TAB_ID,
      realSessionId: REAL_SESSION_ID,
      token: 'tok-existing-ordinary',
      query: {},
      currentModel: 'claude-sonnet-4',
      usageCostSource: 'reported',
      accountingAuthEnv: {},
      capacityRoute: { kind: 'native', providerId: 'anthropic' },
    } as never);
    const ordinaryReused = await hOrdinaryReuse.adapter.resumeSession(
      REAL_SESSION_ID,
      {
        projectPath: WORKSPACE,
        model: 'claude-sonnet-4',
      },
    );
    expect(ordinaryReused.reusedExistingStream).toBeUndefined();
    expect(ordinaryReused.createdSessionToken).toBeUndefined();

    const hBot = makeAdapterHarness({ botRunPolicies: activeProvider() });
    const botStart = await hBot.adapter.startChatSession({
      tabId: TAB_ID,
      projectPath: WORKSPACE,
      model: 'claude-sonnet-4',
      botId: BOT_ID,
    });
    expect(botStart.createdSessionToken).toBe('tok-1');

    await hBot.adapter.sendMessageToSession(REAL_SESSION_ID, 'run prompt', {
      botRunId: 'run-1',
    });
    expect(hBot.sessionLifecycle.sendMessage).toHaveBeenCalledWith(
      REAL_SESSION_ID,
      'run prompt',
      undefined,
      undefined,
      expect.objectContaining({ botRunId: 'run-1' }),
    );
  });

  it('resolves SdkAgentAdapter, SdkQueryOptionsBuilder, and SdkPermissionHandler via registerSdkServices without bots bound', () => {
    const c = rootContainer.createChildContainer();
    const logger = createMockLogger() as unknown as Logger;

    c.register(TOKENS.LOGGER, { useValue: logger });
    c.register(PLATFORM_TOKENS.HOST_ATTENTION_NOTIFICATIONS, {
      useValue: {
        present: jest.fn(),
        resolve: jest.fn(),
        isEligible: jest.fn(() => false),
        open: jest.fn(),
        dispose: jest.fn(),
      },
    });
    c.register(TOKENS.CONFIG_MANAGER, {
      useValue: {
        get: jest.fn(() => undefined),
        set: jest.fn(async () => undefined),
        getWithDefault: jest.fn((_k: string, d: unknown) => d),
        watch: jest.fn(() => ({ dispose: jest.fn() })),
      },
    });
    c.register(PLATFORM_TOKENS.SECRET_STORAGE, {
      useValue: {
        get: jest.fn(async () => undefined),
        store: jest.fn(async () => undefined),
        delete: jest.fn(async () => undefined),
        onDidChange: jest.fn(() => ({ dispose: jest.fn() })),
      },
    });
    c.register(TOKENS.AUTH_SECRETS_SERVICE, {
      useValue: {
        getProviderKey: jest.fn(async () => undefined),
        hasProviderKey: jest.fn(async () => false),
      },
    });
    c.register(TOKENS.SUBAGENT_REGISTRY_SERVICE, {
      useValue: { register: jest.fn(), unregister: jest.fn(), get: jest.fn() },
    });
    c.register(TOKENS.GIT_INFO_SERVICE, { useValue: {} });
    c.register(Symbol.for('WorkspaceScopeResolver'), {
      useValue: { read: jest.fn(() => undefined) },
    });
    c.register(TOKENS.SENTRY_SERVICE, {
      useValue: { captureException: jest.fn(), captureMessage: jest.fn() },
    });
    c.register(TOKENS.WEBVIEW_MANAGER, {
      useValue: { broadcastMessage: jest.fn(async () => undefined) },
    });
    c.register(ENHANCED_PROMPTS_SERVICE, {
      useValue: { setAnalysisReader: jest.fn(), getStatus: jest.fn() },
    });
    c.register(PLATFORM_TOKENS.PLATFORM_INFO, {
      useValue: {
        platform: process.platform,
        arch: process.arch,
        osVersion: 'test',
      },
    });
    c.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      useValue: {
        getWorkspaceFolders: jest.fn(() => []),
        getConfiguration: jest.fn(() => ({ get: jest.fn() })),
        onDidChangeWorkspaceFolders: jest.fn(() => ({ dispose: jest.fn() })),
      },
    });
    c.register(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE, {
      useValue: {
        get: jest.fn(() => undefined),
        update: jest.fn(async () => undefined),
        keys: jest.fn(() => []),
      },
    });
    c.register(PLATFORM_TOKENS.OUTPUT_CHANNEL, {
      useValue: {
        append: jest.fn(),
        appendLine: jest.fn(),
        clear: jest.fn(),
        show: jest.fn(),
        hide: jest.fn(),
        dispose: jest.fn(),
      },
    });
    c.register(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW, {
      useValue: { get: () => null, active: () => null, revision: () => 0 },
    });
    c.register(AUTH_PROVIDERS_TOKENS.SDK_MODEL_RESOLVER, {
      useValue: { resolve: jest.fn((tier: string) => tier) },
    });
    c.register(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER, {
      useValue: { resolve: jest.fn() },
    });
    c.register(AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER, {
      useValue: {
        configureAuthentication: jest.fn(),
        clearAuthentication: jest.fn(),
        resolveActiveAuth: jest.fn(),
        resolveActiveAuthWithDefault: jest.fn(),
        resolveActiveAuthForPath: jest.fn(),
      },
    });
    c.register(MEMORY_CONTRACT_TOKENS.MEMORY_READER, {
      useValue: { search: jest.fn() },
    });
    c.register(MEMORY_CONTRACT_TOKENS.MEMORY_LISTER, {
      useValue: { listAll: jest.fn() },
    });
    c.register(SDK_TOKENS.PRICING_PROVIDER, {
      useValue: { getPricePerMillionTokens: jest.fn(() => undefined) },
    });

    registerSdkServices(c, logger);

    const permissionHandler = c.resolve(SDK_TOKENS.SDK_PERMISSION_HANDLER);
    const optionsBuilder = c.resolve(SDK_TOKENS.SDK_QUERY_OPTIONS_BUILDER);
    const adapter = c.resolve(SDK_TOKENS.SDK_AGENT_ADAPTER);

    expect(permissionHandler).toBeInstanceOf(SdkPermissionHandler);
    expect(optionsBuilder).toBeDefined();
    expect(adapter).toBeInstanceOf(SdkAgentAdapter);
    (adapter as SdkAgentAdapter).dispose();
  });
});
