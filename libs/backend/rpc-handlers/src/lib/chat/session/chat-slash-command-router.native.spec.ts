import 'reflect-metadata';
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
import { resolve } from 'node:path';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { WorkspaceProviderProfileResolver } from '@ptah-extension/auth-providers';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { SessionId, SessionRuntimeIdentity } from '@ptah-extension/shared';
import { ChatSlashCommandRouterService } from './chat-slash-command-router.service';
import {
  ChatRuntimeProfileService,
  type ResolvedChatExecution,
} from './chat-runtime-profile.service';

const sessionId = 'native-session' as SessionId;
const identity: SessionRuntimeIdentity = {
  version: 1,
  sessionId,
  runtime: 'codex-app-server',
  providerId: 'openai-codex',
  workspaceId: '/workspace',
  codex: { normalizedHome: '/codex-home' },
};
const native: ResolvedChatExecution = {
  runtime: 'codex-app-server',
  seed: {
    providerId: 'openai-codex',
    consumer: 'chat',
    workspacePath: '/workspace',
    home: '/codex-home',
    normalizedHome: '/codex-home',
    model: 'gpt-5.4',
  },
  workspacePath: '/workspace',
  cwd: '/workspace',
  config: {},
  modelSubstitution: {
    requested: 'default',
    used: 'gpt-5.4',
    reason: 'not-in-catalog',
  },
};

function harness(
  execution: ResolvedChatExecution = native,
  commandName = 'compact',
) {
  const prepare = jest
    .fn<
      ReturnType<ChatRuntimeProfileService['prepare']>,
      Parameters<ChatRuntimeProfileService['prepare']>
    >()
    .mockResolvedValue(execution);
  const publishRuntimeNotices = jest.fn().mockResolvedValue(undefined);
  const compact = jest.fn().mockResolvedValue(undefined);
  const interruptSession = jest.fn().mockResolvedValue(undefined);
  const closeSession = jest.fn().mockResolvedValue(undefined);
  const isSessionActive = jest.fn().mockReturnValue(true);
  const resumeSession = jest.fn().mockResolvedValue(undefined);
  const resumeSessionForSkillLookup = jest.fn().mockResolvedValue(undefined);
  const setSessionModel = jest.fn().mockResolvedValue(undefined);
  const setSessionEffort = jest.fn().mockResolvedValue(undefined);
  const invokeSkillCommand = jest.fn().mockResolvedValue(false);
  const broadcastMessage = jest.fn().mockResolvedValue(undefined);
  const executeSlashCommand = jest.fn().mockResolvedValue([]);
  const resolveProviderProfileForWorkspace = jest.fn(() => {
    throw new Error('Old resolver must not run');
  });
  const releaseManualReservation = jest.fn();
  const admitManualCompact = jest.fn().mockReturnValue({
    decision: { action: 'send' },
    reservationId: 'reservation',
  });
  const service: ChatSlashCommandRouterService = Object.assign(
    Object.create(ChatSlashCommandRouterService.prototype),
    {
      logger: { info: jest.fn(), warn: jest.fn() },
      modelSettings: { selectedModel: { get: () => 'default' } },
      sdkAdapter: {
        executeSlashCommand,
        interruptSession,
        setSessionModel,
        setSessionEffort,
        isSessionActive,
        resumeSession,
      },
      nativeAdapter: {
        owns: () => true,
        closeSession,
        invokeSkillCommand,
        resumeSessionForSkillLookup,
      },
      webviewManager: { broadcastMessage },
      slashCommandInterceptor: {
        intercept: () =>
          commandName === 'clear'
            ? { action: 'native', commandName, rawCommand: '/clear', args: '' }
            : {
                action: 'new-query',
                commandName,
                rawCommand: '/' + commandName,
              },
      },
      sdkContext: {
        isMcpServerRunning: () => false,
        resolveEnhancedPromptsContent: async () => 'instructions',
      },
      streamBroadcaster: { streamEventsToWebview: jest.fn() },
      workspaceProviderProfileResolver: { resolveProviderProfileForWorkspace },
      metadata: { get: async () => ({ codexExecution: identity }) },
      runtimeProfile: { prepare, publishRuntimeNotices },
      runtimeControls: { compact },
      manualCompactAdmission: {
        requestManualCompact: () => ({ action: 'send' }),
        admitManualCompact,
        releaseManualReservation,
      },
    },
  );
  const route = (
    settings: Pick<
      Parameters<ChatSlashCommandRouterService['routeFollowUpSlashCommand']>[4],
      'model' | 'effort'
    > = {},
  ) =>
    service.routeFollowUpSlashCommand(
      '/' + commandName,
      sessionId,
      'tab',
      '/workspace',
      { prompt: '/' + commandName, sessionId, tabId: 'tab', ...settings },
    );
  return {
    service,
    route,
    prepare,
    publishRuntimeNotices,
    compact,
    interruptSession,
    closeSession,
    invokeSkillCommand,
    isSessionActive,
    resumeSession,
    resumeSessionForSkillLookup,
    setSessionModel,
    setSessionEffort,
    broadcastMessage,
    executeSlashCommand,
    resolveProviderProfileForWorkspace,
    admitManualCompact,
    releaseManualReservation,
  };
}

describe('native slash runtime routing', () => {
  it('awaits native /clear close while idle so the tab can start a new thread', async () => {
    const h = harness(native, 'clear');
    let finishClose: (() => void) | undefined;
    const closing = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    h.closeSession.mockReturnValue(closing);
    const route = h.route();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.interruptSession).toHaveBeenCalledWith(sessionId, 'user-stop');
    expect(h.closeSession).toHaveBeenCalledWith(sessionId);
    expect(h.broadcastMessage).not.toHaveBeenCalled();
    finishClose?.();
    await expect(route).resolves.toEqual({ success: true, sessionId });
    expect(h.broadcastMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sessionId, command: 'clear' }),
    );
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });

  it('interrupts a busy native turn before closing it for /clear', async () => {
    const h = harness(native, 'clear');
    const order: string[] = [];
    h.interruptSession.mockImplementation(async () => {
      order.push('interrupt');
    });
    h.closeSession.mockImplementation(async () => {
      order.push('close');
    });
    await expect(h.route()).resolves.toEqual({ success: true, sessionId });
    expect(order).toEqual(['interrupt', 'close']);
    expect(h.broadcastMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps Claude /clear on its existing interrupt path', async () => {
    const h = harness(native, 'clear');
    Object.assign(h.service, {
      nativeAdapter: { owns: () => false, closeSession: h.closeSession },
    });
    await expect(h.route()).resolves.toEqual({ success: true, sessionId });
    expect(h.interruptSession).toHaveBeenCalledWith(sessionId, 'user-stop');
    expect(h.closeSession).not.toHaveBeenCalled();
    expect(h.broadcastMessage).toHaveBeenCalledTimes(1);
  });

  it('resumes a closed thread before compact without starting a turn', async () => {
    const h = harness();
    let active = false;
    const order: string[] = [];
    const resumeSession = jest.fn(async () => {
      order.push('resume');
      active = true;
      return (async function* () {
        /* Opening alone starts no turn. */
      })();
    });
    Object.assign(h.service, {
      sdkAdapter: {
        isSessionActive: () => active,
        resumeSession,
      },
    });
    h.compact.mockImplementation(async () => {
      expect(active).toBe(true);
      order.push('compact');
    });
    await expect(h.route()).resolves.toEqual({
      success: true,
      sessionId,
      settled: true,
    });
    expect(order).toEqual(['resume', 'compact']);
    expect(resumeSession).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({ prompt: '' }),
    );
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });

  it('compacts through controls, retaining identity without a model notice', async () => {
    const h = harness();
    await expect(h.route()).resolves.toEqual({
      success: true,
      sessionId,
      settled: true,
    });
    expect(h.prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        projectPath: '/workspace',
        enhancedPromptsContent: 'instructions',
      }),
      identity,
      true,
    );
    expect(h.compact).toHaveBeenCalledWith(sessionId);
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
    expect(h.resolveProviderProfileForWorkspace).not.toHaveBeenCalled();
    expect(h.publishRuntimeNotices).not.toHaveBeenCalled();
    expect(h.releaseManualReservation).toHaveBeenCalledWith(
      sessionId,
      'reservation',
    );
  });

  it('keeps legacy compact on executeSlashCommand with the exact profile', async () => {
    const profile = { providerId: 'anthropic', model: 'sonnet', authEnv: {} };
    const h = harness({
      runtime: 'claude-sdk',
      model: 'sonnet',
      providerProfile: profile,
    });
    await expect(h.route()).resolves.toEqual({
      success: true,
      sessionId,
      startedQuery: true,
    });
    expect(h.executeSlashCommand).toHaveBeenCalledWith(
      sessionId,
      '/compact',
      expect.objectContaining({ providerProfile: profile }),
    );
    expect(h.compact).not.toHaveBeenCalled();
    expect(h.publishRuntimeNotices).not.toHaveBeenCalled();
  });

  it('preserves the caller tab id in the slash re-query session config', async () => {
    const h = harness({
      runtime: 'claude-sdk',
      model: 'sonnet',
      providerProfile: {
        providerId: 'anthropic',
        model: 'sonnet',
        authEnv: {},
      },
    });
    await h.route();
    expect(h.executeSlashCommand).toHaveBeenCalledWith(
      sessionId,
      '/compact',
      expect.objectContaining({
        sessionConfig: expect.objectContaining({ tabId: 'tab' }),
      }),
    );
  });

  it.each([
    'model',
    'status',
    'clear-style',
    'context',
    'cost',
    'review',
    'REVIEW',
    'memory',
    'deep-research',
    'example:skill',
  ])('refuses /%s before launching a Codex turn', async (command) => {
    const h = harness(native, command);
    h.invokeSkillCommand.mockResolvedValue(command !== 'example:skill');
    await expect(h.route()).resolves.toEqual({
      success: false,
      sessionId,
      errorCode: 'CODEX_UNSUPPORTED_OPTION',
      error: `Codex app-server does not support /${command} in Ptah chat.`,
    });
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
    expect(h.compact).not.toHaveBeenCalled();
    expect(h.publishRuntimeNotices).not.toHaveBeenCalled();
    expect(h.invokeSkillCommand).toHaveBeenCalledTimes(
      command === 'example:skill' ? 1 : 0,
    );
  });

  it('resumes an inactive Codex session before applying accepted skill settings', async () => {
    const h = harness(native, 'example:skill');
    h.isSessionActive.mockReturnValue(false);
    h.invokeSkillCommand.mockImplementation(
      async (_id, _command, _options, beforeSend: () => Promise<void>) => {
        expect(h.resumeSessionForSkillLookup).toHaveBeenCalledWith(
          sessionId,
          expect.objectContaining({
            model: 'gpt-5.4',
          }),
        );
        expect(h.setSessionModel).not.toHaveBeenCalled();
        await beforeSend();
        expect(h.setSessionModel).toHaveBeenCalledWith(sessionId, 'gpt-5.4');
        expect(h.setSessionEffort).toHaveBeenCalledWith(sessionId, 'high');
        return true;
      },
    );

    await expect(
      h.route({ model: 'gpt-5.4', effort: 'high' }),
    ).resolves.toEqual({
      success: true,
      sessionId,
    });
    expect(h.invokeSkillCommand).toHaveBeenCalledTimes(1);
  });

  it.each([
    'orchestration',
    'session-handoff',
    'example:skill',
    'example:review',
    'example@local:review',
  ])('invokes an advertised /%s as a Codex skill', async (command) => {
    const h = harness(native, command);
    h.invokeSkillCommand.mockResolvedValue(true);
    await expect(h.route()).resolves.toEqual({ success: true, sessionId });
    expect(h.invokeSkillCommand).toHaveBeenCalledWith(
      sessionId,
      '/' + command,
      expect.any(Object),
      expect.any(Function),
    );
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'preserves settings when Codex refuses a skill (active: %s)',
    async (active) => {
      const h = harness(native, 'example:skill');
      h.isSessionActive.mockReturnValue(active);

      await expect(
        h.route({ model: 'gpt-5.4', effort: 'high' }),
      ).resolves.toMatchObject({
        success: false,
        errorCode: 'CODEX_UNSUPPORTED_OPTION',
      });
      expect(h.setSessionModel).not.toHaveBeenCalled();
      expect(h.setSessionEffort).not.toHaveBeenCalled();
      expect(h.resumeSession).not.toHaveBeenCalled();
      expect(h.resumeSessionForSkillLookup).toHaveBeenCalledTimes(
        active ? 0 : 1,
      );
    },
  );

  it('preserves settings when inactive Codex skill lookup throws', async () => {
    const h = harness(native, 'example:skill');
    h.isSessionActive.mockReturnValue(false);
    h.invokeSkillCommand.mockRejectedValue(new Error('Skill lookup failed'));

    await expect(
      h.route({ model: 'gpt-5.4', effort: 'high' }),
    ).resolves.toMatchObject({
      success: false,
      error: 'Skill lookup failed',
    });
    expect(h.resumeSessionForSkillLookup).toHaveBeenCalledTimes(1);
    expect(h.setSessionModel).not.toHaveBeenCalled();
    expect(h.setSessionEffort).not.toHaveBeenCalled();
  });

  it('applies model and effort after lookup accepts a skill on an open Codex session', async () => {
    const h = harness(native, 'example:skill');
    h.invokeSkillCommand.mockImplementation(
      async (_id, _command, _options, beforeSend: () => Promise<void>) => {
        expect(h.setSessionModel).not.toHaveBeenCalled();
        await beforeSend();
        expect(h.setSessionModel).toHaveBeenCalledWith(sessionId, 'gpt-5.4');
        expect(h.setSessionEffort).toHaveBeenCalledWith(sessionId, 'high');
        return true;
      },
    );

    await expect(
      h.route({ model: 'gpt-5.4', effort: 'high' }),
    ).resolves.toEqual({
      success: true,
      sessionId,
    });
    expect(h.invokeSkillCommand).toHaveBeenCalledTimes(1);
  });

  it('coalesces a claim acquired while preparation is pending', async () => {
    const h = harness();
    h.admitManualCompact.mockReturnValue({ decision: { action: 'coalesced' } });
    await expect(h.route()).resolves.toEqual({
      success: true,
      sessionId,
      settled: true,
    });
    expect(h.compact).not.toHaveBeenCalled();
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
    expect(h.publishRuntimeNotices).not.toHaveBeenCalled();
  });

  it('releases admission and returns a failure when native compact fails', async () => {
    const h = harness();
    h.compact.mockRejectedValue(new Error('Compact failed'));
    await expect(h.route()).resolves.toEqual({
      success: false,
      sessionId,
      error: 'Compact failed',
    });
    expect(h.releaseManualReservation).toHaveBeenCalledTimes(1);
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });

  it('fails closed when native controls are missing', async () => {
    const h = harness();
    Object.assign(h.service, { runtimeControls: null });
    await expect(h.route()).resolves.toEqual({
      success: false,
      sessionId,
      error: 'Native session runtime controls are unavailable.',
    });
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });

  it('does not launch when preparation rejects', async () => {
    const h = harness();
    h.prepare.mockRejectedValue(new Error('Workspace refused'));
    await expect(h.route()).resolves.toEqual({
      success: false,
      sessionId,
      error: 'Workspace refused',
    });
    expect(h.compact).not.toHaveBeenCalled();
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });
  it('4651900766: still releases the compact reservation when a typed refusal is rethrown', async () => {
    const h = harness({
      runtime: 'claude-sdk',
      model: 'sonnet',
      providerProfile: {
        providerId: 'anthropic',
        model: 'sonnet',
        authEnv: {},
      },
    });
    const refusal = new RpcUserError('refused', 'PROVIDER_SESSION_UNAVAILABLE');
    h.executeSlashCommand.mockRejectedValue(refusal);
    await expect(h.route()).rejects.toBe(refusal);
    expect(h.admitManualCompact).toHaveBeenCalledTimes(1);
    expect(h.releaseManualReservation).toHaveBeenCalledWith(
      sessionId,
      'reservation',
    );
  });

  it('uses an explicit Claude identity when the metadata service is absent', async () => {
    const h = harness(
      { runtime: 'claude-sdk', model: 'sonnet', providerProfile: undefined },
      'review',
    );
    Object.assign(h.service, { metadata: undefined });
    await h.route();
    expect(h.prepare).toHaveBeenCalledWith(
      expect.any(Object),
      {
        version: 1,
        sessionId,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        workspaceId: '/workspace',
      },
      true,
    );
    expect(h.publishRuntimeNotices).not.toHaveBeenCalled();
  });

  it('refuses a stored Claude slash relaunch after switching the workspace to Codex', async () => {
    const workspace = resolve('/original-workspace');
    const resolveProviderProfileForWorkspace = jest.fn();
    const resolveActiveAuthWithDefault = jest.fn().mockResolvedValue({
      providerId: 'openai-codex',
    });
    const resolver: WorkspaceProviderProfileResolver = Object.assign(
      Object.create(WorkspaceProviderProfileResolver.prototype),
      {
        activeProviderResolver: {
          resolveActiveAuthForPath: () => ({ providerId: 'openai-codex' }),
          resolveActiveAuthWithDefault,
        },
        resolveProviderProfileForWorkspace,
      },
    );
    const broadcastMessage = jest.fn().mockResolvedValue(undefined);
    const runtimeProfile = new ChatRuntimeProfileService(
      resolver,
      createMockWorkspaceProvider({ folders: [workspace] }),
      {
        extensionPath: resolve('/application'),
        globalStoragePath: resolve('/storage'),
      },
      { broadcastMessage },
      { nativeCodex: true },
    );
    const prepare = jest.spyOn(runtimeProfile, 'prepare');
    const h = harness(native, 'review');
    Object.assign(h.service, {
      runtimeProfile,
      modelSettings: { selectedModel: { get: () => 'claude-sonnet' } },
      metadata: {
        get: async () => ({ workspaceId: workspace, providerId: 'anthropic' }),
      },
    });
    await expect(
      h.service.routeFollowUpSlashCommand(
        '/review',
        sessionId,
        'tab',
        workspace,
        {
          prompt: '/review',
          sessionId,
          tabId: 'tab',
        },
      ),
    ).resolves.toMatchObject({
      success: false,
      sessionId,
      errorCode: 'PROVIDER_MISMATCH',
      error:
        'This session runs on Claude (API); this workspace now uses Codex (subscription).',
      providerId: 'anthropic',
    });
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledWith(
      expect.any(Object),
      {
        version: 1,
        sessionId,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        workspaceId: workspace,
      },
      true,
    );
    expect(resolveActiveAuthWithDefault).toHaveBeenCalledWith(
      undefined,
      workspace,
    );
    expect(resolveProviderProfileForWorkspace).not.toHaveBeenCalled();
    expect(broadcastMessage).not.toHaveBeenCalled();
  });

  /** AC 1.5, 5.5, 6.3: /compact on a switched Claude session keeps this exact shape. */
  it('pins the exact /compact PROVIDER_MISMATCH refusal shape after a provider switch', async () => {
    const workspace = resolve('/original-workspace');
    const resolver: WorkspaceProviderProfileResolver = Object.assign(
      Object.create(WorkspaceProviderProfileResolver.prototype),
      {
        activeProviderResolver: {
          resolveActiveAuthForPath: () => ({ providerId: 'openai-codex' }),
          resolveActiveAuthWithDefault: jest.fn().mockResolvedValue({
            providerId: 'openai-codex',
          }),
        },
        resolveProviderProfileForWorkspace: jest.fn(),
      },
    );
    const runtimeProfile = new ChatRuntimeProfileService(
      resolver,
      createMockWorkspaceProvider({ folders: [workspace] }),
      {
        extensionPath: resolve('/application'),
        globalStoragePath: resolve('/storage'),
      },
      { broadcastMessage: jest.fn().mockResolvedValue(undefined) },
      { nativeCodex: true },
    );
    const h = harness(native, 'compact');
    Object.assign(h.service, {
      runtimeProfile,
      modelSettings: { selectedModel: { get: () => 'claude-sonnet' } },
      metadata: {
        get: async () => ({ workspaceId: workspace, providerId: 'anthropic' }),
      },
    });
    const result = await h.service.routeFollowUpSlashCommand(
      '/compact',
      sessionId,
      'tab',
      workspace,
      {
        prompt: '/compact',
        sessionId,
        tabId: 'tab',
      },
    );
    expect(result).toStrictEqual({
      success: false,
      sessionId,
      error:
        'This session runs on Claude (API); this workspace now uses Codex (subscription).',
      errorCode: 'PROVIDER_MISMATCH',
      providerId: 'anthropic',
    });
    expect(Object.keys(result ?? {}).sort()).toEqual([
      'error',
      'errorCode',
      'providerId',
      'sessionId',
      'success',
    ]);
    expect(h.compact).not.toHaveBeenCalled();
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });

  /**
   * The provider-switch /compact redirect lives only in the chat renderer, so
   * a host caller keeps compacting a native thread on its own runtime even
   * when the active provider is Claude.
   */
  it('still compacts a native identity on the host while the active provider is anthropic', async () => {
    const h = harness(native, 'compact');
    Object.assign(h.service, {
      activeProvider: {
        resolveActiveAuthForPath: jest.fn(() => ({
          providerId: 'anthropic',
          authMethod: 'apiKey',
        })),
      },
    });
    await expect(h.route()).resolves.toStrictEqual({
      success: true,
      sessionId,
      settled: true,
    });
    expect(h.prepare).toHaveBeenCalledWith(expect.any(Object), identity, true);
    expect(h.compact).toHaveBeenCalledTimes(1);
    expect(h.compact).toHaveBeenCalledWith(sessionId);
    expect(h.executeSlashCommand).not.toHaveBeenCalled();
  });
});

describe('visual reports fields on the Codex skill lookup resume (TASK_2026_2652)', () => {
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
                codexExecution: identity,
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
      '/example:skill',
      sessionId,
      'tab',
      '/workspace',
      {
        prompt: '/example:skill',
        sessionId,
        tabId: 'tab',
        ptahUiFence: true,
      },
    );

  it('carries the answer audience and the switch on an inactive main chat lookup', async () => {
    const h = harness(native, 'example:skill');
    h.isSessionActive.mockReturnValue(false);
    h.invokeSkillCommand.mockResolvedValue(true);
    const read = withActivation(h);

    await expect(routeWithFence(h)).resolves.toEqual({
      success: true,
      sessionId,
    });

    expect(h.resumeSessionForSkillLookup).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({
        ptahUiFence: true,
        answerAudience: 'user',
        visualReports,
      }),
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('/workspace');
  });

  it('keeps a known child lookup as agent', async () => {
    const h = harness(native, 'example:skill');
    h.isSessionActive.mockReturnValue(false);
    h.invokeSkillCommand.mockResolvedValue(true);
    const read = withActivation(h, true);

    await routeWithFence(h);

    const config = h.resumeSessionForSkillLookup.mock.calls[0][1];
    expect(config).toMatchObject({ ptahUiFence: true });
    expect(config).not.toHaveProperty('answerAudience');
    expect(config).not.toHaveProperty('visualReports');
    expect(read).not.toHaveBeenCalled();
  });
});
