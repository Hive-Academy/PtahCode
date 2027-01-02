import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/**
 * ChatSessionService — SDK launch identity specs (TASK_2026_584, Task 4.2).
 *
 * Surface under test: the `launchSdkSession` extraction shared by
 * `startSession` (`chat:start`) and `startAgentChildSession`.
 *
 * Contract pinned here:
 *   - `startSession` still passes `workspaceId === projectPath` (the resolved
 *     workspace path), no `permissionLevel`, and resolves prompts / profile /
 *     style for that path — behaviour unchanged for every existing caller.
 *   - the child method passes `workspaceId = workspaceRoot`,
 *     `projectPath = worktreePath`, the parent's `permissionLevel` (or
 *     `ask` when the parent level is unknown), resolves
 *     prompts / profile / style for the ROOT, and derives `mcpServerRunning`
 *     from the server port alone (no `.mcp.json` downgrade).
 *   - the child method skips the slash-command intercept and the Ptah-CLI
 *     branch, refuses a worktree outside the open folders and an unsafe path,
 *     and never throws.
 *   - TASK_2026_655: `startHandoffSession` passes `workspaceId = workspaceRoot`,
 *     `projectPath = cwd` and the caller's permission level (never forced to
 *     `auto-edit`), shares the child's path refusals, and reports a launch
 *     failure by its kind only, so the prompt never reaches a log, Sentry or
 *     the returned error.
 */
import 'reflect-metadata';
// Same stub as `chat-session-auth.spec`: `ChatSessionService` imports
// `cli-agent-runtime`, whose barrel reaches `workspace-intelligence`'s
// TreeSitter module (`import.meta.url`, unparseable by ts-jest's CJS transform).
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
import type {
  Logger,
  ConfigManager,
  SentryService,
  SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import { getAnthropicProvider } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { ModelSettings } from '@ptah-extension/settings-core';
import { createMockModelSettings } from '../../../test-utils/mock-settings';
import {
  ChatSessionService,
  type AgentChildSessionStartParams,
  type HandoffSessionStartParams,
} from './chat-session.service';
import { SessionMcpStatusRegistry } from './session-mcp-status.registry';
const mockCodexChatAdapterError = class LocalCodexChatAdapterError extends Error {
  constructor(
    readonly code: import('@ptah-extension/agent-sdk').CodexChatAdapterErrorCode,
    readonly operation: string,
    options?: ErrorOptions,
  ) {
    super(`Codex chat ${operation}: ${code}`, options);
    this.name = 'CodexChatAdapterError';
  }
};
jest.mock('@ptah-extension/agent-sdk', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/agent-sdk')>(
    '@ptah-extension/agent-sdk',
  ),
  isCodexChatAdapterError: (error: unknown) =>
    error instanceof mockCodexChatAdapterError,
}));
const TEST_ROOT = mkdtempSync(join(tmpdir(), 'ptah-session-policy-'));
afterAll(() => rmSync(TEST_ROOT, { recursive: true, force: true }));
for (const part of [
  'my-repo/.ptah/worktrees/child-1/nested',
  'my-repo/packages/parser',
  'my-repo/parent',
  'my-repo/other',
])
  mkdirSync(join(TEST_ROOT, part), { recursive: true });
const ROOT = join(TEST_ROOT, 'my-repo');
const WORKTREE = join(ROOT, '.ptah', 'worktrees', 'child-1');
const APP_PATH = join(TEST_ROOT, 'ptah-app');
const CHILD_TAB = '0f1e2d3c-4b5a-4968-8776-655443322110';
interface Harness {
  service: ChatSessionService;
  modelCatalog: {
    getSupportedModels: jest.Mock;
    getNativeClaudeModels: jest.Mock;
    getModelsForProviderProfile: jest.Mock;
    resolveModelId: jest.Mock;
  };
  startChatSession: jest.Mock;
  streamEventsToWebview: jest.Mock;
  intercept: jest.Mock;
  handleStart: jest.Mock;
  getPort: jest.Mock;
  ensureRegisteredForSubagents: jest.Mock;
  isMcpServerRunning: jest.Mock;
  resolveEnhancedPromptsContent: jest.Mock;
  resolveProviderProfileForWorkspace: jest.Mock;
  resolveSessionFields: jest.Mock;
  resolveVisualReports: jest.Mock;
  captureException: jest.Mock;
  logger: ReturnType<typeof createMockLogger>;
  metadataGet: jest.Mock;
  registerEnd: jest.Mock;
}
function makeHarness(
  opts: {
    folders?: string[];
    port?: number | null;
    /** What `config:autopilot-toggle` saved; absent → autopilot off. */
    autopilot?: { enabled: boolean; permissionLevel: string };
    metadata?: Record<string, unknown> | null;
    /**
     * Injects the SDK lifecycle manager, which is absent by default. Only the
     * tests that need a live query record for a session pass it, so every
     * other test keeps the behavior it had without the manager.
     */
    lifecycleFind?: (id: string) => unknown;
  } = {},
): Harness {
  const autopilotConfig: Record<string, unknown> = opts.autopilot
    ? {
        'autopilot.enabled': opts.autopilot.enabled,
        'autopilot.permissionLevel': opts.autopilot.permissionLevel,
      }
    : {};
  const stream = { [Symbol.asyncIterator]: jest.fn() };
  const startChatSession = jest.fn().mockResolvedValue(stream);
  const streamEventsToWebview = jest.fn();
  const intercept = jest.fn().mockReturnValue({ action: 'passthrough' });
  const handleStart = jest.fn();
  const getPort = jest
    .fn()
    .mockReturnValue(opts.port === undefined ? 4321 : opts.port);
  const ensureRegisteredForSubagents = jest
    .fn()
    .mockResolvedValue({ registered: true });
  const isMcpServerRunning = jest.fn().mockReturnValue(true);
  const resolveEnhancedPromptsContent = jest
    .fn()
    .mockResolvedValue('enhanced prompt body');
  const resolveProviderProfileForWorkspace = jest
    .fn()
    .mockResolvedValue(undefined);
  const resolveSessionFields = jest.fn().mockResolvedValue({});
  // The "Visual reports" switch is ON in every case: only a main chat may
  // carry it (TASK_2026_2652).
  const resolveVisualReports = jest
    .fn()
    .mockReturnValue({ enabled: true, selectedStyleName: null });
  const captureException = jest.fn();
  const stub = { then: undefined } as unknown;
  const workspaceProvider = createMockWorkspaceProvider({
    folders: opts.folders ?? [ROOT],
  }) as unknown as IWorkspaceProvider;
  const logger = createMockLogger();
  const modelCatalog = {
    getSupportedModels: jest
      .fn()
      .mockResolvedValue([
        { value: 'claude-opus-4' },
        { value: 'claude-sonnet-4' },
      ]),
    getNativeClaudeModels: jest
      .fn()
      .mockResolvedValue([{ value: 'claude-opus-4' }]),
    getModelsForProviderProfile: jest
      .fn()
      .mockResolvedValue([{ value: 'workspace-model' }]),
    resolveModelId: jest.fn((model: string) =>
      model === 'opus' ? 'claude-opus-4' : model,
    ),
  };
  const metadataGet = jest.fn().mockResolvedValue(opts.metadata ?? null);
  /** Holds the session-end subscriber, so a test can end a source session. */
  const registerEnd = jest.fn().mockReturnValue(() => undefined);
  const service = new ChatSessionService(
    logger as unknown as Logger,
    { broadcastMessage: jest.fn().mockResolvedValue(undefined) } as never,
    {
      get: jest.fn(),
      getWithDefault: jest.fn((key: string, fallback: unknown) =>
        key in autopilotConfig
          ? autopilotConfig[key]
          : key.startsWith('autopilot.')
            ? fallback
            : false,
      ),
    } as unknown as ConfigManager,
    { startChatSession } as never,
    { captureException } as unknown as SentryService,
    { getPort, ensureRegisteredForSubagents } as never,
    stub as never,
    stub as unknown as SubagentRegistryService,
    { intercept } as never,
    { get: metadataGet } as never,
    workspaceProvider,
    {
      type: 'cli',
      extensionPath: APP_PATH,
      globalStoragePath: '/c/ptah-storage',
      workspaceStoragePath: '/c/ptah-workspace-storage',
    } as never,
    { isMcpServerRunning, resolveEnhancedPromptsContent } as never,
    { handleStart } as never,
    { streamEventsToWebview } as never,
    stub as never,
    stub as never,
    createMockModelSettings() as unknown as ModelSettings,
    {
      getProviderKey: jest.fn().mockResolvedValue(undefined),
      setProviderKey: jest.fn().mockResolvedValue(undefined),
      deleteProviderKey: jest.fn().mockResolvedValue(undefined),
      hasProviderKey: jest.fn().mockResolvedValue(false),
    } as never,
    {
      resolveStoredModel: (_path: string, model: string) => model || 'default',
      resolveProviderProfileForWorkspace,
    } as never,
    { resolveSessionFields, resolveVisualReports } as never,
    new SessionMcpStatusRegistry(),
    { register: jest.fn().mockReturnValue(() => undefined) } as never,
    { register: registerEnd } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    createFakeDriverLockCoordinator(),
    undefined,
    undefined,
    modelCatalog as never,
    undefined,
    opts.lifecycleFind ? ({ find: opts.lifecycleFind } as never) : undefined,
  );
  return {
    service,
    modelCatalog,
    startChatSession,
    streamEventsToWebview,
    intercept,
    handleStart,
    getPort,
    ensureRegisteredForSubagents,
    isMcpServerRunning,
    resolveEnhancedPromptsContent,
    resolveProviderProfileForWorkspace,
    resolveSessionFields,
    resolveVisualReports,
    captureException,
    logger,
    metadataGet,
    registerEnd,
  };
}
const HANDOFF_TAB = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
/** The handing-off session, whose role the successor must inherit. */
const SOURCE_TAB = '2b3c4d5e-6f70-4b8c-9dae-1f2a3b4c5d6e';
const HANDOFF_CWD = join(ROOT, 'packages', 'parser');
const HANDOFF_PROMPT = 'SECRET-CONTINUATION continue the parser work';
function handoffParams(
  overrides: Partial<HandoffSessionStartParams> = {},
): HandoffSessionStartParams {
  return {
    tabId: HANDOFF_TAB,
    workspaceRoot: ROOT,
    cwd: HANDOFF_CWD,
    prompt: HANDOFF_PROMPT,
    sessionName: 'Continued: fix the parser',
    model: 'claude-parent-model',
    permissionLevel: 'yolo',
    ...overrides,
  };
}
function childParams(
  overrides: Partial<AgentChildSessionStartParams> = {},
): AgentChildSessionStartParams {
  return {
    tabId: CHILD_TAB,
    workspaceRoot: ROOT,
    worktreePath: WORKTREE,
    prompt: '/clear contract and task text',
    sessionName: 'child: fix the parser',
    model: 'claude-child-model',
    ...overrides,
  };
}
function startConfig(h: Harness): Record<string, unknown> {
  expect(h.startChatSession).toHaveBeenCalledTimes(1);
  return h.startChatSession.mock.calls[0][0] as Record<string, unknown>;
}
describe('ChatSessionService — SDK launch identity (TASK_2026_584)', () => {
  describe('resolveAgentChildModel', () => {
    const input = { workspaceRoot: ROOT, parentSessionId: '', model: 'opus' };
    it('returns an empty list for a named account', async () => {
      const h = makeHarness();
      Object.defineProperty(h.service, 'gateAccount', {
        value: jest.fn().mockResolvedValue({}),
      });
      await expect(h.service.listAgentChildModels(input)).resolves.toEqual([]);
      expect(h.modelCatalog.getSupportedModels).not.toHaveBeenCalled();
    });
    it('returns an empty list when the catalog throws', async () => {
      const h = makeHarness();
      h.modelCatalog.getSupportedModels.mockRejectedValueOnce(
        new Error('catalog offline'),
      );
      await expect(h.service.listAgentChildModels(input)).resolves.toEqual([]);
    });
    it('accepts a concrete ID or a tier alias resolved into the catalog', async () => {
      const h = makeHarness();
      await expect(h.service.resolveAgentChildModel(input)).resolves.toEqual({
        accepted: true,
        resolvedModel: 'claude-opus-4',
      });
      await expect(
        h.service.resolveAgentChildModel({
          ...input,
          model: 'claude-sonnet-4',
        }),
      ).resolves.toEqual({ accepted: true, resolvedModel: 'claude-sonnet-4' });
    });
    describe('native Claude profile', () => {
      const tiers: Partial<Record<'opus' | 'sonnet' | 'haiku', string>> =
        getAnthropicProvider('claude-cli')?.defaultTiers ?? {};
      const preferred = (tier: 'opus' | 'sonnet' | 'haiku'): string => {
        const id = tiers[tier];
        if (!id) throw new Error(`claude-cli has no ${tier} preference`);
        return id;
      };
      function nativeHarness(catalog: readonly string[]): Harness {
        const h = makeHarness();
        h.resolveProviderProfileForWorkspace.mockResolvedValue({
          providerId: 'claude-cli',
          authEnv: {},
        });
        h.modelCatalog.getNativeClaudeModels.mockResolvedValue(
          catalog.map((value) => ({ value })),
        );
        return h;
      }

      it.each(['opus', 'sonnet', 'haiku'] as const)(
        'admits %s as its preference when the live catalog lists it',
        async (tier) => {
          const h = nativeHarness([
            preferred('opus'),
            preferred('sonnet'),
            preferred('haiku'),
          ]);
          await expect(
            h.service.resolveAgentChildModel({ ...input, model: tier }),
          ).resolves.toEqual({
            accepted: true,
            resolvedModel: preferred(tier),
          });
          expect(h.modelCatalog.getNativeClaudeModels).toHaveBeenCalled();
          expect(h.modelCatalog.resolveModelId).not.toHaveBeenCalled();
          expect(h.modelCatalog.getSupportedModels).not.toHaveBeenCalled();
          expect(
            h.modelCatalog.getModelsForProviderProfile,
          ).not.toHaveBeenCalled();
        },
      );

      it('admits the live successor of a retired preference and warns', async () => {
        const h = nativeHarness(['claude-opus-99-1', 'claude-opus-99-0']);
        await expect(
          h.service.resolveAgentChildModel({ ...input, model: 'opus' }),
        ).resolves.toEqual({
          accepted: true,
          resolvedModel: 'claude-opus-99-0',
        });
        expect(h.logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('Native tier preference is not live'),
          expect.objectContaining({
            tier: 'opus',
            preferred: preferred('opus'),
          }),
        );
      });

      it('admits fable as the newest live claude-fable id', async () => {
        const h = nativeHarness([
          'claude-fable-5-2',
          'claude-fable-5-10',
          'claude-fable-5[1m]',
        ]);
        await expect(
          h.service.resolveAgentChildModel({ ...input, model: 'fable' }),
        ).resolves.toEqual({
          accepted: true,
          resolvedModel: 'claude-fable-5-10',
        });
      });

      it('admits a concrete live id and refuses one the catalog does not list', async () => {
        const h = nativeHarness(['claude-live-model']);
        await expect(
          h.service.resolveAgentChildModel({
            ...input,
            model: 'claude-live-model',
          }),
        ).resolves.toEqual({
          accepted: true,
          resolvedModel: 'claude-live-model',
        });
        await expect(
          h.service.resolveAgentChildModel({
            ...input,
            model: 'claude-not-listed',
          }),
        ).resolves.toMatchObject({
          accepted: false,
          code: 'invalid-model',
          acceptedModels: ['claude-live-model'],
        });
      });

      it('lists only the discovered native ids, without duplicates', async () => {
        const h = nativeHarness([
          'claude-opus-4',
          'claude-opus-4',
          'claude-live-model',
        ]);
        await expect(h.service.listAgentChildModels(input)).resolves.toEqual([
          'claude-opus-4',
          'claude-live-model',
        ]);
      });

      it('passes the requested model through on an empty catalog and warns once (S-C)', async () => {
        const h = nativeHarness([]);
        await expect(
          h.service.resolveAgentChildModel({ ...input, model: 'opus' }),
        ).resolves.toEqual({ accepted: true, resolvedModel: 'opus' });
        await expect(
          h.service.resolveAgentChildModel({
            ...input,
            model: 'claude-any-model',
          }),
        ).resolves.toEqual({
          accepted: true,
          resolvedModel: 'claude-any-model',
        });
        const passThroughWarns = h.logger.warn.mock.calls.filter(([message]) =>
          String(message).includes('passing the requested child model through'),
        );
        expect(passThroughWarns).toHaveLength(1);
        expect(h.logger.warn).not.toHaveBeenCalledWith(
          '[ChatSessionService] Provider returned an empty model catalog',
        );
      });

      it('passes the requested model through when the native catalog read throws (S-C)', async () => {
        const h = nativeHarness([]);
        h.modelCatalog.getNativeClaudeModels.mockRejectedValue(
          new Error('native login offline'),
        );
        await expect(
          h.service.resolveAgentChildModel({ ...input, model: 'sonnet' }),
        ).resolves.toEqual({ accepted: true, resolvedModel: 'sonnet' });
      });
    });
    it('still refuses an empty catalog for a non-native profile', async () => {
      const h = makeHarness();
      h.resolveProviderProfileForWorkspace.mockResolvedValue({
        providerId: 'workspace-provider',
        authEnv: { ANTHROPIC_API_KEY: 'test-key' },
      });
      h.modelCatalog.getModelsForProviderProfile.mockResolvedValue([]);
      await expect(
        h.service.resolveAgentChildModel({ ...input, model: 'opus' }),
      ).resolves.toMatchObject({
        accepted: false,
        code: 'model-catalog-unavailable',
      });
    });
    it('still refuses an empty ambient catalog without a profile', async () => {
      const h = makeHarness();
      h.modelCatalog.getSupportedModels.mockResolvedValue([]);
      await expect(
        h.service.resolveAgentChildModel(input),
      ).resolves.toMatchObject({
        accepted: false,
        code: 'model-catalog-unavailable',
      });
    });
    it('does not add native models or aliases to a third-party profile', async () => {
      const h = makeHarness();
      h.resolveProviderProfileForWorkspace.mockResolvedValue({
        providerId: 'workspace-provider',
        authEnv: { ANTHROPIC_API_KEY: 'test-key' },
      });
      await expect(h.service.listAgentChildModels(input)).resolves.toEqual([
        'workspace-model',
      ]);
      for (const model of ['opus', 'claude-opus-5-5', 'fable']) {
        await expect(
          h.service.resolveAgentChildModel({ ...input, model }),
        ).resolves.toMatchObject({
          accepted: false,
          code: 'invalid-model',
          acceptedModels: ['workspace-model'],
        });
      }
      expect(h.modelCatalog.getNativeClaudeModels).not.toHaveBeenCalled();
    });
    it('refuses an unknown ID with the account catalog', async () => {
      const h = makeHarness();
      await expect(
        h.service.resolveAgentChildModel({ ...input, model: 'unknown' }),
      ).resolves.toMatchObject({
        accepted: false,
        code: 'invalid-model',
        acceptedModels: ['claude-opus-4', 'claude-sonnet-4'],
      });
    });
    it('admits only workspace provider models when the ambient provider differs', async () => {
      const h = makeHarness();
      const profile = {
        providerId: 'workspace-provider',
        authEnv: {
          ANTHROPIC_BASE_URL: 'https://workspace.example.test',
          ANTHROPIC_AUTH_TOKEN: 'workspace-token',
        },
        model: 'workspace-model',
      };
      h.resolveProviderProfileForWorkspace.mockResolvedValue(profile);
      h.modelCatalog.getSupportedModels.mockResolvedValue([
        { value: 'ambient-only-model' },
      ]);
      await expect(
        h.service.resolveAgentChildModel({
          ...input,
          model: 'workspace-model',
        }),
      ).resolves.toEqual({ accepted: true, resolvedModel: 'workspace-model' });
      await expect(
        h.service.resolveAgentChildModel({
          ...input,
          model: 'ambient-only-model',
        }),
      ).resolves.toMatchObject({
        accepted: false,
        code: 'invalid-model',
        acceptedModels: ['workspace-model'],
      });
      expect(h.modelCatalog.getModelsForProviderProfile).toHaveBeenCalledWith(
        profile,
      );
      expect(h.modelCatalog.getSupportedModels).not.toHaveBeenCalled();
    });
    it('keeps provider text out of logs and errors for a workspace profile', async () => {
      const h = makeHarness();
      const sentinel = 'sk-sentinel-credential';
      const profile = {
        providerId: 'workspace-provider',
        authEnv: {
          ANTHROPIC_BASE_URL: 'https://workspace.example.test',
          ANTHROPIC_AUTH_TOKEN: 'workspace-token',
        },
        model: 'workspace-model',
      };
      h.resolveProviderProfileForWorkspace.mockResolvedValue(profile);
      await h.service.resolveAgentChildModel({
        ...input,
        model: 'workspace-model',
      });
      expect(h.modelCatalog.resolveModelId).toHaveBeenCalledWith(
        'workspace-model',
        profile.authEnv,
        true,
      );
      h.modelCatalog.getModelsForProviderProfile.mockRejectedValue(
        new Error(`provider echoed ${sentinel}`),
      );
      const refused = await h.service.resolveAgentChildModel({
        ...input,
        model: 'workspace-model',
      });
      expect(refused).toMatchObject({
        accepted: false,
        code: 'model-catalog-unavailable',
      });
      expect(JSON.stringify(refused)).not.toContain(sentinel);
      const logged = [
        h.logger.debug,
        h.logger.info,
        h.logger.warn,
        h.logger.error,
      ]
        .flatMap((log) => log.mock.calls.flat())
        .map((arg: unknown) =>
          arg instanceof Error
            ? `${arg.message} ${arg.stack ?? ''}`
            : JSON.stringify(arg),
        );
      expect(logged.join(' ')).not.toContain(sentinel);
    });
    it('refuses an unavailable catalog', async () => {
      const h = makeHarness();
      h.modelCatalog.getSupportedModels.mockRejectedValueOnce(
        new Error('catalog offline'),
      );
      await expect(
        h.service.resolveAgentChildModel(input),
      ).resolves.toMatchObject({
        accepted: false,
        code: 'model-catalog-unavailable',
        message: expect.stringContaining('catalog offline'),
      });
    });
    it('refuses an explicit model on a named account without reading the ambient catalog', async () => {
      const h = makeHarness();
      Object.defineProperty(h.service, 'gateAccount', {
        value: jest.fn().mockResolvedValue({}),
      });
      const result = await h.service.resolveAgentChildModel(input);
      expect(result).toMatchObject({
        accepted: false,
        code: 'model-catalog-unavailable',
      });
      expect(result.accepted ? '' : result.message).toContain('omit model');
      expect(result.accepted ? '' : result.message).toContain(
        'effort is still accepted',
      );
      expect(h.modelCatalog.getSupportedModels).not.toHaveBeenCalled();
    });
  });
  describe('startSession (chat:start) — unchanged for existing callers', () => {
    it('returns classified native runtime start failures as RPC result data', async () => {
      const h = makeHarness();
      const failure = new mockCodexChatAdapterError('runtime-failed', 'open');
      h.startChatSession.mockRejectedValueOnce(failure);
      await expect(
        h.service.startSession({
          tabId: 'tab-1',
          prompt: 'Hello',
          workspacePath: ROOT,
        }),
      ).resolves.toEqual({
        success: false,
        errorCode: 'CODEX_RUNTIME_FAILED',
        error: 'Codex chat could not complete the operation.',
        attachmentsNeverAdmitted: true,
      });
    });
    it('passes workspaceId === projectPath === the workspace path, without a permission level', async () => {
      const h = makeHarness();
      const result = await h.service.startSession({
        tabId: 'tab-1',
        prompt: 'Hello',
        workspacePath: ROOT,
        options: { model: 'claude-picked' },
      });
      expect(result).toEqual({ success: true });
      const config = startConfig(h);
      expect(config['workspaceId']).toBe(ROOT);
      expect(config['projectPath']).toBe(ROOT);
      expect(config['tabId']).toBe('tab-1');
      expect(config['prompt']).toBe('Hello');
      expect(config['model']).toBe('claude-picked');
      expect(config['mcpServerRunning']).toBe(true);
      expect(config['enhancedPromptsContent']).toBe('enhanced prompt body');
      expect('permissionLevel' in config).toBe(false);
    });
    it('carries questionCards into the start config only when the request has it', async () => {
      const withFlag = makeHarness();
      await withFlag.service.startSession({
        tabId: 'tab-1',
        prompt: 'Hello',
        workspacePath: ROOT,
        questionCards: 'page',
      });
      expect(startConfig(withFlag)['questionCards']).toBe('page');
      const without = makeHarness();
      await without.service.startSession({
        tabId: 'tab-1',
        prompt: 'Hello',
        workspacePath: ROOT,
      });
      expect('questionCards' in startConfig(without)).toBe(false);
    });
    it('resolves prompts, provider profile and output style for the workspace path', async () => {
      const h = makeHarness();
      await h.service.startSession({
        tabId: 'tab-1',
        prompt: 'Hello',
        workspacePath: ROOT,
        options: { model: 'claude-picked' },
      });
      expect(h.resolveEnhancedPromptsContent).toHaveBeenCalledWith(ROOT);
      expect(h.resolveProviderProfileForWorkspace).toHaveBeenCalledWith(
        ROOT,
        'claude-picked',
      );
      expect(h.resolveSessionFields).toHaveBeenCalledWith({
        workspaceRoot: ROOT,
        selectedStyleName: null,
      });
    });
    it('still reads the .mcp.json registration and downgrades MCP when it is absent', async () => {
      const h = makeHarness();
      h.ensureRegisteredForSubagents.mockResolvedValueOnce({
        registered: false,
        reason: 'lock contended',
      });
      await h.service.startSession({
        tabId: 'tab-1',
        prompt: 'Hello',
        workspacePath: ROOT,
      });
      expect(h.ensureRegisteredForSubagents).toHaveBeenCalledTimes(1);
      expect(startConfig(h)['mcpServerRunning']).toBe(false);
    });
    it('still runs the slash-command intercept and streams under the tab id with the surface mode', async () => {
      const h = makeHarness();
      await h.service.startSession({
        tabId: 'tab-1',
        prompt: 'Hello',
        workspacePath: ROOT,
        surfaceMode: true,
      });
      expect(h.intercept).toHaveBeenCalledWith('Hello');
      const stream = await h.startChatSession.mock.results[0].value;
      expect(h.streamEventsToWebview).toHaveBeenCalledWith(
        'tab-1',
        stream,
        'tab-1',
        true,
      );
    });
  });
  describe('answer audience and the visual reports switch (TASK_2026_2652)', () => {
    it('marks a main chat start as answering the user, with the switch snapshot', async () => {
      const h = makeHarness();
      await h.service.startSession({
        tabId: 'tab-1',
        prompt: 'Hello',
        workspacePath: ROOT,
      });
      const config = startConfig(h);
      expect(config['answerAudience']).toBe('user');
      expect(config['visualReports']).toEqual({
        enabled: true,
        selectedStyleName: null,
      });
      // The active-workspace scope the style activation reads: one read
      // feeds both the style and the gate.
      expect(h.resolveVisualReports).toHaveBeenCalledWith();
      expect(h.resolveSessionFields).toHaveBeenCalledWith({
        workspaceRoot: ROOT,
        selectedStyleName: null,
      });
    });

    it.each([
      ['a surface chat', { surfaceMode: true }],
      ['an apps chat', { mcpToolProfile: 'apps' as const }],
    ])('keeps %s as agent with the switch on', async (_label, extra) => {
      const h = makeHarness();
      await h.service.startSession({
        tabId: 'tab-1',
        prompt: 'Hello',
        workspacePath: ROOT,
        ...extra,
      });
      const config = startConfig(h);
      expect('answerAudience' in config).toBe(false);
      expect('visualReports' in config).toBe(false);
      expect(h.resolveVisualReports).not.toHaveBeenCalled();
    });

    it('keeps a child session (ptah_session_start) as agent with the switch on', async () => {
      const h = makeHarness();
      await h.service.startAgentChildSession(childParams());
      const config = startConfig(h);
      expect('answerAudience' in config).toBe(false);
      expect('visualReports' in config).toBe(false);
      expect('ptahUiFence' in config).toBe(false);
      expect(h.resolveVisualReports).not.toHaveBeenCalled();
    });

    it('keeps a handoff session as agent with the switch on', async () => {
      const h = makeHarness();
      await h.service.startHandoffSession(handoffParams());
      const config = startConfig(h);
      expect('answerAudience' in config).toBe(false);
      expect('visualReports' in config).toBe(false);
      expect(h.resolveVisualReports).not.toHaveBeenCalled();
    });
  });

  describe('startAgentChildSession', () => {
    it('reports only the tool profile evidence returned by the SDK start', async () => {
      const h = makeHarness();
      expect(await h.service.startAgentChildSession(childParams())).toEqual({
        success: true,
      });
      const observed = makeHarness();
      observed.startChatSession.mockResolvedValueOnce({
        [Symbol.asyncIterator]: jest.fn(),
        toolProfileApplied: true,
      });
      expect(
        await observed.service.startAgentChildSession(childParams()),
      ).toEqual({
        success: true,
        toolProfileApplied: true,
      });
    });
    it('puts explicit effort into SDK launch options', async () => {
      const h = makeHarness();
      await h.service.startAgentChildSession(childParams({ effort: 'high' }));
      expect(startConfig(h)['effort']).toBe('high');
    });
    it('deduplicates an ancestor by physical identity', async () => {
      const alias = join(ROOT, 'parent-alias');
      symlinkSync(
        join(ROOT, 'parent'),
        alias,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const h = makeHarness({
        metadata: {
          workspaceId: ROOT,
          workingDirectory: ROOT,
          pluginConfigAncestorRoots: [alias, join(ROOT, 'parent')],
        },
      });
      const result = await h.service.startAgentChildSession(
        childParams({ sourceSessionId: 'source' as never }),
      );
      expect(result.success).toBe(true);
      expect(startConfig(h)['pluginConfigAncestorRoots']).toEqual([
        ROOT,
        join(ROOT, 'parent'),
      ]);
    });
    it('refuses a removed ancestor before the SDK launch', async () => {
      const h = makeHarness({
        metadata: {
          workspaceId: ROOT,
          workingDirectory: ROOT,
          pluginConfigAncestorRoots: [join(ROOT, 'removed-ancestor')],
        },
      });
      const result = await h.service.startAgentChildSession(
        childParams({ sourceSessionId: 'source' as never }),
      );
      expect(result.success).toBe(false);
      expect(h.startChatSession).not.toHaveBeenCalled();
      expect(h.resolveEnhancedPromptsContent).not.toHaveBeenCalled();
    });
    it('captures the authoritative source root and saved ancestors in order', async () => {
      const h = makeHarness({
        metadata: {
          workspaceId: ROOT,
          workingDirectory: ROOT,
          pluginConfigAncestorRoots: [`${TEST_ROOT}/my-repo/parent`, ROOT],
        },
      });
      const result = await h.service.startAgentChildSession(
        childParams({
          sourceSessionId: 'source' as never,
        }),
      );
      expect(result.success).toBe(true);
      expect(startConfig(h)['pluginConfigAncestorRoots']).toEqual([
        ROOT,
        join(ROOT, 'parent'),
      ]);
    });
    it('refuses an unresolved or mismatched source before SDK launch', async () => {
      const h = makeHarness();
      expect(
        (
          await h.service.startAgentChildSession(
            childParams({ sourceSessionId: 'missing' as never }),
          )
        ).success,
      ).toBe(false);
      h.metadataGet.mockResolvedValue({
        workspaceId: ROOT,
        workingDirectory: `${TEST_ROOT}/my-repo/other`,
      });
      expect(
        (
          await h.service.startAgentChildSession(
            childParams({ sourceSessionId: 'mismatch' as never }),
          )
        ).success,
      ).toBe(false);
      h.metadataGet.mockResolvedValue({
        workspaceId: '',
        workingDirectory: '',
      });
      expect(
        (
          await h.service.startAgentChildSession(
            childParams({ sourceSessionId: 'missing-root' as never }),
          )
        ).success,
      ).toBe(false);
      expect(h.startChatSession).not.toHaveBeenCalled();
    });
    it('uses only the validated immediate root without a source', async () => {
      const h = makeHarness();
      await h.service.startAgentChildSession(childParams());
      expect(startConfig(h)['pluginConfigAncestorRoots']).toEqual([ROOT]);
    });
    it('uses the live pre-bind source chain for a nested child', async () => {
      const h = makeHarness();
      await h.service.startAgentChildSession(childParams());
      await h.service.startAgentChildSession(
        childParams({
          tabId: 'grandchild',
          workspaceRoot: WORKTREE,
          worktreePath: `${WORKTREE}/nested`,
          sourceSessionId: CHILD_TAB as never,
        }),
      );
      expect(
        h.startChatSession.mock.calls[1][0].pluginConfigAncestorRoots,
      ).toEqual([WORKTREE, ROOT]);
    });
    it('passes workspaceId = root, projectPath = worktree and the parent permission level', async () => {
      const h = makeHarness();
      const result = await h.service.startAgentChildSession(
        childParams({ permissionLevel: 'yolo' }),
      );
      expect(result).toEqual({ success: true });
      const config = startConfig(h);
      expect(config['workspaceId']).toBe(ROOT);
      expect(config['projectPath']).toBe(WORKTREE);
      expect(config['permissionLevel']).toBe('yolo');
      expect(config['tabId']).toBe(CHILD_TAB);
      expect(config['prompt']).toBe('/clear contract and task text');
      expect(config['name']).toBe('child: fix the parser');
      expect(config['model']).toBe('claude-child-model');
    });
    describe('permission level (TASK_2026_660)', () => {
      it('starts the child of a full-autopilot parent at yolo, even when the saved level is lower', async () => {
        const h = makeHarness({
          autopilot: { enabled: true, permissionLevel: 'auto-edit' },
        });
        await h.service.startAgentChildSession(
          childParams({ permissionLevel: 'yolo' }),
        );
        expect(startConfig(h)['permissionLevel']).toBe('yolo');
      });
      it.each(['ask', 'auto-edit'] as const)(
        'starts the child of a %s parent at %s, not a fixed default',
        async (level) => {
          const h = makeHarness({
            autopilot: { enabled: true, permissionLevel: 'yolo' },
          });
          await h.service.startAgentChildSession(
            childParams({ permissionLevel: level }),
          );
          expect(startConfig(h)['permissionLevel']).toBe(level);
        },
      );
      it('starts the child of a plan parent at plan', async () => {
        const h = makeHarness();
        await h.service.startAgentChildSession(
          childParams({ permissionLevel: 'plan' }),
        );
        expect(startConfig(h)['permissionLevel']).toBe('plan');
      });
      it('starts the child at ask when the parent record is missing, even with a saved yolo level', async () => {
        // No parent level reached the service (no lifecycle record, or it
        // vanished between lookups): the saved global level must not escalate.
        const h = makeHarness({
          autopilot: { enabled: true, permissionLevel: 'yolo' },
        });
        await h.service.startAgentChildSession(childParams());
        expect(startConfig(h)['permissionLevel']).toBe('ask');
      });
      it('starts the child at ask when the parent level is unknown and autopilot is off', async () => {
        const h = makeHarness({
          autopilot: { enabled: false, permissionLevel: 'auto-edit' },
        });
        await h.service.startAgentChildSession(childParams());
        expect(startConfig(h)['permissionLevel']).toBe('ask');
      });
    });
    it('resolves prompts, provider profile and output style for the workspace root, not the worktree', async () => {
      const h = makeHarness();
      await h.service.startAgentChildSession(childParams());
      expect(startConfig(h)).not.toHaveProperty('preset');
      expect(h.resolveEnhancedPromptsContent).toHaveBeenCalledWith(ROOT);
      expect(h.resolveProviderProfileForWorkspace).toHaveBeenCalledWith(
        ROOT,
        'claude-child-model',
      );
      expect(h.resolveSessionFields).toHaveBeenCalledWith({
        workspaceRoot: ROOT,
      });
    });
    it('derives mcpServerRunning from the server port and never consults the active-root .mcp.json', async () => {
      const h = makeHarness({ port: 4321 });
      h.isMcpServerRunning.mockReturnValue(false);
      await h.service.startAgentChildSession(childParams());
      expect(startConfig(h)['mcpServerRunning']).toBe(true);
      expect(h.ensureRegisteredForSubagents).not.toHaveBeenCalled();
    });
    it('starts without MCP when the server has no port', async () => {
      const h = makeHarness({ port: null });
      await h.service.startAgentChildSession(childParams());
      expect(startConfig(h)['mcpServerRunning']).toBe(false);
    });
    it('skips the slash-command intercept and the Ptah-CLI branch', async () => {
      const h = makeHarness();
      await h.service.startAgentChildSession(childParams());
      expect(h.intercept).not.toHaveBeenCalled();
      expect(h.handleStart).not.toHaveBeenCalled();
    });
    it('streams the child under its own tab id, outside any surface mode', async () => {
      const h = makeHarness();
      await h.service.startAgentChildSession(childParams());
      const stream = await h.startChatSession.mock.results[0].value;
      expect(h.streamEventsToWebview).toHaveBeenCalledWith(
        CHILD_TAB,
        stream,
        CHILD_TAB,
        undefined,
      );
    });
    it('refuses a worktree outside every open folder without starting', async () => {
      const h = makeHarness();
      const result = await h.service.startAgentChildSession(
        childParams({ worktreePath: '/tmp/elsewhere/child-1' }),
      );
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Access denied/);
      expect(h.startChatSession).not.toHaveBeenCalled();
    });
    it('refuses a workspace root outside every open folder before any launch work', async () => {
      const h = makeHarness();
      const result = await h.service.startAgentChildSession(
        childParams({ workspaceRoot: '/tmp/elsewhere' }),
      );
      expect(result).toEqual({
        success: false,
        error: 'Access denied: workspace root is not inside an open folder.',
      });
      expect(h.startChatSession).not.toHaveBeenCalled();
      expect(h.resolveEnhancedPromptsContent).not.toHaveBeenCalled();
      expect(h.resolveProviderProfileForWorkspace).not.toHaveBeenCalled();
      expect(h.getPort).not.toHaveBeenCalled();
    });
    it('refuses an unsafe worktree path without starting', async () => {
      const h = makeHarness({ folders: [`${TEST_ROOT}`] });
      const result = await h.service.startAgentChildSession(
        childParams({ workspaceRoot: `${TEST_ROOT}`, worktreePath: APP_PATH }),
      );
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Cannot start a session in this folder/);
      expect(h.startChatSession).not.toHaveBeenCalled();
    });
    it('result-shapes an SDK start failure instead of throwing', async () => {
      const h = makeHarness();
      h.startChatSession.mockRejectedValueOnce(new Error('sdk exploded'));
      const result = await h.service.startAgentChildSession(childParams());
      expect(result).toEqual({ success: false, error: 'sdk exploded' });
      expect(h.streamEventsToWebview).not.toHaveBeenCalled();
      expect(h.captureException).toHaveBeenCalledWith(expect.any(Error), {
        errorSource: 'ChatSessionService.startAgentChildSession',
      });
    });
  });
  it('preserves a source chain on a same-root handoff', async () => {
    const h = makeHarness({
      metadata: {
        workspaceId: ROOT,
        workingDirectory: HANDOFF_CWD,
        pluginConfigAncestorRoots: [ROOT],
      },
    });
    const result = await h.service.startHandoffSession(
      handoffParams({
        workspaceRoot: HANDOFF_CWD,
        sourceSessionId: 'source' as never,
      }),
    );
    expect(result.success).toBe(true);
    expect(startConfig(h)['pluginConfigAncestorRoots']).toEqual([ROOT]);
  });
  describe('startHandoffSession (TASK_2026_655)', () => {
    function loggedText(h: Harness): string {
      return JSON.stringify([
        h.logger.debug.mock.calls,
        h.logger.info.mock.calls,
        h.logger.warn.mock.calls,
        h.logger.error.mock.calls,
      ]);
    }
    it('starts a top-level session in the caller cwd with its permission level and model', async () => {
      const h = makeHarness();
      const result = await h.service.startHandoffSession(handoffParams());
      expect(result).toEqual({ success: true });
      const config = startConfig(h);
      expect(config).not.toHaveProperty('preset');
      expect(config['tabId']).toBe(HANDOFF_TAB);
      expect(config['workspaceId']).toBe(ROOT);
      expect(config['projectPath']).toBe(HANDOFF_CWD);
      expect(config['permissionLevel']).toBe('yolo');
      expect(config['prompt']).toBe(HANDOFF_PROMPT);
      expect(config['name']).toBe('Continued: fix the parser');
      expect(config['model']).toBe('claude-parent-model');
      expect(config['mcpServerRunning']).toBe(true);
      expect(h.resolveEnhancedPromptsContent).toHaveBeenCalledWith(ROOT);
      expect(h.resolveProviderProfileForWorkspace).toHaveBeenCalledWith(
        ROOT,
        'claude-parent-model',
      );
      expect(h.intercept).not.toHaveBeenCalled();
      expect(h.handleStart).not.toHaveBeenCalled();
      expect(h.ensureRegisteredForSubagents).not.toHaveBeenCalled();
      const stream = await h.startChatSession.mock.results[0].value;
      expect(h.streamEventsToWebview).toHaveBeenCalledWith(
        HANDOFF_TAB,
        stream,
        HANDOFF_TAB,
        undefined,
      );
      expect(loggedText(h)).not.toContain('SECRET-CONTINUATION');
    });
    it.each(['yolo', 'plan', 'ask', 'auto-edit'] as const)(
      'starts the new session at the caller level %s',
      async (level) => {
        const h = makeHarness();
        await h.service.startHandoffSession(
          handoffParams({ permissionLevel: level }),
        );
        expect(startConfig(h)['permissionLevel']).toBe(level);
      },
    );
    it('keeps the global default level when the caller had none, never forcing auto-edit', async () => {
      const h = makeHarness();
      await h.service.startHandoffSession(
        handoffParams({ permissionLevel: undefined }),
      );
      expect(startConfig(h)).not.toHaveProperty('permissionLevel');
    });
    // TASK_2026_2470 (review finding S-1): the successor continues the
    // handing-off session's work, so it must also continue under its role.
    // Without the carry it received Edit, Write and Bash, and the restricted
    // orchestrator could lift its own restriction with one handoff.
    describe('session role carry (TASK_2026_2470)', () => {
      async function startSource(
        h: Harness,
        sessionRole?: 'command-center',
      ): Promise<void> {
        const result = await h.service.startSession({
          tabId: SOURCE_TAB,
          prompt: 'delegate the parser work',
          workspacePath: ROOT,
          ...(sessionRole ? { sessionRole } : {}),
        });
        expect(result).toMatchObject({ success: true });
      }
      /** The successor's launch config: the handoff is always the last launch. */
      function handoffConfig(h: Harness): Record<string, unknown> {
        const calls = h.startChatSession.mock.calls;
        expect(calls.length).toBeGreaterThan(1);
        return calls[calls.length - 1][0] as Record<string, unknown>;
      }
      /**
       * End the source session, keeping a recovery record only. The subscriber
       * does its role bookkeeping first and then persists resume state, which
       * this harness does not stub. The later failure is not what these tests
       * cover, and each one asserts the role outcome, so a move of the role
       * bookkeeping past that point still fails the test.
       */
      function endSource(h: Harness): void {
        try {
          h.registerEnd.mock.calls[0][0]({
            sessionId: SOURCE_TAB,
            workspaceRoot: ROOT,
            pendingContinuation: {
              tabId: SOURCE_TAB,
              text: 'rest',
              yieldedAt: 1,
            },
          });
        } catch {
          // Resume-state persistence needs a registry this harness has no stub for.
        }
      }
      it('carries the source session role to the successor', async () => {
        const h = makeHarness();
        await startSource(h, 'command-center');
        const result = await h.service.startHandoffSession(
          handoffParams({ sourceSessionId: SOURCE_TAB as never }),
        );
        expect(result).toEqual({ success: true });
        expect(handoffConfig(h)['sessionRole']).toBe('command-center');
      });
      it('starts the successor without a role when the source had none', async () => {
        const h = makeHarness();
        await startSource(h);
        await h.service.startHandoffSession(
          handoffParams({ sourceSessionId: SOURCE_TAB as never }),
        );
        expect(handoffConfig(h)).not.toHaveProperty('sessionRole');
      });
      it('carries the role after the source stream already exited', async () => {
        // The end leaves a recovery record only, which is the state a
        // session-budget handoff finds after a stream exit.
        const h = makeHarness({ metadata: SOURCE_METADATA });
        await startSource(h, 'command-center');
        endSource(h);
        const result = await h.service.startHandoffSession(
          handoffParams({ sourceSessionId: SOURCE_TAB as never }),
        );
        expect(result).toEqual({ success: true });
        expect(h.startChatSession).toHaveBeenCalledTimes(2);
        expect(handoffConfig(h)['sessionRole']).toBe('command-center');
      });
      it('drops a stale recovery role when the tab starts an ordinary session', async () => {
        const h = makeHarness();
        await startSource(h, 'command-center');
        endSource(h);
        await startSource(h);
        const result = await h.service.startHandoffSession(
          handoffParams({ sourceSessionId: SOURCE_TAB as never }),
        );
        // Without this the two source launches alone satisfy the call count
        // below, so a refused handoff would pass the assertion vacuously.
        expect(result).toEqual({ success: true });
        expect(h.startChatSession).toHaveBeenCalledTimes(3);
        expect(handoffConfig(h)).not.toHaveProperty('sessionRole');
      });
      /**
       * The source session as the handoff finds it when its tab already
       * closed: metadata on disk, no live start of its own in this harness.
       * The roots match the launch root, so `captureLineage` admits it.
       */
      const SOURCE_METADATA = { workspaceId: ROOT, workingDirectory: ROOT };
      it('carries the role from the live query config when both role maps are empty', async () => {
        // A tab close between the handoff announcement and this launch clears
        // both maps. The launch config of the query record is immutable since
        // `register()`, so it still answers.
        const h = makeHarness({
          metadata: SOURCE_METADATA,
          lifecycleFind: (id) =>
            id === SOURCE_TAB
              ? {
                  tabId: SOURCE_TAB,
                  realSessionId: null,
                  config: { sessionRole: 'command-center' },
                }
              : undefined,
        });
        const result = await h.service.startHandoffSession(
          handoffParams({ sourceSessionId: SOURCE_TAB as never }),
        );
        expect(result).toEqual({ success: true });
        expect(startConfig(h)['sessionRole']).toBe('command-center');
      });
      it('starts the successor without a role when the live query had none', async () => {
        const h = makeHarness({
          metadata: SOURCE_METADATA,
          lifecycleFind: (id) =>
            id === SOURCE_TAB
              ? { tabId: SOURCE_TAB, realSessionId: null, config: {} }
              : undefined,
        });
        await h.service.startHandoffSession(
          handoffParams({ sourceSessionId: SOURCE_TAB as never }),
        );
        expect(startConfig(h)).not.toHaveProperty('sessionRole');
      });
      it('uses the role the caller captured at admission, with every map empty', async () => {
        // The runtime reads the role while the source query token is still the
        // admitted one. Here query teardown and tab cleanup already removed
        // every other source of it, so only the caller's snapshot answers.
        const h = makeHarness({ metadata: SOURCE_METADATA });
        const result = await h.service.startHandoffSession(
          handoffParams({
            sourceSessionId: SOURCE_TAB as never,
            sessionRole: 'command-center',
          }),
        );
        expect(result).toEqual({ success: true });
        expect(startConfig(h)['sessionRole']).toBe('command-center');
      });
      it('starts the successor without a role when the handoff names no source', async () => {
        const h = makeHarness();
        await h.service.startHandoffSession(
          handoffParams({ sourceSessionId: undefined }),
        );
        expect(startConfig(h)).not.toHaveProperty('sessionRole');
      });
    });
    it('derives mcpServerRunning from the server port', async () => {
      const h = makeHarness({ port: null });
      await h.service.startHandoffSession(handoffParams());
      expect(startConfig(h)['mcpServerRunning']).toBe(false);
    });
    it('refuses a workspace root outside every open folder before any launch work', async () => {
      const h = makeHarness();
      const result = await h.service.startHandoffSession(
        handoffParams({ workspaceRoot: '/tmp/elsewhere' }),
      );
      expect(result).toEqual({
        success: false,
        error: 'Access denied: workspace root is not inside an open folder.',
      });
      expect(h.startChatSession).not.toHaveBeenCalled();
      expect(h.resolveEnhancedPromptsContent).not.toHaveBeenCalled();
      expect(h.getPort).not.toHaveBeenCalled();
    });
    it('refuses a cwd outside every open folder without starting', async () => {
      const h = makeHarness();
      const result = await h.service.startHandoffSession(
        handoffParams({ cwd: '/tmp/elsewhere/parser' }),
      );
      expect(result).toEqual({
        success: false,
        error: 'Access denied: working directory is not inside an open folder.',
      });
      expect(h.startChatSession).not.toHaveBeenCalled();
    });
    it('refuses an unsafe cwd without starting', async () => {
      const h = makeHarness({ folders: [`${TEST_ROOT}`] });
      const result = await h.service.startHandoffSession(
        handoffParams({ workspaceRoot: `${TEST_ROOT}`, cwd: APP_PATH }),
      );
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Cannot start a session in this folder/);
      expect(h.startChatSession).not.toHaveBeenCalled();
    });
    it('reports a launch failure by its kind only, never its message', async () => {
      const h = makeHarness();
      const failure = Object.assign(
        new Error(`spawn failed for: ${HANDOFF_PROMPT}`),
        { code: 'ENOENT' },
      );
      h.startChatSession.mockRejectedValueOnce(failure);
      const result = await h.service.startHandoffSession(handoffParams());

      expect(result).toEqual({
        success: false,
        error: 'the session launch failed (Error (ENOENT)).',
      });
      expect(h.streamEventsToWebview).not.toHaveBeenCalled();
      expect(h.captureException).toHaveBeenCalledTimes(1);
      const [captured, context] = h.captureException.mock.calls[0] as [
        Error,
        unknown,
      ];
      expect(context).toEqual({
        errorSource: 'ChatSessionService.startHandoffSession',
      });
      expect(captured.message).not.toContain('SECRET-CONTINUATION');
      expect(loggedText(h)).not.toContain('SECRET-CONTINUATION');
    });

    it('never copies an error name or code that quotes the prompt', async () => {
      const h = makeHarness();
      const failure = Object.assign(new Error(`failed: ${HANDOFF_PROMPT}`), {
        code: `E_${HANDOFF_PROMPT}`,
      });
      failure.name = `Quoting ${HANDOFF_PROMPT}`;
      h.startChatSession.mockRejectedValueOnce(failure);

      const result = await h.service.startHandoffSession(handoffParams());

      expect(result).toEqual({
        success: false,
        error: 'the session launch failed (unknown).',
      });
      const [captured] = h.captureException.mock.calls[0] as [Error];
      expect(captured.message).not.toContain('SECRET-CONTINUATION');
      expect(captured.name).not.toContain('SECRET-CONTINUATION');
      expect(loggedText(h)).not.toContain('SECRET-CONTINUATION');
    });
  });
});
