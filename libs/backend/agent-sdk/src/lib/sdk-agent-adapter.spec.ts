/**
 * SdkAgentAdapter — facade-level unit specs (Win 6c).
 *
 * After the Win 6c extraction, this spec covers ONLY the adapter's facade /
 * orchestration surface:
 *   - initialize / dispose / reset / preloadSdk
 *   - startChatSession / resumeSession / executeSlashCommand dispatch
 *   - Callback wiring from adapter setters into executeQuery() options
 *   - includePartialMessages passthrough
 *
 * The pushed-down behavior lives in:
 *   - helpers/session-fork.service.spec.ts  (forkSession + rewindFiles)
 *   - helpers/sdk-adapter-callback-registry.spec.ts (registry semantics)
 */

import 'reflect-metadata';

jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return {
    ...actual,
    existsSync: jest.fn(),
  };
});

jest.mock('./helpers/sdk-module-loader', () => ({
  SdkModuleLoader: jest.fn(),
}));

import { existsSync } from 'fs';
import { join } from 'node:path';
import type {
  Logger,
  ConfigManager,
  SentryService,
} from '@ptah-extension/vscode-core';
import type {
  AISessionConfig,
  AuthEnv,
  FlatStreamEventUnion,
  ModelPricing,
  ProviderAccountSelection,
  ProviderProfile,
  SessionBudgetState,
  SessionId,
  SessionStatsEntry,
  SessionStatsLivePayload,
  PhaseDispatchV1,
} from '@ptah-extension/shared';
import {
  createMockLogger,
  createFakeAsyncGenerator,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import {
  PlatformType,
  type IPlatformInfo,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';

import { SdkAgentAdapter } from './sdk-agent-adapter';
import { SdkRuntimeStateService } from './helpers/sdk-runtime-state.service';
import { SdkAdapterEvents } from './helpers/sdk-adapter-events.service';
import { SessionActivityRegistry } from './helpers/session-activity-registry';
import {
  SessionIdResolvedCallbackRegistry,
  type SessionIdResolvedPayload,
} from './helpers/session-id-resolved-callback-registry';
import { AgentNoticeCallbackRegistry } from './helpers/agent-notice-callback-registry';
import { CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE, SdkError } from './errors';
import type { SessionMetadataStore } from './session-metadata-store';
import type { SessionHistoryReaderService } from './session-history-reader.service';
import {
  SessionStatsOwnerService,
  type RunUsageResult,
  type SessionStatsPrefix,
} from './session-stats/session-stats-owner.service';
import { SessionBudgetService } from './helpers/session-budget/session-budget.service';
import { SessionLifecycleManager } from './helpers/session-lifecycle-manager';
import { SessionRegistry } from './helpers/session-lifecycle/session-registry.service';
import { ContextUsagePort } from './helpers/compaction/context-usage.port';
import { SessionEndCallbackRegistry } from './helpers/session-end-callback-registry';
import type {
  StreamTransformer,
  SdkModuleLoader,
  SdkModelService,
  SessionForkService,
  ExecuteQueryResult,
  Query,
  ResultStatsCallback,
} from './helpers';
import { SESSION_BUDGET_DEFAULT_CONFIG } from './helpers/session-budget/session-budget-config.provider';
import { NoActivityWatchdog } from './helpers';
import { UnattendedSessionPolicyRegistry } from './permission/unattended-session-policy.registry';
import type { SessionChildLimit } from './permission/child-limit-record';
import {
  LiveSessionStatsPublisher,
  type LiveStatsClock,
} from './helpers/live-session-stats-publisher';
import type { IAuthEnvProvider, IModelResolver } from './auth-env.port';
import type {
  ClaudeCliDetector,
  ClaudeInstallation,
} from './detector/claude-cli-detector';
import type { SDKMessage } from './types/sdk-types/claude-sdk.types';

const mockedExistsSync = existsSync as jest.MockedFunction<typeof existsSync>;

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}

interface MockConfigManager {
  get: jest.Mock;
  set: jest.Mock;
}

function createMockConfigManager(
  initial: Record<string, unknown> = {},
): MockConfigManager {
  const store = new Map<string, unknown>(Object.entries(initial));
  return {
    get: jest.fn((key: string) => store.get(key)),
    set: jest.fn(async (key: string, value: unknown) => {
      store.set(key, value);
    }),
  };
}

function createMockSentry(): jest.Mocked<
  Pick<SentryService, 'captureException'>
> {
  return { captureException: jest.fn() };
}

function createMockIAuthEnvProvider(): jest.Mocked<
  Pick<
    IAuthEnvProvider,
    | 'configureAuthentication'
    | 'clearAuthentication'
    | 'resolveActiveAuth'
    | 'resolveActiveAuthWithDefault'
    | 'resolveActiveAuthForPath'
  >
> {
  const resolveActiveAuth = jest
    .fn()
    .mockReturnValue({ authMethod: 'apiKey', providerId: 'anthropic' });
  return {
    configureAuthentication: jest.fn().mockResolvedValue({
      configured: true,
      details: [],
      errorMessage: undefined,
    }),
    clearAuthentication: jest.fn(),
    resolveActiveAuth,
    // Same answer as the synchronous reader unless a test overrides it.
    resolveActiveAuthWithDefault: jest.fn(async () => resolveActiveAuth()),
    resolveActiveAuthForPath: jest
      .fn()
      .mockReturnValue({ authMethod: 'apiKey', providerId: 'anthropic' }),
  };
}

function createMockCliDetector(): jest.Mocked<
  Pick<ClaudeCliDetector, 'findExecutable' | 'configure' | 'clearCache'>
> {
  return {
    findExecutable: jest.fn().mockResolvedValue(null),
    configure: jest.fn(),
    clearCache: jest.fn(),
  };
}

function createMockModelService(): jest.Mocked<
  Pick<
    SdkModelService,
    | 'getSupportedModels'
    | 'getDefaultModel'
    | 'getApiModelsNormalized'
    | 'clearCache'
    | 'invalidateForAuthChange'
    | 'resolveModelId'
  >
> {
  return {
    getSupportedModels: jest.fn().mockResolvedValue([]),
    getDefaultModel: jest.fn().mockResolvedValue('claude-sonnet-4-20250514'),
    getApiModelsNormalized: jest.fn().mockResolvedValue([]),
    clearCache: jest.fn(),
    invalidateForAuthChange: jest.fn(),
    resolveModelId: jest.fn((m: string) => m),
  };
}

function createMockMetadataStore(): jest.Mocked<
  Pick<
    SessionMetadataStore,
    | 'create'
    | 'touch'
    | 'get'
    | 'updateProvider'
    | 'setChildUserLevel'
    | 'getChildUserLevel'
  >
> {
  return {
    setChildUserLevel: jest.fn().mockResolvedValue('not-a-child'),
    getChildUserLevel: jest.fn().mockResolvedValue(undefined),
    create: jest.fn().mockResolvedValue(undefined),
    touch: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue(null),
    updateProvider: jest.fn().mockResolvedValue(undefined),
  };
}

function createMockModuleLoader(): jest.Mocked<
  Pick<SdkModuleLoader, 'preload' | 'getQueryFunction' | 'getCliJsPath'>
> {
  return {
    preload: jest.fn().mockResolvedValue(undefined),
    getQueryFunction: jest.fn(),
    getCliJsPath: jest.fn().mockResolvedValue(null),
  };
}

function createMockSessionLifecycle(): jest.Mocked<
  Pick<
    SessionLifecycleManager,
    | 'getLastContextUsage'
    | 'executeQuery'
    | 'executeSlashCommandQuery'
    | 'disposeAllSessions'
    | 'getLiveSessionIds'
    | 'getSessionIdsForWorkspace'
    | 'getLiveWorkspaceRoots'
    | 'disposeSessionsForWorkspace'
    | 'onRecordRemoved'
    | 'findMatches'
    | 'dispose'
    | 'endSession'
    | 'find'
    | 'bindRealSessionId'
    | 'sendMessage'
    | 'interruptCurrentTurn'
    | 'markTurnEnded'
    | 'onTurnTerminal'
    | 'setSessionPermissionLevel'
    | 'setSessionModel'
    | 'getSessionToken'
    | 'endSessionIfTokenMatches'
    | 'onSessionEvicted'
    | 'hasLiveClientMessage'
  >
> {
  return {
    getLastContextUsage: jest.fn(),
    onSessionEvicted: jest.fn().mockReturnValue(jest.fn()),
    executeQuery: jest.fn(),
    executeSlashCommandQuery: jest.fn(),
    disposeAllSessions: jest.fn().mockResolvedValue(undefined),
    getLiveSessionIds: jest.fn().mockReturnValue([]),
    getSessionIdsForWorkspace: jest.fn().mockReturnValue([]),
    getLiveWorkspaceRoots: jest.fn().mockReturnValue([]),
    disposeSessionsForWorkspace: jest.fn().mockResolvedValue(undefined),
    onRecordRemoved: jest.fn().mockReturnValue(jest.fn()),
    findMatches: jest.fn().mockReturnValue([]),
    dispose: jest.fn(),
    endSession: jest.fn().mockResolvedValue('ended'),
    find: jest.fn().mockReturnValue(undefined),
    // The adapter announces only on a SUCCESSFUL bind outcome, so the double
    // must report one. A test that needs a refusal overrides this.
    bindRealSessionId: jest.fn().mockReturnValue('bound'),
    sendMessage: jest.fn().mockResolvedValue(undefined),
    interruptCurrentTurn: jest.fn().mockResolvedValue(true),
    markTurnEnded: jest.fn().mockReturnValue(true),
    onTurnTerminal: jest.fn(),
    setSessionPermissionLevel: jest.fn().mockResolvedValue(undefined),
    setSessionModel: jest.fn().mockResolvedValue(undefined),
    getSessionToken: jest.fn().mockReturnValue(null),
    endSessionIfTokenMatches: jest.fn().mockResolvedValue(true),
    hasLiveClientMessage: jest.fn().mockReturnValue(false),
  };
}

function createMockStreamTransformer(): jest.Mocked<
  Pick<StreamTransformer, 'transform'>
> {
  const transform = jest.fn<
    AsyncIterable<FlatStreamEventUnion>,
    Parameters<StreamTransformer['transform']>
  >();
  transform.mockImplementation(
    () =>
      createFakeAsyncGenerator<FlatStreamEventUnion>(
        [],
      ) as AsyncIterable<FlatStreamEventUnion>,
  );
  return { transform };
}

function createMockForkService(): jest.Mocked<
  Pick<SessionForkService, 'forkSession' | 'rewindFiles'>
> {
  return {
    forkSession: jest.fn().mockResolvedValue({ sessionId: 'fork-id' }),
    rewindFiles: jest.fn().mockResolvedValue({ canRewind: true }),
  };
}

function createMockPlatformInfo(
  overrides: Partial<IPlatformInfo> = {},
): IPlatformInfo {
  return {
    type: PlatformType.VSCode,
    extensionPath: '/fake/extension',
    globalStoragePath: '/fake/global',
    workspaceStoragePath: '/fake/workspace',
    ...overrides,
  };
}

/**
 * `IWorkspaceProvider` stand-in with a MUTABLE folder list.
 *
 * `onDidChangeWorkspaceFolders` captures its listener — the adapter subscribes
 * from its constructor — and `__state.setFolders` mutates the list BEFORE
 * firing, which is the real contract: `ElectronWorkspaceProvider.removeFolder`
 * splices and only then calls `fireFoldersChange`, so a handler always observes
 * the POST-change folder list. A mock that fired first would let the
 * no-workspace guard pass on a stale count and silently pass the specs below.
 */
type MockWorkspaceProvider = jest.Mocked<IWorkspaceProvider> & {
  __state: { setFolders(folders: string[]): void };
};

function createMockWorkspaceProvider(
  root: string | null = '/fake/workspace-root',
): MockWorkspaceProvider {
  let folders: string[] = root ? [root] : [];
  const listeners: Array<() => void> = [];

  return {
    getWorkspaceRoot: jest.fn(() => folders[0]),
    getWorkspaceFolders: jest.fn(() => [...folders]),
    getConfiguration: jest.fn(<T>(_: string, __: string, def?: T) => def),
    setConfiguration: jest.fn().mockResolvedValue(undefined),
    onDidChangeConfiguration: jest.fn(() => ({ dispose: jest.fn() })),
    onDidChangeWorkspaceFolders: jest.fn((listener: () => void) => {
      listeners.push(listener);
      return { dispose: jest.fn() };
    }),
    __state: {
      setFolders(next: string[]): void {
        folders = [...next];
        for (const listener of [...listeners]) {
          listener();
        }
      },
    },
  } as unknown as MockWorkspaceProvider;
}

function createFakeQuery(): Query {
  const gen = createFakeAsyncGenerator<SDKMessage>([]);
  const q = {
    [Symbol.asyncIterator]: () => gen as AsyncIterator<SDKMessage, void>,
    next: () => gen.next(),
    return: (value?: void) => gen.return(value as unknown as SDKMessage),
    throw: (e?: unknown) => gen.throw(e),
    interrupt: jest.fn().mockResolvedValue(undefined),
    setPermissionMode: jest.fn().mockResolvedValue(undefined),
    setModel: jest.fn().mockResolvedValue(undefined),
    streamInput: jest.fn().mockResolvedValue(undefined),
    rewindFiles: jest.fn().mockResolvedValue({ canRewind: true }),
  };
  return q as unknown as Query;
}

function createMockHistoryReader(): jest.Mocked<
  Pick<
    SessionHistoryReaderService,
    'readSessionUsagePrefix' | 'readLastSavedCostState'
  >
> {
  return {
    readSessionUsagePrefix: jest.fn().mockResolvedValue(null),
    readLastSavedCostState: jest.fn().mockResolvedValue(null),
  };
}

interface AdapterHarness {
  adapter: SdkAgentAdapter;
  /** Real owner: the arithmetic is the owner's own spec; here it is wiring. */
  statsOwner: SessionStatsOwnerService;
  historyReader: ReturnType<typeof createMockHistoryReader>;
  logger: MockLogger;
  config: MockConfigManager;
  sentry: ReturnType<typeof createMockSentry>;
  metadataStore: ReturnType<typeof createMockMetadataStore>;
  authManager: ReturnType<typeof createMockIAuthEnvProvider>;
  /** What the last configure published; `null` = nothing configured. */
  activeAuthView: { active: jest.Mock<Readonly<AuthEnv> | null, []> };
  sessionLifecycle: ReturnType<typeof createMockSessionLifecycle>;
  cliDetector: ReturnType<typeof createMockCliDetector>;
  streamTransformer: ReturnType<typeof createMockStreamTransformer>;
  moduleLoader: ReturnType<typeof createMockModuleLoader>;
  modelService: ReturnType<typeof createMockModelService>;
  platformInfo: IPlatformInfo;
  workspaceProvider: MockWorkspaceProvider;
  forkService: ReturnType<typeof createMockForkService>;
  events: SdkAdapterEvents;
  activityRegistry: SessionActivityRegistry;
  sessionIdResolvedRegistry: SessionIdResolvedCallbackRegistry;
  agentNoticeRegistry: AgentNoticeCallbackRegistry;
  sessionBudget: ReturnType<typeof createMockSessionBudget>;
}

function createMockSessionBudget(): jest.Mocked<
  Pick<
    SessionBudgetService,
    | 'observe'
    | 'observeLive'
    | 'observeInTurn'
    | 'observeToolUses'
    | 'onBudgetStreamEnd'
    | 'recordCompaction'
    | 'release'
    | 'clearAll'
    | 'setBoundaryPublisher'
  >
> {
  return {
    observe: jest.fn().mockReturnValue(undefined),
    observeLive: jest.fn(),
    observeInTurn: jest.fn(),
    observeToolUses: jest.fn(),
    onBudgetStreamEnd: jest.fn(),
    setBoundaryPublisher: jest.fn(),
    recordCompaction: jest.fn(),
    release: jest.fn(),
    clearAll: jest.fn(),
  };
}

function makeAdapter(
  options: {
    config?: Record<string, unknown>;
    platformInfo?: Partial<IPlatformInfo>;
    workspaceRoot?: string | null;
    budgetWindow?: number | null;
    budgetEnvWindow?: number | null;
    budgetService?: SessionBudgetService;
    broadcastMessage?: jest.Mock;
    ownerResolver?: {
      ownerForSession: jest.Mock;
      ownerForCredential?: jest.Mock;
    } | null;
    unattendedPolicies?: UnattendedSessionPolicyRegistry;
  } = {},
): AdapterHarness {
  const logger = createMockLogger();
  const config = createMockConfigManager(options.config);
  const sentry = createMockSentry();
  const metadataStore = createMockMetadataStore();
  const authManager = createMockIAuthEnvProvider();
  const activeAuthView = {
    active: jest.fn<Readonly<AuthEnv> | null, []>().mockReturnValue(null),
  };
  const sessionLifecycle = createMockSessionLifecycle();
  const cliDetector = createMockCliDetector();
  const streamTransformer = createMockStreamTransformer();
  const moduleLoader = createMockModuleLoader();
  const modelService = createMockModelService();
  const platformInfo = createMockPlatformInfo(options.platformInfo);
  const workspaceProvider = createMockWorkspaceProvider(
    options.workspaceRoot === undefined
      ? '/fake/workspace-root'
      : options.workspaceRoot,
  );
  const forkService = createMockForkService();

  const runtimeState = new SdkRuntimeStateService(asLogger(logger));
  const events = new SdkAdapterEvents(asLogger(logger));
  const activityRegistry = new SessionActivityRegistry(asLogger(logger));
  const sessionIdResolvedRegistry = new SessionIdResolvedCallbackRegistry(
    asLogger(logger),
  );
  const agentNoticeRegistry = new AgentNoticeCallbackRegistry(asLogger(logger));
  const statsOwner = new SessionStatsOwnerService();
  const historyReader = createMockHistoryReader();
  const sessionBudget = createMockSessionBudget();

  const adapter = new SdkAgentAdapter(
    asLogger(logger),
    config as unknown as ConfigManager,
    runtimeState,
    metadataStore as unknown as SessionMetadataStore,
    authManager as unknown as IAuthEnvProvider,
    sessionLifecycle as unknown as SessionLifecycleManager,
    cliDetector as unknown as ClaudeCliDetector,
    streamTransformer as unknown as StreamTransformer,
    moduleLoader as unknown as SdkModuleLoader,
    modelService as unknown as SdkModelService,
    platformInfo,
    forkService as unknown as SessionForkService,
    sentry as unknown as SentryService,
    events,
    activityRegistry,
    workspaceProvider,
    sessionIdResolvedRegistry,
    statsOwner,
    historyReader as unknown as SessionHistoryReaderService,
    options.budgetService ?? sessionBudget,
    activeAuthView,
    {
      getConfig: () => ({
        enabled: true,
        contextTokenThreshold: options.budgetWindow ?? null,
        envWindow: options.budgetEnvWindow ?? null,
      }),
    },
    agentNoticeRegistry,
    options.ownerResolver ?? null,
    options.broadcastMessage
      ? { broadcastMessage: options.broadcastMessage }
      : null,
    options.unattendedPolicies,
  );

  return {
    adapter,
    statsOwner,
    historyReader,
    logger,
    config,
    sentry,
    metadataStore,
    authManager,
    activeAuthView,
    sessionLifecycle,
    cliDetector,
    streamTransformer,
    moduleLoader,
    modelService,
    platformInfo,
    workspaceProvider,
    forkService,
    events,
    activityRegistry,
    sessionIdResolvedRegistry,
    agentNoticeRegistry,
    sessionBudget,
  };
}

function makeSessionConfig(
  overrides: Partial<AISessionConfig> & { tabId?: string; name?: string } = {},
): AISessionConfig & { tabId: string; name?: string } {
  return {
    model: 'claude-sonnet-4-20250514',
    projectPath: '/fake/workspace',
    tabId: 'tab_1',
    ...overrides,
  } as AISessionConfig & { tabId: string };
}

/** The auth result shape the adapter awaits, taken from the port itself. */
type AuthConfigureResult = Awaited<
  ReturnType<IAuthEnvProvider['configureAuthentication']>
>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

/**
 * A promise settled by hand.
 *
 * Every interleaving spec in this file is built on one: gating
 * `configureAuthentication` freezes an `initialize()` pass at a known point,
 * so the concurrent calls under test can be lined up before anything settles.
 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A live-stats clock whose timers never fire on their own. */
class ManualClock implements LiveStatsClock {
  private nextId = 1;
  private readonly timers = new Set<number>();

  now(): number {
    return 0;
  }

  setTimeout(): unknown {
    const id = this.nextId++;
    this.timers.add(id);
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  get pending(): number {
    return this.timers.size;
  }
}

/** One main-loop `assistant` frame carrying usage, as the SDK streams it. */
function liveAssistantFrame(
  messageId: string,
  inputTokens: number,
  outputTokens: number,
): SDKMessage {
  return {
    type: 'assistant',
    uuid: `uuid-${messageId}`,
    session_id: 'live-session',
    parent_tool_use_id: null,
    message: {
      id: messageId,
      model: 'claude-sonnet-4-20250514',
      role: 'assistant',
      content: [],
      usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    },
  } as unknown as SDKMessage;
}

describe('SdkAgentAdapter', () => {
  beforeEach(() => {
    mockedExistsSync.mockReset();
    mockedExistsSync.mockReturnValue(true);
  });

  describe('initialize()', () => {
    it('emits initialized=true on the events bus after a successful init', async () => {
      const h = makeAdapter();
      const listener = jest.fn();
      h.events.onInitialized(listener);

      await h.adapter.initialize();

      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0]).toMatchObject({ success: true });
    });

    it('emits initialized=false when authentication fails', async () => {
      const h = makeAdapter();
      h.authManager.configureAuthentication.mockResolvedValueOnce({
        configured: false,
        details: [],
        errorMessage: 'no key',
      });
      const listener = jest.fn();
      h.events.onInitialized(listener);

      await h.adapter.initialize();

      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0]).toMatchObject({ success: false });
    });

    it('returns false and records errorMessage when auth is not configured', async () => {
      const h = makeAdapter();
      h.authManager.configureAuthentication.mockResolvedValueOnce({
        configured: false,
        details: [],
        errorMessage: 'missing api key',
      });

      await expect(h.adapter.initialize()).resolves.toBe(false);
      const health = h.adapter.getHealth();
      expect(health.status).toBe('error');
      expect(health.errorMessage).toBe('missing api key');
    });

    it.each(['configured', 'bundled'] as const)(
      'resolves the %s CLI when main-chat Codex auth fails and no global CLI is installed',
      async (source) => {
        const extensionPath = '/fake/ext';
        const configuredPath = '/custom/claude/cli.js';
        const h = makeAdapter({
          platformInfo: { extensionPath },
          config:
            source === 'configured' ? { claudeCliPath: configuredPath } : {},
        });
        h.authManager.configureAuthentication.mockResolvedValueOnce({
          configured: false,
          details: [],
          errorMessage: CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
        });
        const listener = jest.fn();
        h.events.onInitialized(listener);

        const bundledCliPath = join(extensionPath, 'cli.js');
        mockedExistsSync.mockImplementation((file) => file === bundledCliPath);
        h.cliDetector.findExecutable.mockImplementation(async () => {
          if (h.cliDetector.configure.mock.calls.length === 0) {
            return null;
          }
          return {
            path: configuredPath,
            cliJsPath: configuredPath,
            source: 'config',
            useDirectExecution: false,
          };
        });

        await expect(h.adapter.initialize()).resolves.toBe(false);
        expect(h.adapter.getHealth()).toMatchObject({
          status: 'error',
          errorMessage: CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
        });
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith(
          expect.objectContaining({ success: false }),
        );
        expect(h.modelService.getDefaultModel).not.toHaveBeenCalled();
        expect(h.adapter.getCliJsPath()).toBe(
          source === 'configured' ? configuredPath : bundledCliPath,
        );
        if (source === 'configured') {
          expect(h.cliDetector.configure).toHaveBeenCalledWith({
            configuredPath,
          });
        }
      },
    );

    it('falls back to bundled cli.js when detector returns null', async () => {
      const h = makeAdapter({
        platformInfo: { extensionPath: '/fake/ext' },
      });
      h.cliDetector.findExecutable.mockResolvedValueOnce(null);
      mockedExistsSync.mockReturnValueOnce(true);

      await h.adapter.initialize();

      expect(h.adapter.getCliJsPath()).toEqual(
        expect.stringContaining('cli.js'),
      );
      expect(mockedExistsSync).toHaveBeenCalled();
    });

    it('uses the detected CLI installation when found', async () => {
      const h = makeAdapter();
      const installation: ClaudeInstallation = {
        path: '/usr/local/bin/claude',
        source: 'path',
        cliJsPath: '/usr/local/bin/cli.js',
        useDirectExecution: false,
      } as ClaudeInstallation;
      h.cliDetector.findExecutable.mockResolvedValueOnce(installation);

      await h.adapter.initialize();
      expect(h.adapter.getCliJsPath()).toBe('/usr/local/bin/cli.js');
    });

    it('persists the default model from the SDK on first init', async () => {
      const h = makeAdapter();
      h.modelService.getDefaultModel.mockResolvedValueOnce('claude-opus-4-6');
      await h.adapter.initialize();

      expect(h.config.set).toHaveBeenCalledWith(
        'model.selected',
        'claude-opus-4-6',
      );
    });

    it('migrates a legacy bare tier name ("opus") to the resolved full ID', async () => {
      const h = makeAdapter({ config: { 'model.selected': 'opus' } });
      h.modelService.resolveModelId.mockImplementationOnce((m: string) =>
        m === 'opus' ? 'claude-opus-4-6' : m,
      );
      await h.adapter.initialize();

      expect(h.config.set).toHaveBeenCalledWith(
        'model.selected',
        'claude-opus-4-6',
      );
    });

    it('marks health as available after a successful init', async () => {
      const h = makeAdapter();
      await expect(h.adapter.initialize()).resolves.toBe(true);
      expect(h.adapter.getHealth().status).toBe('available');
    });

    it('[WP-3T] leaves a valid full model ID unchanged (no catalog validation in initialize)', async () => {
      const validModel = 'claude-opus-4-5';
      const h = makeAdapter({ config: { 'model.selected': validModel } });

      await h.adapter.initialize();

      expect(h.modelService.resolveModelId).not.toHaveBeenCalled();
      const modelSetCalls = h.config.set.mock.calls.filter(
        ([key]: [string, unknown]) => key === 'model.selected',
      );
      expect(modelSetCalls).toHaveLength(0);
    });

    it('[WP-3T] falls back to default model when model.selected is empty (first-run path)', async () => {
      const h = makeAdapter({ config: { 'model.selected': '' } });
      h.modelService.getDefaultModel.mockResolvedValueOnce('valid-model-1');

      await h.adapter.initialize();

      expect(h.config.set).toHaveBeenCalledWith(
        'model.selected',
        'valid-model-1',
      );
    });

    it('[WP-3T] resolves stale bare tier name via resolveModelId and persists the result', async () => {
      const h = makeAdapter({ config: { 'model.selected': 'haiku' } });
      h.modelService.resolveModelId.mockImplementationOnce((m: string) =>
        m === 'haiku' ? 'valid-model-2' : m,
      );

      await h.adapter.initialize();

      expect(h.config.set).toHaveBeenCalledWith(
        'model.selected',
        'valid-model-2',
      );
      expect(h.modelService.resolveModelId).toHaveBeenCalledWith('haiku');
    });
  });

  // TASK_2026_306 Defect G — `initialize()` had no in-flight guard of any kind.
  // `initialized` is only assigned AFTER `configureAuthentication` and
  // `findExecutable()` have both returned, so the whole expensive window was
  // re-entrant. The boot OAuth token refresh writes `~/.codex/auth.json` while
  // the first pass is running, so the adapter raced itself on every cold start
  // with an expired token: `Initializing SDK adapter...` and `Detecting Claude
  // CLI installation...` each appeared twice.
  //
  // Shape mirrored from `AuthManager.configureAuthentication` — which is why
  // only the AUTH half of that race was already de-duplicated.
  describe('initialize() in-flight guard (TASK_2026_306)', () => {
    function countInfoLines(h: AdapterHarness, fragment: string): number {
      return (h.logger.info as jest.Mock).mock.calls.filter(
        ([message]: [unknown]) =>
          typeof message === 'string' && message.includes(fragment),
      ).length;
    }

    it('collapses two concurrent calls into one pass, resolving both to the same result', async () => {
      const h = makeAdapter();
      const gate = deferred<AuthConfigureResult>();
      h.authManager.configureAuthentication.mockReturnValueOnce(gate.promise);

      const first = h.adapter.initialize();
      const second = h.adapter.initialize();

      gate.resolve({ configured: true, details: [] });
      const [a, b] = await Promise.all([first, second]);

      expect(a).toBe(true);
      expect(b).toBe(true);
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);
      expect(h.cliDetector.findExecutable).toHaveBeenCalledTimes(1);
      // The two doubled lines from the captured boot log.
      expect(countInfoLines(h, 'Initializing SDK adapter')).toBe(1);
      expect(countInfoLines(h, 'Detecting Claude CLI installation')).toBe(1);
    });

    it('is a concurrency guard, not a memo — sequential calls each run a real pass', async () => {
      const h = makeAdapter();

      await h.adapter.initialize();
      await h.adapter.initialize();

      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
      expect(h.cliDetector.findExecutable).toHaveBeenCalledTimes(2);
    });

    it('does not latch after a failed pass — the guard is cleared in a finally', async () => {
      const h = makeAdapter();
      h.authManager.configureAuthentication.mockRejectedValueOnce(
        new Error('auth exploded'),
      );

      await expect(h.adapter.initialize()).resolves.toBe(false);
      // A `then`-cleared guard would hold the rejected promise forever and
      // every later caller would inherit the failure.
      await expect(h.adapter.initialize()).resolves.toBe(true);
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
      expect(h.adapter.getHealth().status).toBe('available');
    });

    it('reset() still forces a genuine re-init even when a pass is in flight', async () => {
      const h = makeAdapter();
      const gate = deferred<AuthConfigureResult>();
      h.authManager.configureAuthentication.mockReturnValueOnce(gate.promise);

      const first = h.adapter.initialize();
      const resetting = h.adapter.reset();

      gate.resolve({ configured: true, details: [] });
      await first;
      await resetting;

      // Two real passes: the in-flight one, then the reset's own. A reset
      // answered by the guard would leave the adapter on pre-reset state.
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
      expect(h.authManager.clearAuthentication).not.toHaveBeenCalled();
      expect(h.cliDetector.findExecutable).toHaveBeenCalledTimes(2);
      expect(h.adapter.getHealth().status).toBe('available');
    });
  });

  // TASK_2026_308 F3-2 — `initialize`'s `finally` cleared `initInFlight`
  // unconditionally.
  //
  // HONEST NOTE ON REACHABILITY. There is no PUBLIC call sequence that puts a
  // foreign promise in the slot while a pass is in flight: the only writer is
  // `initialize` itself, and it writes only when the slot is null, so the
  // guard hands every concurrent caller the running pass instead of installing
  // a second one. That is precisely the defect — the invariant "a pass only
  // ever clears itself" is a property of microtask FIFO ordering plus the
  // current set of writers, not of the method. The second spec below therefore
  // drives the interleaving by writing the private slot directly. It is
  // white-box on purpose: it pins the invariant the identity check makes
  // local, which is the whole point of the change, and it goes red the instant
  // the check is removed.
  describe('initInFlight identity on clear (TASK_2026_308 F3-2)', () => {
    interface InitSlot {
      initInFlight: Promise<boolean> | null;
    }

    function slotOf(adapter: SdkAgentAdapter): InitSlot {
      return adapter as unknown as InitSlot;
    }

    it('clears the slot when it still holds its own settled pass', async () => {
      const h = makeAdapter();

      await h.adapter.initialize();

      // The half the identity check must NOT break: a normal pass still
      // releases the slot, so the next sequential call runs a real pass.
      expect(slotOf(h.adapter).initInFlight).toBeNull();
    });

    it('leaves a slot that no longer holds its own pass untouched', async () => {
      const h = makeAdapter();
      const gate = deferred<AuthConfigureResult>();
      h.authManager.configureAuthentication.mockReturnValueOnce(gate.promise);

      const first = h.adapter.initialize();
      const slot = slotOf(h.adapter);
      expect(slot.initInFlight).not.toBeNull();

      // The interleaving: while the first pass is parked on the gate, the slot
      // comes to hold somebody else's promise. An unconditional clear in the
      // `finally` destroys it and every later caller starts a duplicate pass
      // against a run that is still going.
      const foreign = Promise.resolve(true);
      slot.initInFlight = foreign;

      gate.resolve({ configured: true, details: [] });
      await expect(first).resolves.toBe(true);

      expect(slot.initInFlight).toBe(foreign);
    });
  });

  // TASK_2026_308 F3-3 — two concurrent resets broke `reset`'s own contract.
  //
  // `doReset` waits out an in-flight pass so a reset can never be ANSWERED by
  // the `initialize` guard. Two resets awaiting the SAME pass both proceed,
  // both `dispose()`, and the second's `initialize()` is then answered by the
  // guard holding the FIRST reset's fresh pass — the forbidden outcome,
  // reached from the other side. The second reset also disposed the adapter
  // while the pass it was about to be handed was still building it.
  describe('concurrent reset() serialisation (TASK_2026_308 F3-3)', () => {
    it('gives each concurrent config refresh its own initialization pass', async () => {
      const h = makeAdapter();
      const gate = deferred<AuthConfigureResult>();
      h.authManager.configureAuthentication.mockReturnValueOnce(gate.promise);

      // Both resets see the SAME in-flight pass and both park on it. That is
      // the interleaving; nothing here depends on timing beyond the gate.
      const first = h.adapter.initialize();
      const resetA = h.adapter.reset();
      const resetB = h.adapter.reset();

      gate.resolve({ configured: true, details: [] });
      await Promise.all([first, resetA, resetB]);

      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(3);
      expect(h.authManager.clearAuthentication).not.toHaveBeenCalled();
      expect(h.adapter.getHealth().status).toBe('available');
    });

    // Not a reproduction of the defect — a guard on the mechanism that fixes
    // it. The chain is a promise every later reset awaits, so without the
    // `previous.catch(...)` inside it one failing reset would reject every
    // reset queued behind it forever after. Remove that `catch` and this spec
    // goes red.
    it('does not wedge the chain when the reset ahead of it fails', async () => {
      const h = makeAdapter();
      h.cliDetector.clearCache.mockImplementationOnce(() => {
        throw new Error('cache clear failed');
      });

      const resetA = h.adapter.reset();
      const resetB = h.adapter.reset();

      await expect(resetA).rejects.toThrow('cache clear failed');
      await expect(resetB).resolves.toBeUndefined();

      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);
      expect(h.adapter.getHealth().status).toBe('available');
    });
  });

  // TASK_2026_315 finding A1 — removing the LAST workspace folder started an
  // OAuth proxy.
  //
  // `handleWorkspaceChanged` guarded only on `initialized`. With zero folders
  // open `resolveActiveAuth()` has no workspace scope to read and falls through
  // to the GLOBAL default provider, which differs from the workspace-scoped one
  // that was active. The differing pair defeated the equality early-return in
  // `reconfigureAuthIfChanged`, so a full reconfigure ran: an OAuth token
  // refresh was burned and a translation proxy bound on 127.0.0.1 under the
  // GLOBAL scope, where the `disposeForScope(path)` in `workspace:removeFolder`
  // could not reach it. Nothing threw; a socket just stayed open for the rest
  // of the session. Only a test stops that recurring.
  describe('no-workspace guard on folder change (TASK_2026_315 A1)', () => {
    /** Let the fire-and-forget reconfigure chain settle before asserting. */
    function flush(): Promise<void> {
      return new Promise<void>((resolve) => setImmediate(resolve));
    }

    /**
     * What `ActiveProviderResolver.resolveActiveAuth` returns once there is no
     * workspace scope left to read: the global default, `openai-codex` in the
     * captured log, against an `apiKey`/`anthropic` session.
     */
    function resolveToGlobalDefault(h: AdapterHarness): void {
      h.authManager.resolveActiveAuth.mockReturnValue({
        authMethod: 'thirdParty',
        providerId: 'openai-codex',
      });
    }

    it('does not reconfigure auth when the last workspace folder is removed', async () => {
      const h = makeAdapter({ workspaceRoot: '/ws/a' });
      await h.adapter.initialize();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);

      resolveToGlobalDefault(h);
      h.workspaceProvider.__state.setFolders([]);
      await flush();

      // The whole finding in one assertion: no second configure means no OAuth
      // refresh and no proxy bind on the way to zero folders.
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);
      // And the provider-keyed caches stay warm — see decision note (b).
      expect(h.cliDetector.clearCache).not.toHaveBeenCalled();
      expect(h.modelService.clearCache).not.toHaveBeenCalled();
      expect(h.modelService.invalidateForAuthChange).not.toHaveBeenCalled();
    });

    // Companion positive case: the guard must not be widened into a regression
    // that freezes auth across a GENUINE switch.
    it('still reconfigures on a switch from folder A to folder B with a different provider', async () => {
      const h = makeAdapter({ workspaceRoot: '/ws/a' });
      await h.adapter.initialize();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);

      h.authManager.resolveActiveAuth.mockReturnValue({
        authMethod: 'thirdParty',
        providerId: 'ollama-cloud',
      });
      h.workspaceProvider.__state.setFolders(['/ws/b']);
      await flush();

      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
      expect(h.cliDetector.clearCache).toHaveBeenCalledTimes(1);
      // SCOPED, not blanket (judge round 1, TASK_2026_353). The model catalogs
      // are keyed per auth identity, so the incoming provider cannot read the
      // outgoing one's list; wiping them would only make the switch BACK pay
      // another multi-second SDK-bridge spawn.
      expect(h.modelService.invalidateForAuthChange).toHaveBeenCalledTimes(1);
      expect(h.modelService.clearCache).not.toHaveBeenCalled();
    });

    // A configured `authMethod` at startup skips the credential default, so
    // the synchronous reader can still say `'apiKey'` for a workspace with no
    // `authMethod`. The switch must use the probe-based answer.
    it('uses the credential-aware default on a switch to a folder without authMethod', async () => {
      const h = makeAdapter({ workspaceRoot: '/ws/a' });
      await h.adapter.initialize();

      h.authManager.resolveActiveAuth.mockReturnValue({
        authMethod: 'apiKey',
        providerId: 'anthropic',
      });
      h.authManager.resolveActiveAuthWithDefault.mockResolvedValue({
        authMethod: 'claudeCli',
        providerId: 'anthropic',
      });
      h.workspaceProvider.__state.setFolders(['/ws/b']);
      await flush();

      expect(h.authManager.resolveActiveAuthWithDefault).toHaveBeenCalled();
      expect(h.authManager.configureAuthentication).toHaveBeenLastCalledWith(
        'claudeCli',
      );
    });

    // Pins decision note (a): FREEZING rather than tearing down keeps
    // `lastConfiguredAuth` an accurate record of what the auth env holds, so
    // re-adding a folder that resolves to the SAME provider is correctly a
    // no-op. A teardown variant would have nulled it and reconfigured here —
    // the same OAuth refresh, merely deferred.
    it('re-adding a folder with the same provider does not reconfigure', async () => {
      const h = makeAdapter({ workspaceRoot: '/ws/a' });
      await h.adapter.initialize();

      resolveToGlobalDefault(h);
      h.workspaceProvider.__state.setFolders([]);
      await flush();

      h.authManager.resolveActiveAuth.mockReturnValue({
        authMethod: 'apiKey',
        providerId: 'anthropic',
      });
      h.workspaceProvider.__state.setFolders(['/ws/a']);
      await flush();

      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);
    });

    // Pins decision note (a), other half: the frozen record does not suppress a
    // real change. A folder re-added with a DIFFERENT provider reconfigures.
    it('re-adding a folder with a different provider reconfigures', async () => {
      const h = makeAdapter({ workspaceRoot: '/ws/a' });
      await h.adapter.initialize();

      resolveToGlobalDefault(h);
      h.workspaceProvider.__state.setFolders([]);
      await flush();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);

      h.workspaceProvider.__state.setFolders(['/ws/b']);
      await flush();

      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
    });

    // TASK_2026_719 D75 (a) — a set-up that failed for the previous workspace
    // (API-key route, no key) left the adapter not initialized, and a switch
    // to a workspace with a usable route never retried it.
    describe('set-up retry while not initialized (TASK_2026_719 D75)', () => {
      async function makeFailedAdapter(): Promise<AdapterHarness> {
        const h = makeAdapter({ workspaceRoot: '/ws/a' });
        h.authManager.configureAuthentication.mockResolvedValueOnce({
          configured: false,
          details: [],
          errorMessage: 'No Anthropic API key configured',
        });
        await expect(h.adapter.initialize()).resolves.toBe(false);
        expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);
        return h;
      }

      it('retries the set-up once when a folder is open after the switch', async () => {
        const h = await makeFailedAdapter();
        h.authManager.resolveActiveAuth.mockReturnValue({
          authMethod: 'claudeCli',
          providerId: 'anthropic',
        });

        h.workspaceProvider.__state.setFolders(['/ws/b']);
        await flush();

        expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
        // Each set-up pass lets the auth manager resolve the active auth
        // itself (credential-aware default), so it passes no method.
        expect(
          h.authManager.configureAuthentication,
        ).toHaveBeenLastCalledWith();
        expect(h.adapter.getHealth().status).toBe('available');
      });

      it('does not retry when the switch leaves zero folders open', async () => {
        const h = await makeFailedAdapter();

        h.workspaceProvider.__state.setFolders([]);
        await flush();

        expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);
        expect(h.adapter.getHealth().status).toBe('error');
      });

      it('a failed retry leaves the adapter not initialized with its error', async () => {
        const h = await makeFailedAdapter();
        h.authManager.configureAuthentication.mockResolvedValueOnce({
          configured: false,
          details: [],
          errorMessage: 'still no key',
        });

        h.workspaceProvider.__state.setFolders(['/ws/b']);
        await flush();

        expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
        const health = h.adapter.getHealth();
        expect(health.status).toBe('error');
        expect(health.errorMessage).toBe('still no key');
      });

      // D76 finding 1: the retry must not join a pass that captured A's route.
      it('runs a fresh pass for B when a switch lands while A is still initializing and A fails', async () => {
        const h = makeAdapter({ workspaceRoot: '/ws/a' });
        let finishA: (result: {
          configured: boolean;
          details: string[];
          errorMessage?: string;
        }) => void = () => undefined;
        h.authManager.configureAuthentication.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishA = resolve;
            }),
        );
        const passA = h.adapter.initialize();
        expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);

        h.authManager.resolveActiveAuth.mockReturnValue({
          authMethod: 'claudeCli',
          providerId: 'anthropic',
        });
        h.workspaceProvider.__state.setFolders(['/ws/b']);
        await flush();
        // Still waiting on A: the retry has not started a second pass.
        expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);

        finishA({
          configured: false,
          details: [],
          errorMessage: 'No Anthropic API key configured',
        });
        await expect(passA).resolves.toBe(false);
        await flush();

        expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
        // Each set-up pass lets the auth manager resolve the active auth
        // itself (credential-aware default), so it passes no method.
        expect(
          h.authManager.configureAuthentication,
        ).toHaveBeenLastCalledWith();
        expect(h.adapter.getHealth().status).toBe('available');
      });

      // D76 finding 2: the freeze rule is rechecked when the queued retry runs.
      it('does not retry when the last folder closes before the queued retry runs', async () => {
        const h = await makeFailedAdapter();

        h.workspaceProvider.__state.setFolders(['/ws/b']);
        h.workspaceProvider.__state.setFolders([]);
        await flush();

        expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);
        expect(h.adapter.getHealth().status).toBe('error');
      });

      it('an initialized adapter does not re-run the set-up on a same-provider switch', async () => {
        const h = makeAdapter({ workspaceRoot: '/ws/a' });
        await h.adapter.initialize();

        h.workspaceProvider.__state.setFolders(['/ws/b']);
        await flush();

        expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('workspace-scoped auth change (applyWorkspaceAuthChange)', () => {
    it('refreshes auth immediately and retires the stale owner after its result', async () => {
      const h = makeAdapter({ workspaceRoot: '/ws/a' });
      await h.adapter.initialize();
      h.sessionLifecycle.getSessionIdsForWorkspace.mockReturnValue(['tab_a']);
      const registry = new SessionRegistry(h.logger as unknown as Logger);
      const record = registry.register('tab_a', {}, new AbortController());
      record.turnInFlight = true;
      h.sessionLifecycle.find.mockImplementation((id) => registry.find(id));
      h.sessionLifecycle.getSessionToken.mockImplementation((id) =>
        registry.getToken(id),
      );
      h.sessionLifecycle.endSessionIfTokenMatches.mockImplementation(
        async () => {
          registry.remove(record);
          return true;
        },
      );
      const finalize = jest.spyOn(h.statsOwner, 'requestFinalization');
      const disposed = jest.fn();
      h.events.onDisposed(disposed);
      const write = jest.fn().mockResolvedValue(undefined);

      await h.adapter.applyWorkspaceAuthChange('/ws/a', write);

      expect(write).toHaveBeenCalledTimes(1);
      expect(record.staleConfig).toBe(true);
      expect(
        h.sessionLifecycle.endSessionIfTokenMatches,
      ).not.toHaveBeenCalled();
      expect(h.sessionLifecycle.disposeAllSessions).not.toHaveBeenCalled();
      expect(disposed).not.toHaveBeenCalled();
      expect(h.authManager.clearAuthentication).not.toHaveBeenCalled();
      expect(h.sessionBudget.release).not.toHaveBeenCalled();
      expect(finalize).not.toHaveBeenCalled();
      // A fresh pass picks up the new auth for the active workspace.
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
      expect(h.adapter.getHealth().status).toBe('available');
      registry.markTurnEnded('tab_a');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.sessionLifecycle.endSessionIfTokenMatches).toHaveBeenCalledTimes(
        1,
      );
      expect(h.sessionLifecycle.endSessionIfTokenMatches).toHaveBeenCalledWith(
        'tab_a',
        record.token,
        'config-reinit',
      );
      expect(h.sessionBudget.release).toHaveBeenCalledWith('tab_a');
      expect(finalize).toHaveBeenCalledWith('tab_a');
    });

    it('a config change fired while the write runs (a saved key) does not dispose every session', async () => {
      const h = makeAdapter({ workspaceRoot: '/ws/a' });
      await h.adapter.initialize();

      await h.adapter.applyWorkspaceAuthChange('/ws/a', async () => {
        // The secret watcher fires synchronously from inside the key write.
        h.events.emitConfigChanged({
          key: 'ptah.auth.provider.openrouter',
          timestamp: Date.now(),
        });
      });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(h.sessionLifecycle.disposeAllSessions).not.toHaveBeenCalled();
    });

    it('a config change outside a workspace-scoped save still re-initializes everything', async () => {
      const h = makeAdapter({ workspaceRoot: '/ws/a' });
      await h.adapter.initialize();

      h.events.emitConfigChanged({ key: 'authMethod', timestamp: Date.now() });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(h.sessionLifecycle.disposeAllSessions).not.toHaveBeenCalled();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
    });
  });

  describe('config change gate and coalescing', () => {
    async function flush(): Promise<void> {
      for (let i = 0; i < 5; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }

    it('keeps the shared proxy configured until its stale owner retires', async () => {
      const h = makeAdapter();
      const authEnv = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8455' };
      h.activeAuthView.active.mockReturnValue(authEnv);
      await h.adapter.initialize();
      const registry = new SessionRegistry(h.logger as unknown as Logger);
      const record = registry.register(
        'tab_a',
        {},
        new AbortController(),
        undefined,
        {
          usageCostSource: 'reported',
          authEnv,
        },
      );
      record.turnInFlight = true;
      h.sessionLifecycle.getLiveSessionIds.mockReturnValue(['tab_a']);
      h.sessionLifecycle.find.mockImplementation((id) => registry.find(id));
      h.sessionLifecycle.getSessionToken.mockImplementation((id) =>
        registry.getToken(id),
      );
      h.sessionLifecycle.onRecordRemoved.mockImplementation((callback) =>
        registry.onRecordRemoved(callback),
      );
      h.sessionLifecycle.endSessionIfTokenMatches.mockImplementation(
        async () => {
          registry.remove(record);
          return true;
        },
      );

      await h.adapter.reset();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);
      expect(record.staleConfig).toBe(true);
      expect(
        h.sessionLifecycle.endSessionIfTokenMatches,
      ).not.toHaveBeenCalled();
      await expect(
        h.adapter.startChatSession(makeSessionConfig()),
      ).rejects.toThrow('Shared authentication is refreshing');

      registry.markTurnEnded('tab_a');
      await flush();
      expect(h.sessionLifecycle.endSessionIfTokenMatches).toHaveBeenCalledTimes(
        1,
      );
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
    });

    it('does not wait for an idle session of an unaffected workspace on the shared proxy', async () => {
      const h = makeAdapter();
      const authEnv = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8455' };
      h.activeAuthView.active.mockReturnValue(authEnv);
      await h.adapter.initialize();
      const registry = new SessionRegistry(h.logger as unknown as Logger);
      const options = { usageCostSource: 'reported' as const, authEnv };
      const a = registry.register(
        'tab_a',
        {},
        new AbortController(),
        undefined,
        options,
      );
      const b = registry.register(
        'tab_b',
        {},
        new AbortController(),
        undefined,
        options,
      );
      a.turnInFlight = true;
      h.sessionLifecycle.getLiveSessionIds.mockReturnValue(['tab_a', 'tab_b']);
      h.sessionLifecycle.getSessionIdsForWorkspace.mockReturnValue(['tab_a']);
      h.sessionLifecycle.find.mockImplementation((id) => registry.find(id));
      h.sessionLifecycle.getSessionToken.mockImplementation((id) =>
        registry.getToken(id),
      );
      h.sessionLifecycle.onRecordRemoved.mockImplementation((callback) =>
        registry.onRecordRemoved(callback),
      );
      h.sessionLifecycle.endSessionIfTokenMatches.mockImplementation(
        async () => {
          registry.remove(a);
          return true;
        },
      );

      await h.adapter.applyWorkspaceAuthChange('/ws/a', async () => undefined);
      expect(a.staleConfig).toBe(true);
      expect(b.staleConfig).toBeUndefined();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(1);

      registry.markTurnEnded('tab_a');
      await flush();
      expect(h.sessionLifecycle.endSessionIfTokenMatches).toHaveBeenCalledTimes(
        1,
      );
      expect(registry.find('tab_b')).toBe(b);
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
    });

    it('keeps every session when the key of a provider not in use changes', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.authManager.resolveActiveAuth.mockReturnValue({
        authMethod: 'thirdParty',
        providerId: 'openrouter',
      });
      await h.adapter.initialize();

      // e.g. a save in another VS Code window, or another provider's tile.
      h.events.emitConfigChanged({
        key: 'ptah.auth.provider.z-ai',
        timestamp: Date.now(),
      });
      await flush();

      expect(h.sessionLifecycle.disposeAllSessions).not.toHaveBeenCalled();
    });

    it('re-initializes when the key of the active provider changes', async () => {
      const h = makeAdapter();
      const finalize = jest.spyOn(h.statsOwner, 'requestFinalization');
      h.authManager.resolveActiveAuth.mockReturnValue({
        authMethod: 'thirdParty',
        providerId: 'openrouter',
      });
      await h.adapter.initialize();

      h.events.emitConfigChanged({
        key: 'ptah.auth.provider.openrouter',
        timestamp: Date.now(),
      });
      await flush();

      expect(h.sessionLifecycle.disposeAllSessions).not.toHaveBeenCalled();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
      expect(finalize).not.toHaveBeenCalled();
    });

    it('re-initializes for the direct API key regardless of provider', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      h.events.emitConfigChanged({
        key: 'ptah.auth.anthropicApiKey',
        timestamp: Date.now(),
      });
      await flush();

      expect(h.sessionLifecycle.disposeAllSessions).not.toHaveBeenCalled();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
    });

    it('re-initializes when the direct Anthropic key changes while the CLI login is active', async () => {
      // A saved key can flip the unconfigured default between the CLI login
      // and the key, as it did when both connections shared the id `anthropic`.
      const h = makeAdapter();
      h.authManager.resolveActiveAuth.mockReturnValue({
        authMethod: 'claudeCli',
        providerId: 'claude-cli',
      });
      await h.adapter.initialize();

      h.events.emitConfigChanged({
        key: 'ptah.auth.provider.anthropic',
        timestamp: Date.now(),
      });
      await flush();

      expect(h.sessionLifecycle.disposeAllSessions).not.toHaveBeenCalled();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);
    });

    it('ends only the sessions of a workspace that uses the changed provider', async () => {
      const h = makeAdapter();
      await h.adapter.initialize(); // active: apiKey / anthropic
      h.sessionLifecycle.getLiveWorkspaceRoots.mockReturnValue([
        '/ws/a',
        '/ws/b',
      ]);
      h.authManager.resolveActiveAuthForPath.mockImplementation(
        (root: string) =>
          root === '/ws/b'
            ? { authMethod: 'thirdParty', providerId: 'z-ai' }
            : { authMethod: 'apiKey', providerId: 'anthropic' },
      );

      h.events.emitConfigChanged({
        key: 'ptah.auth.provider.z-ai',
        timestamp: Date.now(),
      });
      await flush();

      expect(h.sessionLifecycle.disposeAllSessions).not.toHaveBeenCalled();
      expect(
        h.sessionLifecycle.getSessionIdsForWorkspace,
      ).toHaveBeenCalledTimes(1);
      expect(h.sessionLifecycle.getSessionIdsForWorkspace).toHaveBeenCalledWith(
        '/ws/b',
      );
    });

    it('a burst during a queued pass joins it; one during a running pass adds one', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      let releaseConfigure: () => void = () => undefined;
      h.authManager.configureAuthentication.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          releaseConfigure = resolve;
        });
        return { configured: true, details: [], errorMessage: undefined };
      });

      // A settings import writes several auth keys back to back: one pass.
      for (let i = 0; i < 5; i++) {
        h.events.emitConfigChanged({ key: 'authMethod', timestamp: i });
      }
      await flush();
      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(2);

      // More changes while that pass runs: exactly one more pass.
      for (let i = 0; i < 4; i++) {
        h.events.emitConfigChanged({ key: 'authMethod', timestamp: 10 + i });
      }
      releaseConfigure();
      await flush();

      expect(h.authManager.configureAuthentication).toHaveBeenCalledTimes(3);
    });

    it('a reset waits for a running config re-initialization', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const order: string[] = [];
      let releaseConfigure: () => void = () => undefined;
      h.authManager.configureAuthentication
        .mockImplementationOnce(async () => {
          order.push('config:configure');
          await new Promise<void>((resolve) => {
            releaseConfigure = resolve;
          });
          return { configured: true, details: [], errorMessage: undefined };
        })
        .mockImplementationOnce(async () => {
          order.push('reset:configure');
          return { configured: true, details: [], errorMessage: undefined };
        });

      h.events.emitConfigChanged({ key: 'authMethod', timestamp: 1 });
      await flush();
      const resetting = h.adapter.reset();
      await flush();
      expect(order).toEqual(['config:configure']);

      releaseConfigure();
      await resetting;

      // Config pass initializes first, then the reset's own pass.
      expect(order).toEqual(['config:configure', 'reset:configure']);
    });

    it('a failed reset rejects to its caller and does not block later passes', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.cliDetector.clearCache.mockImplementationOnce(() => {
        throw new Error('cache clear failed');
      });

      await expect(h.adapter.reset()).rejects.toThrow('cache clear failed');

      h.authManager.configureAuthentication.mockClear();
      await h.adapter.reset();
      expect(h.authManager.configureAuthentication).toHaveBeenCalled();
    });
  });

  describe('startChatSession()', () => {
    it('throws SdkError before initialize()', async () => {
      const { adapter } = makeAdapter();
      await expect(
        adapter.startChatSession(makeSessionConfig()),
      ).rejects.toBeInstanceOf(SdkError);
    });

    it('delegates query dispatch to SessionLifecycleManager.executeQuery()', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      const sdkQuery = createFakeQuery();
      const abortController = new AbortController();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery,
        initialModel: 'claude-sonnet-4-20250514',
        abortController,
      } as ExecuteQueryResult);

      const cfg = {
        ...makeSessionConfig(),
        prompt: 'Write a spec',
        clientMessageId: 'start-1',
      } as AISessionConfig & {
        tabId: string;
        prompt: string;
        clientMessageId: string;
      };
      await h.adapter.startChatSession(cfg);

      expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledTimes(1);
      const callArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      expect(callArg).toMatchObject({
        sessionId: 'tab_1',
        mcpServerRunning: true,
      });
      expect(callArg.initialPrompt).toMatchObject({
        content: 'Write a spec',
        clientMessageId: 'start-1',
      });
    });

    it('delegates the client-message liveness probe to the lifecycle', () => {
      const h = makeAdapter();
      h.sessionLifecycle.hasLiveClientMessage.mockReturnValueOnce(true);
      expect(
        h.adapter.hasLiveClientMessage('sess-1' as SessionId, 'start-1'),
      ).toBe(true);
      expect(h.sessionLifecycle.hasLiveClientMessage).toHaveBeenCalledWith(
        'sess-1',
        'start-1',
      );
    });

    it.each([undefined, '', '   '])(
      'resolves an empty initial name %p once for query options and metadata',
      async (name) => {
        const h = makeAdapter();
        await h.adapter.initialize();
        h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude-sonnet-4-20250514',
          abortController: new AbortController(),
        } as ExecuteQueryResult);

        await h.adapter.startChatSession(makeSessionConfig({ name }));

        const queryArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
        const sessionConfig = queryArg.sessionConfig;
        if (!sessionConfig) throw new Error('Expected session config');
        expect(sessionConfig.sessionName).toMatch(/^Session /);
        expect(sessionConfig.sessionTitle).toBeUndefined();

        const transformArg = h.streamTransformer.transform.mock.calls[0][0];
        await (
          transformArg.onSessionIdResolved as unknown as (
            tabId: string | undefined,
            realSessionId: string,
          ) => Promise<void>
        )('tab_1', 'resolved-session-id');
        expect(h.metadataStore.create).toHaveBeenCalledWith(
          'resolved-session-id',
          '/fake/workspace',
          sessionConfig.sessionName,
          'created',
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
        );
      },
    );

    it.each([undefined, 'openrouter'])(
      'records the executed provider in stats and metadata (capacity route: %s)',
      async (capacityProviderId) => {
        const h = makeAdapter();
        await h.adapter.initialize();
        h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
          capacityRoute: capacityProviderId
            ? { kind: 'proxy', providerId: capacityProviderId }
            : undefined,
        } as ExecuteQueryResult);
        const beginRun = jest.spyOn(h.statsOwner, 'beginRun');
        const config = {
          ...makeSessionConfig(),
          ...(!capacityProviderId && {
            providerProfile: { providerId: 'openrouter' } as ProviderProfile,
          }),
        };
        await h.adapter.startChatSession(config);
        expect(beginRun.mock.calls[0][4]).toMatchObject({
          providerId: 'openrouter',
        });
        const resolved =
          h.streamTransformer.transform.mock.calls[0][0].onSessionIdResolved;
        if (!resolved) throw new Error('Expected session ID callback');
        await resolved('tab_1', 'resolved-session-id');
        expect(h.metadataStore.create).toHaveBeenCalledWith(
          'resolved-session-id',
          '/fake/workspace',
          expect.any(String),
          'created',
          undefined,
          'openrouter',
          undefined,
          undefined,
          undefined,
          undefined,
        );
      },
    );

    it.each([
      ['page', true],
      ['cards', false],
      [undefined, false],
    ] as const)(
      'stores the question mode only for a project-page session (%s)',
      async (questionCards, stored) => {
        const h = makeAdapter();
        await h.adapter.initialize();
        h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude-sonnet-4-20250514',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        await h.adapter.startChatSession({
          ...makeSessionConfig(),
          ...(questionCards ? { questionCards } : {}),
        });
        const resolved =
          h.streamTransformer.transform.mock.calls[0][0].onSessionIdResolved;
        if (!resolved) throw new Error('Expected session ID callback');
        await resolved('tab_1', 'resolved-session-id');
        const created = h.metadataStore.create.mock.calls[0];
        // Written with the record, as its last argument.
        expect(created[8]).toBeUndefined();
        expect(created[9]).toBe(stored ? 'page' : undefined);
      },
    );

    it('rejects a new session when creating metadata fails', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const failure = new Error('storage unavailable');
      h.metadataStore.create.mockRejectedValueOnce(failure);
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude',
        abortController: new AbortController(),
        capacityRoute: { kind: 'proxy', providerId: 'openrouter' },
      } as ExecuteQueryResult);
      const resolved = jest.fn();
      h.adapter.setSessionIdResolvedCallback(resolved);
      await h.adapter.startChatSession(makeSessionConfig());
      const callback =
        h.streamTransformer.transform.mock.calls[0][0].onSessionIdResolved;
      await expect(callback?.('tab_1', 'resolved-session-id')).rejects.toBe(
        failure,
      );
      expect(resolved).not.toHaveBeenCalled();
    });

    it.each([undefined, 'page'] as const)(
      'creates the record of a limited child with its limit in the same write (question cards: %s)',
      async (questionCards) => {
        const registry = new UnattendedSessionPolicyRegistry();
        registry.register('tab_1', {
          bashAllowlist: ['git status'],
          writableRoot: '/work/tree',
          denyWindowMs: 0,
          ownerLabel: 'owner',
          parentRoutingId: 'tab-parent',
          childLabel: 'child one',
          limitedByChild: true,
        });
        const h = makeAdapter({ unattendedPolicies: registry });
        await h.adapter.initialize();
        h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        await h.adapter.startChatSession({
          ...makeSessionConfig(),
          ...(questionCards ? { questionCards } : {}),
        });
        h.sessionLifecycle.find.mockReturnValue({
          tabId: 'tab_1',
          realSessionId: null,
          permissionLevel: 'plan',
        } as never);
        const callback =
          h.streamTransformer.transform.mock.calls[0][0].onSessionIdResolved;
        if (!callback) throw new Error('Expected session ID callback');
        await callback('tab_1', 'resolved-session-id');
        expect(h.metadataStore.create).toHaveBeenCalledTimes(1);
        expect(h.metadataStore.create.mock.calls[0][8]).toEqual({
          version: 1,
          level: 'plan',
          writableRoot: '/work/tree',
          parentRoutingId: 'tab-parent',
          childLabel: 'child one',
          bashAllowlist: ['git status'],
          denyWindowMs: 0,
        });
        expect(h.metadataStore.create.mock.calls[0][9]).toBe(questionCards);
      },
    );

    describe('policy shaped like the one the session spawner registers', () => {
      // Same fields as SessionSpawnerService.policyFor() (for a started child
      // and for a handed-off successor); only `limitedByChild` depends on the
      // level, and a yolo child gets none.
      const spawnerPolicy = (limited: boolean) => ({
        bashAllowlist: ['git status'],
        writableRoot: '/work/tree',
        denyWindowMs: 30_000,
        ownerLabel: 'child session parser fix',
        parentRoutingId: 'tab-parent',
        childLabel: 'parser fix (feat/x)',
        ...(limited ? { limitedByChild: true as const } : {}),
      });
      async function firstCreate(
        limited: boolean,
        level: 'plan' | 'ask' | 'auto-edit' | 'yolo',
        tabId: string,
      ) {
        const registry = new UnattendedSessionPolicyRegistry();
        registry.register(tabId, spawnerPolicy(limited));
        const h = makeAdapter({ unattendedPolicies: registry });
        await h.adapter.initialize();
        h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        await h.adapter.startChatSession(makeSessionConfig({ tabId }));
        h.sessionLifecycle.find.mockReturnValue({
          tabId,
          realSessionId: null,
          permissionLevel: level,
        } as never);
        const callback =
          h.streamTransformer.transform.mock.calls[0][0].onSessionIdResolved;
        if (!callback) throw new Error('Expected session ID callback');
        await callback(tabId, 'resolved-session-id');
        return h;
      }

      it.each(['plan', 'ask', 'auto-edit'] as const)(
        'carries the limit in the first create at level %s (started child and successor tab)',
        async (level) => {
          for (const tabId of ['tab_child', 'tab_successor']) {
            const h = await firstCreate(true, level, tabId);
            expect(h.metadataStore.create).toHaveBeenCalledTimes(1);
            expect(h.metadataStore.create.mock.calls[0][8]).toEqual({
              version: 1,
              level,
              writableRoot: '/work/tree',
              parentRoutingId: 'tab-parent',
              childLabel: 'parser fix (feat/x)',
              bashAllowlist: ['git status'],
              denyWindowMs: 30_000,
            });
          }
        },
      );

      it('writes a plain record for a yolo child', async () => {
        const h = await firstCreate(false, 'yolo', 'tab_child');
        expect(h.metadataStore.create).toHaveBeenCalledTimes(1);
        expect(h.metadataStore.create.mock.calls[0][8]).toBeUndefined();
        expect(h.metadataStore.create.mock.calls[0][9]).toBeUndefined();
      });
    });

    it('stops a limited child whose record with the limit cannot be written', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.register('tab_1', {
        bashAllowlist: [],
        writableRoot: '/work/tree',
        denyWindowMs: 0,
        ownerLabel: 'owner',
        childLabel: 'child one',
        limitedByChild: true,
      });
      const h = makeAdapter({ unattendedPolicies: registry });
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      await h.adapter.startChatSession(makeSessionConfig());
      h.metadataStore.create.mockRejectedValueOnce(new Error('disk full'));
      const resolved = jest.fn();
      h.adapter.setSessionIdResolvedCallback(resolved);
      const callback =
        h.streamTransformer.transform.mock.calls[0][0].onSessionIdResolved;
      if (!callback) throw new Error('Expected session ID callback');
      await callback('tab_1', 'resolved-session-id');
      expect(h.sessionLifecycle.endSession).toHaveBeenCalledWith(
        'tab_1',
        'internal-abort',
      );
      expect(resolved).not.toHaveBeenCalled();
    });

    it('omits a blank provider ID when creating metadata', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude',
        abortController: new AbortController(),
        capacityRoute: { kind: 'proxy', providerId: '  ' },
      } as ExecuteQueryResult);
      await h.adapter.startChatSession(makeSessionConfig());
      const callback =
        h.streamTransformer.transform.mock.calls[0][0].onSessionIdResolved;
      if (!callback) throw new Error('Expected session ID callback');
      await callback('tab_1', 'resolved-session-id');
      expect(h.metadataStore.create).toHaveBeenCalledWith(
        'resolved-session-id',
        '/fake/workspace',
        expect.any(String),
        'created',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });

    it('preserves a supplied user name for query options and metadata', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      const userName = '  Billing Review  ';
      await h.adapter.startChatSession(makeSessionConfig({ name: userName }));

      const queryArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      const sessionConfig = queryArg.sessionConfig;
      if (!sessionConfig) throw new Error('Expected session config');
      expect(sessionConfig.sessionName).toBe(userName);
      expect(sessionConfig.sessionTitle).toBe(userName);

      const transformArg = h.streamTransformer.transform.mock.calls[0][0];
      await (
        transformArg.onSessionIdResolved as unknown as (
          tabId: string | undefined,
          realSessionId: string,
        ) => Promise<void>
      )('tab_1', 'resolved-session-id');
      expect(h.metadataStore.create).toHaveBeenCalledWith(
        'resolved-session-id',
        '/fake/workspace',
        userName,
        'created',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });

    describe('metadata identity at creation (TASK_2026_584)', () => {
      async function resolveSessionId(
        h: ReturnType<typeof makeAdapter>,
      ): Promise<void> {
        const transformArg = h.streamTransformer.transform.mock.calls[0][0];
        await (
          transformArg.onSessionIdResolved as unknown as (
            tabId: string | undefined,
            realSessionId: string,
          ) => Promise<void>
        )('tab_1', 'resolved-session-id');
      }

      it('lists a worktree child under its workspace and records the worktree as cwd', async () => {
        const h = makeAdapter();
        await h.adapter.initialize();
        h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude-sonnet-4-20250514',
          abortController: new AbortController(),
        } as ExecuteQueryResult);

        await h.adapter.startChatSession(
          makeSessionConfig({
            name: 'Child',
            workspaceId: '/root',
            projectPath: '/root/.claude-worktrees/x',
          }),
        );
        await resolveSessionId(h);

        expect(h.metadataStore.create).toHaveBeenCalledTimes(1);
        expect(h.metadataStore.create).toHaveBeenCalledWith(
          'resolved-session-id',
          '/root',
          'Child',
          'created',
          '/root/.claude-worktrees/x',
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
        );
      });

      it.each([
        ['omitted', undefined],
        ['blank', '  '],
        ['equal to projectPath', '/fake/workspace'],
      ])(
        'keeps the default working directory when workspaceId is %s',
        async (_label, workspaceId) => {
          const h = makeAdapter();
          await h.adapter.initialize();
          h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
            sdkQuery: createFakeQuery(),
            initialModel: 'claude-sonnet-4-20250514',
            abortController: new AbortController(),
          } as ExecuteQueryResult);

          await h.adapter.startChatSession(
            makeSessionConfig({ name: 'Plain', workspaceId }),
          );
          await resolveSessionId(h);

          expect(h.metadataStore.create).toHaveBeenCalledWith(
            'resolved-session-id',
            '/fake/workspace',
            'Plain',
            'created',
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
          );
        },
      );
    });

    it('preserves an explicit sessionTitle independently of sessionName', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.startChatSession(
        makeSessionConfig({
          sessionName: 'Registry and metadata name',
          sessionTitle: 'Explicit SDK title',
        }),
      );

      const sessionConfig =
        h.sessionLifecycle.executeQuery.mock.calls[0][0].sessionConfig;
      expect(sessionConfig).toMatchObject({
        sessionName: 'Registry and metadata name',
        sessionTitle: 'Explicit SDK title',
      });
    });

    it('does not derive the SDK title from sessionName alone', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.startChatSession(
        makeSessionConfig({ sessionName: 'Registry-only name' }),
      );

      const sessionConfig =
        h.sessionLifecycle.executeQuery.mock.calls[0][0].sessionConfig;
      expect(sessionConfig?.sessionName).toBe('Registry-only name');
      expect(sessionConfig).not.toHaveProperty('sessionTitle');
    });

    it('threads the no-activity watchdog from executeQuery() into StreamTransformer.transform()', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      const sdkQuery = createFakeQuery();
      const abortController = new AbortController();
      const activityWatchdog = new NoActivityWatchdog(100000, () => undefined);
      const onMessage: ExecuteQueryResult['onMessage'] = jest.fn();
      const onStreamEnd: ExecuteQueryResult['onStreamEnd'] = jest.fn();
      const beforeLiveStatsDispose: ExecuteQueryResult['beforeLiveStatsDispose'] =
        jest.fn();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery,
        initialModel: 'claude-sonnet-4-20250514',
        abortController,
        activityWatchdog,
        onMessage,
        onStreamEnd,
        beforeLiveStatsDispose,
      } as ExecuteQueryResult);

      await h.adapter.startChatSession(makeSessionConfig());

      expect(h.streamTransformer.transform).toHaveBeenCalledTimes(1);
      const transformArg = h.streamTransformer.transform.mock.calls[0][0];
      expect(transformArg.activityWatchdog).toBe(activityWatchdog);
      // The compaction tap's callbacks reach the stream (TASK_2026_614 D.11).
      expect(typeof transformArg.onMessage).toBe('function');
      expect(transformArg.onStreamEnd).toBe(onStreamEnd);
      expect(transformArg.beforeLiveStatsDispose).toBe(beforeLiveStatsDispose);
      expect(transformArg.sdkQuery).toBe(sdkQuery);
      expect(transformArg.sessionId).toBe('tab_1');
      expect(transformArg.initialModel).toBe('claude-sonnet-4-20250514');
      expect(transformArg.tabId).toBe('tab_1');
    });

    it('propagates errors from executeQuery() unchanged to the caller', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      const failure = new Error('SDK launch failed');
      h.sessionLifecycle.executeQuery.mockRejectedValueOnce(failure);

      await expect(
        h.adapter.startChatSession(makeSessionConfig()),
      ).rejects.toBe(failure);
      expect(h.streamTransformer.transform).not.toHaveBeenCalled();
    });

    it('passes pathToClaudeCodeExecutable through when CLI js path is resolved', async () => {
      const h = makeAdapter();
      h.cliDetector.findExecutable.mockResolvedValueOnce({
        path: '/bin/claude',
        source: 'path',
        cliJsPath: '/bin/cli.js',
        useDirectExecution: false,
      } as ClaudeInstallation);
      await h.adapter.initialize();

      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.startChatSession(makeSessionConfig());
      const callArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      expect(callArg.pathToClaudeCodeExecutable).toBe('/bin/cli.js');
    });
  });

  describe('SdkAgentAdapter.startChatSession (mcpServersOverride threading)', () => {
    it('passes a phase to the SDK and records child usage as a session', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const queryResult = {
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult;
      h.sessionLifecycle.executeQuery
        .mockResolvedValueOnce(queryResult)
        .mockResolvedValueOnce(queryResult)
        .mockResolvedValueOnce(queryResult);
      const toolProfile = {
        disallowedTools: ['Bash'],
        permission: 'allow' as const,
      };
      const phase: PhaseDispatchV1 = {
        version: 1,
        kind: 'implement',
        text: '## Method\nDo.\n\n## Output contract\nWrite.\n\n## Return value\nReturn.\n\n## Refusals\nRefuse.\n\n## Escalation protocol\nAsk.',
        definition: {
          version: 1,
          kind: 'implement',
          input: ['plan'],
          deliverable: ['change'],
          verdict: ['done'],
          acceptanceStep: ['check'],
          requiredCapabilities: ['reasoning'],
          machineCapabilities: [],
          toolProfile,
          discipline: {
            method: 'Do.',
            outputContract: 'Write.',
            returnValue: 'Return.',
            refusals: 'Refuse.',
            escalationProtocol: 'Ask.',
          },
        },
        toolProfile,
      };
      const beginRun = jest.spyOn(h.statsOwner, 'beginRun');
      await h.adapter.startChatSession({ ...makeSessionConfig(), phase });
      expect(h.sessionLifecycle.executeQuery.mock.calls[0][0].phase).toBe(
        phase,
      );
      expect(beginRun.mock.calls[0][4]).toEqual({
        phaseKind: 'implement',
        executorType: 'session',
      });
      await h.adapter.resumeSession('tab_1' as SessionId, makeSessionConfig());
      expect(h.sessionLifecycle.executeQuery.mock.calls[1][0].phase).toBe(
        phase,
      );
      expect(beginRun.mock.calls[1][4]).toEqual({
        phaseKind: 'implement',
        executorType: 'session',
      });
      const startEvent = h.streamTransformer.transform.mock.calls[0][0];
      await startEvent.onSessionIdResolved?.('tab_1', 'sess-phase');
      expect(h.metadataStore.create.mock.calls[0][7]).toEqual(phase);
      h.adapter.endSession('tab_1' as SessionId);
      const resumed = makeAdapter();
      await resumed.adapter.initialize();
      resumed.metadataStore.get.mockResolvedValue({
        sessionId: 'sess-phase',
        name: 'Phase',
        workspaceId: '/tmp',
        phaseState: 'present',
        phase,
      } as never);
      resumed.sessionLifecycle.executeQuery.mockResolvedValueOnce(queryResult);
      await resumed.adapter.resumeSession(
        'sess-phase' as SessionId,
        makeSessionConfig(),
      );
      expect(
        resumed.sessionLifecycle.executeQuery.mock.calls[0][0].phase,
      ).toEqual(phase);
    });

    it('refuses a child resume when its required phase cannot be restored', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.metadataStore.get.mockResolvedValue({
        sessionId: 'missing-phase',
        name: 'Child',
        workspaceId: '/workspace',
        workingDirectory: '/workspace/child',
        phaseState: 'present',
      } as never);
      await expect(
        h.adapter.resumeSession('missing-phase' as SessionId),
      ).rejects.toThrow('missing phase metadata');
      expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
    });

    it('resumes a legacy handoff in another cwd without child evidence', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.metadataStore.get.mockResolvedValue({
        sessionId: 'legacy-handoff',
        name: 'Handoff',
        workspaceId: '/workspace',
        workingDirectory: '/workspace/handoff',
      } as never);
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      await h.adapter.resumeSession('legacy-handoff' as SessionId);
      expect(
        h.sessionLifecycle.executeQuery.mock.calls[0][0].phase,
      ).toBeUndefined();
    });

    it('refuses a legacy child with no phase evidence', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.metadataStore.get.mockResolvedValue({
        sessionId: 'legacy-child',
        name: 'Child',
        workspaceId: '/workspace',
        workingDirectory: '/workspace/child',
        isChildSession: true,
      } as never);
      await expect(
        h.adapter.resumeSession('legacy-child' as SessionId),
      ).rejects.toThrow('legacy child without phase evidence');
      expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
    });

    it('refuses a known child with missing metadata before an unphased run', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.metadataStore.get.mockResolvedValue(null);
      await expect(
        h.adapter.resumeSession('missing-child' as SessionId, {
          knownSessionChild: true,
        }),
      ).rejects.toThrow('child without phase metadata');
      expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
    });

    it('refuses malformed child phase state before a resumed query', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.metadataStore.get.mockResolvedValue({
        sessionId: 'invalid-state',
        name: 'Child',
        workspaceId: '/workspace',
        workingDirectory: '/workspace/child',
        phaseState: 'unknown',
      } as never);
      await expect(
        h.adapter.resumeSession('invalid-state' as SessionId),
      ).rejects.toThrow('malformed phase state');
      expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
    });

    it('records an ordinary session without a phase kind', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      const beginRun = jest.spyOn(h.statsOwner, 'beginRun');
      await h.adapter.startChatSession(makeSessionConfig());
      expect(beginRun.mock.calls[0][4]).toEqual({
        phaseKind: undefined,
        executorType: 'session',
      });
    });

    describe('run billing attribution (issue #1583)', () => {
      const apiKeyEnv = { ANTHROPIC_API_KEY: 'sk-ant-test' } as AuthEnv;
      const owner = {
        key: 'anthropic#credential:abc',
        providerId: 'anthropic',
        identityKind: 'credential',
        label: 'Anthropic key',
      };

      async function start(
        ownerForSession: jest.Mock,
        result: Partial<ExecuteQueryResult>,
        config: Record<string, unknown> = {},
        ownerForCredential?: jest.Mock,
      ) {
        const h = makeAdapter({
          ownerResolver: { ownerForSession, ownerForCredential },
        });
        await h.adapter.initialize();
        h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
          ...result,
        } as ExecuteQueryResult);
        const beginRun = jest.spyOn(h.statsOwner, 'beginRun');
        const session = await h.adapter.startChatSession({
          ...makeSessionConfig(),
          ...config,
        } as Parameters<typeof h.adapter.startChatSession>[0]);
        return { h, beginRun, session };
      }

      it('marks a direct Anthropic API-key run and captures its owner once', async () => {
        const ownerForSession = jest.fn().mockResolvedValue(owner);
        const { beginRun } = await start(ownerForSession, {
          accountingAuthEnv: apiKeyEnv,
        });
        expect(ownerForSession).toHaveBeenCalledTimes(1);
        expect(beginRun.mock.calls[0][4]).toMatchObject({
          billingMode: 'api-key',
          ownerKey: owner.key,
        });
      });

      it('marks a subscription-covered provider without an owner lookup', async () => {
        const ownerForSession = jest.fn();
        const { beginRun } = await start(
          ownerForSession,
          {
            accountingAuthEnv: {
              ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000',
              ANTHROPIC_AUTH_TOKEN: 'token',
            } as AuthEnv,
          },
          {
            providerProfile: { providerId: 'openai-codex' } as ProviderProfile,
          },
        );
        expect(ownerForSession).not.toHaveBeenCalled();
        expect(beginRun.mock.calls[0][4]).toMatchObject({
          billingMode: 'subscription',
        });
        expect(beginRun.mock.calls[0][4]).not.toHaveProperty('ownerKey');
      });

      it('leaves a native OAuth (plan) run unattributed', async () => {
        const ownerForSession = jest.fn();
        const { beginRun } = await start(ownerForSession, {
          accountingAuthEnv: {} as AuthEnv,
        });
        expect(ownerForSession).not.toHaveBeenCalled();
        expect(beginRun.mock.calls[0][4]).not.toHaveProperty('billingMode');
        expect(beginRun.mock.calls[0][4]).not.toHaveProperty('ownerKey');
      });

      it('still starts the session when the owner lookup fails', async () => {
        const ownerForSession = jest
          .fn()
          .mockRejectedValue(new Error('secret store down'));
        const { h, beginRun, session } = await start(ownerForSession, {
          accountingAuthEnv: apiKeyEnv,
        });
        expect(session).toBeDefined();
        expect(beginRun.mock.calls[0][4]).toMatchObject({
          billingMode: 'api-key',
        });
        expect(beginRun.mock.calls[0][4]).not.toHaveProperty('ownerKey');
        expect(h.logger.warn).toHaveBeenCalled();
      });

      it('does not attribute spend to an unknown owner with no key-owner fallback', async () => {
        const ownerForSession = jest
          .fn()
          .mockResolvedValue({ ...owner, identityKind: 'unknown' });
        const { beginRun } = await start(ownerForSession, {
          accountingAuthEnv: apiKeyEnv,
        });
        expect(beginRun.mock.calls[0][4]).toMatchObject({
          billingMode: 'api-key',
        });
        expect(beginRun.mock.calls[0][4]).not.toHaveProperty('ownerKey');
      });

      describe('direct API-key owner fallback (issue #1727)', () => {
        const keyOwner = {
          key: 'anthropic#credential:def0',
          providerId: 'anthropic',
          identityKind: 'credential',
          label: 'Anthropic API key',
        };

        it("falls back to the run's own captured key's owner when the account is unknown", async () => {
          const ownerForSession = jest
            .fn()
            .mockResolvedValue({ ...owner, identityKind: 'unknown' });
          const ownerForCredential = jest.fn().mockReturnValue(keyOwner);
          const { beginRun } = await start(
            ownerForSession,
            { accountingAuthEnv: apiKeyEnv },
            {},
            ownerForCredential,
          );
          expect(ownerForCredential).toHaveBeenCalledWith(
            'anthropic',
            apiKeyEnv.ANTHROPIC_API_KEY,
          );
          expect(beginRun.mock.calls[0][4]).toMatchObject({
            billingMode: 'api-key',
            ownerKey: keyOwner.key,
          });
        });

        it('gives a different stored key a different owner', async () => {
          const ownerForSession = jest
            .fn()
            .mockResolvedValue({ ...owner, identityKind: 'unknown' });
          const firstKeyOwner = {
            ...keyOwner,
            key: 'anthropic#credential:aaaa',
          };
          const secondKeyOwner = {
            ...keyOwner,
            key: 'anthropic#credential:bbbb',
          };
          const { beginRun: firstRun } = await start(
            ownerForSession,
            { accountingAuthEnv: apiKeyEnv },
            {},
            jest.fn().mockReturnValue(firstKeyOwner),
          );
          const { beginRun: secondRun } = await start(
            ownerForSession,
            {
              accountingAuthEnv: {
                ANTHROPIC_API_KEY: 'sk-ant-other',
              } as AuthEnv,
            },
            {},
            jest.fn().mockReturnValue(secondKeyOwner),
          );
          expect(firstRun.mock.calls[0][4]).toMatchObject({
            ownerKey: firstKeyOwner.key,
          });
          expect(secondRun.mock.calls[0][4]).toMatchObject({
            ownerKey: secondKeyOwner.key,
          });
          expect(firstRun.mock.calls[0][4]!['ownerKey']).not.toBe(
            secondRun.mock.calls[0][4]!['ownerKey'],
          );
        });

        it('does not attribute spend when the key-owner fallback is also unknown', async () => {
          const ownerForSession = jest
            .fn()
            .mockResolvedValue({ ...owner, identityKind: 'unknown' });
          const ownerForCredential = jest
            .fn()
            .mockReturnValue({ ...keyOwner, identityKind: 'unknown' });
          const { beginRun } = await start(
            ownerForSession,
            { accountingAuthEnv: apiKeyEnv },
            {},
            ownerForCredential,
          );
          expect(beginRun.mock.calls[0][4]).toMatchObject({
            billingMode: 'api-key',
          });
          expect(beginRun.mock.calls[0][4]).not.toHaveProperty('ownerKey');
        });

        it('still starts the session when the key-owner fallback fails, and never logs the key', async () => {
          const ownerForSession = jest
            .fn()
            .mockResolvedValue({ ...owner, identityKind: 'unknown' });
          const ownerForCredential = jest.fn().mockImplementation(() => {
            throw new Error('secret store down');
          });
          const { h, beginRun, session } = await start(
            ownerForSession,
            { accountingAuthEnv: apiKeyEnv },
            {},
            ownerForCredential,
          );
          expect(session).toBeDefined();
          expect(beginRun.mock.calls[0][4]).toMatchObject({
            billingMode: 'api-key',
          });
          expect(beginRun.mock.calls[0][4]).not.toHaveProperty('ownerKey');
          expect(h.logger.warn).toHaveBeenCalled();
          expect(JSON.stringify(h.logger.warn.mock.calls)).not.toContain(
            apiKeyEnv.ANTHROPIC_API_KEY,
          );
        });
      });
    });

    it('forwards mcpServersOverride to sessionLifecycle.executeQuery', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      const override = {
        ptah: {
          type: 'http' as const,
          url: 'http://override.example/proxy',
          headers: { 'X-Trace': 'on' },
        },
      };

      await h.adapter.startChatSession({
        ...makeSessionConfig(),
        mcpServersOverride: override,
      } as AISessionConfig & {
        tabId: string;
        mcpServersOverride: typeof override;
      });

      expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledTimes(1);
      const callArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      expect(callArg.mcpServersOverride).toBe(override);
    });

    it('omits mcpServersOverride when caller did not supply it', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.startChatSession(makeSessionConfig());

      const callArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      expect(callArg.mcpServersOverride).toBeUndefined();
    });
  });

  describe('resumeSession()', () => {
    it('throws SdkError before initialize()', async () => {
      const { adapter } = makeAdapter();
      await expect(
        adapter.resumeSession('session-uuid' as SessionId),
      ).rejects.toBeInstanceOf(SdkError);
    });

    it('returns the existing stream when the session is already active with a query', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      const existingQuery = createFakeQuery();
      h.sessionLifecycle.find.mockReturnValueOnce({
        token: 'record-token-1',
        tabId: 'sess-1',
        realSessionId: null,
        query: existingQuery,
        config: {} as AISessionConfig,
        abortController: new AbortController(),
        messageQueue: [],
        awaitingEcho: null,
        currentTurnClientMessageId: null,
        interruptRetirement: null,
        interruptAwaitingResultYieldSequence: null,
        resolveNext: null,
        turnInFlight: false,
        activityHold: null,
        currentModel: 'claude-sonnet-4-20250514',
        permissionLevel: 'ask',
        lastActivityAt: 0,
        usageCostSource: 'reported',
        accountingAuthEnv: {} as AuthEnv,
        capacityRoute: { kind: 'proxy', providerId: 'openai-codex' },
      });

      await h.adapter.resumeSession(
        'sess-1' as SessionId,
        {
          tabId: 'tab-resume',
        } as AISessionConfig & { tabId: string },
      );

      expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
      expect(h.streamTransformer.transform).toHaveBeenCalledTimes(1);
      const transformArg = h.streamTransformer.transform.mock.calls[0][0];
      expect(transformArg.sdkQuery).toBe(existingQuery);
      expect(transformArg.tabId).toBe('tab-resume');
    });

    it('the already-active path passes the run tap the starting stream passed (TASK_2026_614 G.8)', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      h.sessionLifecycle.find.mockReturnValueOnce(undefined);
      const sdkQuery = createFakeQuery();
      const onMessage: ExecuteQueryResult['onMessage'] = jest.fn();
      const onStreamEnd: ExecuteQueryResult['onStreamEnd'] = jest.fn();
      const beforeLiveStatsDispose: ExecuteQueryResult['beforeLiveStatsDispose'] =
        jest.fn();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery,
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
        activityWatchdog: new NoActivityWatchdog(100000, () => undefined),
        onMessage,
        onStreamEnd,
        beforeLiveStatsDispose,
      } as ExecuteQueryResult);
      await h.adapter.resumeSession('sess-1' as SessionId);

      h.sessionLifecycle.find.mockReturnValue({
        token: 'record-token-1',
        tabId: 'sess-1',
        realSessionId: null,
        query: sdkQuery,
        config: {} as AISessionConfig,
        abortController: new AbortController(),
        messageQueue: [],
        awaitingEcho: null,
        currentTurnClientMessageId: null,
        interruptRetirement: null,
        interruptAwaitingResultYieldSequence: null,
        resolveNext: null,
        turnInFlight: false,
        activityHold: null,
        currentModel: 'claude-sonnet-4-20250514',
        permissionLevel: 'ask',
        lastActivityAt: 0,
        usageCostSource: 'reported',
        accountingAuthEnv: {} as AuthEnv,
      });
      await h.adapter.resumeSession('sess-1' as SessionId);

      expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledTimes(1);
      expect(h.streamTransformer.transform).toHaveBeenCalledTimes(2);
      const reused = h.streamTransformer.transform.mock.calls[1][0];
      expect(reused.sdkQuery).toBe(sdkQuery);
      expect(typeof reused.onMessage).toBe('function');
      expect(reused.onStreamEnd).toBe(onStreamEnd);
      expect(reused.beforeLiveStatsDispose).toBe(beforeLiveStatsDispose);
    });

    it('dispatches a new executeQuery() when no active session exists, threading the watchdog through', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      h.sessionLifecycle.find.mockReturnValueOnce(undefined);
      const sdkQuery = createFakeQuery();
      const abortController = new AbortController();
      const activityWatchdog = new NoActivityWatchdog(100000, () => undefined);
      const onMessage: ExecuteQueryResult['onMessage'] = jest.fn();
      const onStreamEnd: ExecuteQueryResult['onStreamEnd'] = jest.fn();
      const beforeLiveStatsDispose: ExecuteQueryResult['beforeLiveStatsDispose'] =
        jest.fn();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery,
        initialModel: 'claude-sonnet-4-20250514',
        abortController,
        activityWatchdog,
        onMessage,
        onStreamEnd,
        beforeLiveStatsDispose,
      } as ExecuteQueryResult);

      await h.adapter.resumeSession('sess-1' as SessionId);

      expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'sess-1',
          resumeSessionId: 'sess-1',
        }),
      );
      const transformArg = h.streamTransformer.transform.mock.calls[0][0];
      expect(transformArg.activityWatchdog).toBe(activityWatchdog);
      // The compaction tap's callbacks reach the stream (TASK_2026_614 D.11).
      expect(typeof transformArg.onMessage).toBe('function');
      expect(transformArg.onStreamEnd).toBe(onStreamEnd);
      expect(transformArg.beforeLiveStatsDispose).toBe(beforeLiveStatsDispose);
      expect(transformArg.sdkQuery).toBe(sdkQuery);
    });

    describe('restored child limit', () => {
      const limitRecord = (
        level: SessionChildLimit['level'],
      ): SessionChildLimit => ({
        version: 1,
        level,
        writableRoot: '/work/tree',
        parentRoutingId: 'tab-parent',
        childLabel: 'child one',
        bashAllowlist: ['git status'],
        denyWindowMs: 0,
      });

      function setup(
        stored: Record<string, unknown> | null,
        registry: UnattendedSessionPolicyRegistry | undefined,
      ) {
        const h = makeAdapter({ unattendedPolicies: registry });
        h.metadataStore.get.mockResolvedValue(stored as never);
        h.sessionLifecycle.find.mockReturnValue(undefined);
        h.sessionLifecycle.executeQuery.mockResolvedValue({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude-sonnet-4-20250514',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        return h;
      }

      const childRecord = (childLimit?: unknown) => ({
        sessionId: 'sess-c',
        workspaceId: '/work/tree',
        name: 'child',
        isChildSession: true,
        phaseState: 'none',
        ...(childLimit === undefined ? {} : { childLimit }),
      });

      const executedLevel = (h: AdapterHarness) =>
        (
          h.sessionLifecycle.executeQuery.mock.calls[0][0] as {
            permissionLevel?: string;
          }
        ).permissionLevel;

      it.each(['ask', 'auto-edit', 'plan'] as const)(
        'registers the policy under the tab id before executeQuery at level %s',
        async (level) => {
          const registry = new UnattendedSessionPolicyRegistry();
          const order: string[] = [];
          const register = jest
            .spyOn(registry, 'register')
            .mockImplementation(() => {
              order.push('register');
              return () => undefined;
            });
          const h = setup(childRecord(limitRecord(level)), registry);
          h.sessionLifecycle.executeQuery.mockImplementation(async () => {
            order.push('execute');
            return {
              sdkQuery: createFakeQuery(),
              initialModel: 'claude-sonnet-4-20250514',
              abortController: new AbortController(),
            } as ExecuteQueryResult;
          });
          await h.adapter.initialize();

          await h.adapter.resumeSession(
            'sess-c' as SessionId,
            { tabId: 'tab-c' } as AISessionConfig & { tabId: string },
          );

          expect(register).toHaveBeenCalledTimes(1);
          expect(register.mock.calls[0][0]).toBe('tab-c');
          expect(order).toEqual(['register', 'execute']);
          expect(executedLevel(h)).toBe(level);
        },
      );

      it('registers nothing for an unlimited record and resumes at yolo', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const register = jest.spyOn(registry, 'register');
        const h = setup(childRecord(limitRecord('unlimited')), registry);
        await h.adapter.initialize();

        await h.adapter.resumeSession(
          'sess-c' as SessionId,
          { tabId: 'tab-c' } as AISessionConfig & {
            tabId: string;
          },
        );

        expect(register).not.toHaveBeenCalled();
        expect(registry.get('tab-c')).toBeUndefined();
        expect(executedLevel(h)).toBe('yolo');
      });

      describe('lifetime of the restored policy on a reused tab', () => {
        const resumeOn = (h: AdapterHarness, id: string, tab: string) =>
          h.adapter.resumeSession(
            id as SessionId,
            { tabId: tab } as AISessionConfig & { tabId: string },
          );
        const recordFor = (id: string, childLimit?: unknown) => ({
          ...childRecord(childLimit),
          sessionId: id,
        });

        it('drops the policy when an ordinary session resumes on the tab', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          expect(registry.get('tab-t')?.limitedByChild).toBe(true);

          h.metadataStore.get.mockResolvedValue({
            sessionId: 'sess-o',
            workspaceId: '/w',
            name: 'o',
          } as never);
          await resumeOn(h, 'sess-o', 'tab-t');

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('installs the policy of a second limited child on the tab', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          h.metadataStore.get.mockResolvedValue(
            recordFor('sess-d', {
              ...limitRecord('plan'),
              childLabel: 'child two',
            }) as never,
          );
          await resumeOn(h, 'sess-d', 'tab-t');

          expect(registry.get('tab-t')?.childLabel).toBe('child two');
        });

        it('registers again after its policy was released by a raise', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          const first = registry.get('tab-t');
          if (!first) throw new Error('no policy');

          expect(registry.releaseIfCurrent('tab-t', first)).toBe(true);
          await resumeOn(h, 'sess-c', 'tab-t');

          const second = registry.get('tab-t');
          expect(second?.limitedByChild).toBe(true);
          expect(registry.releaseIfCurrent('tab-t', first)).toBe(false);
          expect(registry.get('tab-t')).toBe(second);
        });

        it('keeps one policy when the same session is restored twice', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const register = jest.spyOn(registry, 'register');
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          await resumeOn(h, 'sess-c', 'tab-t');

          expect(register).toHaveBeenCalledTimes(1);
          expect(registry.get('tab-t')).toBeDefined();
        });

        it('drops the policy when the start fails', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          h.sessionLifecycle.executeQuery.mockRejectedValue(new Error('boom'));
          await h.adapter.initialize();

          await expect(resumeOn(h, 'sess-c', 'tab-t')).rejects.toThrow('boom');

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('drops the policy when the session ends', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          h.sessionLifecycle.endSession.mockResolvedValue('ended');
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          h.adapter.endSession('tab-t' as SessionId);
          await new Promise((resolve) => setImmediate(resolve));

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('drops the policy when the session end rejects', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          h.sessionLifecycle.endSession.mockRejectedValue(new Error('end'));
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          h.adapter.endSession('tab-t' as SessionId);
          await new Promise((resolve) => setImmediate(resolve));

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('drops the policy when a token-matched end rejects', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          h.sessionLifecycle.endSessionIfTokenMatches.mockRejectedValue(
            new Error('end'),
          );
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          await expect(
            h.adapter.endSessionIfTokenMatches('tab-t' as SessionId, 'token'),
          ).rejects.toThrow('end');

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('refuses a limited start after dispose and registers nothing', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          h.sessionLifecycle.disposeAllSessions.mockResolvedValue(undefined);
          await h.adapter.initialize();
          const metadata = deferred<unknown>();
          h.metadataStore.get.mockReturnValue(metadata.promise as never);

          const resume = resumeOn(h, 'sess-c', 'tab-t');
          const settled = resume.catch((err: unknown) => err);
          await h.adapter.dispose();
          metadata.resolve(recordFor('sess-c', limitRecord('ask')));

          expect(await settled).toBeInstanceOf(Error);
          expect(registry.get('tab-t')).toBeUndefined();
        });

        // Controlled order: each promise below is settled by the test.
        const deferred = <T = void>() => {
          let resolve!: (value: T) => void;
          let reject!: (error: unknown) => void;
          const promise = new Promise<T>((res, rej) => {
            resolve = res;
            reject = rej;
          });
          return { promise, resolve, reject };
        };
        const tick = () => new Promise((resolve) => setImmediate(resolve));
        const started = () =>
          ({
            sdkQuery: createFakeQuery(),
            initialModel: 'claude-sonnet-4-20250514',
            abortController: new AbortController(),
          }) as ExecuteQueryResult;
        const spawnerPolicy = (childLabel: string) =>
          ({
            bashAllowlist: [],
            writableRoot: '/w',
            denyWindowMs: 0,
            ownerLabel: 'spawner',
            childLabel,
            limitedByChild: true,
          }) as never;
        const badPhaseRecord = (id: string) =>
          ({
            ...recordFor(id, limitRecord('ask')),
            phaseState: 'present',
          }) as never;

        it('keeps a live policy when a resume is refused before its start', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          h.metadataStore.get.mockResolvedValue(badPhaseRecord('sess-c'));

          await expect(resumeOn(h, 'sess-c', 'tab-t')).rejects.toThrow();

          expect(registry.get('tab-t')?.limitedByChild).toBe(true);
        });

        it('keeps a live policy when a slash relaunch is refused before its start', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          h.metadataStore.get.mockResolvedValue(badPhaseRecord('sess-c'));

          await expect(
            h.adapter.executeSlashCommand('sess-c' as SessionId, '/compact', {
              tabId: 'tab-t',
            } as never),
          ).rejects.toThrow();

          expect(registry.get('tab-t')?.limitedByChild).toBe(true);
        });

        it('releases a slash policy when its start fails under the tab id', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          h.sessionLifecycle.find.mockReturnValue({
            tabId: 'tab-t',
            realSessionId: 'sess-c',
          } as never);
          h.sessionLifecycle.executeSlashCommandQuery.mockRejectedValue(
            new Error('boom'),
          );
          await h.adapter.initialize();

          await expect(
            h.adapter.executeSlashCommand('tab-t' as SessionId, '/compact', {
              tabId: 'tab-t',
            } as never),
          ).rejects.toThrow('boom');

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('gives a live policy back when the relaunch that replaced it fails', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          h.sessionLifecycle.executeSlashCommandQuery.mockRejectedValue(
            new Error('boom'),
          );

          await expect(
            h.adapter.executeSlashCommand('sess-c' as SessionId, '/compact', {
              tabId: 'tab-t',
            } as never),
          ).rejects.toThrow('boom');

          expect(registry.get('tab-t')?.limitedByChild).toBe(true);
        });

        it('keeps the policy of a start in flight when an end finds no record', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          const first = deferred<ExecuteQueryResult>();
          h.sessionLifecycle.executeQuery.mockReturnValueOnce(first.promise);
          h.sessionLifecycle.endSession.mockResolvedValue('already-ended');
          await h.adapter.initialize();

          const starting = resumeOn(h, 'sess-c', 'tab-t');
          await tick();
          h.adapter.endSession('tab-t' as SessionId);
          await tick();
          expect(registry.get('tab-t')?.limitedByChild).toBe(true);
          await h.adapter.interruptSession('tab-t' as SessionId);
          expect(registry.get('tab-t')?.limitedByChild).toBe(true);

          first.resolve(started());
          await starting;
          expect(registry.get('tab-t')?.limitedByChild).toBe(true);
        });

        it('drops the policy when an interrupt ran the teardown', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          h.sessionLifecycle.endSession.mockResolvedValue('ended');
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          await h.adapter.interruptSession('tab-t' as SessionId);

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('drops the policy when an interrupt rejects', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          h.sessionLifecycle.endSession.mockRejectedValue(new Error('end'));
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          await expect(
            h.adapter.interruptSession('tab-t' as SessionId),
          ).rejects.toThrow('end');

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('does not bring back the policy of an ended session when a newer start fails', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          const stopped = deferred<'ended'>();
          h.sessionLifecycle.endSession.mockReturnValue(stopped.promise);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          h.adapter.endSession('tab-t' as SessionId);
          await tick();

          const second = deferred<ExecuteQueryResult>();
          h.sessionLifecycle.executeQuery.mockReturnValueOnce(second.promise);
          const newer = resumeOn(h, 'sess-c', 'tab-t');
          const newerSettled = newer.catch((err: unknown) => err);
          await tick();
          stopped.resolve('ended'); // the end settles first, the newer start fails after
          await tick();
          second.reject(new Error('boom'));
          expect(await newerSettled).toBeInstanceOf(Error);

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('gives the policy back to a live session when a newer start fails', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          h.sessionLifecycle.executeQuery.mockRejectedValueOnce(
            new Error('boom'),
          );
          await expect(resumeOn(h, 'sess-c', 'tab-t')).rejects.toThrow('boom');

          expect(registry.get('tab-t')?.limitedByChild).toBe(true);
        });

        it('gives no write root outside its directory for a damaged record', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(
            {
              ...recordFor('sess-c', { version: 99 }),
              workingDirectory: undefined,
            },
            registry,
          );
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          expect(registry.get('tab-t')?.writableRoot).toBe('');
        });

        it('lets an older failing start leave the newer lease alone', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          const first = deferred<ExecuteQueryResult>();
          h.sessionLifecycle.executeQuery
            .mockReturnValueOnce(first.promise)
            .mockResolvedValueOnce(started());
          await h.adapter.initialize();

          const older = resumeOn(h, 'sess-c', 'tab-t');
          const olderSettled = older.catch(() => undefined);
          await tick();
          await resumeOn(h, 'sess-c', 'tab-t');
          first.reject(new Error('late failure'));
          await olderSettled;

          expect(registry.get('tab-t')?.limitedByChild).toBe(true);
        });

        it('keeps the policy of a start that races the end of the same session', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          const stopped = deferred<'ended'>();
          h.sessionLifecycle.endSession.mockReturnValue(stopped.promise);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          h.adapter.endSession('tab-t' as SessionId);
          await tick();
          expect(registry.get('tab-t')).toBeDefined(); // not before the stop
          await resumeOn(h, 'sess-c', 'tab-t'); // the new start installs its lease
          stopped.resolve('ended');
          await tick();

          expect(registry.get('tab-t')?.limitedByChild).toBe(true);
        });

        it('keeps the policy of one session when a second session on the same tab fails before its start', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          expect(registry.get('tab-t')?.limitedByChild).toBe(true);

          // A different session id on the same routing id fails in the
          // checks that run before anything is installed.
          h.metadataStore.get.mockRejectedValueOnce(new Error('pre-flight'));
          await expect(resumeOn(h, 'sess-d', 'tab-t')).rejects.toThrow(
            'pre-flight',
          );

          expect(registry.get('tab-t')?.limitedByChild).toBe(true);
        });

        it.each(['settles', 'rejects'] as const)(
          'keeps the policy during adapter disposal until the queries stopped (%s)',
          async (outcome) => {
            const registry = new UnattendedSessionPolicyRegistry();
            const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
            const stopped = deferred();
            h.sessionLifecycle.disposeAllSessions.mockReturnValue(
              stopped.promise,
            );
            await h.adapter.initialize();
            await resumeOn(h, 'sess-c', 'tab-t');

            const disposal = h.adapter.dispose();
            await tick();
            // The dying query may still run a tool call: its policy stays.
            expect(registry.get('tab-t')?.limitedByChild).toBe(true);
            if (outcome === 'settles') stopped.resolve();
            else stopped.reject(new Error('teardown failed'));
            await disposal;
            await tick();

            expect(registry.get('tab-t')).toBeUndefined();
          },
        );

        it('drops the policy only after the query stopped', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          const stopped = deferred<'ended'>();
          h.sessionLifecycle.endSession.mockReturnValue(stopped.promise);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          h.adapter.endSession('tab-t' as SessionId);
          await tick();
          expect(registry.get('tab-t')).toBeDefined();
          stopped.resolve('ended');
          await tick();

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('drops the policy when the session is interrupted, after the stop', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          const stopped = deferred<'ended'>();
          h.sessionLifecycle.endSession.mockReturnValue(stopped.promise);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          const interrupted = h.adapter.interruptSession('tab-t' as SessionId);
          await tick();
          expect(registry.get('tab-t')).toBeDefined();
          stopped.resolve('ended');
          await interrupted;

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('never lets a restored policy reach a new ordinary chat on the tab', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');

          await h.adapter.startChatSession({ tabId: 'tab-t' } as never);

          expect(registry.get('tab-t')).toBeUndefined();
        });

        it('leaves a policy the spawner registered for a new chat on the tab', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          registry.register('tab-t', spawnerPolicy('spawned'));

          await h.adapter.startChatSession({ tabId: 'tab-t' } as never);

          expect(registry.get('tab-t')?.childLabel).toBe('spawned');
        });

        it('never drops a policy the spawner registered', async () => {
          const registry = new UnattendedSessionPolicyRegistry();
          registry.register('tab-t', {
            bashAllowlist: [],
            writableRoot: '/w',
            denyWindowMs: 0,
            ownerLabel: 'spawner',
            childLabel: 'spawned',
            limitedByChild: true,
          } as never);
          const h = setup(recordFor('sess-c', limitRecord('ask')), registry);
          await h.adapter.initialize();
          await resumeOn(h, 'sess-c', 'tab-t');
          h.adapter.endSession('tab-t' as SessionId);

          expect(registry.get('tab-t')?.childLabel).toBe('spawned');
        });
      });

      it('treats a damaged record as limited at ask with a restricted policy', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const h = setup(childRecord({ version: 1, level: 'bogus' }), registry);
        await h.adapter.initialize();

        await h.adapter.resumeSession(
          'sess-c' as SessionId,
          { tabId: 'tab-c' } as AISessionConfig & { tabId: string },
        );

        const policy = registry.get('tab-c');
        expect(policy?.limitedByChild).toBe(true);
        expect(policy?.bashAllowlist).toEqual([]);
        expect(policy?.denyWindowMs).toBe(0);
        expect(executedLevel(h)).toBe('ask');
      });

      it('registers nothing for an older child with no record and keeps the config level', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const register = jest.spyOn(registry, 'register');
        const h = setup(childRecord(), registry);
        await h.adapter.initialize();

        await h.adapter.resumeSession(
          'sess-c' as SessionId,
          {
            tabId: 'tab-c',
            permissionLevel: 'auto-edit',
          } as AISessionConfig & {
            tabId: string;
          },
        );

        expect(register).not.toHaveBeenCalled();
        expect(executedLevel(h)).toBe('auto-edit');
      });

      it('throws SdkError for a limited record when no registry is wired', async () => {
        const h = setup(childRecord(limitRecord('ask')), undefined);
        await h.adapter.initialize();

        await expect(
          h.adapter.resumeSession(
            'sess-c' as SessionId,
            { tabId: 'tab-c' } as AISessionConfig & { tabId: string },
          ),
        ).rejects.toBeInstanceOf(SdkError);
        expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
      });

      it('restores the limit of a branch with a copied record under its own id', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const h = setup(
          { ...childRecord(limitRecord('plan')), sessionId: 'sess-branch' },
          registry,
        );
        await h.adapter.initialize();

        await h.adapter.resumeSession(
          'sess-branch' as SessionId,
          { tabId: 'tab-branch' } as AISessionConfig & { tabId: string },
        );

        expect(registry.get('tab-branch')?.limitedByChild).toBe(true);
        expect(executedLevel(h)).toBe('plan');
      });

      it('falls back to the session id as routing id when no tab id is given', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const h = setup(childRecord(limitRecord('ask')), registry);
        await h.adapter.initialize();

        await h.adapter.resumeSession('sess-c' as SessionId);

        expect(registry.get('sess-c')?.limitedByChild).toBe(true);
      });

      it('keeps writable root, allowlist and limited flag in a real registry; a wider caller level is ignored', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const h = setup(childRecord(limitRecord('ask')), registry);
        await h.adapter.initialize();

        await h.adapter.resumeSession(
          'sess-c' as SessionId,
          { tabId: 'tab-c', permissionLevel: 'yolo' } as AISessionConfig & {
            tabId: string;
          },
        );

        const policy = registry.get('tab-c');
        expect(policy).toEqual(
          expect.objectContaining({
            writableRoot: '/work/tree',
            bashAllowlist: ['git status'],
            parentRoutingId: 'tab-parent',
            childLabel: 'child one',
            limitedByChild: true,
          }),
        );
        expect(executedLevel(h)).toBe('ask');
      });

      describe('level of a resumed child', () => {
        type Level = 'ask' | 'auto-edit' | 'yolo' | 'plan';
        const registryWithParent = (parent: Level | undefined) => {
          const registry = new UnattendedSessionPolicyRegistry();
          registry.setParentLevelResolver((id) =>
            id === 'tab-parent' ? parent : undefined,
          );
          return registry;
        };
        const resume = async (
          stored: unknown,
          registry: UnattendedSessionPolicyRegistry,
          callerLevel?: Level,
        ) => {
          const h = setup(childRecord(stored), registry);
          await h.adapter.initialize();
          await h.adapter.resumeSession(
            'sess-c' as SessionId,
            {
              tabId: 'tab-c',
              ...(callerLevel ? { permissionLevel: callerLevel } : {}),
            } as AISessionConfig & { tabId: string },
          );
          return h;
        };

        it.each<[Level, Level]>([
          ['yolo', 'ask'],
          ['plan', 'plan'],
        ])(
          'a level %s chosen while the resume prepares gives an ask child %s',
          async (choice, expected) => {
            const h = setup(
              childRecord(limitRecord('ask')),
              registryWithParent('ask'),
            );
            await h.adapter.initialize();
            let latest: Level = 'ask';
            await h.adapter.resumeSession(
              'sess-c' as SessionId,
              {
                tabId: 'tab-c',
                permissionLevel: 'ask',
                resolvePermissionLevel: () => latest,
              } as AISessionConfig & { tabId: string },
            );
            latest = choice;
            const executed = h.sessionLifecycle.executeQuery.mock
              .calls[0][0] as {
              resolvePermissionLevel?: () => Level | undefined;
            };
            expect(executed.resolvePermissionLevel?.()).toBe(expected);
          },
        );

        it('refuses the start when a yolo child is lowered after its preparation', async () => {
          const h = setup(
            childRecord(limitRecord('ask')),
            registryWithParent('yolo'),
          );
          await h.adapter.initialize();
          let latest: Level | undefined = undefined;
          await h.adapter.resumeSession(
            'sess-c' as SessionId,
            {
              tabId: 'tab-c',
              resolvePermissionLevel: () => latest,
            } as AISessionConfig & { tabId: string },
          );
          const executed = h.sessionLifecycle.executeQuery.mock.calls[0][0] as {
            resolvePermissionLevel?: () => Level | undefined;
          };
          expect(executed.resolvePermissionLevel?.()).toBe('yolo');
          latest = 'ask';
          expect(() => executed.resolvePermissionLevel?.()).toThrow(
            'changed while it started',
          );
        });

        it('resumes at yolo with no policy when the parent was raised to yolo', async () => {
          const registry = registryWithParent('yolo');
          const h = await resume(limitRecord('ask'), registry);
          expect(executedLevel(h)).toBe('yolo');
          expect(registry.get('tab-c')).toBeUndefined();
        });

        it.each(['unlimited', 'auto-edit'] as const)(
          'resumes a %s child at ask with a policy when the parent was lowered',
          async (start) => {
            const registry = registryWithParent('ask');
            const h = await resume(limitRecord(start), registry);
            expect(executedLevel(h)).toBe('ask');
            expect(registry.get('tab-c')).toEqual(
              expect.objectContaining({
                limitedByChild: true,
                writableRoot: '/work/tree',
              }),
            );
          },
        );

        it.each([
          ['yolo', 'ask', false],
          ['ask', 'yolo', true],
        ] as const)(
          'the stored user level %s wins over the parent level %s',
          async (userLevel, parent, limited) => {
            // The registry is empty, as it is after a restart.
            const registry = registryWithParent(parent);
            const h = await resume(
              { ...limitRecord('auto-edit'), userLevel },
              registry,
            );
            expect(executedLevel(h)).toBe(userLevel);
            expect(registry.get('tab-c') !== undefined).toBe(limited);
          },
        );

        it.each([
          ['auto-edit', 'auto-edit'],
          ['unlimited', 'yolo'],
        ] as const)(
          'takes the stored level %s when the parent cannot be read',
          async (start, expected) => {
            const h = await resume(
              limitRecord(start),
              registryWithParent(undefined),
            );
            expect(executedLevel(h)).toBe(expected);
          },
        );

        it('keeps a damaged record at ask below a yolo parent and logs it', async () => {
          const registry = registryWithParent('yolo');
          const h = await resume({ version: 99 }, registry, 'yolo');
          expect(executedLevel(h)).toBe('ask');
          expect(registry.get('tab-c')).toEqual(
            expect.objectContaining({
              limitedByChild: true,
              bashAllowlist: [],
            }),
          );
          expect(h.logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Stored child limit is damaged'),
            { sessionId: 'sess-c' },
          );
        });

        it.each([
          ['auto-edit', 'yolo', 'auto-edit'],
          ['auto-edit', 'plan', 'plan'],
          ['yolo', 'ask', 'ask'],
        ] as const)(
          'at parent level %s a caller level %s gives %s',
          async (parent, caller, expected) => {
            const registry = registryWithParent(parent);
            const h = await resume(limitRecord('ask'), registry, caller);
            expect(executedLevel(h)).toBe(expected);
            expect(registry.get('tab-c')?.limitedByChild).toBe(true);
          },
        );

        it('keeps the user change after a stop and a resume of the same adapter', async () => {
          const registry = registryWithParent('ask');
          let limit: Record<string, unknown> = { ...limitRecord('ask') };
          const h = setup(null, registry);
          h.metadataStore.get.mockImplementation(
            async () => childRecord(limit) as never,
          );
          h.metadataStore.setChildUserLevel.mockImplementation(
            async (_id, userLevel) => {
              limit = { ...limit, userLevel };
              return 'written';
            },
          );
          await h.adapter.initialize();
          const config = { tabId: 'tab-c' } as AISessionConfig & {
            tabId: string;
          };
          await h.adapter.resumeSession('sess-c' as SessionId, config);
          for (const level of ['yolo', 'plan'] as const) {
            h.sessionLifecycle.find.mockReturnValue({
              tabId: 'tab-c',
              realSessionId: 'sess-c',
            } as never);
            await h.adapter.setSessionPermissionLevel(
              'tab-c' as SessionId,
              level,
            );
            await h.adapter.interruptSession('tab-c' as SessionId);
            h.sessionLifecycle.executeQuery.mockClear();
            await h.adapter.resumeSession('sess-c' as SessionId, config);
            expect(executedLevel(h)).toBe(level);
            expect(registry.get('tab-c') !== undefined).toBe(level !== 'yolo');
          }
        });

        it('keeps the policy when a live restored child is resumed again', async () => {
          // The lease of this adapter must not count as a spawner policy.
          const registry = registryWithParent('ask');
          const h = await resume(limitRecord('ask'), registry);
          await h.adapter.resumeSession(
            'sess-c' as SessionId,
            { tabId: 'tab-c' } as AISessionConfig & { tabId: string },
          );
          expect(registry.get('tab-c')?.limitedByChild).toBe(true);
        });

        it('limits a child that the spawner started at yolo once the parent is lowered', async () => {
          const registry = registryWithParent('ask');
          registry.register('tab-c', {
            bashAllowlist: [],
            writableRoot: '/work/tree',
            denyWindowMs: 0,
            ownerLabel: 'spawner',
            childLabel: 'child one',
          });
          const h = await resume(limitRecord('unlimited'), registry);
          expect(executedLevel(h)).toBe('ask');
          expect(registry.get('tab-c')?.limitedByChild).toBe(true);
        });

        it('installs the policy when the spawner releases its own during the start', async () => {
          const registry = registryWithParent('ask');
          const release = registry.register('tab-c', {
            bashAllowlist: [],
            writableRoot: '/work/tree',
            denyWindowMs: 0,
            ownerLabel: 'spawner',
            childLabel: 'spawned',
            limitedByChild: true,
          });
          const h = setup(childRecord(limitRecord('ask')), registry);
          await h.adapter.initialize();
          let reads = 0;
          h.metadataStore.get.mockImplementation(async () => {
            // The second read is the session name, after the limit was read.
            if (++reads === 2) release();
            return childRecord(limitRecord('ask')) as never;
          });
          await h.adapter.resumeSession(
            'sess-c' as SessionId,
            { tabId: 'tab-c' } as AISessionConfig & { tabId: string },
          );
          expect(registry.get('tab-c')?.childLabel).toBe('child one');
        });

        it('resumes a child with a spawner policy and no record at the parent level, not the caller level', async () => {
          const registry = registryWithParent('auto-edit');
          registry.register('tab-c', {
            bashAllowlist: [],
            writableRoot: '/work/tree',
            denyWindowMs: 0,
            ownerLabel: 'spawner',
            parentRoutingId: 'tab-parent',
            childLabel: 'spawned',
            limitedByChild: true,
          });
          const h = await resume(undefined, registry, 'yolo');
          expect(executedLevel(h)).toBe('auto-edit');
          expect(registry.get('tab-c')?.childLabel).toBe('spawned');
        });
      });

      it('does not replace a policy already registered under the id', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        registry.register('tab-c', {
          bashAllowlist: [],
          writableRoot: '/first',
          denyWindowMs: 0,
          ownerLabel: 'owner',
          childLabel: 'first',
          limitedByChild: true,
        });
        const h = setup(childRecord(limitRecord('ask')), registry);
        await h.adapter.initialize();

        await h.adapter.resumeSession(
          'sess-c' as SessionId,
          { tabId: 'tab-c' } as AISessionConfig & { tabId: string },
        );

        expect(registry.get('tab-c')?.writableRoot).toBe('/first');
      });
    });

    it('maps a resumed provider profile reasoning effort to the SDK effort option', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.resumeSession(
        'sess-1' as SessionId,
        {
          providerProfile: {
            providerId: 'anthropic',
            model: 'claude-sonnet-4-20250514',
            reasoningEffort: 'high',
          },
        } as AISessionConfig & { providerProfile: ProviderProfile },
      );

      expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionConfig: expect.objectContaining({ effort: 'high' }),
        }),
      );
    });
  });

  describe('session stats ownership (TASK_2026_533)', () => {
    const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000533';

    function historyPrefix(
      cost: number,
      savedCostState: SessionStatsPrefix['savedCostState'] = null,
    ): SessionStatsPrefix {
      return {
        savedCostState,
        stats: {
          sessionId: SESSION,
          model: 'claude-sonnet-4-20250514',
          totalCost: cost,
          knownCost: cost,
          tokens: { input: 100, output: 0, cacheRead: 0, cacheCreation: 0 },
          tokenCount: 100,
          messageCount: 2,
          status: 'ok',
          coverage: 'complete',
          pricingCoverage: 'full',
          untimestampedCount: 0,
          scope: 'session',
        },
        subagentIds: [],
      };
    }

    function runResult(cost: number, input: number): RunUsageResult {
      return {
        totalCost: cost,
        costSource: 'reported',
        models: [
          {
            model: 'claude-sonnet-4-20250514',
            inputTokens: input,
            outputTokens: 1,
            cacheRead: 0,
            cacheCreation: 0,
            costUSD: cost,
          },
        ],
      };
    }

    function queryResult(token: string): ExecuteQueryResult {
      return {
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
        activityWatchdog: new NoActivityWatchdog(100000, () => undefined),
        onMessage: () => undefined,
        onStreamEnd: () => undefined,
        sessionToken: token,
        usageCostSource: 'reported',
        accountingAuthEnv: {} as AuthEnv,
        capacityRoute: { kind: 'proxy', providerId: 'openai-codex' },
      };
    }

    it('keeps budget and terminal callbacks bound after a cold resume changes SDK ID', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const tab = 'tab_resume';
      const fork = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000534' as SessionId;
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('resumed'),
      );
      await h.adapter.resumeSession(
        SESSION as SessionId,
        makeSessionConfig({ tabId: tab }),
      );
      const stream = h.streamTransformer.transform.mock.calls[0][0];
      await stream.onSessionIdResolved?.(tab, fork);
      const record = {
        realSessionId: fork,
        token: stream.runToken,
        turnInFlight: true,
        abortController: new AbortController(),
      } as unknown as ReturnType<SessionLifecycleManager['find']>;
      // A successful rebind removes the old ID and keeps the same tab.
      h.sessionLifecycle.find.mockImplementation((key) =>
        key === tab || key === fork ? record : undefined,
      );
      stream.onBudgetToolUses?.(fork, ['call']);
      stream.onTurnEnd?.();
      stream.onBudgetStreamEnd?.();
      expect(h.sessionBudget.observeToolUses).toHaveBeenCalledWith(fork, [
        'call',
      ]);
      expect(h.sessionLifecycle.onTurnTerminal).toHaveBeenCalledWith(
        tab,
        false,
        stream.runToken,
      );
      expect(h.sessionBudget.onBudgetStreamEnd).toHaveBeenCalledWith(fork);
    });

    it('seeds cold history before launching a resumed query and never reseeds active reuse', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      const history = deferred<SessionStatsPrefix | null>();
      h.historyReader.readSessionUsagePrefix.mockReturnValueOnce(
        history.promise,
      );
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-1'),
      );

      const resuming = h.adapter.resumeSession(
        SESSION as SessionId,
        {
          projectPath: '/fake/workspace',
        } as AISessionConfig,
      );
      // Let every microtask before the history read settle.
      await new Promise((resolve) => setImmediate(resolve));

      // A delayed prefix blocks the launch: the run must not start counting
      // before its fixed history prefix is known.
      expect(h.historyReader.readSessionUsagePrefix).toHaveBeenCalledWith(
        SESSION,
        '/fake/workspace',
      );
      expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();

      const prefix = historyPrefix(10);
      history.resolve({
        ...prefix,
        stats: {
          ...prefix.stats,
          tokens: { input: 1000, output: 0, cacheRead: 0, cacheCreation: 0 },
          tokenCount: 1000,
        },
      });
      await resuming;

      expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledTimes(1);
      const launched = h.streamTransformer.transform.mock.calls[0][0];
      expect(launched.runToken).toBe('run-token-1');
      expect(launched.usageCostSource).toBe('reported');
      expect(launched.capacityRoute).toEqual({
        kind: 'proxy',
        providerId: 'openai-codex',
      });
      expect(h.statsOwner.snapshot(SESSION)?.totalCost).toBe(10);

      // Active reuse: same query, same record token, no second history read.
      h.sessionLifecycle.find.mockReturnValueOnce({
        token: 'run-token-1',
        tabId: SESSION,
        realSessionId: SESSION,
        query: createFakeQuery(),
        config: {} as AISessionConfig,
        abortController: new AbortController(),
        messageQueue: [],
        awaitingEcho: null,
        currentTurnClientMessageId: null,
        interruptRetirement: null,
        interruptAwaitingResultYieldSequence: null,
        resolveNext: null,
        turnInFlight: false,
        activityHold: null,
        currentModel: 'claude-sonnet-4-20250514',
        permissionLevel: 'ask',
        lastActivityAt: 0,
        usageCostSource: 'reported',
        accountingAuthEnv: {} as AuthEnv,
        capacityRoute: { kind: 'proxy', providerId: 'openai-codex' },
      });
      await h.adapter.resumeSession(SESSION as SessionId);

      expect(h.historyReader.readSessionUsagePrefix).toHaveBeenCalledTimes(1);
      const reused = h.streamTransformer.transform.mock.calls[1][0];
      expect(reused.runToken).toBe('run-token-1');
      expect(reused.usageCostSource).toBe('reported');
      expect(reused.capacityRoute).toEqual(launched.capacityRoute);
      expect(h.statsOwner.snapshot(SESSION)?.totalCost).toBe(10);
      const result = runResult(0, 50);
      const contribution = {
        ...result,
        models: [{ ...result.models[0], outputTokens: 16, cacheRead: 42 }],
      };
      if (reused.statsGeneration === null)
        throw new Error('Missing prepared stats owner');
      h.statsOwner.replaceRun(
        SESSION,
        reused.statsGeneration,
        reused.runToken,
        contribution,
      );
      h.statsOwner.replaceRun(
        SESSION,
        reused.statsGeneration,
        reused.runToken,
        contribution,
      );
      expect(h.statsOwner.snapshot(SESSION)?.tokenCount).toBe(1108);
    });

    it("reads stats from the session's own project when the caller sends no folder (PTAH-37)", async () => {
      // The active folder is /fake/workspace-root; the session is in /projects/b.
      const h = makeAdapter();
      await h.adapter.initialize();
      h.metadataStore.get.mockResolvedValue({
        sessionId: SESSION,
        workspaceId: '/projects/b',
        name: 'Session',
      } as never);
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-folder'),
      );

      await h.adapter.resumeSession(
        SESSION as SessionId,
        {} as AISessionConfig,
      );

      expect(h.historyReader.readSessionUsagePrefix).toHaveBeenCalledWith(
        SESSION,
        '/projects/b',
      );
    });

    it('seeds a known-empty prefix for a new session and keeps it under the canonical id', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-new'),
      );

      await h.adapter.startChatSession(makeSessionConfig({ tabId: 'tab_new' }));
      const transformArg = h.streamTransformer.transform.mock.calls[0][0];
      expect(transformArg.runToken).toBe('run-token-new');
      expect(h.historyReader.readSessionUsagePrefix).not.toHaveBeenCalled();

      // The SDK init resolves the canonical id; the owner moves with it.
      await transformArg.onSessionIdResolved?.('tab_new', SESSION);
      expect(h.statsOwner.snapshot('tab_new')).toBeNull();
      expect(h.statsOwner.snapshot(SESSION)).toMatchObject({
        status: 'empty',
        tokenCount: 0,
      });
    });

    /**
     * SDK boundary fixtures for a cold resume.
     *
     * `@anthropic-ai/claude-agent-sdk` documents on `total_cost_usd` and
     * `modelUsage` (sdk.d.ts:5374, and :5366/:5452/:5460) that "a resumed or
     * forked session continues from the totals its transcript saved, WHEN IT
     * HAS THEM (so the first result already carries the earlier turns)", and
     * that "a mid-session /clear resets the running total". Real transcripts
     * show both outcomes: Claude sessions restore exactly from their last
     * `cost-state` entry, proxied sessions sometimes start from zero. So the
     * owner detects restore per run from the saved `cost-state` the adapter's
     * prefix read supplies; these fixtures pin both outcomes through the
     * adapter-seeded owner. The numbers a resumed run reports are fixtures —
     * the SDK's restore itself is not observable from a unit spec.
     */
    it('SDK boundary (restored): prefix 10, saved 10, first result 13 -> 13; then 15 -> 15', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.historyReader.readSessionUsagePrefix.mockResolvedValueOnce(
        historyPrefix(10, {
          totalCostUSD: 10,
          hasUnknownModelCost: false,
          models: {
            'claude-sonnet-4-20250514': {
              input: 100,
              output: 1,
              cacheRead: 0,
              cacheCreation: 0,
              costUSD: 10,
            },
          },
        }),
      );
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-resumed'),
      );

      await h.adapter.resumeSession(
        SESSION as SessionId,
        {
          projectPath: '/fake/workspace',
        } as AISessionConfig,
      );
      const { runToken, statsGeneration } =
        h.streamTransformer.transform.mock.calls[0][0];
      const gen = statsGeneration ?? -1;

      expect(
        h.statsOwner.replaceRun(SESSION, gen, runToken, runResult(13, 130))
          .snapshot?.totalCost,
      ).toBe(13);
      expect(
        h.statsOwner.replaceRun(SESSION, gen, runToken, runResult(15, 150))
          .snapshot?.totalCost,
      ).toBe(15);
    });

    it('SDK boundary (reset or nothing saved): prefix 10, first result 3 -> 13; then 5 -> 15', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.historyReader.readSessionUsagePrefix.mockResolvedValueOnce(
        historyPrefix(10),
      );
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-resumed'),
      );

      await h.adapter.resumeSession(
        SESSION as SessionId,
        {
          projectPath: '/fake/workspace',
        } as AISessionConfig,
      );
      const { runToken, statsGeneration } =
        h.streamTransformer.transform.mock.calls[0][0];
      const gen = statsGeneration ?? -1;

      expect(
        h.statsOwner.replaceRun(SESSION, gen, runToken, runResult(3, 30))
          .snapshot?.totalCost,
      ).toBe(13);
      expect(
        h.statsOwner.replaceRun(SESSION, gen, runToken, runResult(5, 50))
          .snapshot?.totalCost,
      ).toBe(15);
    });

    // Review F1: a re-query's restore candidate is read AFTER the previous
    // query ended and BEFORE the new one starts, and is bound to that run.
    it('reads a slash-command run candidate between the old query ending and the new one starting', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const { generation } = h.statsOwner.startNew(SESSION);
      const order: string[] = [];
      const onDisk = {
        totalCostUSD: 10,
        hasUnknownModelCost: false,
        models: {
          'claude-sonnet-4-20250514': {
            input: 100,
            output: 1,
            cacheRead: 0,
            cacheCreation: 0,
            costUSD: 10,
          },
        },
      };
      h.historyReader.readLastSavedCostState.mockImplementation(async () => {
        order.push('read-cost-state');
        return onDisk;
      });
      h.sessionLifecycle.executeSlashCommandQuery.mockImplementation(
        async (_id, _command, slashConfig) => {
          order.push('end-previous');
          await slashConfig.beforeRelaunch?.();
          order.push('launch');
          return queryResult('run-token-slash');
        },
      );

      await h.adapter.executeSlashCommand(SESSION as SessionId, '/compact', {
        sessionConfig: { projectPath: '/fake/workspace' } as AISessionConfig,
      });

      expect(order).toEqual(['end-previous', 'read-cost-state', 'launch']);
      const launched = h.streamTransformer.transform.mock.calls[0][0];
      expect(launched.statsGeneration).toBe(generation);
      // The candidate is bound to the new run: 13 restored over 10 → +3.
      expect(
        h.statsOwner.replaceRun(
          SESSION,
          generation,
          launched.runToken,
          runResult(13, 130),
        ).snapshot?.totalCost,
      ).toBe(3);
    });

    // Review F5: a teardown releases only the owner lease it captured.
    it('an old teardown finishing after a replacement run leaves the replacement owner intact', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.historyReader.readSessionUsagePrefix.mockResolvedValue(
        historyPrefix(10),
      );
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-old'),
      );
      await h.adapter.resumeSession(
        SESSION as SessionId,
        {
          projectPath: '/fake/workspace',
        } as AISessionConfig,
      );

      const teardown = deferred<boolean>();
      h.sessionLifecycle.endSessionIfTokenMatches.mockReturnValueOnce(
        teardown.promise,
      );
      const ending = h.adapter.endSessionIfTokenMatches(
        SESSION as SessionId,
        'run-token-old',
      );

      // While the old query is still being torn down, a replacement run
      // prepares on the same session.
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-new'),
      );
      await h.adapter.resumeSession(
        SESSION as SessionId,
        {
          projectPath: '/fake/workspace',
        } as AISessionConfig,
      );

      teardown.resolve(true);
      await expect(ending).resolves.toBe(true);

      expect(h.statsOwner.snapshot(SESSION)?.totalCost).toBe(10);
      const replacement = h.streamTransformer.transform.mock.calls[1][0];
      expect(
        h.statsOwner.replaceRun(
          SESSION,
          replacement.statsGeneration ?? -1,
          replacement.runToken,
          runResult(3, 30),
        ).outcome,
      ).toBe('accepted');
    });

    // Revision 2: Ptah handles `/clear` natively — it interrupts the session
    // (chat-slash-command-router.service.ts) and never sends it to the SDK. The
    // next message is a NEW run whose base is detected from the cost-state.
    it('a Ptah /clear then the next message is a new run with a restored base, never double-counted', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const savedAt = (cost: number, input: number) => ({
        totalCostUSD: cost,
        hasUnknownModelCost: false,
        models: {
          'claude-sonnet-4-20250514': {
            input,
            output: 1,
            cacheRead: 0,
            cacheCreation: 0,
            costUSD: cost,
          },
        },
      });

      // Run 1: the transcript held $10 (saved 100 tokens); run 1 grows to $13.
      h.historyReader.readSessionUsagePrefix.mockResolvedValueOnce(
        historyPrefix(10, savedAt(10, 100)),
      );
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-1'),
      );
      await h.adapter.resumeSession(
        SESSION as SessionId,
        {
          projectPath: '/fake/workspace',
        } as AISessionConfig,
      );
      const first = h.streamTransformer.transform.mock.calls[0][0];
      h.statsOwner.replaceRun(
        SESSION,
        first.statsGeneration ?? -1,
        first.runToken,
        runResult(13, 130),
      );
      expect(h.statsOwner.snapshot(SESSION)?.totalCost).toBe(13);

      // `/clear`: Ptah interrupts the session; the SDK saved $13.
      await h.adapter.interruptSession(SESSION as SessionId);
      expect(h.statsOwner.snapshot(SESSION)).toBeNull();

      // Next message: the transcript now holds $13, and the new process
      // restores the saved $13 before spending $2 more.
      h.historyReader.readSessionUsagePrefix.mockResolvedValueOnce(
        historyPrefix(13, savedAt(13, 130)),
      );
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-2'),
      );
      await h.adapter.resumeSession(
        SESSION as SessionId,
        {
          projectPath: '/fake/workspace',
        } as AISessionConfig,
      );
      const second = h.streamTransformer.transform.mock.calls[1][0];
      expect(second.runToken).not.toBe(first.runToken);

      expect(
        h.statsOwner.replaceRun(
          SESSION,
          second.statsGeneration ?? -1,
          second.runToken,
          runResult(15, 150),
        ).snapshot?.totalCost,
      ).toBe(15);
    });

    // Re-review residual F5: init can bind the canonical id while the
    // interrupt is still awaiting; the release must follow the owner there.
    it('releases the owner when init binds the canonical id while the interrupt awaits', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-early-close'),
      );
      await h.adapter.startChatSession(
        makeSessionConfig({ tabId: 'tab_early' }),
      );
      const launched = h.streamTransformer.transform.mock.calls[0][0];

      const interrupt = deferred<'ended'>();
      h.sessionLifecycle.endSession.mockReturnValueOnce(interrupt.promise);
      const closing = h.adapter.interruptSession('tab_early' as SessionId);

      await launched.onSessionIdResolved?.('tab_early', SESSION);
      expect(h.statsOwner.snapshot(SESSION)).not.toBeNull();

      interrupt.resolve('ended');
      await closing;

      expect(h.statsOwner.snapshot(SESSION)).toBeNull();
      expect(h.statsOwner.snapshot('tab_early')).toBeNull();
    });

    // TASK_2026_626: Stop releases the owner while the stream still holds an
    // in-turn estimate. The release itself settles it, with no Stop-specific
    // code: exactly one authoritative payload, nothing after the stream's
    // late dispose, no new turn and no budget observation.
    it('settles an open live estimate exactly once when Stop releases the owner', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const live: SessionStatsLivePayload[] = [];
      const onLive = jest.fn((payload: SessionStatsLivePayload) => {
        live.push(payload);
      });
      h.adapter.setLiveStatsCallback(onLive);
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(
        queryResult('run-token-stop'),
      );
      await h.adapter.startChatSession(
        makeSessionConfig({ tabId: 'tab_stop' }),
      );
      const launched = h.streamTransformer.transform.mock.calls[0][0];
      // The budget wrapper (TASK_2026_627) delivers to `onLive` below.
      expect(typeof launched.onLiveStats).toBe('function');
      await launched.onSessionIdResolved?.('tab_stop', SESSION);

      // The stream's publisher, built from the config the adapter handed over.
      const clock = new ManualClock();
      const rate: ModelPricing = {
        inputCostPerToken: 0.001,
        outputCostPerToken: 0.002,
      };
      const modelResolver: Pick<IModelResolver, 'resolveForCost'> = {
        resolveForCost: (model: string) => ({
          modelId: model,
          pricing: rate,
          subscriptionCovered: false,
        }),
      };
      const publisher = new LiveSessionStatsPublisher({
        statsOwner: h.statsOwner,
        modelResolver,
        accountingAuthEnv: {} as AuthEnv,
        statsGeneration: launched.statsGeneration,
        runToken: launched.runToken,
        onLiveStats: launched.onLiveStats,
        logger: asLogger(h.logger),
        readMainContext: () => ({
          model: 'claude-sonnet-4-20250514',
          contextTokens: 1234,
        }),
        clock,
      });
      publisher.setSessionKey(SESSION as SessionId);
      publisher.observe(liveAssistantFrame('msg_stop_1', 40, 8));

      expect(live).toHaveLength(1);
      expect(live[0]?.sessionStats.provisional).toBe(true);
      expect(h.sessionBudget.observeLive).toHaveBeenCalledWith(
        live[0]?.sessionStats,
      );
      expect(live[0]?.context).toEqual({
        model: 'claude-sonnet-4-20250514',
        contextTokens: 1234,
      });
      const estimateRevision = live[0]?.sessionStats.revision ?? Infinity;

      const interrupt = deferred<'ended'>();
      h.sessionLifecycle.endSession.mockReturnValueOnce(interrupt.promise);
      const stopping = h.adapter.interruptSession(SESSION as SessionId);
      await Promise.resolve();
      // The owner is released only after the teardown await.
      expect(live).toHaveLength(1);

      interrupt.resolve('ended');
      await stopping;

      expect(live).toHaveLength(2);
      const settled = live[1];
      expect(settled?.sessionId).toBe(SESSION);
      expect(settled?.sessionStats.provisional).toBeUndefined();
      expect(settled?.sessionStats.revision ?? -Infinity).toBeGreaterThan(
        estimateRevision,
      );
      expect(settled).not.toHaveProperty('context');
      expect(h.statsOwner.snapshot(SESSION)).toBeNull();
      // Stop is not a new turn and not a resume.
      expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledTimes(1);
      expect(h.historyReader.readSessionUsagePrefix).not.toHaveBeenCalled();
      expect(h.streamTransformer.transform).toHaveBeenCalledTimes(1);

      // The stream's late `finally`.
      publisher.dispose();
      expect(live).toHaveLength(2);
      expect(clock.pending).toBe(0);
      expect(h.sessionBudget.observe).not.toHaveBeenCalled();
    });

    it('releases the owner when the session is deliberately ended', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.statsOwner.startNew(SESSION);

      await h.adapter.interruptSession(SESSION as SessionId);

      expect(h.statsOwner.snapshot(SESSION)).toBeNull();
    });
  });

  describe('setSessionPermissionLevel() reports the level change', () => {
    const setup = () => {
      const registry = new UnattendedSessionPolicyRegistry();
      const listener = jest.fn();
      registry.setLevelChangeListener(listener);
      return { h: makeAdapter({ unattendedPolicies: registry }), listener };
    };

    it.each(['user', 'rollback', 'live-only', 'parent-follow'] as const)(
      'reports a %s change once, after the live change',
      async (source) => {
        const { h, listener } = setup();
        h.sessionLifecycle.setSessionPermissionLevel.mockImplementation(
          async () => {
            expect(listener).not.toHaveBeenCalled();
          },
        );
        await h.adapter.setSessionPermissionLevel(
          'sess-c' as SessionId,
          'acceptEdits',
          source,
        );
        expect(listener.mock.calls).toEqual([['sess-c', 'auto-edit', source]]);
      },
    );

    it('reports a user change by default, also when the level cannot be stored', async () => {
      const { h, listener } = setup();
      h.metadataStore.setChildUserLevel.mockRejectedValue(
        new Error('disk full'),
      );
      await h.adapter.setSessionPermissionLevel('sess-c' as SessionId, 'plan');
      expect(listener.mock.calls).toEqual([['sess-c', 'plan', 'user']]);
    });

    it('reports nothing when the live change fails', async () => {
      const { h, listener } = setup();
      h.sessionLifecycle.setSessionPermissionLevel.mockRejectedValue(
        new Error('no session'),
      );
      await expect(
        h.adapter.setSessionPermissionLevel('sess-c' as SessionId, 'yolo'),
      ).rejects.toThrow('no session');
      expect(listener).not.toHaveBeenCalled();
    });

    it('does not fail the change when the listener throws', async () => {
      const { h, listener } = setup();
      listener.mockImplementation(() => {
        throw new Error('listener down');
      });
      await expect(
        h.adapter.setSessionPermissionLevel('sess-c' as SessionId, 'plan'),
      ).resolves.toBeUndefined();
      expect(h.metadataStore.setChildUserLevel).toHaveBeenCalledWith(
        'sess-c',
        'plan',
      );
    });
  });

  describe('setSessionPermissionLevel() stores the user level of a child', () => {
    it.each([
      ['default', 'ask'],
      ['acceptEdits', 'auto-edit'],
      ['bypassPermissions', 'yolo'],
      ['plan', 'plan'],
      ['yolo', 'yolo'],
    ] as const)('stores %s as %s under the SDK id', async (given, stored) => {
      const h = makeAdapter();
      h.sessionLifecycle.find.mockReturnValue({
        tabId: 'tab-c',
        realSessionId: 'sess-c',
      } as never);
      h.metadataStore.setChildUserLevel.mockResolvedValue('written');

      await h.adapter.setSessionPermissionLevel('tab-c' as SessionId, given);

      expect(h.sessionLifecycle.setSessionPermissionLevel).toHaveBeenCalledWith(
        'tab-c',
        given,
      );
      expect(h.metadataStore.setChildUserLevel.mock.calls).toEqual([
        ['sess-c', stored],
      ]);
    });

    it('creates no record for a session that is not a child', async () => {
      const h = makeAdapter();
      await h.adapter.setSessionPermissionLevel('sess-o' as SessionId, 'ask');
      expect(h.metadataStore.create).not.toHaveBeenCalled();
      expect(h.logger.warn).not.toHaveBeenCalled();
    });

    it('logs a store error and does not reject', async () => {
      const h = makeAdapter();
      h.metadataStore.setChildUserLevel.mockRejectedValue(
        new Error('disk full'),
      );
      await expect(
        h.adapter.setSessionPermissionLevel('sess-c' as SessionId, 'yolo'),
      ).resolves.toBeUndefined();
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Could not store the permission level'),
        { sessionId: 'sess-c', error: 'disk full' },
      );
    });

    it.each(['rollback', 'parent-follow', 'live-only'] as const)(
      'applies a %s change and stores no user level',
      async (source) => {
        const h = makeAdapter();
        await h.adapter.setSessionPermissionLevel(
          'sess-c' as SessionId,
          'yolo',
          source,
        );
        expect(
          h.sessionLifecycle.setSessionPermissionLevel,
        ).toHaveBeenCalledWith('sess-c', 'yolo');
        expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
      },
    );

    it('reads and restores the stored level under the SDK id', async () => {
      const h = makeAdapter();
      h.sessionLifecycle.find.mockReturnValue({
        tabId: 'tab-c',
        realSessionId: 'sess-c',
      } as unknown as ReturnType<typeof h.sessionLifecycle.find>);
      h.metadataStore.getChildUserLevel.mockResolvedValue('plan');

      expect(
        await h.adapter.readUserPermissionLevel('tab-c' as SessionId),
      ).toBe('plan');
      expect(h.metadataStore.getChildUserLevel).toHaveBeenCalledWith('sess-c');
      await h.adapter.restoreUserPermissionLevel(
        'tab-c' as SessionId,
        undefined,
      );
      expect(h.metadataStore.setChildUserLevel.mock.calls).toEqual([
        ['sess-c', undefined],
      ]);
    });

    it('reads and restores the pending level before the SDK id is known', async () => {
      const h = makeAdapter();
      h.sessionLifecycle.find.mockReturnValue({
        tabId: 'tab-c',
        realSessionId: null,
      } as unknown as ReturnType<typeof h.sessionLifecycle.find>);
      const id = 'tab-c' as SessionId;

      expect(await h.adapter.readUserPermissionLevel(id)).toBeUndefined();
      await h.adapter.recordUserPermissionLevel(id, 'yolo');
      expect(await h.adapter.readUserPermissionLevel(id)).toBe('yolo');
      await h.adapter.restoreUserPermissionLevel(id, undefined);
      expect(await h.adapter.readUserPermissionLevel(id)).toBeUndefined();
      expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
    });

    it('rejects when the stored level cannot be restored', async () => {
      const h = makeAdapter();
      h.metadataStore.setChildUserLevel.mockRejectedValue(
        new Error('disk full'),
      );
      await expect(
        h.adapter.restoreUserPermissionLevel('sess-c' as SessionId, 'plan'),
      ).rejects.toThrow('disk full');
    });

    it('stores nothing when the live change fails', async () => {
      const h = makeAdapter();
      h.sessionLifecycle.setSessionPermissionLevel.mockRejectedValue(
        new Error('no session'),
      );
      await expect(
        h.adapter.setSessionPermissionLevel('sess-c' as SessionId, 'yolo'),
      ).rejects.toThrow('no session');
      expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
    });

    it.each([
      ['keeps', false, 'yolo'],
      ['forgets after the tab closed', true, undefined],
    ] as const)(
      '%s a change made before the SDK id is known',
      async (_name, removed, expected) => {
        const registry = new UnattendedSessionPolicyRegistry();
        registry.register('tab_1', {
          bashAllowlist: [],
          writableRoot: '/work/tree',
          denyWindowMs: 0,
          ownerLabel: 'spawner',
          childLabel: 'child one',
          limitedByChild: true,
        });
        const h = makeAdapter({ unattendedPolicies: registry });
        await h.adapter.initialize();
        h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        await h.adapter.startChatSession(makeSessionConfig({ tabId: 'tab_1' }));
        const live = {
          tabId: 'tab_1',
          realSessionId: null,
          permissionLevel: 'yolo',
        } as never;
        h.sessionLifecycle.find.mockReturnValue(live);
        await h.adapter.setSessionPermissionLevel('tab_1' as SessionId, 'yolo');
        expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
        if (removed) {
          for (const [listener] of h.sessionLifecycle.onRecordRemoved.mock
            .calls)
            listener(live);
        }

        const callback =
          h.streamTransformer.transform.mock.calls[0][0].onSessionIdResolved;
        if (!callback) throw new Error('Expected session ID callback');
        await callback('tab_1', 'sess-c');

        expect(h.metadataStore.create.mock.calls[0][8]?.userLevel).toBe(
          expected,
        );
      },
    );
  });

  describe('executeSlashCommand()', () => {
    it('restores a saved phase on slash relaunch', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const phase = {
        version: 1,
        kind: 'implement',
        text: '## Method\nDo.\n\n## Output contract\nWrite.\n\n## Return value\nReturn.\n\n## Refusals\nRefuse.\n\n## Escalation protocol\nAsk.',
        definition: {
          version: 1,
          kind: 'implement',
          input: ['plan'],
          deliverable: ['change'],
          verdict: ['done'],
          acceptanceStep: ['check'],
          requiredCapabilities: ['reasoning'],
          machineCapabilities: [],
          toolProfile: { disallowedTools: ['Bash'], permission: 'allow' },
          discipline: {
            method: 'Do.',
            outputContract: 'Write.',
            returnValue: 'Return.',
            refusals: 'Refuse.',
            escalationProtocol: 'Ask.',
          },
        },
        toolProfile: { disallowedTools: ['Bash'], permission: 'allow' },
      } as PhaseDispatchV1;
      h.metadataStore.get.mockResolvedValue({
        sessionId: 'phase-slash',
        name: 'Child',
        workspaceId: '/workspace',
        isChildSession: true,
        phaseState: 'present',
        phase,
      } as never);
      h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      await h.adapter.executeSlashCommand(
        'phase-slash' as SessionId,
        '/compact',
        { continuationRedelivery: true },
      );
      const [, , slashConfig] =
        h.sessionLifecycle.executeSlashCommandQuery.mock.calls[0];
      expect(slashConfig.phase).toEqual(phase);
      // A phase relaunch never redelivers, even when the caller asks.
      expect(slashConfig.continuationRedelivery).toBe(false);
    });

    it('carries the tab id into the session config of a slash relaunch', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.metadataStore.get.mockResolvedValue(null as never);
      h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      await h.adapter.executeSlashCommand('sess-tab' as SessionId, '/compact', {
        tabId: 'tab-1',
      });
      const [, , slashConfig] =
        h.sessionLifecycle.executeSlashCommandQuery.mock.calls[0];
      expect(slashConfig.sessionConfig?.tabId).toBe('tab-1');
    });

    it('hands the level resolver of an ordinary chat to the relaunch', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.metadataStore.get.mockResolvedValue(null as never);
      h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      const resolvePermissionLevel = () => 'ask' as const;
      await h.adapter.executeSlashCommand('sess-tab' as SessionId, '/compact', {
        resolvePermissionLevel,
      });
      const [, , slashConfig] =
        h.sessionLifecycle.executeSlashCommandQuery.mock.calls[0];
      expect(slashConfig.resolvePermissionLevel).toBe(resolvePermissionLevel);
      expect(slashConfig).not.toHaveProperty('permissionLevel');
    });

    describe('restored child limit on slash relaunch', () => {
      const limitRecord = (level: 'ask' | 'auto-edit' | 'plan') => ({
        version: 1,
        level,
        writableRoot: '/work/tree',
        parentRoutingId: 'tab-parent',
        childLabel: 'child one',
        bashAllowlist: ['git status'],
        denyWindowMs: 0,
      });
      const record = (childLimit?: unknown) => ({
        sessionId: 'sess-c',
        workspaceId: '/work/tree',
        name: 'child',
        isChildSession: true,
        phaseState: 'none',
        ...(childLimit === undefined ? {} : { childLimit }),
      });
      async function relaunch(
        stored: unknown,
        registry: UnattendedSessionPolicyRegistry | undefined,
        live?: { permissionLevel: string },
        tabId?: string,
      ) {
        const h = makeAdapter({ unattendedPolicies: registry });
        h.metadataStore.get.mockResolvedValue(stored as never);
        h.sessionLifecycle.find.mockReturnValue(live as never);
        h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        await h.adapter.initialize();
        await h.adapter.executeSlashCommand(
          'sess-c' as SessionId,
          '/compact',
          (tabId ? { tabId } : {}) as never,
        );
        return h;
      }
      const slashConfig = (h: AdapterHarness) =>
        h.sessionLifecycle.executeSlashCommandQuery.mock.calls[0][2];

      it.each(['ask', 'auto-edit', 'plan'] as const)(
        'registers the policy under the tab id and passes level %s',
        async (level) => {
          const registry = new UnattendedSessionPolicyRegistry();
          const register = jest.spyOn(registry, 'register');
          const h = await relaunch(
            record(limitRecord(level)),
            registry,
            undefined,
            'tab-c',
          );
          expect(register).toHaveBeenCalledTimes(1);
          expect(register.mock.calls[0][0]).toBe('tab-c');
          expect(slashConfig(h).permissionLevel).toBe(level);
        },
      );

      it('a limited child ignores the level resolver of the caller', async () => {
        const h = makeAdapter({
          unattendedPolicies: new UnattendedSessionPolicyRegistry(),
        });
        h.metadataStore.get.mockResolvedValue(
          record(limitRecord('ask')) as never,
        );
        h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        await h.adapter.initialize();
        await h.adapter.executeSlashCommand('sess-c' as SessionId, '/compact', {
          resolvePermissionLevel: () => 'yolo',
        });
        expect(slashConfig(h).permissionLevel).toBe('ask');
        expect(slashConfig(h)).not.toHaveProperty('resolvePermissionLevel');
      });

      it('falls back to the session id as routing id', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const register = jest.spyOn(registry, 'register');
        await relaunch(record(limitRecord('ask')), registry);
        expect(register.mock.calls[0][0]).toBe('sess-c');
      });

      it('prefers the live record level over the stored level', async () => {
        const h = await relaunch(
          record(limitRecord('auto-edit')),
          new UnattendedSessionPolicyRegistry(),
          { permissionLevel: 'plan' },
        );
        expect(slashConfig(h).permissionLevel).toBe('plan');
      });

      it('treats a damaged record as limited at ask', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const h = await relaunch(
          record({ version: 1, level: 'bogus' }),
          registry,
        );
        expect(slashConfig(h).permissionLevel).toBe('ask');
      });

      it.each([
        ['an absent record', record()],
        ['no record', null],
      ])(
        'registers nothing and passes no level for %s',
        async (_name, stored) => {
          const registry = new UnattendedSessionPolicyRegistry();
          const register = jest.spyOn(registry, 'register');
          const h = await relaunch(stored, registry);
          expect(register).not.toHaveBeenCalled();
          expect('permissionLevel' in slashConfig(h)).toBe(false);
        },
      );

      it('never falls back to the global level when a policy exists but no record is stored yet', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        registry.register('tab-c', {
          bashAllowlist: [],
          writableRoot: '/work/tree',
          denyWindowMs: 0,
          ownerLabel: 'owner',
          childLabel: 'child',
          limitedByChild: true,
        });
        const h = await relaunch(null, registry, undefined, 'tab-c');
        expect(slashConfig(h).permissionLevel).toBe('ask');
      });

      it('passes yolo and registers nothing for an unlimited record', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const h = await relaunch(
          record({ ...limitRecord('ask'), level: 'unlimited' }),
          registry,
          undefined,
          'tab-c',
        );
        expect(slashConfig(h).permissionLevel).toBe('yolo');
        expect(registry.get('tab-c')).toBeUndefined();
      });

      it.each([
        // user level, parent level, live level, expected level
        ['plan', 'yolo', undefined, 'plan'],
        ['yolo', 'ask', undefined, 'yolo'],
        [undefined, 'yolo', undefined, 'yolo'],
        [undefined, 'plan', undefined, 'plan'],
        [undefined, undefined, undefined, 'auto-edit'],
        [undefined, 'yolo', 'ask', 'ask'],
        [undefined, 'ask', 'yolo', 'yolo'],
      ] as const)(
        'user %s, parent %s, live %s relaunches at %s with the policy of that level',
        async (userLevel, parent, live, expected) => {
          const registry = new UnattendedSessionPolicyRegistry();
          registry.setParentLevelResolver(() => parent);
          const h = await relaunch(
            record({
              ...limitRecord('auto-edit'),
              ...(userLevel ? { userLevel } : {}),
            }),
            registry,
            live ? { permissionLevel: live } : undefined,
            'tab-c',
          );
          expect(slashConfig(h).permissionLevel).toBe(expected);
          expect(registry.get('tab-c')?.limitedByChild).toBe(
            expected === 'yolo' ? undefined : true,
          );
        },
      );

      it('keys the policy by sessionConfig.tabId when no top-level tabId is given', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const h = makeAdapter({ unattendedPolicies: registry });
        h.metadataStore.get.mockResolvedValue(
          record(limitRecord('plan')) as never,
        );
        h.sessionLifecycle.find.mockReturnValue(undefined as never);
        h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        await h.adapter.initialize();
        await h.adapter.executeSlashCommand('sess-c' as SessionId, '/compact', {
          sessionConfig: { tabId: 'tab-c' },
        } as never);
        expect(registry.get('tab-c')?.limitedByChild).toBe(true);
        expect(registry.get('sess-c')).toBeUndefined();
        expect(slashConfig(h).permissionLevel).toBe('plan');
      });

      it.each([
        [undefined, 'ask'],
        ['plan', 'plan'],
        ['auto-edit', 'auto-edit'],
      ] as const)(
        'keeps a live child with a spawner-shaped policy and no record at the limited level (live %s)',
        async (live, expected) => {
          const registry = new UnattendedSessionPolicyRegistry();
          registry.register('tab-c', {
            bashAllowlist: ['git status'],
            writableRoot: '/work/tree',
            denyWindowMs: 30_000,
            ownerLabel: 'child session parser fix',
            parentRoutingId: 'tab-parent',
            childLabel: 'parser fix (feat/x)',
            limitedByChild: true,
          });
          const h = await relaunch(
            null,
            registry,
            live ? { permissionLevel: live } : undefined,
            'tab-c',
          );
          expect(slashConfig(h).permissionLevel).toBe(expected);
        },
      );

      it('reads the record by the SDK id when it is given the tab id', async () => {
        const registry = new UnattendedSessionPolicyRegistry();
        const h = makeAdapter({ unattendedPolicies: registry });
        h.metadataStore.get.mockResolvedValue(
          record(limitRecord('plan')) as never,
        );
        h.sessionLifecycle.find.mockReturnValue({
          tabId: 'tab-c',
          realSessionId: 'sess-c',
        } as never);
        h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        await h.adapter.initialize();
        await h.adapter.executeSlashCommand('tab-c' as SessionId, '/compact', {
          tabId: 'tab-c',
        } as never);
        expect(h.metadataStore.get).toHaveBeenCalledWith('sess-c');
        expect(slashConfig(h).permissionLevel).toBe('plan');
      });

      it('throws SdkError for a limited record with no registry', async () => {
        await expect(
          relaunch(record(limitRecord('ask')), undefined),
        ).rejects.toThrow(SdkError);
      });
    });

    it.each([
      [true, true],
      [undefined, false],
    ] as const)(
      'forwards continuationRedelivery %s to an ambient relaunch as %s',
      async (asked, forwarded) => {
        const h = makeAdapter();
        await h.adapter.initialize();
        h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude',
          abortController: new AbortController(),
        } as ExecuteQueryResult);
        await h.adapter.executeSlashCommand('sess-1' as SessionId, '/compact', {
          tabId: 'tab-1',
          ...(asked ? { continuationRedelivery: asked } : {}),
        });
        expect(
          h.sessionLifecycle.executeSlashCommandQuery.mock.calls[0][2]
            .continuationRedelivery,
        ).toBe(forwarded);
      },
    );

    it('refuses a legacy child slash relaunch without phase evidence', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.metadataStore.get.mockResolvedValue({
        sessionId: 'legacy-child',
        name: 'Child',
        workspaceId: '/workspace',
        isChildSession: true,
      } as never);
      await expect(
        h.adapter.executeSlashCommand(
          'legacy-child' as SessionId,
          '/compact',
          {},
        ),
      ).rejects.toThrow('legacy child without phase evidence');
      expect(
        h.sessionLifecycle.executeSlashCommandQuery,
      ).not.toHaveBeenCalled();
    });

    it('throws SdkError before initialize()', async () => {
      const { adapter } = makeAdapter();
      await expect(
        adapter.executeSlashCommand('sess-1' as SessionId, '/help', {}),
      ).rejects.toBeInstanceOf(SdkError);
    });

    it('starts the relaunched run when the provider write fails', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const failure = new Error('storage unavailable');
      h.metadataStore.updateProvider.mockRejectedValueOnce(failure);
      const beginRun = jest.spyOn(h.statsOwner, 'beginRun');
      h.sessionLifecycle.executeSlashCommandQuery.mockImplementationOnce(
        async (_id, _command, options) => {
          await options.beforeRelaunch?.();
          return {
            sdkQuery: createFakeQuery(),
            initialModel: 'claude',
            abortController: new AbortController(),
          } as ExecuteQueryResult;
        },
      );

      await expect(
        h.adapter.executeSlashCommand('sess-1' as SessionId, '/compact', {
          sessionConfig: { projectPath: '/fake/workspace' } as AISessionConfig,
          providerProfile: { providerId: 'openrouter' } as ProviderProfile,
        }),
      ).resolves.toBeDefined();
      expect(beginRun).toHaveBeenCalled();
      expect(h.streamTransformer.transform).toHaveBeenCalled();
      expect(h.logger.error).toHaveBeenCalledWith(
        expect.stringContaining(
          'Failed to update slash-command session provider',
        ),
        failure,
      );
    });

    it('delegates to executeSlashCommandQuery and threads the watchdog into the transformer', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      const sdkQuery = createFakeQuery();
      const abortController = new AbortController();
      const activityWatchdog = new NoActivityWatchdog(100000, () => undefined);
      const onMessage: ExecuteQueryResult['onMessage'] = jest.fn();
      const onStreamEnd: ExecuteQueryResult['onStreamEnd'] = jest.fn();
      const beforeLiveStatsDispose: ExecuteQueryResult['beforeLiveStatsDispose'] =
        jest.fn();
      h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
        sdkQuery,
        initialModel: 'claude-sonnet-4-20250514',
        abortController,
        activityWatchdog,
        onMessage,
        onStreamEnd,
        beforeLiveStatsDispose,
      } as ExecuteQueryResult);

      await h.adapter.executeSlashCommand('sess-1' as SessionId, '/help', {
        tabId: 'tab-1',
      });

      expect(h.sessionLifecycle.executeSlashCommandQuery).toHaveBeenCalledWith(
        'sess-1',
        '/help',
        expect.any(Object),
      );
      const transformArg = h.streamTransformer.transform.mock.calls[0][0];
      expect(transformArg.activityWatchdog).toBe(activityWatchdog);
      // The compaction tap's callbacks reach the stream (TASK_2026_614 D.11).
      expect(typeof transformArg.onMessage).toBe('function');
      expect(transformArg.onStreamEnd).toBe(onStreamEnd);
      expect(transformArg.beforeLiveStatsDispose).toBe(beforeLiveStatsDispose);
      expect(transformArg.sdkQuery).toBe(sdkQuery);
      expect(transformArg.tabId).toBe('tab-1');
      expect(h.metadataStore.updateProvider).not.toHaveBeenCalled();
    });

    it('runs the relaunch on the provider profile: its auth env, model and cli.js', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'kimi-k2.5',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      const authEnv = {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000',
        ANTHROPIC_API_KEY: 'z-ai-key',
      };

      await h.adapter.executeSlashCommand('sess-1' as SessionId, '/compact', {
        sessionConfig: { model: 'default', projectPath: '/ws/b' },
        providerProfile: {
          providerId: 'z-ai',
          authEnv,
          model: 'kimi-k2.5',
          cliJsPath: '/profile/cli.js',
        },
      });
      expect(h.metadataStore.updateProvider).toHaveBeenCalledWith(
        'sess-1',
        'z-ai',
      );

      const [, , slashConfig] =
        h.sessionLifecycle.executeSlashCommandQuery.mock.calls[0];
      expect(slashConfig.authEnvOverride).toBe(authEnv);
      expect(slashConfig.sessionConfig).toMatchObject({
        model: 'kimi-k2.5',
        projectPath: '/ws/b',
      });
      expect(slashConfig.pathToClaudeCodeExecutable).toBe('/profile/cli.js');
    });

    it('leaves the relaunch on the shared auth env without a profile', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'default',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.executeSlashCommand('sess-1' as SessionId, '/compact', {
        sessionConfig: { model: 'default', projectPath: '/ws/b' },
      });

      const [, , slashConfig] =
        h.sessionLifecycle.executeSlashCommandQuery.mock.calls[0];
      expect(slashConfig.authEnvOverride).toBeUndefined();
      expect(slashConfig.sessionConfig).toMatchObject({ model: 'default' });
    });
  });

  describe('callback wiring', () => {
    it('delivers agent notices to the latest callback only (TASK_2026_2310)', () => {
      const h = makeAdapter();
      const first = jest.fn();
      const second = jest.fn();
      h.adapter.setAgentNoticeCallback(first);
      h.adapter.setAgentNoticeCallback(second);

      const event = {
        kind: 'session-overdue',
        sessionId: 's1',
        overdue: true,
        operations: ['compaction'],
        text: 'Waiting.',
      } as const;
      h.agentNoticeRegistry.notifyAll(event);

      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledWith(event);
    });

    it('passes registered callbacks through into executeQuery() options', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      const onCompact = jest.fn();
      const onWorktreeAdd = jest.fn();
      const onWorktreeRm = jest.fn();
      h.adapter.setCompactionStartCallback(onCompact);
      h.adapter.setWorktreeCreatedCallback(onWorktreeAdd);
      h.adapter.setWorktreeRemovedCallback(onWorktreeRm);

      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      await h.adapter.startChatSession(makeSessionConfig());

      const arg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      expect(arg.onCompactionStart).toBe(onCompact);
      expect(arg.onWorktreeCreated).toBe(onWorktreeAdd);
      expect(arg.onWorktreeRemoved).toBe(onWorktreeRm);
    });

    it('wires onResultStats from setResultStatsCallback into StreamTransformer', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      const onStats = jest.fn();
      h.adapter.setResultStatsCallback(onStats);

      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      await h.adapter.startChatSession(makeSessionConfig());

      const arg = h.streamTransformer.transform.mock.calls[0][0];
      expect(typeof arg.onResultStats).toBe('function');
      const fakeStats = {
        sessionId: 'sess' as unknown as SessionId,
        turnCost: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
        duration: 0,
      };
      (arg.onResultStats as ResultStatsCallback)(fakeStats);
      expect(onStats).toHaveBeenCalledWith(fakeStats);
    });

    // TASK_2026_627: the budget wrapper is installed with no host callback, so
    // the publisher is never inert and every host feeds the live budget.
    it('installs the budget live wrapper when no live-stats callback is registered', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.startChatSession(makeSessionConfig());

      const onLiveStats =
        h.streamTransformer.transform.mock.calls[0][0].onLiveStats;
      expect(typeof onLiveStats).toBe('function');
      const sessionStats = {
        sessionId: 'tab_1',
        provisional: true,
        revision: 1,
      } as SessionStatsEntry;
      expect(() =>
        onLiveStats?.({ sessionId: 'tab_1' as SessionId, sessionStats }),
      ).not.toThrow();
      expect(h.sessionBudget.observeLive).toHaveBeenCalledWith(sessionStats);
    });

    // TASK_2026_626/627: a live estimate is not a result. Every stream gets
    // the budget wrapper around the registered callback: it feeds
    // `observeLive`, never `observe`, and never notifies activity.
    it('threads the registered live-stats callback, wrapped for the budget, into all four streams', async () => {
      const LIVE_SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000626';
      const h = makeAdapter();
      await h.adapter.initialize();
      const onLive = jest.fn();
      h.adapter.setLiveStatsCallback(onLive);
      const launch = () =>
        ({
          sdkQuery: createFakeQuery(),
          initialModel: 'claude-sonnet-4-20250514',
          abortController: new AbortController(),
        }) as ExecuteQueryResult;

      // 1. New session.
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(launch());
      await h.adapter.startChatSession(makeSessionConfig());
      // 2. Cold resume.
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce(launch());
      await h.adapter.resumeSession(
        LIVE_SESSION as SessionId,
        {
          projectPath: '/fake/workspace',
        } as AISessionConfig,
      );
      // 3. Active reuse of a running query.
      h.sessionLifecycle.find.mockReturnValueOnce({
        token: 'run-token-live',
        tabId: LIVE_SESSION,
        realSessionId: LIVE_SESSION,
        query: createFakeQuery(),
        config: {} as AISessionConfig,
        abortController: new AbortController(),
        messageQueue: [],
        awaitingEcho: null,
        currentTurnClientMessageId: null,
        interruptRetirement: null,
        interruptAwaitingResultYieldSequence: null,
        resolveNext: null,
        turnInFlight: false,
        activityHold: null,
        currentModel: 'claude-sonnet-4-20250514',
        permissionLevel: 'ask',
        lastActivityAt: 0,
        usageCostSource: 'reported',
        accountingAuthEnv: {} as AuthEnv,
        capacityRoute: { kind: 'proxy', providerId: 'openai-codex' },
      });
      await h.adapter.resumeSession(LIVE_SESSION as SessionId);
      // 4. Slash command relaunch.
      h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValueOnce(
        launch(),
      );
      await h.adapter.executeSlashCommand(
        LIVE_SESSION as SessionId,
        '/compact',
        {},
      );

      const configs = h.streamTransformer.transform.mock.calls.map(
        ([config]) => config,
      );
      expect(configs).toHaveLength(4);
      const payload: SessionStatsLivePayload = {
        sessionId: LIVE_SESSION as SessionId,
        sessionStats: {
          sessionId: LIVE_SESSION,
          provisional: true,
          revision: 1,
        } as SessionStatsEntry,
      };
      for (const config of configs) {
        expect(typeof config.onLiveStats).toBe('function');
        expect(typeof config.onBudgetUsage).toBe('function');
        expect(typeof config.onBudgetStreamEnd).toBe('function');
        expect(config.onLiveStats).not.toBe(onLive);
        config.onLiveStats?.(payload);
      }

      expect(onLive).toHaveBeenCalledTimes(4);
      expect(onLive).toHaveBeenCalledWith(payload);
      expect(h.sessionBudget.observeLive).toHaveBeenCalledTimes(4);
      expect(h.sessionBudget.observeLive).toHaveBeenCalledWith(
        payload.sessionStats,
      );
      expect(h.sessionBudget.observe).not.toHaveBeenCalled();
    });

    it('still delivers the live payload when observeLive throws, and warns once', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const onLive = jest.fn();
      h.adapter.setLiveStatsCallback(onLive);
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      await h.adapter.startChatSession(makeSessionConfig());
      h.sessionBudget.observeLive.mockImplementation(() => {
        throw new Error('boom');
      });
      const onLiveStats =
        h.streamTransformer.transform.mock.calls[0][0].onLiveStats;
      const payload: SessionStatsLivePayload = {
        sessionId: 'tab_1' as SessionId,
        sessionStats: {
          sessionId: 'tab_1',
          provisional: true,
          revision: 2,
        } as SessionStatsEntry,
      };

      onLiveStats?.(payload);
      onLiveStats?.(payload);

      expect(onLive).toHaveBeenCalledTimes(2);
      expect(onLive).toHaveBeenCalledWith(payload);
      // S21: a throw omits the live stage (no change on the webview).
      for (const [delivered] of onLive.mock.calls) {
        expect(delivered).toBe(payload);
        expect(delivered).not.toHaveProperty('liveBudgetStage');
      }
      const warnings = h.logger.warn.mock.calls.filter((call) =>
        String(call[0]).includes('Session budget live observe failed'),
      );
      expect(warnings).toHaveLength(1);
    });

    // S21 / D25: `observeLive`'s display stage rides the live payload with the
    // `budget` convention: absent = no change, `null` = clear, a value = set.
    it('S21: sets liveBudgetStage for a stage or null and omits it for undefined; the payload always reaches the host', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const onLive = jest.fn();
      h.adapter.setLiveStatsCallback(onLive);
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);
      await h.adapter.startChatSession(makeSessionConfig());
      const onLiveStats =
        h.streamTransformer.transform.mock.calls[0][0].onLiveStats;
      const payload: SessionStatsLivePayload = {
        sessionId: 'tab_1' as SessionId,
        sessionStats: {
          sessionId: 'tab_1',
          provisional: true,
          revision: 3,
        } as SessionStatsEntry,
        context: { model: 'claude-sonnet-4-20250514', contextTokens: 10 },
      };

      h.sessionBudget.observeLive.mockReturnValueOnce('handoff');
      onLiveStats?.(payload);
      h.sessionBudget.observeLive.mockReturnValueOnce('limit');
      onLiveStats?.(payload);
      h.sessionBudget.observeLive.mockReturnValueOnce(null);
      onLiveStats?.(payload);
      h.sessionBudget.observeLive.mockReturnValueOnce(undefined);
      onLiveStats?.(payload);

      expect(onLive).toHaveBeenCalledTimes(4);
      expect(onLive.mock.calls[0][0]).toEqual({
        ...payload,
        liveBudgetStage: 'handoff',
      });
      expect(onLive.mock.calls[1][0]).toEqual({
        ...payload,
        liveBudgetStage: 'limit',
      });
      expect(onLive.mock.calls[2][0]).toEqual({
        ...payload,
        liveBudgetStage: null,
      });
      expect(onLive.mock.calls[2][0]).toHaveProperty('liveBudgetStage', null);
      expect(onLive.mock.calls[3][0]).toBe(payload);
      expect(onLive.mock.calls[3][0]).not.toHaveProperty('liveBudgetStage');
      // The caller's payload is never mutated.
      expect(payload).not.toHaveProperty('liveBudgetStage');
    });
  });

  describe('session budget wiring (TASK_2026_597 N7)', () => {
    const REAL_ID = '6f1c2a5e-4b7d-4c1e-9a3f-2d8e5b0c7a91';

    function snapshotFor(sessionId: string): SessionStatsEntry {
      return { sessionId, revision: 1 } as unknown as SessionStatsEntry;
    }

    function budgetFor(sessionId: string): SessionBudgetState {
      return {
        sessionId,
        autoHandoff: false,
        stage: 'tighten',
        unit: 'tokens',
        measure: 'tokens',
        used: 30_000_000,
        limit: 50_000_000,
        percent: 60,
        lowerBound: false,
        revision: 1,
        compactions: 0,
      };
    }

    async function startNewSession(
      h: AdapterHarness,
      onStats?: jest.Mock,
      nativeAnthropic = false,
    ) {
      await h.adapter.initialize();
      if (onStats) h.adapter.setResultStatsCallback(onStats);
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sessionToken: 'budget-run',
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
        capacityRoute: nativeAnthropic
          ? { kind: 'native', providerId: 'anthropic' }
          : { kind: 'proxy', providerId: 'proxy' },
      } as ExecuteQueryResult);
      // Tracking id `tab_1` differs from the real SDK id (AS-1, F1).
      await h.adapter.startChatSession(makeSessionConfig());
      h.sessionLifecycle.find.mockReturnValue({
        token: 'budget-run',
        tabId: 'tab_1',
        realSessionId: null,
        turnInFlight: true,
        abortController: new AbortController(),
      } as ReturnType<SessionLifecycleManager['find']>);
      return h.streamTransformer.transform.mock.calls[0][0];
    }

    function resultStats(sessionStats?: SessionStatsEntry) {
      return {
        sessionId: 'tab_1' as unknown as SessionId,
        turnCost: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
        duration: 0,
        ...(sessionStats && { sessionStats }),
      };
    }

    function budgetRecord(h: AdapterHarness) {
      const record = h.sessionLifecycle.find('tab_1');
      if (!record)
        throw new Error('Expected the budget session to be registered');
      return record;
    }

    it('publishes an interrupted result when no successor turn is running', async () => {
      const h = makeAdapter();
      const onStats = jest.fn();
      const arg = await startNewSession(h, onStats);
      const record = budgetRecord(h);
      record.turnInFlight = false;
      record.lastResultWasInterruptedLate = true;
      const snapshot = snapshotFor(REAL_ID);
      const budget = budgetFor(REAL_ID);
      h.sessionBudget.observe.mockReturnValueOnce(budget);
      (arg.onResultStats as ResultStatsCallback)(resultStats(snapshot));
      expect(h.sessionBudget.observe).toHaveBeenCalledWith(snapshot);
      expect(onStats).toHaveBeenCalledWith({
        ...resultStats(snapshot),
        budget,
      });
    });

    it.each(['remove', 'stop'])(
      'protects a shared SDK budget on second-tab %s',
      async (action) => {
        const h = makeAdapter();
        await h.adapter.initialize();
        const registry = new SessionRegistry(asLogger(h.logger));
        const first = registry.register(
          'first',
          {},
          new AbortController(),
          REAL_ID,
        );
        const lease = h.statsOwner.startNew(REAL_ID);
        first.turnInFlight = true;
        const second = registry.register(
          'second',
          {},
          new AbortController(),
          REAL_ID,
        );
        h.sessionLifecycle.find.mockImplementation((key) => registry.find(key));
        h.sessionLifecycle.findMatches.mockImplementation((key) =>
          registry.findMatches(key),
        );
        registry.onRecordRemoved(
          h.sessionLifecycle.onRecordRemoved.mock.calls[0][0],
        );
        if (action === 'stop')
          await h.adapter.interruptSession('second' as SessionId);
        registry.remove(second);
        expect(registry.find(REAL_ID)).toBeUndefined();
        expect(registry.findMatches(REAL_ID)).toEqual([first]);
        expect(h.statsOwner.leaseOf(REAL_ID)).toEqual(lease);
        expect(h.sessionBudget.onBudgetStreamEnd).toHaveBeenCalledWith(
          'second',
        );
        expect(h.sessionBudget.onBudgetStreamEnd).not.toHaveBeenCalledWith(
          REAL_ID,
        );
        registry.remove(first);
        expect(h.sessionBudget.onBudgetStreamEnd).toHaveBeenCalledWith(REAL_ID);
      },
    );

    it.each(['stop', 'retire', 'stream error'])(
      'publishes a snapshot-only boundary on %s',
      async (end) => {
        const broadcastMessage = jest.fn().mockResolvedValue(undefined);
        const confirmed: SessionStatsEntry = {
          sessionId: REAL_ID,
          revision: 8,
          model: 'claude-test',
          totalCost: null,
          tokenCount: 82,
          messageCount: 1,
          status: 'ok',
          tokens: { input: 82, output: 0, cacheRead: 0, cacheCreation: 0 },
        };
        const service = new SessionBudgetService(
          asLogger(createMockLogger()),
          {
            getConfig: () => ({
              ...SESSION_BUDGET_DEFAULT_CONFIG,
              tokenMeasure: 'raw',
              tokens: 100,
            }),
          },
          { leaseOf: () => null, snapshot: () => confirmed },
          { applySessionAutoCompactWindow: jest.fn() },
          { evaluate: jest.fn(), current: jest.fn(), release: jest.fn() },
        );
        const h = makeAdapter({ budgetService: service, broadcastMessage });
        const onStats = jest.fn();
        const arg = await startNewSession(h, onStats);
        const record = budgetRecord(h);
        record.realSessionId = REAL_ID;
        service.observe({ ...confirmed, revision: 5 });
        arg.onBudgetUsage?.({
          ...confirmed,
          provisional: true,
          tokenCount: 91,
        });
        if (end === 'stop')
          await h.adapter.interruptSession('tab_1' as SessionId);
        if (end === 'retire') {
          h.sessionLifecycle.find.mockReturnValue(undefined);
          h.sessionLifecycle.onRecordRemoved.mock.calls[0][0](record);
        }
        if (end === 'stream error') arg.onBudgetStreamEnd?.();
        expect(broadcastMessage).toHaveBeenCalledWith('session:stats', {
          sessionId: REAL_ID,
          sessionStats: confirmed,
          budget: expect.objectContaining({
            autoHandoff: true,
            stage: 'handoff',
            percent: 82,
          }),
        });
        arg.onBudgetStreamEnd?.();
        expect(broadcastMessage).toHaveBeenCalledTimes(1);
        expect(onStats).not.toHaveBeenCalled();
      },
    );

    it('settles the budget under both aliases before Stop awaits teardown', async () => {
      const h = makeAdapter();
      await startNewSession(h);
      budgetRecord(h).realSessionId = REAL_ID;
      const stopping = h.adapter.interruptSession('tab_1' as SessionId);
      expect(h.sessionBudget.onBudgetStreamEnd).toHaveBeenCalledWith(REAL_ID);
      expect(h.sessionBudget.onBudgetStreamEnd).toHaveBeenCalledWith('tab_1');
      await stopping;
      expect(h.sessionBudget.release).not.toHaveBeenCalled();
    });

    it('settles a retired interrupt before stream cleanup and protects a replacement', async () => {
      const h = makeAdapter();
      const arg = await startNewSession(h);
      const record = budgetRecord(h);
      record.realSessionId = REAL_ID;
      const removed = h.sessionLifecycle.onRecordRemoved.mock.calls[0]?.[0];
      h.sessionLifecycle.find.mockReturnValue(undefined);
      removed?.(record);
      expect(h.sessionBudget.onBudgetStreamEnd).toHaveBeenCalledWith(REAL_ID);
      h.sessionBudget.onBudgetStreamEnd.mockClear();
      h.sessionLifecycle.find.mockReturnValue({ ...record, token: 'new' });
      removed?.(record);
      arg.onBudgetStreamEnd?.();
      expect(h.sessionBudget.onBudgetStreamEnd).not.toHaveBeenCalled();
    });

    it('feeds only the active record without a live listener and guards late cleanup', async () => {
      const h = makeAdapter();
      const arg = await startNewSession(h);
      const snapshot = { ...snapshotFor(REAL_ID), provisional: true };
      const record = {
        token: arg.runToken,
        turnInFlight: true,
        realSessionId: REAL_ID,
        abortController: new AbortController(),
        lastResultWasInterruptedLate: false,
      };
      h.sessionLifecycle.find.mockReturnValue(
        record as ReturnType<SessionLifecycleManager['find']>,
      );
      arg.onBudgetUsage?.(snapshot);
      expect(h.sessionBudget.observeInTurn).toHaveBeenCalledWith(snapshot);
      const tools = () => arg.onBudgetToolUses?.(REAL_ID as SessionId, ['id']);
      tools();
      expect(h.sessionBudget.observeToolUses).toHaveBeenCalledWith(REAL_ID, [
        'id',
      ]);
      arg.onBudgetToolUses?.('wrong' as SessionId, ['id']);
      record.turnInFlight = false;
      tools();
      arg.onBudgetUsage?.(snapshot);
      arg.onCompactBoundary?.(REAL_ID as SessionId);
      expect(h.sessionBudget.recordCompaction).not.toHaveBeenCalled();
      record.turnInFlight = true;
      record.lastResultWasInterruptedLate = true;
      (arg.onResultStats as ResultStatsCallback)(
        resultStats(snapshotFor(REAL_ID)),
      );
      expect(h.sessionBudget.observe).not.toHaveBeenCalled();
      record.abortController.abort();
      tools();
      arg.onBudgetUsage?.(snapshot);
      arg.onBudgetStreamEnd?.();
      expect(h.sessionBudget.onBudgetStreamEnd).toHaveBeenCalledWith(REAL_ID);
      record.token = 'replacement';
      record.abortController = new AbortController();
      arg.onBudgetUsage?.(snapshot);
      arg.onBudgetStreamEnd?.();
      tools();
      expect(h.sessionBudget.observeToolUses).toHaveBeenCalledTimes(1);
      expect(h.sessionBudget.observeInTurn).toHaveBeenCalledTimes(1);
      expect(h.sessionBudget.onBudgetStreamEnd).toHaveBeenCalledTimes(1);
    });

    it('observes the snapshot and forwards it by IDENTICAL reference with the budget beside it', async () => {
      const h = makeAdapter();
      const onStats = jest.fn();
      const arg = await startNewSession(h, onStats);
      const snapshot = snapshotFor(REAL_ID);
      const budget = budgetFor(REAL_ID);
      h.sessionBudget.observe.mockReturnValueOnce(budget);

      (arg.onResultStats as ResultStatsCallback)(resultStats(snapshot));

      // Keyed by the snapshot's real id, not the wrapper's tracking id.
      expect(h.sessionBudget.observe).toHaveBeenCalledTimes(1);
      expect(h.sessionBudget.observe.mock.calls[0][0]).toBe(snapshot);
      const payload = onStats.mock.calls[0][0];
      expect(payload.sessionStats).toBe(snapshot);
      expect(payload.budget).toBe(budget);
      expect(payload.budget.sessionId).toBe(REAL_ID);
      expect(payload.sessionId).toBe('tab_1');
    });

    it('forwards the stats object untouched when the budget has no state', async () => {
      const h = makeAdapter();
      const onStats = jest.fn();
      const arg = await startNewSession(h, onStats);
      const stats = resultStats();

      (arg.onResultStats as ResultStatsCallback)(stats);

      expect(h.sessionBudget.observe).toHaveBeenCalledWith(undefined);
      expect(onStats.mock.calls[0][0]).toBe(stats);
      expect('budget' in onStats.mock.calls[0][0]).toBe(false);
    });

    it('still publishes the stats when observe throws, and warns once', async () => {
      const h = makeAdapter();
      const onStats = jest.fn();
      const arg = await startNewSession(h, onStats);
      h.sessionBudget.observe.mockImplementation(() => {
        throw new Error('boom');
      });
      const first = resultStats(snapshotFor(REAL_ID));
      const second = resultStats(snapshotFor(REAL_ID));

      (arg.onResultStats as ResultStatsCallback)(first);
      (arg.onResultStats as ResultStatsCallback)(second);

      expect(onStats.mock.calls[0][0]).toBe(first);
      expect(onStats.mock.calls[1][0]).toBe(second);
      const budgetWarnings = h.logger.warn.mock.calls.filter((call) =>
        String(call[0]).includes('Session budget observe failed'),
      );
      expect(budgetWarnings).toHaveLength(1);
    });

    it('publishes an explicit no-budget marker but keeps it absent for a degraded observation', async () => {
      const h = makeAdapter();
      const onStats = jest.fn();
      const arg = await startNewSession(h, onStats);
      const snapshot = snapshotFor(REAL_ID);

      h.sessionBudget.observe.mockReturnValueOnce(null);
      (arg.onResultStats as ResultStatsCallback)(resultStats(snapshot));
      expect(onStats.mock.calls[0][0]).toMatchObject({
        sessionStats: snapshot,
        budget: null,
      });

      h.sessionBudget.observe.mockImplementationOnce(() => {
        throw new Error('degraded');
      });
      (arg.onResultStats as ResultStatsCallback)(resultStats(snapshot));
      expect('budget' in onStats.mock.calls[1][0]).toBe(false);
    });

    it('observes even when no result-stats callback is registered', async () => {
      const h = makeAdapter();
      const arg = await startNewSession(h);
      const snapshot = snapshotFor(REAL_ID);

      (arg.onResultStats as ResultStatsCallback)(resultStats(snapshot));

      expect(h.sessionBudget.observe.mock.calls[0][0]).toBe(snapshot);
    });

    it('passes a compaction recorder to the transformer that never throws', async () => {
      const h = makeAdapter();
      const arg = await startNewSession(h);
      expect(typeof arg.onCompactBoundary).toBe('function');

      arg.onCompactBoundary?.(REAL_ID as unknown as SessionId);
      expect(h.sessionBudget.recordCompaction).toHaveBeenCalledWith(REAL_ID, {
        postCompactionContextTokens: null,
        effectiveAutoCompactWindowTokens: null,
      });

      h.sessionBudget.recordCompaction.mockImplementationOnce(() => {
        throw new Error('boom');
      });
      expect(() =>
        arg.onCompactBoundary?.(REAL_ID as unknown as SessionId),
      ).not.toThrow();
      expect(h.logger.warn).toHaveBeenCalled();
    });

    it('passes this boundary post count and configured window exactly once', async () => {
      const h = makeAdapter({ budgetWindow: 120_000 });
      h.sessionLifecycle.getLastContextUsage.mockReturnValue({
        totalTokens: 150_000,
        maxTokens: 1_000_000,
        autoCompactThreshold: 300_000,
        source: 'sdk-getContextUsage',
      });
      const arg = await startNewSession(h);
      await arg.onMessage?.({
        type: 'system',
        subtype: 'compact_boundary',
        session_id: REAL_ID,
        compact_metadata: {
          trigger: 'auto',
          pre_tokens: 168_173,
          post_tokens: 33_450,
        },
      } as SDKMessage);
      arg.onCompactBoundary?.(REAL_ID as SessionId);
      expect(h.sessionBudget.recordCompaction).toHaveBeenCalledTimes(1);
      expect(h.sessionBudget.recordCompaction).toHaveBeenCalledWith(REAL_ID, {
        postCompactionContextTokens: 33_450,
        effectiveAutoCompactWindowTokens: 120_000,
      });
    });

    it('uses a compaction sample across SDK id rekey and clears it on session end', async () => {
      const h = makeAdapter({ budgetWindow: 120_000 });
      const arg = await startNewSession(h);
      await arg.onMessage?.({
        type: 'system',
        subtype: 'compact_boundary',
        session_id: REAL_ID,
        compact_metadata: {
          trigger: 'auto',
          pre_tokens: 160_000,
          post_tokens: 31_000,
        },
      } as SDKMessage);
      arg.onCompactBoundary?.('tab_1' as SessionId);
      expect(h.sessionBudget.recordCompaction).toHaveBeenLastCalledWith(
        'tab_1',
        {
          postCompactionContextTokens: 31_000,
          effectiveAutoCompactWindowTokens: 120_000,
        },
      );
      h.adapter.endSession('tab_1' as SessionId);
      arg.onCompactBoundary?.(REAL_ID as SessionId);
      expect(h.sessionBudget.recordCompaction).toHaveBeenLastCalledWith(
        REAL_ID,
        {
          postCompactionContextTokens: null,
          effectiveAutoCompactWindowTokens: null,
        },
      );
    });

    it('passes null for a missing post count with a known window', async () => {
      const h = makeAdapter({ budgetWindow: 120_000 });
      const arg = await startNewSession(h);
      await arg.onMessage?.({
        type: 'system',
        subtype: 'compact_boundary',
        session_id: REAL_ID,
        compact_metadata: { trigger: 'auto', pre_tokens: 168_173 },
      } as SDKMessage);
      arg.onCompactBoundary?.(REAL_ID as SessionId);
      expect(h.sessionBudget.recordCompaction).toHaveBeenCalledTimes(1);
      expect(h.sessionBudget.recordCompaction).toHaveBeenCalledWith(REAL_ID, {
        postCompactionContextTokens: null,
        effectiveAutoCompactWindowTokens: 120_000,
      });
    });

    it.each([
      { envWindow: 140_000, override: undefined, expected: 140_000 },
      { envWindow: 140_000, override: 100_000, expected: 100_000 },
    ])(
      'prioritizes environment and session windows over runtime readings: %j',
      async ({ envWindow, override, expected }) => {
        const h = makeAdapter({ budgetEnvWindow: envWindow });
        const arg = await startNewSession(h, undefined, true);
        h.sessionLifecycle.find.mockReturnValue({
          token: arg.runToken,
          turnInFlight: true,
          abortController: new AbortController(),
          tabId: 'tab_1',
          realSessionId: REAL_ID,
          autoCompactOverride: override,
        } as ReturnType<SessionLifecycleManager['find']>);
        h.sessionLifecycle.getLastContextUsage.mockReturnValue({
          totalTokens: 150_000,
          maxTokens: 1_000_000,
          autoCompactThreshold: 300_000,
          source: 'sdk-getContextUsage',
        });
        await arg.onMessage?.({
          type: 'system',
          subtype: 'compact_boundary',
          session_id: REAL_ID,
          compact_metadata: {
            trigger: 'auto',
            pre_tokens: 290_000,
            post_tokens: 150_000,
          },
        } as SDKMessage);
        arg.onCompactBoundary?.(REAL_ID as SessionId);
        expect(h.sessionBudget.recordCompaction).toHaveBeenCalledWith(REAL_ID, {
          postCompactionContextTokens: 150_000,
          effectiveAutoCompactWindowTokens: expected,
        });
      },
    );

    it.each([false, true])(
      'uses fresh runtime thresholds for handoff after a model change: %s',
      async (changeModel) => {
        const h = makeAdapter();
        const arg = await startNewSession(h, undefined, true);
        const port = new ContextUsagePort(
          asLogger(h.logger),
          new SessionEndCallbackRegistry(asLogger(h.logger)),
        );
        const record = {
          tabId: 'tab_1',
          realSessionId: REAL_ID,
          currentModel: 'model-a',
        };
        const lifecycle = Object.assign(
          Object.create(SessionLifecycleManager.prototype),
          {
            _registry: { find: () => record },
            _control: {
              setSessionModel: async (_id: SessionId, model: string) => {
                record.currentModel = model;
              },
            },
            contextUsagePort: port,
          },
        ) as SessionLifecycleManager;
        h.sessionLifecycle.getLastContextUsage.mockImplementation((id) =>
          lifecycle.getLastContextUsage(id),
        );
        const read = async (threshold: number) => {
          for (const id of ['tab_1', REAL_ID]) {
            await port.readAtTurnEnd(id, 'turn-1', {
              getContextUsage: async () => ({
                totalTokens: 180_000,
                maxTokens: 1_000_000,
                autoCompactThreshold: threshold,
                isAutoCompactEnabled: true,
              }),
            });
          }
        };
        await read(changeModel ? 200_000 : 300_000);
        const service = new SessionBudgetService(
          asLogger(h.logger),
          {
            getConfig: () => ({
              ...SESSION_BUDGET_DEFAULT_CONFIG,
              tokenMeasure: 'raw',
            }),
          },
          { leaseOf: () => null },
          { applySessionAutoCompactWindow: jest.fn() },
          { evaluate: jest.fn(), current: jest.fn(), release: jest.fn() },
        );
        const snapshot: SessionStatsEntry = {
          sessionId: REAL_ID,
          revision: 1,
          model: 'claude-test',
          totalCost: null,
          tokenCount: 1_000,
          messageCount: 1,
          status: 'ok',
          tokens: { input: 1_000, output: 0, cacheRead: 0, cacheCreation: 0 },
        };
        expect(service.observe(snapshot)?.stage).toBe('normal');
        h.sessionBudget.recordCompaction.mockImplementation((id, sample) =>
          service.recordCompaction(id, sample),
        );
        if (changeModel) {
          await lifecycle.setSessionModel(REAL_ID as SessionId, 'model-b');
          for (
            let count = 0;
            count < SESSION_BUDGET_DEFAULT_CONFIG.handoffAfterCompactions;
            count++
          ) {
            await arg.onMessage?.({
              type: 'system',
              subtype: 'compact_boundary',
              session_id: REAL_ID,
              compact_metadata: {
                trigger: 'auto',
                pre_tokens: 290_000,
                post_tokens: 150_000,
              },
            } as SDKMessage);
            arg.onCompactBoundary?.(REAL_ID as SessionId);
            expect(h.sessionBudget.recordCompaction).toHaveBeenLastCalledWith(
              REAL_ID,
              {
                postCompactionContextTokens: 150_000,
                effectiveAutoCompactWindowTokens: null,
              },
            );
            expect(
              service.observe({ ...snapshot, revision: count + 2 })?.stage,
            ).toBe('normal');
          }
          await read(300_000);
        }
        for (
          let count = 0;
          count < SESSION_BUDGET_DEFAULT_CONFIG.handoffAfterCompactions;
          count++
        ) {
          await arg.onMessage?.({
            type: 'system',
            subtype: 'compact_boundary',
            session_id: REAL_ID,
            compact_metadata: {
              trigger: 'auto',
              pre_tokens: 290_000,
              post_tokens: 150_000,
            },
          } as SDKMessage);
          arg.onCompactBoundary?.(REAL_ID as SessionId);
          if (
            !changeModel &&
            count < SESSION_BUDGET_DEFAULT_CONFIG.handoffAfterCompactions - 1
          ) {
            expect(
              service.observe({ ...snapshot, revision: count + 2 })?.stage,
            ).toBe('normal');
          }
        }
        expect(h.sessionBudget.recordCompaction).toHaveBeenLastCalledWith(
          REAL_ID,
          {
            postCompactionContextTokens: 150_000,
            effectiveAutoCompactWindowTokens: 300_000,
          },
        );
        expect(service.observe({ ...snapshot, revision: 10 })).toMatchObject({
          stage: 'handoff',
          compactions:
            SESSION_BUDGET_DEFAULT_CONFIG.handoffAfterCompactions *
            (changeModel ? 2 : 1),
        });
      },
    );

    it('leaves native and proxy budget windows unknown without a runtime reading', async () => {
      const native = makeAdapter();
      const nativeArg = await startNewSession(native, undefined, true);
      await nativeArg.onMessage?.({
        type: 'system',
        subtype: 'compact_boundary',
        session_id: REAL_ID,
        compact_metadata: {
          trigger: 'auto',
          pre_tokens: 168_173,
          post_tokens: 33_450,
        },
      } as SDKMessage);
      nativeArg.onCompactBoundary?.(REAL_ID as SessionId);
      expect(native.sessionBudget.recordCompaction).toHaveBeenCalledWith(
        REAL_ID,
        {
          postCompactionContextTokens: 33_450,
          effectiveAutoCompactWindowTokens: null,
        },
      );

      const h = makeAdapter();
      const arg = await startNewSession(h);
      await arg.onMessage?.({
        type: 'system',
        subtype: 'compact_boundary',
        session_id: REAL_ID,
        compact_metadata: {
          trigger: 'auto',
          pre_tokens: 168_173,
          post_tokens: 33_450,
        },
      } as SDKMessage);
      arg.onCompactBoundary?.(REAL_ID as SessionId);
      expect(h.sessionBudget.recordCompaction).toHaveBeenCalledWith(REAL_ID, {
        postCompactionContextTokens: 33_450,
        effectiveAutoCompactWindowTokens: null,
      });
    });

    it('delegates the turn terminal before releasing the result turn', async () => {
      const h = makeAdapter();
      const arg = await startNewSession(h);
      const callOrder: string[] = [];
      h.sessionLifecycle.onTurnTerminal.mockImplementation((sessionId) => {
        callOrder.push('terminal');
        h.sessionLifecycle.markTurnEnded(sessionId);
      });
      h.sessionLifecycle.markTurnEnded.mockImplementation(() => {
        callOrder.push('markTurnEnded');
        return true;
      });

      (arg.onTurnEnd as () => void)();

      expect(h.sessionLifecycle.onTurnTerminal).toHaveBeenCalledWith(
        'tab_1',
        false,
        arg.runToken,
      );
      expect(callOrder).toEqual(['terminal', 'markTurnEnded']);
    });

    it('keeps the budget of an interrupted session (Stop is not a session end)', async () => {
      const h = makeAdapter();
      const finalize = jest.spyOn(h.statsOwner, 'requestFinalization');
      h.sessionLifecycle.find.mockReturnValue({
        tabId: 'tab_1',
        realSessionId: REAL_ID,
      } as unknown as ReturnType<SessionLifecycleManager['find']>);

      await h.adapter.interruptSession('tab_1' as unknown as SessionId);

      expect(h.sessionLifecycle.endSession).toHaveBeenCalled();
      expect(finalize).not.toHaveBeenCalled();
      expect(h.sessionBudget.release).not.toHaveBeenCalled();
      expect(h.sessionBudget.clearAll).not.toHaveBeenCalled();
    });

    it('releases the budget under every key when endSession ends the session', async () => {
      const h = makeAdapter();
      const finalize = jest.spyOn(h.statsOwner, 'requestFinalization');
      h.sessionLifecycle.find.mockReturnValue({
        tabId: 'tab_1',
        realSessionId: REAL_ID,
      } as unknown as ReturnType<SessionLifecycleManager['find']>);

      h.adapter.endSession('tab_1' as unknown as SessionId);
      await Promise.resolve();
      await Promise.resolve();

      expect(h.sessionBudget.release).toHaveBeenCalledWith('tab_1');
      expect(h.sessionBudget.release).toHaveBeenCalledWith(REAL_ID);
      expect(finalize).toHaveBeenCalledWith('tab_1');
    });

    it('releases the budget when a token-matched end succeeds, not when it loses', async () => {
      const h = makeAdapter();
      h.sessionLifecycle.endSessionIfTokenMatches.mockResolvedValueOnce(false);
      await h.adapter.endSessionIfTokenMatches(
        REAL_ID as unknown as SessionId,
        'tok',
      );
      expect(h.sessionBudget.release).not.toHaveBeenCalled();

      await h.adapter.endSessionIfTokenMatches(
        REAL_ID as unknown as SessionId,
        'tok',
      );
      expect(h.sessionBudget.release).toHaveBeenCalledWith(REAL_ID);
    });

    it('releases the budget after endSession tears the session down', async () => {
      const h = makeAdapter();

      h.adapter.endSession(REAL_ID as unknown as SessionId);
      await Promise.resolve();
      await Promise.resolve();

      expect(h.sessionBudget.release).toHaveBeenCalledWith(REAL_ID);
    });

    it('clears every budget state on dispose', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      h.adapter.dispose();

      expect(h.sessionBudget.clearAll).toHaveBeenCalledTimes(1);
    });

    it('releases the budget of every key of an idle-evicted record, and unsubscribes on dispose', () => {
      const h = makeAdapter();
      expect(h.sessionLifecycle.onSessionEvicted).toHaveBeenCalledTimes(1);
      const [listener] = h.sessionLifecycle.onSessionEvicted.mock.calls[0];
      const unsubscribe =
        h.sessionLifecycle.onSessionEvicted.mock.results[0].value;

      listener(['tab_1', REAL_ID]);

      expect(h.sessionBudget.release).toHaveBeenCalledWith('tab_1');
      expect(h.sessionBudget.release).toHaveBeenCalledWith(REAL_ID);

      h.adapter.dispose();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });
  });

  describe('dispose()', () => {
    it('queues finalization before slow teardown and settles after it', async () => {
      const LIVE_ID = '6f1c2a5e-4b7d-4c1e-9a3f-2d8e5b0c7a91';
      const h = makeAdapter();
      let finish!: () => void;
      h.sessionLifecycle.getLiveSessionIds.mockReturnValue([LIVE_ID]);
      h.sessionLifecycle.disposeAllSessions.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      const finalize = jest.spyOn(h.statsOwner, 'requestFinalization');
      let settled = false;

      const disposal = h.adapter.dispose().then(() => {
        settled = true;
      });
      // Requests are queued before the slow interrupt so quit cannot lose them.
      expect(finalize).toHaveBeenCalledWith(LIVE_ID);
      await Promise.resolve();
      expect(settled).toBe(false);
      finish();
      await disposal;
      expect(settled).toBe(true);
      expect(h.sessionLifecycle.dispose).toHaveBeenCalled();
    });
    it('emits disposed on the events bus, clears auth, and clears the model cache', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      const disposedListener = jest.fn();
      h.events.onDisposed(disposedListener);

      h.adapter.dispose();

      expect(disposedListener).toHaveBeenCalledTimes(1);
      expect(h.sessionLifecycle.disposeAllSessions).toHaveBeenCalled();
      expect(h.authManager.clearAuthentication).toHaveBeenCalled();
      expect(h.modelService.clearCache).toHaveBeenCalled();
      expect(h.adapter.getCliJsPath()).toBeNull();
    });
  });

  describe('preloadSdk()', () => {
    it('delegates to the SdkModuleLoader', async () => {
      const h = makeAdapter();
      await h.adapter.preloadSdk();
      expect(h.moduleLoader.preload).toHaveBeenCalledTimes(1);
    });
  });

  describe('forkSession() facade', () => {
    it('throws SdkError before initialize()', async () => {
      const h = makeAdapter();
      await expect(
        h.adapter.forkSession('src' as SessionId),
      ).rejects.toBeInstanceOf(SdkError);
      expect(h.forkService.forkSession).not.toHaveBeenCalled();
    });

    it('delegates to SessionForkService.forkSession with the same params', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.forkService.forkSession.mockResolvedValueOnce({
        sessionId: 'forked-uuid-123',
      });

      const result = await h.adapter.forkSession(
        'source-uuid' as SessionId,
        'msg-uuid-50',
        'My Fork',
      );

      expect(result).toEqual({ sessionId: 'forked-uuid-123' });
      expect(h.forkService.forkSession).toHaveBeenCalledWith({
        sessionId: 'source-uuid',
        upToMessageId: 'msg-uuid-50',
        title: 'My Fork',
      });
    });
  });

  describe('rewindFiles() facade', () => {
    it('throws SdkError before initialize()', async () => {
      const h = makeAdapter();
      await expect(
        h.adapter.rewindFiles('s' as SessionId, 'msg-1'),
      ).rejects.toBeInstanceOf(SdkError);
      expect(h.forkService.rewindFiles).not.toHaveBeenCalled();
    });

    it('delegates to SessionForkService.rewindFiles with the same params', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();

      h.forkService.rewindFiles.mockResolvedValueOnce({
        canRewind: true,
        filesChanged: ['/a.ts'],
        insertions: 1,
        deletions: 0,
      });

      const result = await h.adapter.rewindFiles(
        'live' as SessionId,
        'msg-1',
        true,
      );

      expect(result.canRewind).toBe(true);
      expect(h.forkService.rewindFiles).toHaveBeenCalledWith({
        sessionId: 'live',
        userMessageId: 'msg-1',
        dryRun: true,
      });
    });
  });

  describe('includePartialMessages passthrough', () => {
    it('forwards includePartialMessages=false from startChatSession config to executeQuery', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      const cfg = {
        ...makeSessionConfig(),
        includePartialMessages: false,
      } as AISessionConfig & { tabId: string; includePartialMessages: boolean };
      await h.adapter.startChatSession(cfg);

      const callArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      expect(callArg.includePartialMessages).toBe(false);
    });

    it('forwards includePartialMessages=true from startChatSession config to executeQuery', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      const cfg = {
        ...makeSessionConfig(),
        includePartialMessages: true,
      } as AISessionConfig & { tabId: string; includePartialMessages: boolean };
      await h.adapter.startChatSession(cfg);

      const callArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      expect(callArg.includePartialMessages).toBe(true);
    });

    it('leaves includePartialMessages undefined when caller does not specify it (preserves SDK-layer default)', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.startChatSession(makeSessionConfig());

      const callArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      expect(callArg.includePartialMessages).toBeUndefined();
    });

    it('forwards includePartialMessages from resumeSession config to executeQuery', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.find.mockReturnValueOnce(undefined);
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.resumeSession(
        'sess-1' as SessionId,
        {
          tabId: 'tab-r',
          includePartialMessages: false,
        } as AISessionConfig & {
          tabId: string;
          includePartialMessages: boolean;
        },
      );

      const callArg = h.sessionLifecycle.executeQuery.mock.calls[0][0];
      expect(callArg.includePartialMessages).toBe(false);
    });
  });

  // TASK_2026_296 item 6 Part A — first-turn activity identity.
  //
  // A new session's first user activity used to be published from
  // startChatSession BEFORE the SDK's system `init` message arrived, so
  // `resolveActivityIds` could only answer with the tabId. Every LATER
  // activity, and every teardown, resolves `realSessionId ?? tabId` — the SDK
  // UUID. Consumer state was therefore armed under one key and cleared under
  // another, on the first turn only.
  //
  // The two ids are shape-indistinguishable (a tabId is a UUID v4), so no
  // consumer can detect the wrong one. These specs pin the emitter instead:
  // exactly one publication, under whichever id teardown will use.
  describe('first-turn activity identity (TASK_2026_296)', () => {
    const TAB_ID = '11111111-1111-4111-8111-111111111111';
    const REAL_ID = '22222222-2222-4222-8222-222222222222';
    const PROJECT_PATH = '/fake/workspace';

    interface FakeRecord {
      tabId: string;
      realSessionId: string | null;
      ownerToken: string;
      config: { projectPath?: string };
    }

    function asFoundRecord(
      rec: FakeRecord | undefined,
    ): ReturnType<SessionLifecycleManager['find']> {
      return rec as unknown as ReturnType<SessionLifecycleManager['find']>;
    }

    /**
     * A minimal stand-in for `SessionRegistry` + `SessionControlService`,
     * faithful on the three behaviours these specs depend on: `find` resolves
     * by either id, `bindRealSessionId` is set-once, and `endSession` reports
     * its teardown id as `realSessionId ?? tabId`
     * (`session-control.service.ts:126`).
     */
    function wireFakeRegistry(h: AdapterHarness) {
      const byTabId = new Map<string, FakeRecord>();
      const bySessionId = new Map<string, FakeRecord>();
      const teardownIds: string[] = [];
      let tokenSequence = 0;

      h.sessionLifecycle.find.mockImplementation((id: string) =>
        asFoundRecord(byTabId.get(id) ?? bySessionId.get(id)),
      );
      h.sessionLifecycle.bindRealSessionId.mockImplementation(
        (tabId: string, realSessionId: string, ownerToken?: string) => {
          const rec = byTabId.get(tabId);
          if (!rec) {
            return 'no-record';
          }
          if (rec.realSessionId === realSessionId) {
            return 'already-bound';
          }
          if (rec.realSessionId !== null) {
            if (ownerToken === rec.ownerToken) {
              bySessionId.delete(rec.realSessionId);
              rec.realSessionId = realSessionId;
              bySessionId.set(realSessionId, rec);
              return 'rebound';
            }
            return 'stale-mismatch';
          }
          rec.realSessionId = realSessionId;
          bySessionId.set(realSessionId, rec);
          return 'bound';
        },
      );
      h.sessionLifecycle.endSession.mockImplementation(async (id) => {
        const rec = byTabId.get(id as string) ?? bySessionId.get(id as string);
        if (!rec) {
          return 'already-ended';
        }
        teardownIds.push(rec.realSessionId ?? rec.tabId);
        byTabId.delete(rec.tabId);
        if (rec.realSessionId) {
          bySessionId.delete(rec.realSessionId);
        }
        return 'ended';
      });

      return {
        teardownIds,
        register(tabId: string): string {
          const previous = byTabId.get(tabId);
          if (previous?.realSessionId) {
            bySessionId.delete(previous.realSessionId);
          }
          const ownerToken = `owner-${tokenSequence++}`;
          byTabId.set(tabId, {
            tabId,
            realSessionId: null,
            ownerToken,
            config: { projectPath: PROJECT_PATH },
          });
          return ownerToken;
        },
      };
    }

    /**
     * Stand-in for the two real consumers, `MemoryTriggerService` and
     * `SkillTriggerService`. Both key their `sessions` map (and its idle
     * timer) by the id on the activity payload and clear it by the id on the
     * SessionEnd payload. `agent-sdk` must not import either lib, so the
     * contract is modelled here rather than reached for.
     */
    function makeTriggerConsumer(registry: SessionActivityRegistry) {
      const armed = new Set<string>();
      const published: Array<{ sessionId: string; role: string }> = [];
      registry.register((payload) => {
        published.push({ sessionId: payload.sessionId, role: payload.role });
        armed.add(payload.sessionId);
      });
      return {
        armed,
        published,
        onSessionEnd(sessionId: string): void {
          armed.delete(sessionId);
        },
      };
    }

    async function startSessionWithPrompt(
      h: AdapterHarness,
      registry: ReturnType<typeof wireFakeRegistry>,
      options: { prompt?: string } = { prompt: 'first turn' },
    ): Promise<void> {
      h.sessionLifecycle.executeQuery.mockImplementationOnce(async () => {
        const sessionToken = registry.register(TAB_ID);
        return {
          sdkQuery: createFakeQuery(),
          initialModel: 'claude-sonnet-4-20250514',
          abortController: new AbortController(),
          sessionToken,
        } as ExecuteQueryResult;
      });

      await h.adapter.startChatSession({
        ...makeSessionConfig({ tabId: TAB_ID }),
        prompt: options.prompt,
      });
    }

    /**
     * Deliver the SDK's system `init` message through the callback the adapter
     * handed to `StreamTransformer`. The published signature returns `void`
     * while the implementation is async, so awaiting it needs a cast.
     */
    async function deliverInit(
      h: AdapterHarness,
      realSessionId: string,
    ): Promise<void> {
      const transformCalls = h.streamTransformer.transform.mock.calls;
      const transformArg = transformCalls[transformCalls.length - 1][0];
      await (
        transformArg.onSessionIdResolved as unknown as (
          tabId: string | undefined,
          realSessionId: string,
        ) => Promise<void>
      )(TAB_ID, realSessionId);
    }

    it('publishes the first turn once under the SDK UUID, never under the tabId, and SessionEnd clears it', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const consumer = makeTriggerConsumer(h.activityRegistry);

      await startSessionWithPrompt(h, registry);

      // The window the defect lived in: nothing may be published while the
      // tabId is the only id available.
      expect(consumer.published).toEqual([]);

      await deliverInit(h, REAL_ID);

      expect(consumer.published).toEqual([
        { sessionId: REAL_ID, role: 'user' },
      ]);
      expect(Array.from(consumer.armed)).toEqual([REAL_ID]);

      h.adapter.endSession(REAL_ID as SessionId);

      // Exactly once: teardown must not re-publish an already-flushed turn.
      expect(consumer.published).toHaveLength(1);
      expect(registry.teardownIds).toEqual([REAL_ID]);
      consumer.onSessionEnd(registry.teardownIds[0]);
      expect(consumer.armed.size).toBe(0);
    });

    // Paired-isolation sibling: the legitimate path where no id ever resolves
    // must still arm and tear down consistently — under the tabId, which is
    // exactly what `realSessionId ?? tabId` yields at teardown.
    it('publishes under the tabId when the session ends without ever resolving', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const consumer = makeTriggerConsumer(h.activityRegistry);

      await startSessionWithPrompt(h, registry);
      expect(consumer.published).toEqual([]);

      h.adapter.endSession(TAB_ID as SessionId);

      expect(consumer.published).toEqual([{ sessionId: TAB_ID, role: 'user' }]);
      expect(registry.teardownIds).toEqual([TAB_ID]);
      consumer.onSessionEnd(registry.teardownIds[0]);
      expect(consumer.armed.size).toBe(0);
    });

    // The §0 init-callback blank refusal (`sdk-agent-adapter.ts`, guarded by
    // `blankToUndefined`) stops before the bind, so the buffered turn must
    // stay buffered and fall through to the tabId teardown flush — not be
    // published under a blank id.
    it('does not publish on a blank SDK init id, and still flushes under the tabId at teardown', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const consumer = makeTriggerConsumer(h.activityRegistry);

      await startSessionWithPrompt(h, registry);
      await deliverInit(h, '   ');

      expect(consumer.published).toEqual([]);
      expect(h.sessionLifecycle.bindRealSessionId).not.toHaveBeenCalled();

      h.adapter.endSession(TAB_ID as SessionId);

      expect(consumer.published).toEqual([{ sessionId: TAB_ID, role: 'user' }]);
      expect(registry.teardownIds).toEqual([TAB_ID]);
    });

    it('publishes nothing for a session started without a prompt', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const consumer = makeTriggerConsumer(h.activityRegistry);

      await startSessionWithPrompt(h, registry, { prompt: undefined });
      await deliverInit(h, REAL_ID);
      h.adapter.endSession(REAL_ID as SessionId);

      expect(consumer.published).toEqual([]);
    });

    // --- Part B (Batch 5b): the rekey signal, fired from BOTH emit sites ---

    function captureResolved(h: AdapterHarness): SessionIdResolvedPayload[] {
      const seen: SessionIdResolvedPayload[] = [];
      h.sessionIdResolvedRegistry.register((payload) => {
        seen.push(payload);
      });
      return seen;
    }

    it('notifies the SessionIdResolved registry ALONGSIDE the single-slot setter on the new-session path', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const seen = captureResolved(h);
      const singleSlot = jest.fn();
      h.adapter.setSessionIdResolvedCallback(singleSlot);

      await startSessionWithPrompt(h, registry);
      expect(seen).toEqual([]);

      await deliverInit(h, REAL_ID);

      // Alongside, never instead of: the port's single-slot setter still fires
      // with its original arguments, unchanged.
      expect(singleSlot).toHaveBeenCalledWith(TAB_ID, REAL_ID);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toEqual(
        expect.objectContaining({ tabId: TAB_ID, realSessionId: REAL_ID }),
      );
      expect(typeof seen[0].timestamp).toBe('number');
    });

    it('announces nothing when a displaced callback reports its own id against the replacement', async () => {
      // Defect 2 of TASK_2026_466, the user-visible half. Tab `03497c14-…` ran
      // session `7d2539d1-…`, was restarted into `16434295-…`, and the OLD SDK
      // process stayed alive. Hours later it emitted its own init against the
      // same tab. The registry refused the bind, correctly — but the adapter
      // announced the refused id anyway, so the RPC layer, the webview and the
      // agent-process-manager remap all moved the tab back to the dead session
      // and every live CLI agent vanished from the strip.
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const seen = captureResolved(h);
      const singleSlot = jest.fn();
      h.adapter.setSessionIdResolvedCallback(singleSlot);

      await startSessionWithPrompt(h, registry);
      const oldTransformArg = h.streamTransformer.transform.mock.calls[0][0];
      const oldCallback = oldTransformArg.onSessionIdResolved as unknown as (
        tabId: string | undefined,
        realSessionId: string,
      ) => Promise<void>;
      await deliverInit(h, REAL_ID);
      expect(singleSlot).toHaveBeenCalledTimes(1);
      expect(seen).toHaveLength(1);

      await startSessionWithPrompt(h, registry);
      const replacementId = '16434295-0000-4000-8000-000000000000';
      await deliverInit(h, replacementId);

      // The displaced process, still streaming, reports the id it owns through
      // the callback that captured its now-stale owner token.
      const displacedId = '7d2539d1-0000-4000-8000-000000000000';
      await oldCallback(TAB_ID, displacedId);

      expect(singleSlot).toHaveBeenCalledTimes(2);
      expect(singleSlot).not.toHaveBeenCalledWith(TAB_ID, displacedId);
      expect(seen).toHaveLength(2);
      expect(seen[1].realSessionId).toBe(replacementId);
      expect(
        h.metadataStore.create.mock.calls.map(([sessionId]) => sessionId),
      ).not.toContain(displacedId);
    });

    // -----------------------------------------------------------------
    // Review finding 3: `stale-mismatch` was the only refusal that stopped
    // the announcement. `no-record` and `invalid` are refusals too — the
    // registry holds no tab pointing at that session in either case — and
    // announcing one tells RPC and webview consumers an identity that does
    // not exist.
    // -----------------------------------------------------------------

    it('announces nothing when the tab owns NO record', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const seen = captureResolved(h);
      const singleSlot = jest.fn();
      h.adapter.setSessionIdResolvedCallback(singleSlot);

      await startSessionWithPrompt(h, registry);
      // The session is ended, so nothing is registered under the tab. Its SDK
      // process then emits init late.
      await h.sessionLifecycle.endSession(TAB_ID as SessionId);
      await deliverInit(h, REAL_ID);

      expect(singleSlot).not.toHaveBeenCalled();
      expect(seen).toEqual([]);
      expect(h.metadataStore.create).not.toHaveBeenCalled();
    });

    it('announces nothing when the registry calls the reported id invalid', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const seen = captureResolved(h);
      const singleSlot = jest.fn();
      h.adapter.setSessionIdResolvedCallback(singleSlot);
      h.sessionLifecycle.bindRealSessionId.mockReturnValue('invalid');

      await startSessionWithPrompt(h, registry);
      await deliverInit(h, REAL_ID);

      expect(singleSlot).not.toHaveBeenCalled();
      expect(seen).toEqual([]);
      expect(h.metadataStore.create).not.toHaveBeenCalled();
    });

    it('announces a legitimate FIRST bind exactly once', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const seen = captureResolved(h);
      const singleSlot = jest.fn();
      h.adapter.setSessionIdResolvedCallback(singleSlot);

      await startSessionWithPrompt(h, registry);
      await deliverInit(h, REAL_ID);

      expect(singleSlot).toHaveBeenCalledTimes(1);
      expect(singleSlot).toHaveBeenCalledWith(TAB_ID, REAL_ID);
      expect(seen).toHaveLength(1);
      expect(seen[0].realSessionId).toBe(REAL_ID);
    });

    it('notifies the SessionIdResolved registry ALONGSIDE the single-slot setter on the resume path', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const seen = captureResolved(h);
      const singleSlot = jest.fn();
      h.adapter.setSessionIdResolvedCallback(singleSlot);

      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
      } as ExecuteQueryResult);

      await h.adapter.resumeSession(
        REAL_ID as SessionId,
        makeSessionConfig({ tabId: TAB_ID }),
      );
      await deliverInit(h, REAL_ID);

      expect(singleSlot).toHaveBeenCalledWith(TAB_ID, REAL_ID);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toEqual(
        expect.objectContaining({ tabId: TAB_ID, realSessionId: REAL_ID }),
      );
    });

    it('does not touch resume metadata when the registry refuses the identity', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      h.sessionLifecycle.bindRealSessionId.mockReturnValue('stale-mismatch');
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
        sessionToken: 'stale-owner',
      } as ExecuteQueryResult);

      await h.adapter.resumeSession(
        REAL_ID as SessionId,
        makeSessionConfig({ tabId: TAB_ID }),
      );
      await deliverInit(h, REAL_ID);

      // The refusal has to be the registry's answer to THIS session's token.
      // Without this, the test still passes if `resumeSession` drops it.
      expect(h.sessionLifecycle.bindRealSessionId).toHaveBeenCalledWith(
        TAB_ID,
        REAL_ID,
        'stale-owner',
      );
      expect(h.metadataStore.touch).not.toHaveBeenCalled();
    });

    // Paired-isolation sibling for the two above: the §0 init-callback blank
    // refusal returns before the notify, so a blank SDK id publishes no rekey
    // signal at all — the reconciliation must never be asked to migrate onto
    // a non-id.
    it('does not notify the SessionIdResolved registry on a blank SDK init id', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const registry = wireFakeRegistry(h);
      const seen = captureResolved(h);

      await startSessionWithPrompt(h, registry);
      await deliverInit(h, '   ');

      expect(seen).toEqual([]);
    });

    // The resume path reaches the same blank id from the same place, and it
    // can run with no tabId at all — so the binding check is not there to stop
    // it. Without its own guard, a blank id touches metadata under '' and
    // resolves the webview to ''.
    it('does not touch metadata or resolve on a blank resume session id', async () => {
      const h = makeAdapter();
      await h.adapter.initialize();
      const seen = captureResolved(h);
      h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
        sdkQuery: createFakeQuery(),
        initialModel: 'claude-sonnet-4-20250514',
        abortController: new AbortController(),
        sessionToken: 'resume-owner',
      } as ExecuteQueryResult);

      await h.adapter.resumeSession(
        REAL_ID as SessionId,
        makeSessionConfig({ tabId: TAB_ID }),
      );
      await deliverInit(h, '   ');

      expect(h.metadataStore.touch).not.toHaveBeenCalled();
      expect(seen).toEqual([]);
    });

    // -----------------------------------------------------------------
    // TASK_2026_580 component 13: the rotation signal. `'rebound'` on the
    // new-chat path is the one place a record's id moves, and the fan-out
    // payload names the id it moved FROM so keyed state can follow it.
    // -----------------------------------------------------------------
    describe('session id rotation signal (TASK_2026_580)', () => {
      const ROTATED_ID = '33333333-3333-4333-8333-333333333333';

      it('carries no previousSessionId on a first bind', async () => {
        const h = makeAdapter();
        await h.adapter.initialize();
        const registry = wireFakeRegistry(h);
        const seen = captureResolved(h);

        await startSessionWithPrompt(h, registry);
        await deliverInit(h, REAL_ID);

        expect(seen).toHaveLength(1);
        expect(seen[0].realSessionId).toBe(REAL_ID);
        expect(seen[0]).not.toHaveProperty('previousSessionId');
        // A fresh query: nothing can be stored under the minted id yet.
        expect(seen[0].isNewSession).toBe(true);
      });

      it('names the id the record moved from when its own query rebinds it', async () => {
        const h = makeAdapter();
        await h.adapter.initialize();
        const registry = wireFakeRegistry(h);
        const seen = captureResolved(h);
        const singleSlot = jest.fn();
        h.adapter.setSessionIdResolvedCallback(singleSlot);

        await startSessionWithPrompt(h, registry);
        await deliverInit(h, REAL_ID);
        // Same callback, same owner token, a new id: the registry rebinds.
        await deliverInit(h, ROTATED_ID);

        expect(h.sessionLifecycle.bindRealSessionId).toHaveLastReturnedWith(
          'rebound',
        );
        expect(seen).toHaveLength(2);
        expect(seen[1]).toEqual(
          expect.objectContaining({
            tabId: TAB_ID,
            realSessionId: ROTATED_ID,
            previousSessionId: REAL_ID,
          }),
        );
        expect(singleSlot).toHaveBeenLastCalledWith(TAB_ID, ROTATED_ID);
        expect(
          h.metadataStore.create.mock.calls.map(([sessionId]) => sessionId),
        ).toEqual([REAL_ID, ROTATED_ID]);
      });

      it('notifies nothing on a stale-mismatch, even though the record held a different id', async () => {
        const h = makeAdapter();
        await h.adapter.initialize();
        const registry = wireFakeRegistry(h);
        const seen = captureResolved(h);

        await startSessionWithPrompt(h, registry);
        const staleCallback = h.streamTransformer.transform.mock.calls[0][0]
          .onSessionIdResolved as unknown as (
          tabId: string | undefined,
          realSessionId: string,
        ) => Promise<void>;
        await deliverInit(h, REAL_ID);

        await startSessionWithPrompt(h, registry);
        await deliverInit(h, ROTATED_ID);
        expect(seen).toHaveLength(2);

        const displacedId = '44444444-4444-4444-8444-444444444444';
        await staleCallback(TAB_ID, displacedId);

        expect(h.sessionLifecycle.bindRealSessionId).toHaveLastReturnedWith(
          'stale-mismatch',
        );
        expect(seen).toHaveLength(2);
        expect(seen.map((payload) => payload.previousSessionId)).toEqual([
          undefined,
          undefined,
        ]);
      });

      it('carries no previousSessionId on a resume that reports a new id', async () => {
        const h = makeAdapter();
        await h.adapter.initialize();
        const registry = wireFakeRegistry(h);
        const seen = captureResolved(h);
        h.sessionLifecycle.executeQuery.mockImplementationOnce(async () => {
          // A resume registers under the id being resumed.
          const sessionToken = registry.register(TAB_ID);
          h.sessionLifecycle.bindRealSessionId(TAB_ID, REAL_ID, sessionToken);
          return {
            sdkQuery: createFakeQuery(),
            initialModel: 'claude-sonnet-4-20250514',
            abortController: new AbortController(),
            sessionToken,
          } as ExecuteQueryResult;
        });

        await h.adapter.resumeSession(
          REAL_ID as SessionId,
          makeSessionConfig({ tabId: TAB_ID }),
        );
        await deliverInit(h, ROTATED_ID);

        expect(h.sessionLifecycle.bindRealSessionId).toHaveLastReturnedWith(
          'rebound',
        );
        expect(seen).toHaveLength(1);
        expect(seen[0].realSessionId).toBe(ROTATED_ID);
        expect(seen[0]).not.toHaveProperty('previousSessionId');
        expect(seen[0]).not.toHaveProperty('isNewSession');
      });

      // Revision 2 regression guard. `bindRefused` is a truthiness check at
      // both call sites; if the resume guard ever became always-truthy, every
      // resume with a tabId would silently skip the touch and both signals.
      it.each(['bound', 'already-bound'] as const)(
        'a resume with a tabId whose bind is %s touches metadata once and fires both signals',
        async (outcome) => {
          const h = makeAdapter();
          await h.adapter.initialize();
          const seen = captureResolved(h);
          const singleSlot = jest.fn();
          h.adapter.setSessionIdResolvedCallback(singleSlot);
          h.sessionLifecycle.bindRealSessionId.mockReturnValue(outcome);
          h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
            sdkQuery: createFakeQuery(),
            initialModel: 'claude-sonnet-4-20250514',
            abortController: new AbortController(),
            sessionToken: 'resume-owner',
            capacityRoute: { kind: 'proxy', providerId: 'openrouter' },
          } as ExecuteQueryResult);

          await h.adapter.resumeSession(
            REAL_ID as SessionId,
            makeSessionConfig({ tabId: TAB_ID }),
          );
          await deliverInit(h, REAL_ID);

          expect(h.sessionLifecycle.bindRealSessionId).toHaveBeenCalledWith(
            TAB_ID,
            REAL_ID,
            'resume-owner',
          );
          expect(h.metadataStore.touch).toHaveBeenCalledTimes(1);
          expect(h.metadataStore.touch).toHaveBeenCalledWith(REAL_ID);
          expect(h.metadataStore.updateProvider).toHaveBeenCalledWith(
            REAL_ID,
            'openrouter',
          );
          expect(singleSlot).toHaveBeenCalledTimes(1);
          expect(singleSlot).toHaveBeenCalledWith(TAB_ID, REAL_ID);
          expect(seen).toHaveLength(1);
          expect(seen[0]).toEqual(
            expect.objectContaining({ tabId: TAB_ID, realSessionId: REAL_ID }),
          );
        },
      );

      it.each(['openrouter', 'anthropic', 'claude-cli'])(
        'emits the resumed session ID when the %s provider write fails',
        async (providerId) => {
          const h = makeAdapter();
          await h.adapter.initialize();
          const failure = new Error('storage unavailable');
          h.metadataStore.updateProvider.mockRejectedValueOnce(failure);
          h.sessionLifecycle.bindRealSessionId.mockReturnValue('bound');
          h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
            sdkQuery: createFakeQuery(),
            initialModel: 'claude',
            abortController: new AbortController(),
            sessionToken: 'resume-owner',
            capacityRoute: { kind: 'proxy', providerId: 'openrouter' },
          } as ExecuteQueryResult);
          const resolved = jest.fn();
          h.adapter.setSessionIdResolvedCallback(resolved);

          await h.adapter.resumeSession(REAL_ID as SessionId, {
            ...makeSessionConfig({ tabId: TAB_ID }),
            ...(providerId !== 'openrouter' && {
              providerProfile: { providerId } as ProviderProfile,
            }),
          });
          await expect(deliverInit(h, REAL_ID)).resolves.toBeUndefined();
          expect(h.metadataStore.updateProvider).toHaveBeenCalledWith(
            REAL_ID,
            providerId,
          );
          expect(resolved).toHaveBeenCalledWith(TAB_ID, REAL_ID);
          expect(h.logger.error).toHaveBeenCalledWith(
            expect.stringContaining(
              'Failed to update resumed session provider',
            ),
            failure,
          );
        },
      );

      describe('readReboundSource', () => {
        type ReboundSourceReader = {
          readReboundSource(
            tabId: string,
            realSessionId: string,
          ): string | undefined;
        };

        it.each([
          ['no record', undefined, undefined],
          [
            'an unbound record',
            { tabId: TAB_ID, realSessionId: null },
            undefined,
          ],
          [
            'a record bound to the same id',
            { tabId: TAB_ID, realSessionId: ROTATED_ID },
            undefined,
          ],
          [
            'a record bound to a different id',
            { tabId: TAB_ID, realSessionId: REAL_ID },
            REAL_ID,
          ],
        ])('answers for %s, and never binds', (_label, record, expected) => {
          const h = makeAdapter();
          h.sessionLifecycle.find.mockReturnValue(
            record as unknown as ReturnType<SessionLifecycleManager['find']>,
          );

          const reader = h.adapter as unknown as ReboundSourceReader;

          expect(reader.readReboundSource(TAB_ID, ROTATED_ID)).toBe(expected);
          expect(h.sessionLifecycle.find).toHaveBeenCalledWith(TAB_ID);
          expect(h.sessionLifecycle.bindRealSessionId).not.toHaveBeenCalled();
        });
      });
    });
  });
});

describe('SdkAgentAdapter client message identity', () => {
  it('forwards clientMessageId to the lifecycle queue options', async () => {
    const h = makeAdapter();
    await h.adapter.sendMessageToSession(
      'identity-session' as SessionId,
      'hello',
      {
        clientMessageId: 'client-id',
        origin: { kind: 'human' },
        admission: 'require-idle',
      },
    );
    expect(h.sessionLifecycle.sendMessage).toHaveBeenCalledWith(
      'identity-session',
      'hello',
      undefined,
      undefined,
      {
        clientMessageId: 'client-id',
        origin: { kind: 'human' },
        admission: 'require-idle',
      },
    );
  });
});

describe('SdkAgentAdapter account selection on live and relaunched runs (B15)', () => {
  const PROFILE_A = '11111111-1111-4111-8111-111111111111';
  const PROFILE_B = '22222222-2222-4222-8222-222222222222';
  const FINGERPRINT = 'f'.repeat(64);
  const LIVE_BINDING = {
    provider: 'claude' as const,
    routeFingerprint: FINGERPRINT,
    routeRevision: 0,
    authEpoch: 0,
  };
  const STORED = {
    version: 1,
    provider: 'claude',
    profileId: PROFILE_A,
    routeRevision: 0,
    routeFingerprint: FINGERPRINT,
    authEpoch: 0,
    runId: '33333333-3333-4333-8333-333333333333',
    identity: { kind: 'known', ownerKey: 'b'.repeat(64) },
  };

  function liveRecord(
    query: ReturnType<typeof createFakeQuery>,
    accountBinding?: typeof LIVE_BINDING,
  ) {
    return {
      token: 'record-token-live',
      tabId: 'sess-live',
      realSessionId: 'sess-live',
      query,
      config: {} as AISessionConfig,
      abortController: new AbortController(),
      messageQueue: [],
      awaitingEcho: null,
      currentTurnClientMessageId: null,
      interruptRetirement: null,
      interruptAwaitingResultYieldSequence: null,
      resolveNext: null,
      turnInFlight: false,
      activityHold: null,
      currentModel: 'claude-sonnet-4-20250514',
      permissionLevel: 'ask' as const,
      lastActivityAt: 0,
      usageCostSource: 'reported' as const,
      accountingAuthEnv: {} as AuthEnv,
      capacityRoute: { kind: 'proxy' as const, providerId: 'anthropic' },
      ...(accountBinding ? { accountBinding } : {}),
    };
  }

  async function liveHarness(accountBinding?: typeof LIVE_BINDING) {
    const h = makeAdapter();
    await h.adapter.initialize();
    const query = createFakeQuery();
    h.sessionLifecycle.find.mockReturnValue(liveRecord(query, accountBinding));
    h.metadataStore.get.mockResolvedValue({ accountBinding: STORED } as never);
    return { h, query };
  }

  const resume = (
    h: ReturnType<typeof makeAdapter>,
    accountSelection?: ProviderAccountSelection,
  ) =>
    h.adapter.resumeSession(
      'sess-live' as SessionId,
      {
        tabId: 'tab-live',
        ...(accountSelection ? { accountSelection } : {}),
      } as AISessionConfig & { tabId: string },
    );

  it.each<[string, ProviderAccountSelection | undefined]>([
    ['absent', undefined],
    ['omitted', { kind: 'omitted' }],
    ['the same profile', { kind: 'named', profileId: PROFILE_A }],
  ])(
    'a live named session with %s selection continues on its owner without a new run',
    async (_label, selection) => {
      const { h, query } = await liveHarness(LIVE_BINDING);
      await expect(resume(h, selection)).resolves.toBeDefined();
      expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
      expect(h.streamTransformer.transform).toHaveBeenCalledTimes(1);
      expect(h.streamTransformer.transform.mock.calls[0][0].sdkQuery).toBe(
        query,
      );
    },
  );

  it.each<[string, ProviderAccountSelection]>([
    ['a different profile', { kind: 'named', profileId: PROFILE_B }],
    ['ambient', { kind: 'ambient' }],
  ])(
    'a live named session refuses %s with conflict and keeps the run',
    async (_label, selection) => {
      const { h } = await liveHarness(LIVE_BINDING);
      await expect(resume(h, selection)).rejects.toMatchObject({
        code: 'conflict',
      });
      expect(h.sessionLifecycle.executeQuery).not.toHaveBeenCalled();
      expect(h.streamTransformer.transform).not.toHaveBeenCalled();
    },
  );

  it('a live named session whose stored binding names another route refuses invalid-bound', async () => {
    const { h } = await liveHarness(LIVE_BINDING);
    h.metadataStore.get.mockResolvedValue({
      accountBinding: { ...STORED, routeFingerprint: 'e'.repeat(64) },
    } as never);
    await expect(
      resume(h, { kind: 'named', profileId: PROFILE_A }),
    ).rejects.toMatchObject({ code: 'invalid-bound' });
    expect(h.streamTransformer.transform).not.toHaveBeenCalled();
  });

  it('a live ambient session refuses an explicit named selection with conflict', async () => {
    const { h } = await liveHarness();
    await expect(
      resume(h, { kind: 'named', profileId: PROFILE_A }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(h.streamTransformer.transform).not.toHaveBeenCalled();
  });

  it.each<[string, ProviderAccountSelection | undefined]>([
    ['absent', undefined],
    ['ambient', { kind: 'ambient' }],
  ])(
    'a live ambient session with %s selection keeps the existing path and reads no binding',
    async (_label, selection) => {
      const { h } = await liveHarness();
      await expect(resume(h, selection)).resolves.toBeDefined();
      expect(h.streamTransformer.transform).toHaveBeenCalledTimes(1);
      expect(h.metadataStore.get).not.toHaveBeenCalled();
    },
  );

  it('an inactive named resume hands the selection and resume id to one executor run', async () => {
    const h = makeAdapter();
    await h.adapter.initialize();
    h.sessionLifecycle.find.mockReturnValue(undefined);
    h.sessionLifecycle.executeQuery.mockResolvedValueOnce({
      sdkQuery: createFakeQuery(),
      initialModel: 'claude-sonnet-4-20250514',
      abortController: new AbortController(),
    } as ExecuteQueryResult);
    const accountSelection = { kind: 'named' as const, profileId: PROFILE_A };
    await resume(h, accountSelection);
    expect(h.sessionLifecycle.executeQuery).toHaveBeenCalledTimes(1);
    const input = h.sessionLifecycle.executeQuery.mock.calls[0][0];
    expect(input.resumeSessionId).toBe('sess-live');
    expect(input.sessionConfig).toMatchObject({ accountSelection });
  });

  function slashHarness() {
    const h = makeAdapter();
    h.sessionLifecycle.executeSlashCommandQuery.mockResolvedValue({
      sdkQuery: createFakeQuery(),
      initialModel: 'claude',
      abortController: new AbortController(),
    } as ExecuteQueryResult);
    return h;
  }

  it('checks a handoff guard after metadata preparation and before ending the live query', async () => {
    const h = slashHarness();
    await h.adapter.initialize();
    const sessionId = 'sess-1' as SessionId;
    const endSessionIfTokenMatches = jest.fn();
    const executeQuery = jest.fn();
    const lifecycle = Object.assign(
      Object.create(SessionLifecycleManager.prototype),
      {
        logger: h.logger,
        _registry: { find: () => ({ realSessionId: sessionId }) },
        _control: { endSessionIfTokenMatches },
        _queryExecutor: { executeQuery },
      },
    ) as SessionLifecycleManager;
    h.sessionLifecycle.executeSlashCommandQuery.mockImplementation(
      lifecycle.executeSlashCommandQuery.bind(lifecycle),
    );
    const message = 'Work is still running: task-a. Nothing was closed.';
    let workStarted = false;
    const readQueryReplacementBlocker = () =>
      workStarted ? message : undefined;
    expect(readQueryReplacementBlocker()).toBeUndefined();
    h.metadataStore.get.mockImplementationOnce(async () => {
      await Promise.resolve();
      workStarted = true;
      return null;
    });

    await expect(
      h.adapter.executeSlashCommand(sessionId, '/session-handoff', {
        readQueryReplacementBlocker,
      }),
    ).rejects.toThrow(message);

    expect(endSessionIfTokenMatches).not.toHaveBeenCalled();
    expect(executeQuery).not.toHaveBeenCalled();
    expect(h.streamTransformer.transform).not.toHaveBeenCalled();
  });

  it('refuses slash relaunch while the CLI owns a native root turn', async () => {
    const h = slashHarness();
    await h.adapter.initialize();
    const endSessionIfTokenMatches = jest.fn();
    const executeQuery = jest.fn();
    const lifecycle = Object.assign(
      Object.create(SessionLifecycleManager.prototype),
      {
        logger: h.logger,
        _registry: {
          find: () => ({
            realSessionId: 'sess-1',
            rootSessionState: 'running',
          }),
        },
        _control: { endSessionIfTokenMatches },
        _queryExecutor: { executeQuery },
      },
    ) as SessionLifecycleManager;
    h.sessionLifecycle.executeSlashCommandQuery.mockImplementation(
      lifecycle.executeSlashCommandQuery.bind(lifecycle),
    );

    await expect(
      h.adapter.executeSlashCommand('sess-1' as SessionId, '/compact', {}),
    ).rejects.toThrow('The session is busy');
    expect(endSessionIfTokenMatches).not.toHaveBeenCalled();
    expect(executeQuery).not.toHaveBeenCalled();
  });

  it('a named slash relaunch runs the named lifecycle with the resolved selection', async () => {
    const h = slashHarness();
    await h.adapter.initialize();
    const accountSelection = { kind: 'named' as const, profileId: PROFILE_A };
    await expect(
      h.adapter.executeSlashCommand('sess-1' as SessionId, '/compact', {
        sessionConfig: { projectPath: '/fake/workspace' } as AISessionConfig,
        accountSelection,
      }),
    ).resolves.toBeDefined();
    const options =
      h.sessionLifecycle.executeSlashCommandQuery.mock.calls[0][2];
    expect(options.sessionConfig).toEqual({
      projectPath: '/fake/workspace',
      accountSelection,
    });
  });

  it.each<[string, ProviderAccountSelection | undefined]>([
    ['absent', undefined],
    ['ambient', { kind: 'ambient' }],
  ])(
    'an ambient slash relaunch (%s) passes its session config unchanged',
    async (_label, accountSelection) => {
      const h = slashHarness();
      await h.adapter.initialize();
      const sessionConfig = {
        projectPath: '/fake/workspace',
      } as AISessionConfig;
      await h.adapter.executeSlashCommand('sess-1' as SessionId, '/compact', {
        sessionConfig,
        ...(accountSelection ? { accountSelection } : {}),
      });
      const options =
        h.sessionLifecycle.executeSlashCommandQuery.mock.calls[0][2];
      expect(options.sessionConfig).toBe(sessionConfig);
    },
  );
});

describe('SdkAgentAdapter peer notice capabilities', () => {
  it('reports batchesPeerNotices, isTurnQueued, and peerNoticeKey from the live record', () => {
    const h = makeAdapter();
    const tabId = 'tab-peer' as SessionId;
    const realId = '11111111-1111-4111-8111-111111111111' as SessionId;
    const hook = () => 'rendered';

    expect(h.adapter.batchesPeerNotices(tabId)).toBe(false);
    expect(h.adapter.isTurnQueued(tabId, hook)).toBe(false);
    expect(h.adapter.peerNoticeKey(tabId)).toBe(tabId);

    const record = {
      tabId,
      realSessionId: realId,
      messageQueue: [{ renderAtDelivery: hook }],
    } as unknown as ReturnType<SessionLifecycleManager['find']>;
    h.sessionLifecycle.find.mockImplementation((id) =>
      id === tabId || id === realId ? record : undefined,
    );

    expect(h.adapter.batchesPeerNotices(tabId)).toBe(true);
    expect(h.adapter.batchesPeerNotices(realId)).toBe(true);
    expect(h.adapter.isTurnQueued(tabId, hook)).toBe(true);
    expect(h.adapter.isTurnQueued(tabId, () => 'other')).toBe(false);
    expect(h.adapter.peerNoticeKey(tabId)).toBe(realId);
    expect(h.adapter.peerNoticeKey(realId)).toBe(realId);
  });
});
