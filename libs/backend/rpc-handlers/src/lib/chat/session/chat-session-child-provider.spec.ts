/**
 * The provider of a child session (TASK_2027_052). Real scope, provider,
 * profile and runtime resolvers over one settings store: the workspace uses
 * Claude, the global default is Codex, and the child runs in a worktree, which
 * has no setting of its own. Every read must answer for the workspace.
 */
import 'reflect-metadata';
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

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ActiveProviderResolver,
  WorkspaceProviderProfileResolver,
} from '@ptah-extension/auth-providers';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import {
  ModelSettings,
  WorkspaceScopeResolver,
  type ISettingsStore,
} from '@ptah-extension/settings-core';
import { SessionId } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { ChatRuntimeProfileService } from './chat-runtime-profile.service';
import { ChatSessionService } from './chat-session.service';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-child-provider-')));
const WORKSPACE = join(temp, 'repo');
const PARENT_WORKTREE = join(WORKSPACE, '.claude-worktrees', 'parent');
const CHILD_WORKTREE = join(WORKSPACE, '.claude-worktrees', 'child');
const FOCUSED = join(temp, 'focused');
for (const folder of [PARENT_WORKTREE, CHILD_WORKTREE, FOCUSED])
  mkdirSync(folder, { recursive: true });
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const PARENT = SessionId.from('11111111-1111-4111-8111-111111111111');
const CHILD = SessionId.from('22222222-2222-4222-8222-222222222222');
const UNRESOLVED_PARENT =
  '[ChatSessionService] Child provider root: parent workspace unresolved; using the caller root';
const CLAUDE = { authMethod: 'claudeCli' };
const CODEX = {
  authMethod: 'thirdParty',
  anthropicProviderId: 'openai-codex',
};

async function harness(
  workspaceSettings: Record<string, string> = {
    ...CLAUDE,
    'provider.claudeCli.selectedModel': 'claude-workspace-model',
  },
  catalog: string[] | null = ['gpt-live'],
) {
  const data: Record<string, unknown> = {
    ...CODEX,
    'provider.thirdParty.openai-codex.selectedModel': 'gpt-live',
  };
  const store = {
    readGlobal: (key: string) => data[key],
    writeGlobal: async (key: string, value: unknown) => {
      data[key] = value;
    },
    watchGlobal: () => ({ dispose: () => undefined }),
  } as unknown as ISettingsStore;
  // Another project has the focus.
  const scope = new WorkspaceScopeResolver(store, {
    getActivePath: () => FOCUSED,
    onDidChange: () => ({ dispose: () => undefined }),
  });
  for (const [key, value] of Object.entries(workspaceSettings))
    await scope.writeForPath(key, WORKSPACE, value);

  const logger = createMockLogger();
  const activeProvider = new ActiveProviderResolver(scope);
  const resolver = new WorkspaceProviderProfileResolver(
    ...([
      logger,
      { get: () => undefined },
      {
        getCredential: async () => undefined,
        getProviderKey: async () => undefined,
      },
      {
        getCachedModelIds: (id: string) =>
          id === (workspaceSettings['anthropicProviderId'] ?? 'openai-codex')
            ? catalog
            : null,
      },
      { resolve: (model: string) => model },
      activeProvider,
      { getConfiguredAuth: () => null },
      { acquire: jest.fn() },
      { path: resolve('/codex-home') },
      { read: async () => ({ state: 'connected', checkedAt: '' }) },
    ] as unknown as ConstructorParameters<
      typeof WorkspaceProviderProfileResolver
    >),
  );
  const workspaceProvider = createMockWorkspaceProvider({
    folders: [WORKSPACE, FOCUSED],
  });
  const platformInfo = {
    extensionPath: resolve('/application'),
    globalStoragePath: resolve('/storage'),
  };
  const runtimeProfile = new ChatRuntimeProfileService(
    resolver,
    workspaceProvider as never,
    platformInfo as never,
    { broadcastMessage: jest.fn() } as never,
    { nativeCodex: true },
  );
  const startChatSession = jest.fn().mockResolvedValue([]);
  const resumeSession = jest.fn().mockResolvedValue([]);
  // The parent belongs to the workspace and itself runs in a worktree.
  const metadata = new Map<string, Record<string, unknown>>([
    [
      PARENT,
      {
        workspaceId: WORKSPACE,
        workingDirectory: PARENT_WORKTREE,
        pluginConfigAncestorRoots: [WORKSPACE],
      },
    ],
    [
      CHILD,
      {
        workspaceId: WORKSPACE,
        workingDirectory: CHILD_WORKTREE,
        providerId: 'claude-cli',
        pluginConfigAncestorRoots: [],
      },
    ],
  ]);
  const service: ChatSessionService = Object.assign(
    Object.create(ChatSessionService.prototype),
    {
      driverLock: createFakeDriverLockCoordinator(),
      logger,
      sentryService: { captureException: jest.fn() },
      subagentRegistry: {
        isResumeStateHydrated: () => true,
        getInterruptedBySession: () => [],
      },
      configManager: {
        getWithDefault: (_key: string, value: unknown) => value,
      },
      modelSettings: new ModelSettings(store, scope),
      sdkContext: {
        resolveEnhancedPromptsContent: async () => undefined,
        isMcpServerRunning: () => false,
      },
      activeProvider,
      workspaceProviderProfileResolver: resolver,
      runtimeProfile,
      childModelCatalog: {
        getNativeClaudeModels: async () => [{ value: 'claude-opus-5-5' }],
      },
      sdkAdapter: {
        startChatSession,
        resumeSession,
        isSessionActive: () => false,
      },
      sessionMetadataStore: {
        get: async (id: string) => metadata.get(id),
        withCodexStartLineage: <T>(_roots: unknown, launch: () => T) =>
          launch(),
      },
      historyRead: { resolveSessionFolder: async () => CHILD_WORKTREE },
      workspaceProvider,
      platformInfo,
      pendingLineage: new Map(),
      codeExecutionMcp: { getPort: () => null },
      outputStyleActivation: {
        resolveSessionFields: async () => ({}),
        resolveVisualReports: () => ({
          enabled: false,
          selectedStyleName: null,
        }),
      },
      streamBroadcaster: { streamEventsToWebview: jest.fn() },
      buildMcpServersOverride: async () => undefined,
    },
  );
  const start = (
    workspaceRoot: string,
    model?: string,
    check?: Parameters<ChatSessionService['startAgentChildSession']>[1],
  ) =>
    service.startAgentChildSession(
      {
        tabId: 'child-tab',
        sourceSessionId: workspaceRoot === WORKSPACE ? undefined : PARENT,
        workspaceRoot,
        worktreePath: CHILD_WORKTREE,
        prompt: 'task',
        sessionName: 'child',
        permissionLevel: 'yolo',
        ...(model ? { model } : {}),
      },
      check,
    );
  const admit = (model: string, workspaceRoot = PARENT_WORKTREE) =>
    service.resolveAgentChildModel({
      model,
      workspaceRoot,
      parentSessionId: PARENT,
    });
  return {
    service,
    start,
    admit,
    startChatSession,
    resumeSession,
    metadata,
    logger,
  };
}

describe('child session provider: workspace Claude, global default Codex', () => {
  it.each([
    ['the workspace', WORKSPACE],
    ['a worktree of the workspace', PARENT_WORKTREE],
  ])('launches on Claude when the parent runs in %s', async (_name, root) => {
    const h = await harness();

    await expect(h.admit('claude-opus-5-5', root)).resolves.toEqual({
      accepted: true,
      resolvedModel: 'claude-opus-5-5',
    });
    await expect(h.start(root, 'claude-opus-5-5')).resolves.toEqual({
      success: true,
    });

    expect(h.startChatSession).toHaveBeenCalledWith(
      expect.objectContaining({
        runtime: 'claude-sdk',
        model: 'claude-opus-5-5',
        workspaceId: WORKSPACE,
        projectPath: CHILD_WORKTREE,
        providerProfile: expect.objectContaining({
          providerId: 'claude-cli',
          model: 'claude-opus-5-5',
        }),
      }),
    );
  });

  it('lists the Claude catalog for a parent in a worktree', async () => {
    const h = await harness();
    await expect(
      h.service.listAgentChildModels({
        workspaceRoot: PARENT_WORKTREE,
        parentSessionId: PARENT,
      }),
    ).resolves.toEqual(['claude-opus-5-5']);
  });

  it('uses the workspace of the live parent record before stored metadata', async () => {
    const h = await harness();
    h.metadata.set(PARENT, {
      workspaceId: PARENT_WORKTREE,
      workingDirectory: PARENT_WORKTREE,
      pluginConfigAncestorRoots: [WORKSPACE],
    });
    const find = jest.fn((id: string) =>
      id === PARENT ? { config: { workspaceId: ` ${WORKSPACE} ` } } : undefined,
    );
    Object.assign(h.service, { handoffLifecycle: { find } });

    await expect(
      h.service.listAgentChildModels({
        workspaceRoot: PARENT_WORKTREE,
        parentSessionId: PARENT,
      }),
    ).resolves.toEqual(['claude-opus-5-5']);
    await expect(h.start(PARENT_WORKTREE)).resolves.toEqual({ success: true });

    expect(h.startChatSession).toHaveBeenCalledWith(
      expect.objectContaining({
        runtime: 'claude-sdk',
        model: 'claude-workspace-model',
        workspaceId: WORKSPACE,
      }),
    );
    expect(h.logger.warn).not.toHaveBeenCalledWith(UNRESOLVED_PARENT);
  });

  it('uses the caller root and warns when the parent workspace is unresolved', async () => {
    const h = await harness();
    h.metadata.delete(PARENT);

    // The worktree has no provider of its own: the global Codex applies.
    await expect(h.admit('gpt-live')).resolves.toEqual({
      accepted: true,
      resolvedModel: 'gpt-live',
    });
    expect(
      h.logger.warn.mock.calls.filter(([text]) => text === UNRESOLVED_PARENT),
    ).toEqual([[UNRESOLVED_PARENT]]);
  });

  it('uses the stored model of the workspace, not of the focused project', async () => {
    const h = await harness();
    await h.start(WORKSPACE);
    expect(h.startChatSession).toHaveBeenCalledWith(
      expect.objectContaining({
        runtime: 'claude-sdk',
        model: 'claude-workspace-model',
      }),
    );

    await expect(
      h.service.prepareAgentChildSession({
        workspaceRoot: WORKSPACE,
        worktreePath: CHILD_WORKTREE,
        permissionLevel: 'yolo',
      }),
    ).resolves.toMatchObject({
      target: 'claude-cli',
      model: 'claude-workspace-model',
    });
  });

  it.each([
    [
      'the workspace of a named parent',
      PARENT,
      'claude-cli',
      'claude-workspace-model',
    ],
    ['the given root without a parent', undefined, 'openai-codex', 'gpt-live'],
  ])(
    'prepares a child from a worktree root on %s',
    async (_name, parentSessionId, target, model) => {
      const h = await harness();
      await expect(
        h.service.prepareAgentChildSession({
          ...(parentSessionId ? { parentSessionId } : {}),
          workspaceRoot: PARENT_WORKTREE,
          worktreePath: CHILD_WORKTREE,
          permissionLevel: 'yolo',
        }),
      ).resolves.toMatchObject({ target, model });
    },
  );

  it('launches a worktree parent on the route it prepared', async () => {
    const h = await harness();
    const prepared = await h.service.prepareAgentChildSession({
      parentSessionId: PARENT,
      workspaceRoot: PARENT_WORKTREE,
      worktreePath: CHILD_WORKTREE,
      permissionLevel: 'yolo',
    });
    const check = jest.fn();
    h.startChatSession.mockImplementationOnce(
      async (config: { checkBeforeDispatch?: () => void }) => {
        config.checkBeforeDispatch?.();
        return [];
      },
    );
    await expect(h.start(PARENT_WORKTREE, undefined, check)).resolves.toEqual({
      success: true,
    });
    expect(check).toHaveBeenCalledWith(prepared);
  });

  it('resumes the child in its worktree with the workspace provider and model', async () => {
    const h = await harness();
    await expect(
      h.service['autoResumeIfInactive'](CHILD, 'child-tab', 'continue', {
        sessionId: CHILD,
        tabId: 'child-tab',
      }),
    ).resolves.toMatchObject({ justResumed: true });
    expect(h.resumeSession).toHaveBeenCalledWith(
      CHILD,
      expect.objectContaining({
        projectPath: CHILD_WORKTREE,
        model: 'claude-workspace-model',
        providerProfile: expect.objectContaining({ providerId: 'claude-cli' }),
      }),
    );
  });

  it('names the Claude provider and the model when it refuses a model', async () => {
    const h = await harness();
    const refused = await h.admit('gpt-live');
    expect(refused).toMatchObject({
      accepted: false,
      code: 'invalid-model',
      acceptedModels: ['claude-opus-5-5'],
    });
    expect(refused).toHaveProperty(
      'message',
      expect.stringMatching(/"gpt-live".*Claude \(subscription\)/),
    );
  });
});

describe('child session provider: workspace Codex', () => {
  it.each([[['gpt-live']], [null]])(
    'refuses a Claude model and names Codex (catalog %j)',
    async (catalog) => {
      const h = await harness(CODEX, catalog);
      const refused = await h.admit('claude-opus-5-5');
      expect(refused).toMatchObject({
        accepted: false,
        code: 'invalid-model',
      });
      expect(refused).toHaveProperty(
        'message',
        expect.stringMatching(/"claude-opus-5-5".*Codex \(subscription\)/),
      );
    },
  );

  it('admits a Codex model and launches it on Codex', async () => {
    const h = await harness(CODEX);
    await expect(h.admit('gpt-live')).resolves.toEqual({
      accepted: true,
      resolvedModel: 'gpt-live',
    });
    await expect(h.start(WORKSPACE, 'gpt-live')).resolves.toEqual({
      success: true,
    });
    expect(h.startChatSession).toHaveBeenCalledWith(
      expect.objectContaining({
        runtime: 'codex-app-server',
        model: 'gpt-live',
      }),
    );
  });
});

describe('child session provider: workspace Antigravity', () => {
  const ANTIGRAVITY = {
    authMethod: 'thirdParty',
    anthropicProviderId: 'antigravity-cli',
  };

  it('says the model list is not loaded for a Claude model without a catalog', async () => {
    const h = await harness(ANTIGRAVITY, null);
    const refused = await h.admit('claude-opus-5-5');
    expect(refused).toMatchObject({
      accepted: false,
      code: 'model-catalog-unavailable',
    });
    expect(refused).toHaveProperty(
      'message',
      expect.stringMatching(
        /"claude-opus-5-5".*Antigravity \(subscription\).*not loaded yet.*omit model/,
      ),
    );
  });

  it.each([
    ['a listed Claude model', ['claude-opus-5-5'], 'claude-opus-5-5'],
    ['another model without a catalog', null, 'gemini-3-pro'],
  ])('admits %s', async (_name, catalog, model) => {
    const h = await harness(ANTIGRAVITY, catalog);
    await expect(h.admit(model)).resolves.toEqual({
      accepted: true,
      resolvedModel: model,
    });
  });
});
