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

import type { RemoteQueryBinding } from '@ptah-extension/agent-sdk';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type {
  AgentSessionResumeConfig,
  AgentSessionStartConfig,
  EffortLevel,
  PermissionLevel,
  SessionId,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { createMockModelSettings } from '../../../test-utils/mock-settings';
import {
  ChatSessionService,
  type WorkerTurnOpenParams,
} from './chat-session.service';
import {
  LIVE_TURN_SETTINGS_TIMEOUT_MS,
  requireTurnSettings,
} from './live-turn-settings';
import { SessionMcpStatusRegistry } from './session-mcp-status.registry';

const ROOT = mkdtempSync(join(tmpdir(), 'ptah-worker-turn-'));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const WORKSPACE = join(ROOT, 'project');
mkdirSync(WORKSPACE, { recursive: true });
const TAB = '5b0f6c2e-1d7a-4f3b-8e9c-a1b2c3d4e5f6';
const SESSION = '0d4c3f0e-6a51-4c55-9a8e-2d3f8c1b7a10' as SessionId;
const MODEL = 'claude-opus-5-6';
const BINDING = { hooks: {} } as RemoteQueryBinding;
const MODES: PermissionLevel[] = ['ask', 'auto-edit', 'plan', 'yolo'];

type Config = AgentSessionStartConfig | AgentSessionResumeConfig;
interface FakeRecord {
  query: object;
  ending?: boolean;
  currentModel?: string;
  currentEffort?: EffortLevel;
  permissionLevel?: PermissionLevel;
}

async function* emptyStream() {
  // yields nothing
}

/** The saved level is Full Auto everywhere, so a fallback to it is visible. */
function harness(
  options: {
    /** A provider profile that replaces the requested model at launch. */
    profileModel?: string;
    providerId?: string;
    /** A child limit that narrows the level at launch. */
    narrowTo?: PermissionLevel;
  } = {},
) {
  const logger = createMockLogger();
  const records = new Map<string, FakeRecord>();
  const configs: Config[] = [];
  const find = jest.fn((id: string) => records.get(id));
  const register = async (config: Config) => {
    configs.push(config);
    records.set(TAB, {
      query: {},
      currentModel: config.providerProfile?.model ?? config.model,
      currentEffort: config.effort,
      permissionLevel: options.narrowTo ?? config.permissionLevel,
    });
    return emptyStream();
  };
  const adapter = {
    startChatSession: jest.fn(register),
    resumeSession: jest.fn((_id: SessionId, config: AgentSessionResumeConfig) =>
      register(config),
    ),
    sendMessageToSession: jest.fn(),
    setSessionModel: jest.fn(async (_id: SessionId, model: string) => {
      const record = records.get(TAB);
      if (record) record.currentModel = model;
    }),
    setSessionEffort: jest.fn().mockResolvedValue(undefined),
    isSessionActive: jest.fn((id: string) => records.has(id)),
    interruptSession: jest.fn(async (id: string) => {
      records.delete(id);
    }),
  };
  const streamBroadcaster = {
    streamEventsToWebview: jest.fn(),
    isStreaming: jest.fn((id: string) => records.has(id)),
  };
  const outputStyleActivation = {
    resolveSessionFields: jest.fn().mockResolvedValue({}),
    resolveVisualReports: jest.fn(() => ({
      enabled: false,
      selectedStyleName: null,
    })),
  };
  const driverLock = createFakeDriverLockCoordinator();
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
      get: jest.fn().mockResolvedValue(null),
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
      resolveProviderProfileForWorkspace: jest.fn(
        async (_path: string, model: string) => ({
          providerId: 'anthropic',
          model: options.profileModel ?? model,
        }),
      ),
    } as never,
    outputStyleActivation as never,
    new SessionMcpStatusRegistry(),
    { register: jest.fn().mockReturnValue(() => undefined) } as never,
    { register: jest.fn().mockReturnValue(() => undefined) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      resolveActiveAuthForPath: () => ({
        authMethod: 'apiKey',
        providerId: options.providerId ?? 'anthropic',
      }),
    } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    driverLock as never,
    undefined,
    null,
    undefined,
    undefined,
    { find } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { getPermissionLevel: () => 'yolo' } as never,
  );
  const stop = new AbortController();
  const open = (over: Partial<WorkerTurnOpenParams> = {}) =>
    service.openWorkerTurn({
      tabId: TAB,
      sessionId: null,
      workspacePath: WORKSPACE,
      settings: { mode: 'ask', model: MODEL, effort: 'max' },
      binding: BINDING,
      signal: stop.signal,
      ...over,
    });
  return {
    service,
    records,
    configs,
    adapter,
    driverLock,
    streamBroadcaster,
    stop,
    open,
  };
}

/** The binding travels under a private symbol key. */
function bindingsOf(config: object): unknown[] {
  return Object.getOwnPropertySymbols(config).map((key) =>
    Reflect.get(config, key),
  );
}

describe('ChatSessionService.openWorkerTurn', () => {
  describe.each([
    ['a new session', null],
    ['an existing session', SESSION],
  ])('%s', (_name, sessionId) => {
    it.each(MODES)('starts at exactly %s and sends nothing', async (mode) => {
      const h = harness();
      await h.open({
        sessionId,
        settings: { mode, model: MODEL, effort: 'max' },
      });
      expect(h.configs).toHaveLength(1);
      expect(h.configs[0]).toMatchObject({
        tabId: TAB,
        model: MODEL,
        effort: 'max',
        permissionLevel: mode,
      });
      expect(bindingsOf(h.configs[0])).toContain(BINDING);
      // A resolver would let a saved or kept level replace the turn's level.
      expect(h.configs[0]).not.toHaveProperty('resolvePermissionLevel');
      expect(h.configs[0].prompt || undefined).toBeUndefined();
      expect(h.adapter.sendMessageToSession).not.toHaveBeenCalled();
      expect(h.streamBroadcaster.streamEventsToWebview).toHaveBeenCalledTimes(
        1,
      );
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    });

    it('sends no effort for a model without tiers', async () => {
      const h = harness();
      await h.open({
        sessionId,
        settings: { mode: 'ask', model: MODEL, effort: null },
      });
      expect(h.configs[0].effort).toBeUndefined();
      expect(h.adapter.setSessionEffort).not.toHaveBeenCalled();
    });

    it('applies the requested model over a provider profile', async () => {
      const h = harness({ profileModel: 'other-model' });
      await h.open({ sessionId });
      expect(h.records.get(TAB)?.currentModel).toBe(MODEL);
    });

    it.each(['setSessionModel', 'setSessionEffort'] as const)(
      'discards the query when %s fails',
      async (setter) => {
        const h = harness();
        h.adapter[setter].mockRejectedValue(new Error('refused'));
        await expect(h.open({ sessionId })).rejects.toThrow('refused');
        expect(h.records.has(TAB)).toBe(false);
      },
    );

    it('discards a query whose model did not change', async () => {
      const h = harness({ profileModel: 'other-model' });
      h.adapter.setSessionModel.mockResolvedValue(undefined);
      await expect(h.open({ sessionId })).rejects.toThrow('settings');
      expect(h.records.has(TAB)).toBe(false);
    });

    it('discards a query that a child limit narrowed', async () => {
      const h = harness({ narrowTo: 'ask' });
      await expect(
        h.open({
          sessionId,
          settings: { mode: 'yolo', model: MODEL, effort: 'max' },
        }),
      ).rejects.toThrow('settings');
      expect(h.records.has(TAB)).toBe(false);
    });

    it('discards a query that a stop overtook', async () => {
      const h = harness();
      h.adapter.setSessionModel.mockImplementation(async () => h.stop.abort());
      await expect(h.open({ sessionId })).rejects.toThrow('stopped');
      expect(h.records.has(TAB)).toBe(false);
    });

    it('starts nothing after a stop, off the SDK or in a closed folder', async () => {
      const native = harness({ providerId: 'openai-codex' });
      await expect(native.open({ sessionId })).rejects.toThrow('claude-sdk');
      const closed = harness();
      await expect(
        closed.open({ sessionId, workspacePath: join(ROOT, 'other') }),
      ).rejects.toThrow('Access denied');
      const stopped = harness();
      stopped.stop.abort();
      await expect(stopped.open({ sessionId })).rejects.toThrow('stopped');
      for (const h of [native, closed, stopped]) {
        expect(h.configs).toHaveLength(0);
        expect(h.adapter.interruptSession).not.toHaveBeenCalled();
      }
    });
  });

  it('refuses a session that another query runs, and leaves that query', async () => {
    const h = harness();
    h.records.set(SESSION, { query: {} });
    await expect(h.open({ sessionId: SESSION })).rejects.toThrow('already');
    expect(h.records.has(SESSION)).toBe(true);
    expect(h.configs).toHaveLength(0);
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
  });

  it('waits for the teardown of the previous query', async () => {
    const h = harness();
    h.records.set(SESSION, { query: {}, ending: true });
    const opened = h.open({ sessionId: SESSION });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(h.configs).toHaveLength(0);
    h.records.delete(SESSION);
    await opened;
    expect(h.configs).toHaveLength(1);
  });

  it('ignores a level that an earlier restart of the session kept', async () => {
    const h = harness();
    Reflect.set(
      h.service,
      'restartLevels',
      new Map([[SESSION, { tabId: TAB, level: 'plan', explicit: true }]]),
    );
    await h.open({
      sessionId: SESSION,
      settings: { mode: 'auto-edit', model: MODEL, effort: 'max' },
    });
    expect(h.configs[0].permissionLevel).toBe('auto-edit');
  });
});

describe('requireTurnSettings', () => {
  afterEach(() => jest.useRealTimers());

  it.each(['model', 'effort'])('rejects a hung %s change', async (hung) => {
    jest.useFakeTimers();
    const call = (what: string) => async () => {
      if (what === hung) await new Promise(() => undefined);
    };
    const run = requireTurnSettings(
      { setSessionModel: call('model'), setSessionEffort: call('effort') },
      SESSION,
      { model: MODEL, effort: 'high' },
    );
    const settled = expect(run).rejects.toThrow(`Applying the ${hung}`);
    await jest.advanceTimersByTimeAsync(LIVE_TURN_SETTINGS_TIMEOUT_MS);
    await settled;
    expect(jest.getTimerCount()).toBe(0);
  });
});

it('preserves the typed account refusal when continuing a worker session', async () => {
  const h = harness();
  const refusal = {
    code: 'named-unavailable',
    summary:
      'Remote chat cannot use a named Claude account yet. Choose Existing Claude login.',
  };
  h.adapter.resumeSession.mockRejectedValueOnce(refusal);
  await expect(h.open({ sessionId: SESSION })).rejects.toEqual(refusal);
});
