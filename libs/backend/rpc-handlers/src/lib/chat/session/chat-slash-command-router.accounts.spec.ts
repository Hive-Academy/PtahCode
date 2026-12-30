import 'reflect-metadata';
import { SessionChildRegistry } from '@ptah-extension/cli-agent-runtime';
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

import type { Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type {
  ProviderAccountBinding,
  ProviderAccountSelection,
  SessionId,
} from '@ptah-extension/shared';
import { createMockModelSettings } from '../../../test-utils/mock-settings';
import {
  ChatSlashCommandRouterService,
  gateMainSessionAccount,
} from './chat-slash-command-router.service';

/**
 * Main-chat account precedence (implementation-plan rev1 Component 9 table).
 * The gate resolves a selection and never reserves a route: admission, lease
 * and binding belong to the SDK run that receives the resolved selection.
 */

const ROOT = '/c/projects/router-accounts';
const SESSION = '5b0d6f43-5a55-4bd2-9a39-4e0d0b0b7c11' as SessionId;
const TAB = 'c3f0a9a2-8f0c-4f4e-9c36-8d3d4b0b2a10';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const BINDING: ProviderAccountBinding = {
  version: 1,
  provider: 'claude',
  profileId: A,
  routeRevision: 0,
  routeFingerprint: 'a'.repeat(64),
  authEpoch: 0,
  runId: '33333333-3333-4333-8333-333333333333',
  identity: { kind: 'known', ownerKey: 'b'.repeat(64) },
};

function fakes(
  options: {
    bound?: boolean;
    stored?: string | null;
    authMethod?: string;
  } = {},
) {
  const accounts = {
    selection: jest
      .fn()
      .mockReturnValue({ profileId: options.stored ?? null, revision: 1 }),
    lookupBySdkSession: jest.fn(),
    // Tripwires: the gate must never reserve or settle a route.
    admitClaudeRoute: jest.fn(),
    releaseReservation: jest.fn(),
  };
  const authMethod = options.authMethod ?? 'claudeCli';
  const activeProvider = {
    resolveActiveAuthForPath: jest.fn().mockReturnValue({
      authMethod,
      providerId:
        authMethod === 'claudeCli'
          ? 'claude-cli'
          : authMethod === 'apiKey'
            ? 'anthropic'
            : 'openrouter',
    }),
  };
  const metadata = {
    get: jest
      .fn()
      .mockResolvedValue(options.bound ? { accountBinding: BINDING } : null),
    resolveAccountBinding: jest
      .fn()
      .mockResolvedValue(options.bound ? BINDING : null),
    getAccountBound: jest.fn().mockResolvedValue(true),
  };
  return { accounts, activeProvider, metadata };
}

type Fakes = ReturnType<typeof fakes>;

function expectNoReservation(f: Fakes): void {
  expect(f.accounts.admitClaudeRoute).not.toHaveBeenCalled();
  expect(f.accounts.releaseReservation).not.toHaveBeenCalled();
}

const named = (profileId: string) => ({ kind: 'named' as const, profileId });

describe('gateMainSessionAccount precedence on a fresh run', () => {
  it.each<
    [
      string,
      ProviderAccountSelection | undefined,
      string | null,
      ReturnType<typeof named> | undefined,
    ]
  >([
    ['explicit named over a stored default', named(A), B, named(A)],
    [
      'explicit ambient over a stored default',
      { kind: 'ambient' },
      B,
      undefined,
    ],
    ['omitted with a stored default', { kind: 'omitted' }, B, named(B)],
    ['absent with a stored default', undefined, B, named(B)],
    ['omitted without a stored default', { kind: 'omitted' }, null, undefined],
  ])('%s', async (_label, accountSelection, stored, expected) => {
    const f = fakes({ stored });
    await expect(
      gateMainSessionAccount(f, { workspacePath: ROOT, accountSelection }),
    ).resolves.toEqual(expected);
    expectNoReservation(f);
  });

  it('explicit ambient adds no account, auth or storage call', async () => {
    const f = fakes({ stored: B });
    await gateMainSessionAccount(f, {
      workspacePath: ROOT,
      accountSelection: { kind: 'ambient' },
    });
    expect(f.accounts.selection).not.toHaveBeenCalled();
    expect(f.activeProvider.resolveActiveAuthForPath).not.toHaveBeenCalled();
    expect(f.metadata.get).not.toHaveBeenCalled();
  });

  it.each(['apiKey', 'thirdParty'])(
    "a %s provider keeps today's ambient behaviour",
    async (authMethod) => {
      const f = fakes({ stored: B, authMethod });
      await expect(
        gateMainSessionAccount(f, {
          workspacePath: ROOT,
          accountSelection: named(A),
        }),
      ).resolves.toBeUndefined();
      expect(f.accounts.selection).not.toHaveBeenCalled();
      expectNoReservation(f);
    },
  );

  it('a host without the account service refuses a named selection as unavailable-storage', async () => {
    const f = fakes();
    await expect(
      gateMainSessionAccount(
        { metadata: f.metadata },
        { workspacePath: ROOT, accountSelection: named(A) },
      ),
    ).rejects.toMatchObject({ code: 'unavailable-storage' });
  });
});

describe('gateMainSessionAccount precedence on a bound run', () => {
  it.each<[string, ProviderAccountSelection | undefined]>([
    ['absent', undefined],
    ['omitted', { kind: 'omitted' }],
    ['the same profile', named(A)],
  ])(
    '%s selection resolves the stored binding, never the default',
    async (_label, accountSelection) => {
      const f = fakes({ bound: true, stored: B });
      await expect(
        gateMainSessionAccount(f, {
          sessionId: SESSION,
          workspacePath: ROOT,
          accountSelection,
        }),
      ).resolves.toEqual(named(A));
      expect(f.accounts.selection).not.toHaveBeenCalled();
      expectNoReservation(f);
    },
  );

  it.each<[string, ProviderAccountSelection]>([
    ['a different profile', named(B)],
    ['ambient', { kind: 'ambient' }],
  ])(
    '%s refuses conflict and keeps the conversation',
    async (_label, accountSelection) => {
      const f = fakes({ bound: true });
      await expect(
        gateMainSessionAccount(f, { sessionId: SESSION, accountSelection }),
      ).rejects.toMatchObject({ code: 'conflict' });
      expectNoReservation(f);
    },
  );

  it('an unbound legacy session stays ambient and refuses a retroactive named selection', async () => {
    const f = fakes({ stored: B });
    await expect(
      gateMainSessionAccount(f, { sessionId: SESSION }),
    ).resolves.toBeUndefined();
    await expect(
      gateMainSessionAccount(f, {
        sessionId: SESSION,
        accountSelection: named(A),
      }),
    ).rejects.toMatchObject({ code: 'invalid-bound' });
    expect(f.accounts.selection).not.toHaveBeenCalled();
  });
});

describe('ChatSlashCommandRouterService account forwarding', () => {
  function router(f: Fakes, guidance?: string) {
    const stream = (async function* () {
      /* no inference */
    })();
    const sdk = {
      executeSlashCommand: jest.fn().mockResolvedValue(stream),
      interruptSession: jest.fn().mockResolvedValue(undefined),
    };
    const outputStyleActivation = {
      resolveSessionFields: jest
        .fn()
        .mockResolvedValue({ outputStyleName: 'Concise' }),
      resolveVisualReports: jest.fn(() => ({
        enabled: true,
        selectedStyleName: null,
      })),
    };
    type Args = ConstructorParameters<typeof ChatSlashCommandRouterService>;
    const service = new ChatSlashCommandRouterService(
      createMockLogger() as unknown as Logger,
      { broadcastMessage: jest.fn() } as unknown as Args[1],
      createMockModelSettings(),
      sdk as unknown as Args[3],
      {
        intercept: jest.fn().mockReturnValue({
          action: 'new-query',
          commandName: 'review',
          rawCommand: '/review',
        }),
      } as unknown as Args[4],
      {
        isMcpServerRunning: jest.fn().mockReturnValue(false),
        resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(guidance),
      } as unknown as Args[5],
      { streamEventsToWebview: jest.fn() } as unknown as Args[6],
      {
        resolveStoredModel: (_path: string, model: string) =>
          model || 'default',
        resolveProviderProfileForWorkspace: jest
          .fn()
          .mockResolvedValue(undefined),
      } as unknown as Args[7],
      undefined,
      f.accounts as unknown as Args[9],
      f.activeProvider as unknown as Args[10],
      f.metadata as unknown as Args[11],
      undefined,
      undefined,
      undefined,
      undefined,
      new SessionChildRegistry(),
      outputStyleActivation as unknown as Args[17],
    );
    return { service, sdk, outputStyleActivation };
  }

  it.each([
    { guidance: 'Project guidance', preset: 'enhanced' },
    { guidance: '  ', preset: undefined },
    { guidance: undefined, preset: undefined },
    {
      guidance: 'Project guidance',
      preset: undefined,
      mcpToolProfile: 'apps' as const,
    },
    { guidance: 'Project guidance', preset: undefined, surfaceMode: true },
  ])(
    'restores the main-chat prompt mode on slash relaunch (%j)',
    async ({ guidance, preset, mcpToolProfile, surfaceMode }) => {
      const { service, sdk } = router(fakes({ bound: true }), guidance);
      await expect(
        service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
          sessionId: SESSION,
          tabId: TAB,
          prompt: '/review',
          mcpToolProfile,
          surfaceMode,
        }),
      ).resolves.toEqual({
        success: true,
        sessionId: SESSION,
        startedQuery: true,
      });
      expect(
        sdk.executeSlashCommand.mock.calls[0][2].sessionConfig.preset,
      ).toBe(preset);
    },
  );

  it.each([
    { name: 'an ambient main chat', redelivers: true as const },
    {
      name: 'an Apps chat',
      mcpToolProfile: 'apps' as const,
      redelivers: undefined,
    },
    { name: 'a surface chat', surfaceMode: true, redelivers: undefined },
    { name: 'a named-account chat', bound: true, redelivers: undefined },
    { name: 'a child session', child: true, redelivers: undefined },
  ])(
    'opts $name relaunch into continuation redelivery: $redelivers',
    async ({ mcpToolProfile, surfaceMode, bound, child, redelivers }) => {
      const f = fakes(bound ? { bound: true } : undefined);
      if (child) f.metadata.get.mockResolvedValue({ isChildSession: true });
      const { service, sdk } = router(f);
      await expect(
        service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
          sessionId: SESSION,
          tabId: TAB,
          prompt: '/review',
          mcpToolProfile,
          surfaceMode,
        }),
      ).resolves.toEqual({
        success: true,
        sessionId: SESSION,
        startedQuery: true,
      });
      expect(
        sdk.executeSlashCommand.mock.calls[0][2].continuationRedelivery,
      ).toBe(redelivers);
    },
  );

  it('forwards the resolved workspace output style on an enhanced ambient relaunch', async () => {
    const { service, sdk, outputStyleActivation } = router(
      fakes(),
      'Project guidance',
    );
    await expect(
      service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
        sessionId: SESSION,
        tabId: TAB,
        prompt: '/review',
      }),
    ).resolves.toEqual({
      success: true,
      sessionId: SESSION,
      startedQuery: true,
    });
    expect(outputStyleActivation.resolveSessionFields).toHaveBeenCalledWith({
      workspaceRoot: ROOT,
      selectionWorkspacePath: ROOT,
      selectedStyleName: null,
    });
    expect(
      sdk.executeSlashCommand.mock.calls[0][2].sessionConfig,
    ).toMatchObject({
      preset: 'enhanced',
      outputStyleName: 'Concise',
    });
  });

  it('applies the style the gate read, from one selection read (TASK_2026_2652)', async () => {
    const { service, sdk, outputStyleActivation } = router(
      fakes(),
      'Project guidance',
    );
    outputStyleActivation.resolveVisualReports.mockReturnValue({
      enabled: true,
      selectedStyleName: 'Visual Reports',
    } as never);
    await service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
      sessionId: SESSION,
      tabId: TAB,
      prompt: '/review',
    });
    expect(outputStyleActivation.resolveVisualReports).toHaveBeenCalledTimes(1);
    expect(outputStyleActivation.resolveVisualReports).toHaveBeenCalledWith(
      ROOT,
    );
    expect(outputStyleActivation.resolveSessionFields).toHaveBeenCalledWith({
      workspaceRoot: ROOT,
      selectionWorkspacePath: ROOT,
      selectedStyleName: 'Visual Reports',
    });
    expect(
      sdk.executeSlashCommand.mock.calls[0][2].sessionConfig,
    ).toMatchObject({
      visualReports: { enabled: true, selectedStyleName: 'Visual Reports' },
    });
  });

  it('marks a main chat relaunch as answering the user, with the switch snapshot', async () => {
    const { service, sdk, outputStyleActivation } = router(fakes());
    await service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
      sessionId: SESSION,
      tabId: TAB,
      prompt: '/review',
    });
    expect(outputStyleActivation.resolveVisualReports).toHaveBeenCalledWith(
      ROOT,
    );
    expect(
      sdk.executeSlashCommand.mock.calls[0][2].sessionConfig,
    ).toMatchObject({
      answerAudience: 'user',
      visualReports: { enabled: true, selectedStyleName: null },
    });
  });

  it.each([
    { name: 'a child session', child: true },
    { name: 'a surface chat', surfaceMode: true },
    { name: 'an apps chat', mcpToolProfile: 'apps' as const },
  ])(
    'keeps $name relaunch as agent with the switch on',
    async ({ child, surfaceMode, mcpToolProfile }) => {
      const f = fakes();
      if (child) f.metadata.get.mockResolvedValue({ isChildSession: true });
      const { service, sdk, outputStyleActivation } = router(f);
      await service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
        sessionId: SESSION,
        tabId: TAB,
        prompt: '/review',
        surfaceMode,
        mcpToolProfile,
      });
      const config = sdk.executeSlashCommand.mock.calls[0][2].sessionConfig;
      expect(config).not.toHaveProperty('answerAudience');
      expect(config).not.toHaveProperty('visualReports');
      expect(outputStyleActivation.resolveVisualReports).not.toHaveBeenCalled();
    },
  );

  it('keeps a persisted child relaunch on the preset route with an empty registry', async () => {
    const f = fakes();
    f.metadata.get.mockResolvedValue({ isChildSession: true });
    const { service, sdk, outputStyleActivation } = router(
      f,
      'Project guidance',
    );
    await expect(
      service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
        sessionId: SESSION,
        tabId: TAB,
        prompt: '/review',
      }),
    ).resolves.toEqual({
      success: true,
      sessionId: SESSION,
      startedQuery: true,
    });
    const resume = sdk.executeSlashCommand.mock.calls[0][2];
    expect(resume.knownSessionChild).toBe(true);
    expect(resume.sessionConfig).not.toHaveProperty('preset');
    expect(outputStyleActivation.resolveSessionFields).not.toHaveBeenCalled();
  });

  it('a bound session relaunch carries the stored named selection', async () => {
    const f = fakes({ bound: true });
    const { service, sdk } = router(f);
    await expect(
      service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
        sessionId: SESSION,
        tabId: TAB,
        prompt: '/review',
      }),
    ).resolves.toEqual({
      success: true,
      sessionId: SESSION,
      startedQuery: true,
    });
    expect(sdk.executeSlashCommand).toHaveBeenCalledWith(
      SESSION,
      '/review',
      expect.objectContaining({ accountSelection: named(A) }),
    );
    expectNoReservation(f);
  });

  it('an unbound session relaunch keeps the ambient argument shape', async () => {
    const f = fakes({ stored: B });
    const { service, sdk } = router(f);
    await service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
      sessionId: SESSION,
      tabId: TAB,
      prompt: '/review',
    });
    expect(sdk.executeSlashCommand.mock.calls[0][2]).not.toHaveProperty(
      'accountSelection',
    );
    expect(f.accounts.selection).not.toHaveBeenCalled();
  });

  it('a conflicting selection refuses before any relaunch', async () => {
    const f = fakes({ bound: true });
    const { service, sdk } = router(f);
    await expect(
      service.routeFollowUpSlashCommand('/review', SESSION, TAB, ROOT, {
        sessionId: SESSION,
        tabId: TAB,
        prompt: '/review',
        accountSelection: named(B),
      }),
    ).resolves.toMatchObject({
      success: false,
      accountRefusal: { code: 'conflict' },
    });
    expect(sdk.executeSlashCommand).not.toHaveBeenCalled();
  });

  it('a named relaunch refusal keeps its typed code instead of AUTH_REQUIRED', async () => {
    const f = fakes({ bound: true });
    const { service, sdk } = router(f);
    sdk.executeSlashCommand.mockRejectedValue({
      code: 'unavailable-storage',
      summary:
        'The session account could not be verified. The conversation was preserved.',
    });
    const result = await service.routeFollowUpSlashCommand(
      '/review',
      SESSION,
      TAB,
      ROOT,
      {
        sessionId: SESSION,
        tabId: TAB,
        prompt: '/review',
      },
    );
    expect(result).toMatchObject({
      success: false,
      accountRefusal: { code: 'unavailable-storage' },
    });
    expect(result).not.toHaveProperty('errorCode');
  });
});
