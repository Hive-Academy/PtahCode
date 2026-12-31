import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/**
 * ChatSessionService / ChatSlashCommandRouterService — every chat session is
 * pinned to its own workspace's provider (TASK_PROVIDER_SCOPE follow-up).
 *
 * `chat:start`, the `chat:continue` resume and the slash-command relaunch all
 * take their provider profile from
 * `WorkspaceProviderProfileResolver.resolveProviderProfileForWorkspace`, which
 * builds a snapshot for workspaces with AND without an override of their own,
 * and throws `AuthRequiredError` instead of letting the session ride a shared
 * auth env configured for a different provider. These specs pin the chat
 * layer's half: the profile reaches the adapter (→ `authEnvOverride`), and a
 * refusal surfaces as AUTH_REQUIRED without starting anything.
 */

import 'reflect-metadata';
import { PI_CHILD_SAVED_ONLY } from '@ptah-extension/cli-agent-runtime';

// `ChatSessionService` imports `@ptah-extension/cli-agent-runtime`, whose barrel
// transitively pulls `@ptah-extension/workspace-intelligence` (top-level
// `import.meta.url`, which ts-jest's CJS transform cannot parse). Stub it.
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  ProjectType: {},
  Framework: {},
  MonorepoType: {},
  FileType: {},
  recognisedSourceExtensions: () => ['.ts'],
  supportedLanguagesFor: () => ['typescript'],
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

import type {
  Logger,
  ConfigManager,
  SentryService,
  SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type {
  IAgentAdapter,
  ProviderProfile,
  SessionId,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { ModelSettings } from '@ptah-extension/settings-core';
import {
  SlashCommandInterceptor,
  AuthRequiredError,
  SessionIdResolvedCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import { SpaceStateService } from '@ptah-extension/vscode-lm-tools';

import { createMockModelSettings } from '../../../test-utils/mock-settings';
import { ChatContinueParamsSchema } from '../../handlers/chat-rpc.schema';
import { ChatSessionService } from './chat-session.service';
import { ChatSlashCommandRouterService } from './chat-slash-command-router.service';
import { SessionMcpStatusRegistry } from './session-mcp-status.registry';

const TEST_ROOT = mkdtempSync(join(tmpdir(), 'ptah-policy-fixture-'));
afterAll(() => rmSync(TEST_ROOT, { recursive: true, force: true }));
mkdirSync(join(TEST_ROOT, 'no-override-workspace'), { recursive: true });
const OPEN_FOLDER = `${TEST_ROOT}/no-override-workspace`;
const SESSION_ID = 'b5399ba8-e06d-417c-bac4-aba5add0555c' as SessionId;
const TAB_ID = 'f69cb197-0798-40bc-ac0c-6f7591e0a894';

/** The global/app snapshot a workspace without an override resolves to. */
const GLOBAL_SNAPSHOT: ProviderProfile = {
  providerId: 'z-ai',
  authEnv: {
    ANTHROPIC_BASE_URL: 'https://api.kimi.ai/coding/',
    ANTHROPIC_AUTH_TOKEN: 'ms-key',
    ANTHROPIC_API_KEY: '',
  },
  model: 'kimi-k2.5',
};

const REFUSAL = new AuthRequiredError(
  'Cannot start this session: Kimi Code is not ready for this workspace, and the active connection uses a different provider.',
  { providerId: 'z-ai' },
);

function emptyStream(): AsyncIterable<never> {
  return (async function* () {
    /* no events */
  })();
}

interface Harness {
  resolvedEvents: SessionIdResolvedCallbackRegistry;
  isMcpServerRunning: jest.Mock;
  getPort: jest.Mock;
  ensureRegisteredForSubagents: jest.Mock;
  sendMessageToSession: jest.Mock;
  handleContinue: jest.Mock;
  service: ChatSessionService;
  metadataGet: jest.Mock;
  resolve: jest.Mock;
  startChatSession: jest.Mock;
  resumeSession: jest.Mock;
  executeSlashCommand: jest.Mock;
  resolveStoredModel: jest.Mock;
  storedModel: jest.Mock;
}

function makeHarness(resolve: jest.Mock): Harness {
  const resolvedEvents = new SessionIdResolvedCallbackRegistry(
    createMockLogger() as unknown as Logger,
  );
  const sendMessageToSession = jest.fn().mockResolvedValue(undefined);
  const handleContinue = jest
    .fn()
    .mockResolvedValue({ error: '__NOT_PTAH_CLI__' });
  const noop = jest.fn();
  const metadataGet = jest.fn().mockResolvedValue(null);
  const startChatSession = jest.fn().mockResolvedValue(emptyStream());
  const resumeSession = jest.fn().mockResolvedValue(emptyStream());
  const executeSlashCommand = jest.fn().mockResolvedValue(emptyStream());
  const sdkAdapter = {
    startChatSession,
    resumeSession,
    executeSlashCommand,
    isSessionActive: jest.fn().mockReturnValue(false),
    sendMessageToSession,
    endSession: jest.fn(),
    interruptSession: jest.fn().mockResolvedValue(undefined),
    interruptCurrentTurn: jest.fn().mockResolvedValue(true),
  } as unknown as IAgentAdapter;
  const resolveStoredModel = jest.fn(
    (_path: string, model: string) => model || 'default',
  );
  const resolver = {
    resolveStoredModel,
    resolveProviderProfileForWorkspace: resolve,
  } as never;
  const modelSettings = createMockModelSettings();
  const isMcpServerRunning = jest.fn().mockReturnValue(false);
  const getPort = jest.fn().mockReturnValue(0);
  const ensureRegisteredForSubagents = jest
    .fn()
    .mockResolvedValue({ registered: true });
  const sdkContext = {
    isMcpServerRunning,
    resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(undefined),
    resolvePluginPaths: jest.fn().mockReturnValue([]),
  } as never;
  const streamBroadcaster = {
    streamEventsToWebview: jest.fn(),
    isStreaming: jest.fn().mockReturnValue(false),
  } as never;

  const router = new ChatSlashCommandRouterService(
    createMockLogger() as unknown as Logger,
    { broadcastMessage: noop } as never,
    modelSettings as unknown as ModelSettings,
    sdkAdapter,
    {
      intercept: jest
        .fn()
        .mockReturnValue({ action: 'new-query', rawCommand: '/compact' }),
    } as never,
    sdkContext,
    streamBroadcaster,
    resolver,
  );
  type RouteArgs = Parameters<
    ChatSlashCommandRouterService['routeFollowUpSlashCommand']
  >;

  const service = new ChatSessionService(
    createMockLogger() as unknown as Logger,
    { broadcastMessage: noop } as never,
    {
      get: noop,
      getWithDefault: jest.fn().mockReturnValue(false),
    } as unknown as ConfigManager,
    sdkAdapter,
    { captureException: jest.fn() } as unknown as SentryService,
    {
      getPort,
      ensureRegisteredForSubagents,
    } as never,
    {
      resolveSessionFolder: jest.fn().mockResolvedValue(OPEN_FOLDER),
      readForResume: jest.fn().mockResolvedValue({
        resolvedWorkspacePath: OPEN_FOLDER,
        events: [],
        stats: null,
      }),
    } as never,
    {
      restoreResumableBySession: jest.fn().mockReturnValue(0),
      hydrateResumeState: jest.fn().mockReturnValue(0),
      isResumeStateHydrated: jest.fn().mockReturnValue(true),
      getInterruptedBySession: jest.fn().mockReturnValue([]),
      registerFromHistoryEvents: jest.fn().mockReturnValue(0),
      getResumableBySession: jest.fn().mockReturnValue([]),
    } as unknown as SubagentRegistryService,
    {
      intercept: jest.fn().mockReturnValue({ action: 'passthrough' }),
    } as never,
    {
      get: metadataGet,
      withCodexStartLineage: (
        _roots: readonly string[],
        start: () => unknown,
      ) => start(),
      getCliSessionsForRestore: jest.fn().mockResolvedValue([]),
      saveResumeState: jest.fn().mockResolvedValue(undefined),
    } as never,
    createMockWorkspaceProvider({
      folders: [OPEN_FOLDER],
    }) as unknown as IWorkspaceProvider,
    {
      type: 'cli',
      extensionPath: '/tmp/ptah-app',
      globalStoragePath: '/tmp/ptah-storage',
      workspaceStoragePath: '/tmp/ptah-workspace-storage',
    } as never,
    sdkContext,
    {
      handleContinue,
    } as never,
    streamBroadcaster,
    {
      injectInterruptedAgentsContext: jest
        .fn()
        .mockImplementation(async (prompt: string) => ({
          prompt,
          injected: false,
          commit: async () => undefined,
          release: () => undefined,
        })),
    } as never,
    // Plain prompts pass through; a slash prompt is routed for real.
    {
      routeFollowUpSlashCommand: (...args: RouteArgs) =>
        args[0].startsWith('/')
          ? router.routeFollowUpSlashCommand(...args)
          : Promise.resolve(null),
    } as never,
    modelSettings as unknown as ModelSettings,
    {
      getProviderKey: jest.fn().mockResolvedValue(null),
      setProviderKey: jest.fn().mockResolvedValue(undefined),
      deleteProviderKey: jest.fn().mockResolvedValue(undefined),
    } as never,
    resolver,
    {
      resolveSessionFields: jest.fn().mockResolvedValue({}),
      resolveVisualReports: () => ({ enabled: false, selectedStyleName: null }),
    } as never,
    new SessionMcpStatusRegistry(),
    { register: jest.fn().mockReturnValue(() => undefined) } as never,
    { register: jest.fn().mockReturnValue(() => undefined) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    resolvedEvents,
    createFakeDriverLockCoordinator(),
  );

  return {
    resolvedEvents,
    isMcpServerRunning,
    getPort,
    ensureRegisteredForSubagents,
    sendMessageToSession,
    handleContinue,
    service,
    metadataGet,
    resolve,
    startChatSession,
    resumeSession,
    executeSlashCommand,
    resolveStoredModel,
    storedModel: modelSettings.selectedModel.get,
  };
}

describe('chat:resume stored provider', () => {
  it('returns metadata identity and leaves old sessions unknown', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));
    // resumeSession reads metadata twice (account gate, then identity), so
    // stub per call rather than per read.
    h.metadataGet.mockResolvedValue({ providerId: 'openrouter' });
    const params = {
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: OPEN_FOLDER,
    };
    expect((await h.service.resumeSession(params)).providerId).toBe(
      'openrouter',
    );
    h.metadataGet.mockResolvedValue(null);
    expect((await h.service.resumeSession(params)).providerId).toBeUndefined();
  });
});

const continueParams = (prompt: string) => ({
  prompt,
  sessionId: SESSION_ID,
  tabId: TAB_ID,
  workspacePath: OPEN_FOLDER,
});

describe('Space snapshot admission', () => {
  const spaceInstanceId = 'space-instance';
  const before = {
    space: { title: 'Desk', origin: 'https://app.example' },
    path: '/home',
    title: 'Home',
    selection: [],
  };
  const snapshot = {
    ...before,
    path: '/records',
    selection: [{ type: 'record', id: '1', label: 'First' }],
  };

  it('publishes the snapshot when the adapter admits the same prompt', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));
    const spaceState = new SpaceStateService(async () => true);
    spaceState.bindSession(TAB_ID, spaceInstanceId, before);
    Object.assign(h.service, { spaceState });
    h.sendMessageToSession.mockImplementationOnce(
      async (
        ...[, prompt, options]: Parameters<
          IAgentAdapter['sendMessageToSession']
        >
      ) => {
        expect(spaceState.snapshotFor(TAB_ID)).toEqual(before);
        expect(prompt).toBe('Open the selected record');
        expect(options?.checkBeforeDispatch).toEqual(expect.any(Function));
        options?.checkBeforeDispatch?.();
        expect(spaceState.snapshotFor(TAB_ID)).toEqual(snapshot);
        expect(spaceState.instanceFor(SESSION_ID)).toBe(spaceInstanceId);
        expect(spaceState.snapshotFor(SESSION_ID)).toEqual(snapshot);
      },
    );

    await expect(
      h.service.continueSession({
        ...continueParams('Open the selected record'),
        admission: 'require-idle',
        spaceTurn: { spaceInstanceId, snapshot },
      }),
    ).resolves.toMatchObject({ success: true });
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('binds a newly minted provider session ID before its first dispatch and revokes aliases on close', () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));
    const spaceState = new SpaceStateService(async () => true);
    spaceState.bindSession(TAB_ID, spaceInstanceId, before);
    Object.assign(h.service, { spaceState });
    const commit = h.service['spaceSnapshotAtDispatch'](TAB_ID, {
      spaceInstanceId,
      snapshot,
    });
    h.resolvedEvents.notifyAll({
      tabId: TAB_ID,
      realSessionId: SESSION_ID,
      isNewSession: true,
      timestamp: Date.now(),
    });
    expect(spaceState.instanceFor(SESSION_ID)).toBe(spaceInstanceId);
    expect(spaceState.snapshotFor(SESSION_ID)).toEqual(before);
    commit?.();
    expect(spaceState.snapshotFor(SESSION_ID)).toEqual(snapshot);
    spaceState.unbindInstance(spaceInstanceId);
    expect(spaceState.instanceFor(TAB_ID)).toBeUndefined();
    expect(spaceState.instanceFor(SESSION_ID)).toBeUndefined();
  });

  it('leaves the previous snapshot in place when the adapter refuses dispatch', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));
    const spaceState = new SpaceStateService(async () => true);
    spaceState.bindSession(TAB_ID, spaceInstanceId, before);
    Object.assign(h.service, { spaceState });
    h.sendMessageToSession.mockRejectedValueOnce(new Error('Turn in flight'));

    await expect(
      h.service.continueSession({
        ...continueParams('Open the selected record'),
        admission: 'require-idle',
        spaceTurn: { spaceInstanceId, snapshot },
      }),
    ).resolves.toMatchObject({ success: false });
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(spaceState.snapshotFor(TAB_ID)).toEqual(before);
  });
});

describe('chat:continue prompt identity', () => {
  const clientMessageId = 'msg_123_Ab-9';

  it.each([undefined, 'a', clientMessageId, 'a'.repeat(64)])(
    'accepts an optional valid client id: %s',
    (id) => {
      const parsed = ChatContinueParamsSchema.parse({
        ...continueParams('More'),
        clientMessageId: id,
      });
      expect(parsed.clientMessageId).toBe(id);
    },
  );

  it.each(['', 'a'.repeat(65), 'with space', 'a.b', 'é', null, 123])(
    'rejects an invalid client id: %s',
    (id) => {
      expect(
        ChatContinueParamsSchema.safeParse({
          ...continueParams('More'),
          clientMessageId: id,
        }).success,
      ).toBe(false);
    },
  );

  it.each([undefined, clientMessageId])(
    'forwards the client id and acknowledges queue admission: %s',
    async (id) => {
      const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));
      const result = await h.service.continueSession({
        ...continueParams('More'),
        clientMessageId: id,
      });
      expect(h.sendMessageToSession).toHaveBeenCalledWith(SESSION_ID, 'More', {
        files: [],
        images: [],
        clientMessageId: id,
      });
      expect(result).toEqual({
        success: true,
        sessionId: SESSION_ID,
        enqueued: true,
      });
    },
  );

  it('does not acknowledge queue admission for a routed slash command', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));
    const result = await h.service.continueSession({
      ...continueParams('/compact'),
      clientMessageId,
    });
    expect(result.success).toBe(true);
    expect(result).not.toHaveProperty('enqueued');
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('does not acknowledge queue admission for a Ptah CLI continuation', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));
    h.handleContinue.mockResolvedValue({
      success: true,
      sessionId: SESSION_ID,
    });
    const result = await h.service.continueSession({
      ...continueParams('More'),
      clientMessageId,
    });
    expect(result).toEqual({ success: true, sessionId: SESSION_ID });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.resumeSession).not.toHaveBeenCalled();
  });

  it('does not acknowledge queue admission when sending fails', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));
    h.sendMessageToSession.mockRejectedValue(new Error('Send failed'));
    const result = await h.service.continueSession({
      ...continueParams('More'),
      clientMessageId,
    });
    expect(result).toMatchObject({ success: false, error: 'Send failed' });
    expect(result).not.toHaveProperty('enqueued');
  });
});

describe('chat sessions in a workspace without its own override', () => {
  it('chat:start hands the global/app snapshot to the adapter', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));

    const result = await h.service.startSession({
      tabId: TAB_ID,
      prompt: 'Hello',
      workspacePath: OPEN_FOLDER,
    });

    expect(result.success).toBe(true);
    expect(h.resolve).toHaveBeenCalledWith(OPEN_FOLDER, expect.any(String));
    const [config] = h.startChatSession.mock.calls[0];
    expect(config.providerProfile).toBe(GLOBAL_SNAPSHOT);
    expect(config.providerProfile.authEnv).toBeDefined();
  });

  it('chat:continue resumes an inactive session on the global/app snapshot', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));

    const result = await h.service.continueSession(continueParams('More'));

    expect(result.success).toBe(true);
    expect(h.resolve).toHaveBeenCalledWith(OPEN_FOLDER, expect.any(String));
    const [, config] = h.resumeSession.mock.calls[0];
    expect(config.providerProfile).toBe(GLOBAL_SNAPSHOT);
  });

  it('a slash-command relaunch carries the snapshot to the adapter', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(GLOBAL_SNAPSHOT));

    const result = await h.service.continueSession(continueParams('/compact'));

    expect(result).toEqual({ success: true, sessionId: SESSION_ID });
    expect(h.resumeSession).not.toHaveBeenCalled();
    const [, , config] = h.executeSlashCommand.mock.calls[0];
    expect(config.providerProfile).toBe(GLOBAL_SNAPSHOT);
  });
});

describe('fail closed: no snapshot and the shared env serves another provider', () => {
  it('chat:start returns AUTH_REQUIRED and starts nothing', async () => {
    const h = makeHarness(jest.fn().mockRejectedValue(REFUSAL));

    const result = await h.service.startSession({
      tabId: TAB_ID,
      prompt: 'Hello',
      workspacePath: OPEN_FOLDER,
    });

    expect(result).toMatchObject({
      success: false,
      errorCode: 'AUTH_REQUIRED',
      providerId: 'z-ai',
      error: REFUSAL.message,
    });
    expect(h.startChatSession).not.toHaveBeenCalled();
  });

  it('chat:continue returns AUTH_REQUIRED and resumes nothing', async () => {
    const h = makeHarness(jest.fn().mockRejectedValue(REFUSAL));

    const result = await h.service.continueSession(continueParams('More'));

    expect(result).toMatchObject({
      success: false,
      errorCode: 'AUTH_REQUIRED',
      providerId: 'z-ai',
    });
    expect(h.resumeSession).not.toHaveBeenCalled();
  });

  it('a slash-command relaunch returns AUTH_REQUIRED and runs nothing', async () => {
    const h = makeHarness(jest.fn().mockRejectedValue(REFUSAL));

    const result = await h.service.continueSession(continueParams('/compact'));

    expect(result).toMatchObject({
      success: false,
      errorCode: 'AUTH_REQUIRED',
      providerId: 'z-ai',
    });
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });
});

describe('no snapshot, shared env serves the same provider', () => {
  it('chat:start proceeds without a profile (the shared env is used)', async () => {
    const h = makeHarness(jest.fn().mockResolvedValue(undefined));

    const result = await h.service.startSession({
      tabId: TAB_ID,
      prompt: 'Hello',
      workspacePath: OPEN_FOLDER,
    });

    expect(result.success).toBe(true);
    const [config] = h.startChatSession.mock.calls[0];
    expect(config.providerProfile).toBeUndefined();
  });
});

describe('the stored model is checked against the workspace provider', () => {
  // The stored model belongs to whatever provider was active when it was
  // saved; a send without its own `model` must not carry e.g. a Codex id to
  // Anthropic. `resolveStoredModel` decides, and its answer is what runs.
  function withStaleStoredModel(): Harness {
    const h = makeHarness(jest.fn().mockResolvedValue(undefined));
    h.storedModel.mockReturnValue('gpt-6-luna');
    h.resolveStoredModel.mockReturnValue('default');
    return h;
  }

  it('chat:start runs on the checked model, not the stored one', async () => {
    const h = withStaleStoredModel();

    await h.service.startSession({
      tabId: TAB_ID,
      prompt: 'Hello',
      workspacePath: OPEN_FOLDER,
    });

    expect(h.resolveStoredModel).toHaveBeenCalledWith(
      OPEN_FOLDER,
      'gpt-6-luna',
    );
    expect(h.resolve).toHaveBeenCalledWith(OPEN_FOLDER, 'default');
    const [config] = h.startChatSession.mock.calls[0];
    expect(config.model).toBe('default');
  });

  it('chat:start keeps an explicit request model without the check', async () => {
    const h = withStaleStoredModel();

    await h.service.startSession({
      tabId: TAB_ID,
      prompt: 'Hello',
      workspacePath: OPEN_FOLDER,
      options: { model: 'claude-sonnet-5-5' },
    });

    expect(h.resolveStoredModel).not.toHaveBeenCalled();
    const [config] = h.startChatSession.mock.calls[0];
    expect(config.model).toBe('claude-sonnet-5-5');
  });

  it('chat:continue resumes on the checked model', async () => {
    const h = withStaleStoredModel();

    await h.service.continueSession(continueParams('More'));

    expect(h.resolveStoredModel).toHaveBeenCalledWith(
      OPEN_FOLDER,
      'gpt-6-luna',
    );
    const [, config] = h.resumeSession.mock.calls[0];
    expect(config.model).toBe('default');
  });

  it('a slash-command relaunch runs on the checked model', async () => {
    const h = withStaleStoredModel();

    await h.service.continueSession(continueParams('/compact'));

    expect(h.resolveStoredModel).toHaveBeenCalledWith(
      OPEN_FOLDER,
      'gpt-6-luna',
    );
    expect(h.resolve).toHaveBeenCalledWith(OPEN_FOLDER, 'default');
    const [, , config] = h.executeSlashCommand.mock.calls[0];
    expect(config.sessionConfig.model).toBe('default');
  });
});

describe('chat launch preparation by provider', () => {
  const providers = [
    'ptah-pi',
    'claude-cli',
    'openai-codex',
    'antigravity-cli',
  ] as const;
  type Provider = (typeof providers)[number];
  const operations = ['start', 'continue', 'resume'] as const;

  function admission(providerId: Provider) {
    if (providerId === 'claude-cli') {
      return { runtime: 'claude-sdk', providerProfile: { providerId } };
    }
    if (providerId === 'openai-codex') {
      return { runtime: 'codex-app-server', seed: { providerId } };
    }
    return {
      runtime: 'provider-session',
      seed: {
        providerId,
        profile: providerId === 'ptah-pi' ? 'pi' : 'antigravity',
      },
    };
  }

  function launchHarness(providerId: Provider, admitted = providerId) {
    const h = makeHarness(jest.fn());
    const prepare = jest.fn().mockResolvedValue(admission(admitted));
    const active = jest.fn().mockReturnValue({ providerId });
    Object.assign(h.service, {
      activeProvider: { resolveActiveAuthForPath: active },
      runtimeProfile: { prepare, publishRuntimeNotices: jest.fn() },
    });
    const observed = h.service as unknown as {
      gateAccount: ChatSessionService['gateAccount'];
      buildMcpServersOverride: ChatSessionService['buildMcpServersOverride'];
    };
    const account = jest
      .spyOn(observed, 'gateAccount')
      .mockResolvedValue(undefined);
    const servers = jest.spyOn(observed, 'buildMcpServersOverride');
    const runtime = admission(providerId).runtime;
    const identity = {
      sessionId: SESSION_ID,
      version: 1,
      workspaceId: OPEN_FOLDER,
      providerId,
      runtime,
    };
    h.metadataGet.mockResolvedValue({
      providerId,
      ...(runtime === 'provider-session' && {
        providerSessionExecution: {
          ...identity,
          providerSession: {
            profile: providerId === 'ptah-pi' ? 'pi' : 'antigravity',
          },
        },
      }),
      ...(runtime === 'codex-app-server' && {
        codexExecution: { ...identity, codex: {} },
      }),
    });
    return { ...h, active, prepare, account, servers };
  }

  it.each(['start', 'continue', 'queued continue'] as const)(
    'sends a leading file path unchanged on Antigravity %s',
    async (operation) => {
      const h = launchHarness('antigravity-cli');
      const prompt = '/home/me/a.ts explain this';
      const interceptor = new SlashCommandInterceptor(
        createMockLogger() as unknown as Logger,
      );
      const intercept = jest.spyOn(interceptor, 'intercept');
      Object.assign(h.service, { slashCommandInterceptor: interceptor });
      const queued = operation === 'queued continue';
      if (queued)
        Object.assign(h.service, {
          ptahCli: {
            handleContinue: h.handleContinue,
            hasSession: () => false,
          },
          followUpQueue: {
            stopGeneration: () => 0,
            acceptedRetry: jest.fn(),
            beginAdmission: jest.fn(),
            assertTabOwnsSession: jest.fn(),
            liveIdentity: jest.fn(),
            isAbandoned: () => false,
            commitAdmission: jest.fn(),
            acceptResumed: jest.fn(),
            rejectAdmission: jest.fn(),
            endAdmission: jest.fn(),
            receipt: jest.fn(),
          },
        });
      const params = {
        ...continueParams(prompt),
        ...(queued && {
          queueIntent: 'next-turn' as const,
          clientMessageId: 'prompt1',
        }),
      };
      const result = await (operation === 'start'
        ? h.service.startSession(params)
        : h.service.continueSession(params));
      expect(result).toEqual(expect.objectContaining({ success: true }));
      expect(intercept).not.toHaveBeenCalled();
      expect(h.executeSlashCommand).not.toHaveBeenCalled();
      const dispatch =
        operation === 'start' ? h.startChatSession : h.resumeSession;
      expect(dispatch).toHaveBeenCalledTimes(1);
      const config = dispatch.mock.calls[0][operation === 'start' ? 0 : 1];
      expect(config.prompt).toBe(prompt);
      expect(config).not.toHaveProperty('userTypedSlash');
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
    },
  );

  it('handles mixed case clear locally on Antigravity start', async () => {
    const h = launchHarness('antigravity-cli');
    Object.assign(h.service, {
      slashCommandInterceptor: new SlashCommandInterceptor(
        createMockLogger() as unknown as Logger,
      ),
    });
    await expect(
      h.service.startSession(continueParams('/ClEaR')),
    ).resolves.toMatchObject({ success: true, settled: true });
    expect(h.startChatSession).not.toHaveBeenCalled();
  });
  async function launch(h: Harness, operation: (typeof operations)[number]) {
    const params = continueParams('Hello');
    if (operation === 'start') return h.service.startSession(params);
    if (operation === 'continue') return h.service.continueSession(params);
    return h.service.resumeSession({ ...params, activate: true });
  }

  it.each([
    ['ptah-pi', '  /orchestrate x', false, true],
    ['ptah-pi', 'plain', false, false],
    ['ptah-pi', '/orchestrate x', true, false],
    ['antigravity-cli', '/compact', false, true],
    ['antigravity-cli', '/project/a.ts explain', false, false],
  ] as const)(
    'derives the typed slash marker for %s %s carry-over=%s',
    async (provider, prompt, carryOver, expected) => {
      const h = launchHarness(provider);
      const params = { ...continueParams(prompt), userTypedSlash: true };
      const result = await h.service.startSession(
        params,
        carryOver ? { expectedProviderId: provider } : undefined,
      );
      expect(result).toMatchObject({ success: true });
      const [config] = h.startChatSession.mock.calls[0];
      if (expected) expect(config.userTypedSlash).toBe(true);
      else expect(config).not.toHaveProperty('userTypedSlash');
    },
  );

  it('returns a failed activation when the stored provider lookup throws', async () => {
    const h = launchHarness('claude-cli');
    h.metadataGet.mockRejectedValue(new Error('metadata unavailable'));
    await expect(
      h.service.ensureSessionActiveForRewind(SESSION_ID, TAB_ID, OPEN_FOLDER),
    ).resolves.toEqual({
      resumed: false,
      error: 'metadata unavailable',
    });
    expect(h.account).not.toHaveBeenCalled();
    expect(h.prepare).not.toHaveBeenCalled();
  });

  const child = {
    tabId: TAB_ID,
    workspaceRoot: OPEN_FOLDER,
    worktreePath: OPEN_FOLDER,
    sessionName: 'test',
    prompt: 'test',
    permissionLevel: 'ask' as const,
  };

  it('previews the child profile without launching or reserving an account', async () => {
    const h = launchHarness('claude-cli');
    h.prepare.mockResolvedValue({
      runtime: 'claude-sdk',
      model: 'alias',
      providerProfile: { providerId: 'claude-cli', model: 'resolved' },
    });
    expect(await h.service.prepareAgentChildSession(child)).toEqual({
      target: 'claude-cli',
      model: 'resolved',
      permission: 'ask',
      network: 'allow',
    });
    expect(h.account).not.toHaveBeenCalled();
    expect(h.startChatSession).not.toHaveBeenCalled();
  });

  it('refuses ACP before offering a child approval', async () => {
    const h = launchHarness('antigravity-cli');
    await expect(h.service.prepareAgentChildSession(child)).rejects.toThrow(
      'guarded dispatch',
    );
  });

  it.each(['claude-cli', 'openai-codex'] as const)(
    'checks a Pi parent approval at native %s child dispatch',
    async (providerId) => {
      const h = launchHarness(providerId);
      h.metadataGet.mockResolvedValue({
        providerId: 'ptah-pi',
        workspaceId: OPEN_FOLDER,
      });
      const model = 'resolved';
      const claude = providerId === 'claude-cli';
      h.prepare.mockResolvedValue(
        claude
          ? { ...admission(providerId), model }
          : { ...admission(providerId), seed: { providerId, model } },
      );
      const approved = await h.service.prepareAgentChildSession(child);
      expect(approved).toMatchObject({
        target: providerId,
        model,
        permission: 'ask',
      });
      const check = jest.fn();
      const result = await h.service.startAgentChildSession(
        { ...child, sourceSessionId: SESSION_ID },
        check,
      );
      expect(result).toEqual({ success: true });
      const guard = h.startChatSession.mock.calls[0][0].checkBeforeDispatch;
      check.mockClear();
      const payload = {
        target: providerId,
        model,
        permission: 'ask',
        network: approved.network === 'allow',
        cwd: OPEN_FOLDER,
      };
      guard(payload);
      expect(check).toHaveBeenCalledWith(approved);
      h.active.mockReturnValue({ providerId: 'ptah-pi' });
      expect(() => guard(payload)).toThrow('prepared route');
    },
  );

  it.each(['target', 'model', 'permission', 'network', 'cwd'])(
    'refuses a changed native %s after child admission',
    async (field) => {
      const h = launchHarness('claude-cli');
      h.prepare.mockResolvedValue({
        ...admission('claude-cli'),
        model: 'resolved',
      });
      const actual = {
        target: 'claude-cli',
        model: 'resolved',
        permission: 'ask',
        network: true,
        cwd: OPEN_FOLDER,
      };
      const check = jest.fn();
      const result = await h.service.startAgentChildSession(child, check);
      expect(result).toMatchObject({ success: true });
      const guard = h.startChatSession.mock.calls[0][0].checkBeforeDispatch;
      guard(actual);
      expect(check).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'resolved' }),
      );
      expect(() => guard({ ...actual, [field]: 'changed' })).toThrow(
        'prepared route',
      );
      h.active.mockReturnValue({ providerId: 'openai-codex' });
      expect(() => guard(actual)).toThrow('prepared route');
    },
  );

  function piChildHarness() {
    const h = launchHarness('ptah-pi');
    const grant = {
      sourceId: 'fixture',
      connectionId: 'first',
      model: 'fixture',
      keyRevision: 1,
      endpointRevision: 1,
      consentRevision: 1,
    };
    const piChildConsent = jest.fn().mockReturnValue(grant);
    const route = {
      target: 'ptah-pi',
      permission: 'ask',
      network: 'allow',
      model: grant.model,
    };
    const effectiveRoute = jest.fn().mockReturnValue(route);
    Object.assign(h.service, {
      piChildConsent,
      childProvider: { resolveLiveSessionId: () => SESSION_ID, effectiveRoute },
    });
    h.prepare.mockResolvedValue({
      runtime: 'provider-session',
      seed: { providerId: 'ptah-pi', profile: 'pi', model: grant.model },
    });
    return { ...h, grant, piChildConsent, route, effectiveRoute };
  }

  it('passes the approved Pi worktree to launch and rechecks it at first dispatch', async () => {
    const h = piChildHarness();
    const worktreePath = mkdtempSync(join(OPEN_FOLDER, 'worktree-'));
    const request = { ...child, worktreePath };
    const approved = await h.service.prepareAgentChildSession(request);
    const check = jest.fn();
    await expect(
      h.service.startAgentChildSession(request, check),
    ).resolves.toMatchObject({ success: true });
    const launch = h.startChatSession.mock.calls[0][0];
    expect(launch).toMatchObject({
      workspaceId: OPEN_FOLDER,
      projectPath: worktreePath,
    });
    launch.checkBeforeDispatch();
    expect(check).toHaveBeenCalledWith(approved);
    expect(h.piChildConsent).toHaveBeenCalledWith(worktreePath, SESSION_ID);
  });

  it.each(['missing', 'model', 'target', 'permission', 'network'])(
    'checks a Pi child live route without callback arguments (%s)',
    async (field) => {
      const h = piChildHarness();
      const approved = await h.service.prepareAgentChildSession(child);
      const check = jest.fn();
      expect(
        await h.service.startAgentChildSession(child, check),
      ).toMatchObject({ success: true });
      const launch = h.startChatSession.mock.calls[0][0];
      expect(launch[PI_CHILD_SAVED_ONLY]).toBe(true);
      const guard = launch.checkBeforeDispatch;
      guard();
      expect(check).toHaveBeenCalledWith(approved);
      expect(h.effectiveRoute).toHaveBeenCalledWith(SESSION_ID);
      expect(h.piChildConsent).toHaveBeenCalledWith(OPEN_FOLDER, SESSION_ID);
      expect(h.account).not.toHaveBeenCalled();
      expect(h.servers).not.toHaveBeenCalled();
      h.effectiveRoute.mockReturnValue(
        field === 'missing' ? undefined : { ...h.route, [field]: 'changed' },
      );
      expect(() => guard()).toThrow('Live Pi child route');
    },
  );

  it.each([
    'revoked',
    'connectionId',
    'keyRevision',
    'endpointRevision',
    'consentRevision',
  ])(
    'requires the same saved Pi consent even for an ordinary parent (%s)',
    async (field) => {
      const h = piChildHarness();
      expect(await h.service.startAgentChildSession(child)).toMatchObject({
        success: true,
      });
      const guard = h.startChatSession.mock.calls[0][0].checkBeforeDispatch;
      guard();
      h.piChildConsent.mockReturnValue(
        field === 'revoked'
          ? undefined
          : { ...h.grant, [field]: field === 'connectionId' ? 'second' : 2 },
      );
      expect(() => guard()).toThrow('consent');
    },
  );

  it('marks the generic model as stored on a main Pi start without a pin', async () => {
    const h = launchHarness('ptah-pi');
    h.storedModel.mockReturnValue('previous-model');
    await expect(
      h.service.startSession(continueParams('Hello')),
    ).resolves.toMatchObject({ success: true });
    expect(h.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'previous-model' }),
      undefined,
      true,
    );
  });

  it('gives an unpinned Pi child the model of its saved consent in preview and launch', async () => {
    const h = piChildHarness();
    h.storedModel.mockReturnValue('other-chat-model');
    h.prepare.mockImplementation(async (config: { model: string }) => ({
      runtime: 'provider-session',
      seed: { providerId: 'ptah-pi', profile: 'pi', model: config.model },
    }));
    expect(await h.service.prepareAgentChildSession(child)).toMatchObject({
      model: h.grant.model,
    });
    expect(h.prepare).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ model: h.grant.model }),
      undefined,
      false,
    );
    expect(await h.service.startAgentChildSession(child)).toMatchObject({
      success: true,
    });
    expect(h.prepare).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ model: h.grant.model }),
      undefined,
      false,
    );
    await expect(
      h.service.prepareAgentChildSession({ ...child, model: 'pinned' }),
    ).rejects.toThrow('Pi child model or saved consent changed.');
  });

  it('refuses revoked consent before opening a Pi child adapter', async () => {
    const h = piChildHarness();
    h.piChildConsent.mockReturnValueOnce(h.grant).mockReturnValue(undefined);
    expect(await h.service.startAgentChildSession(child)).toMatchObject({
      success: false,
      error: expect.stringContaining('consent'),
    });
    expect(h.startChatSession).not.toHaveBeenCalled();
  });

  describe.each(['claude-cli', 'openai-codex'] as const)(
    '%s child lifecycle',
    (providerId) => {
      it('starts a handoff successor with the source runtime and no Pi guard', async () => {
        const h = launchHarness(providerId);
        h.metadataGet.mockResolvedValue({
          providerId,
          workspaceId: OPEN_FOLDER,
        });
        const runtime =
          providerId === 'claude-cli' ? 'claude-sdk' : 'codex-app-server';
        const result = await h.service.startHandoffSession({
          ...child,
          cwd: OPEN_FOLDER,
          sourceSessionId: SESSION_ID,
          expectedRuntime: runtime,
        });
        expect(result).toMatchObject({ success: true });
        const config = h.startChatSession.mock.calls[0][0];
        expect(config.runtime).toBe(runtime);
        expect(config.checkBeforeDispatch).toBeUndefined();
        expect(config.continuationRedelivery).toBeUndefined();
      });

      it('restores an inactive child with its stored provider and child tools', async () => {
        const h = launchHarness(providerId);
        const update = jest.fn();
        Object.assign(h.service, {
          sessionChildren: { get: () => ({ childSessionId: TAB_ID }), update },
        });
        h.active.mockReturnValue({ providerId: 'ptah-pi' });
        await expect(launch(h, 'resume')).resolves.toMatchObject({
          success: true,
          activated: true,
        });
        const [id, config] = h.resumeSession.mock.calls[0];
        expect(id).toBe(SESSION_ID);
        expect(config.knownSessionChild).toBe(true);
        expect(config.continuationRedelivery).toBeUndefined();
        expect(config.checkBeforeDispatch).toBeUndefined();
        expect(update).toHaveBeenCalledWith(TAB_ID, {
          toolProfileApplied: false,
        });
      });
    },
  );

  it.each(['agent child', 'handoff'])(
    'refuses a Pi %s start before the account gate',
    async (kind) => {
      const h = launchHarness('ptah-pi');
      const params = {
        tabId: TAB_ID,
        workspaceRoot: OPEN_FOLDER,
        sessionName: 'test',
        prompt: '/orchestrate x',
      };
      const result =
        kind === 'handoff'
          ? await h.service.startHandoffSession({ ...params, cwd: OPEN_FOLDER })
          : await h.service.startAgentChildSession({
              ...params,
              worktreePath: OPEN_FOLDER,
            });
      expect(result).toMatchObject({
        success: false,
        error:
          kind === 'handoff'
            ? 'Pi does not support handoff sessions.'
            : 'Pi child sessions require saved consent for the current connection and revision.',
      });
      expect(h.account).not.toHaveBeenCalled();
      expect(h.prepare).not.toHaveBeenCalled();
      expect(h.startChatSession).not.toHaveBeenCalled();
    },
  );

  it.each(['continue', 'resume'] as const)(
    'refuses %s for a Pi binding needing repair before the account gate',
    async (operation) => {
      const h = launchHarness('ptah-pi');
      h.metadataGet.mockResolvedValue({
        providerId: 'ptah-pi',
        providerSessionExecution: {
          version: 1,
          runtime: 'provider-session',
          sessionId: SESSION_ID,
          workspaceId: OPEN_FOLDER,
          providerId: 'antigravity-cli',
          providerSession: { profile: 'pi' },
        },
      });
      expect(
        await h.service.resumeSession(continueParams('Hello')),
      ).toMatchObject({ success: true });
      expect(await launch(h, operation)).toMatchObject({
        success: false,
        error: 'The stored Pi session binding needs repair before activation.',
      });
      expect(h.account).not.toHaveBeenCalled();
      expect(h.prepare).not.toHaveBeenCalled();
      expect(h.resumeSession).not.toHaveBeenCalled();
    },
  );

  it('loads history when an old native binding needs repair before activation', async () => {
    const h = launchHarness('openai-codex');
    h.metadataGet.mockResolvedValue({
      codexExecution: {
        version: 1,
        runtime: 'codex-app-server',
        sessionId: SESSION_ID,
        workspaceId: OPEN_FOLDER,
        providerId: 'codex',
        codex: {},
      },
    });
    expect(
      await h.service.resumeSession(continueParams('Hello')),
    ).toMatchObject({
      success: true,
    });
    expect(h.account).toHaveBeenCalledTimes(1);
    expect(h.prepare).not.toHaveBeenCalled();
    expect(h.resumeSession).not.toHaveBeenCalled();
  });

  it('refuses a fresh start if the workspace switches while admission is pending', async () => {
    const h = launchHarness('ptah-pi');
    h.prepare.mockImplementation(async () => {
      h.active.mockReturnValue({ providerId: 'claude-cli' });
      return admission('ptah-pi');
    });
    expect(await launch(h, 'start')).toMatchObject({
      success: false,
      error: 'The chat provider changed during launch preparation.',
    });
    expect(h.startChatSession).not.toHaveBeenCalled();
  });

  describe.each(operations)('%s', (operation) => {
    it('skips preparation even with a running MCP listener', async () => {
      const h = launchHarness('ptah-pi');
      h.isMcpServerRunning.mockReturnValue(true);
      expect(await launch(h, operation)).toMatchObject({
        success: true,
        ...(operation === 'resume' && { activated: true }),
      });
      for (const spy of [
        h.account,
        h.isMcpServerRunning,
        h.getPort,
        h.ensureRegisteredForSubagents,
        h.servers,
      ]) {
        expect(spy).not.toHaveBeenCalled();
      }
    });

    it.each(providers)(
      'preserves the preparation sequence for %s',
      async (provider) => {
        const h = launchHarness(provider);
        h.isMcpServerRunning.mockReturnValue(provider !== 'ptah-pi');
        if (operation !== 'start') {
          h.active.mockReturnValue({
            providerId: provider === 'ptah-pi' ? 'claude-cli' : 'ptah-pi',
          });
        }
        const result = await launch(h, operation);
        expect(result).toMatchObject({
          success: true,
          ...(operation === 'resume' && { activated: true }),
        });
        const open =
          operation === 'start' ? h.startChatSession : h.resumeSession;
        expect(open).toHaveBeenCalledTimes(1);
        const steps = {
          account: h.account,
          running: h.isMcpServerRunning,
          port: h.getPort,
          registration: h.ensureRegisteredForSubagents,
          servers: h.servers,
          admission: h.prepare,
          open,
        };
        const ordered = Object.entries(steps)
          .flatMap(([name, spy]) =>
            spy.mock.invocationCallOrder.map((order) => ({ name, order })),
          )
          .sort((a, b) => a.order - b.order)
          .map((step) => step.name);
        const preparation = {
          start: ['account', 'running', 'port', 'registration', 'servers'],
          continue: [
            'account',
            'running',
            'registration',
            'account',
            'running',
            'port',
          ],
          resume: ['account', 'account', 'running', 'port'],
        };
        expect(ordered).toEqual([
          ...(provider === 'ptah-pi' ? [] : preparation[operation]),
          'admission',
          'open',
        ]);
      },
    );

    it('leaves a change between other providers to the admission step', async () => {
      const h = launchHarness('openai-codex', 'antigravity-cli');
      expect(await launch(h, operation)).toMatchObject({ success: true });
      const open = operation === 'start' ? h.startChatSession : h.resumeSession;
      expect(open).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['ptah-pi', 'claude-cli'],
      ['claude-cli', 'ptah-pi'],
    ] as const)(
      'refuses a change from %s to %s before opening',
      async (early, admitted) => {
        const h = launchHarness(early, admitted);
        const result = await launch(h, operation);
        const error = 'The chat provider changed during launch preparation.';
        expect(result).toMatchObject(
          operation === 'resume'
            ? { activated: false, activationError: error }
            : { success: false, error },
        );
        expect(h.startChatSession).not.toHaveBeenCalled();
        expect(h.resumeSession).not.toHaveBeenCalled();
      },
    );
  });
});
