import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import 'reflect-metadata';
import { SessionChildRegistry } from '@ptah-extension/cli-agent-runtime';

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
  MonorepoDetectorService: class MonorepoDetectorServiceStub {},
  PatternMatcherService: class PatternMatcherServiceStub {},
  IgnorePatternResolverService: class IgnorePatternResolverServiceStub {},
  ContextSizeOptimizerService: class ContextSizeOptimizerServiceStub {},
  ContextEnrichmentService: class ContextEnrichmentServiceStub {},
}));

import type {
  ConfigManager,
  Logger,
  SentryService,
  SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type {
  ChatContinueParams,
  ChatResumeParams,
  ChatStartParams,
  IAgentAdapter,
  SessionId,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { ModelSettings } from '@ptah-extension/settings-core';

import { createMockModelSettings } from '../../../test-utils/mock-settings';
import { ChatSessionService } from './chat-session.service';
import { SessionMcpStatusRegistry } from './session-mcp-status.registry';

const TEST_ROOT = mkdtempSync(join(tmpdir(), 'ptah-policy-fixture-'));
afterAll(() => rmSync(TEST_ROOT, { recursive: true, force: true }));
mkdirSync(join(TEST_ROOT, 'ptah-ui-flag'), { recursive: true });
const WORKSPACE = `${TEST_ROOT}/ptah-ui-flag`;
const SESSION_ID = 'a6f50775-3f79-4f1a-8fa1-7b9f3d374db4' as SessionId;
const TAB_ID = '9e5af5a8-aa32-4dda-b4a8-69350d65d2da';

interface Harness {
  service: ChatSessionService;
  startChatSession: jest.Mock;
  resumeSession: jest.Mock;
}

function makeHarness(
  enhancedPromptsContent?: string,
  metadata: { isChildSession: boolean } | null = null,
  outputStyleActivation: object = {
    resolveSessionFields: jest.fn().mockResolvedValue({}),
    // The "Visual reports" switch is ON: only a main chat may carry it.
    resolveVisualReports: () => ({ enabled: true, selectedStyleName: null }),
  },
): Harness {
  const stream = { [Symbol.asyncIterator]: jest.fn() };
  const startChatSession = jest.fn().mockResolvedValue(stream);
  const resumeSession = jest.fn().mockResolvedValue(stream);
  const stub = { then: undefined } as unknown;
  const service = new ChatSessionService(
    createMockLogger() as unknown as Logger,
    { broadcastMessage: jest.fn().mockResolvedValue(undefined) } as never,
    {
      get: jest.fn(),
      getWithDefault: jest.fn().mockReturnValue(false),
    } as unknown as ConfigManager,
    {
      startChatSession,
      resumeSession,
      isSessionActive: jest.fn().mockReturnValue(false),
      sendMessageToSession: jest.fn().mockResolvedValue(undefined),
    } as unknown as IAgentAdapter,
    { captureException: jest.fn() } as unknown as SentryService,
    { getPort: jest.fn().mockReturnValue(0) } as never,
    {
      readForResume: jest
        .fn()
        .mockResolvedValue({ events: [], resolvedWorkspacePath: WORKSPACE }),
      resolveSessionFolder: jest.fn().mockResolvedValue(WORKSPACE),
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
      get: jest.fn().mockResolvedValue(metadata),
      getCliSessionsForRestore: jest.fn().mockResolvedValue([]),
    } as never,
    createMockWorkspaceProvider({
      folders: [WORKSPACE],
    }) as unknown as IWorkspaceProvider,
    {
      type: 'cli',
      extensionPath: '/tmp/ptah',
      globalStoragePath: '/tmp/storage',
      workspaceStoragePath: '/tmp/workspace',
    } as never,
    {
      isMcpServerRunning: jest.fn().mockReturnValue(false),
      resolveEnhancedPromptsContent: jest
        .fn()
        .mockResolvedValue(enhancedPromptsContent),
    } as never,
    {
      handleStart: jest.fn().mockResolvedValue({ result: { success: false } }),
      handleContinue: jest
        .fn()
        .mockResolvedValue({ error: '__NOT_PTAH_CLI__' }),
    } as never,
    {
      streamEventsToWebview: jest.fn(),
      isStreaming: jest.fn().mockReturnValue(false),
    } as never,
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
    { routeFollowUpSlashCommand: jest.fn().mockResolvedValue(null) } as never,
    createMockModelSettings() as unknown as ModelSettings,
    { getProviderKey: jest.fn().mockResolvedValue(undefined) } as never,
    {
      resolveStoredModel: jest.fn(
        (_path: string, model: string) => model || 'default',
      ),
      resolveProviderProfileForWorkspace: jest
        .fn()
        .mockResolvedValue(undefined),
    } as never,
    outputStyleActivation as never,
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
    undefined,
    createFakeDriverLockCoordinator(),
    undefined,
    undefined,
    undefined,
    new SessionChildRegistry(),
  );

  jest
    .spyOn(
      service as unknown as {
        buildMcpServersOverride: (caller: unknown) => Promise<unknown>;
      },
      'buildMcpServersOverride',
    )
    .mockResolvedValue(undefined);
  return { service, startChatSession, resumeSession };
}

function flagParams<
  T extends ChatStartParams | ChatContinueParams | ChatResumeParams,
>(params: T, ptahUiFence: boolean | undefined): T {
  return ptahUiFence === undefined ? params : { ...params, ptahUiFence };
}

function expectFlag(
  config: Record<string, unknown>,
  flag: boolean | undefined,
): void {
  if (flag === undefined) {
    expect('ptahUiFence' in config).toBe(false);
  } else {
    expect(config['ptahUiFence']).toBe(flag);
  }
}

describe('ChatSessionService ptahUiFence forwarding', () => {
  it.each([
    { guidance: 'Project guidance', surfaceMode: false, preset: 'enhanced' },
    { guidance: 'Project guidance', surfaceMode: true, preset: undefined },
    { guidance: undefined, surfaceMode: false, preset: undefined },
    { guidance: '  ', surfaceMode: false, preset: undefined },
    {
      guidance: 'Project guidance',
      surfaceMode: false,
      mcpToolProfile: 'apps' as const,
      preset: undefined,
    },
  ])(
    'marks full prompts only for new main chat with guidance (%j)',
    async ({ guidance, surfaceMode, mcpToolProfile, preset }) => {
      const h = makeHarness(guidance);
      await h.service.startSession({
        tabId: TAB_ID,
        prompt: 'hi',
        workspacePath: WORKSPACE,
        surfaceMode,
        mcpToolProfile,
      });
      expect(h.startChatSession).toHaveBeenCalledTimes(1);
      expect(h.startChatSession.mock.calls[0][0].preset).toBe(preset);
    },
  );

  it.each([
    { guidance: 'Project guidance', preset: 'enhanced' },
    { guidance: undefined, preset: undefined },
    { guidance: '  ', preset: undefined },
  ])(
    'restores the same preset on continued and activated main chats (%j)',
    async ({ guidance, preset }) => {
      const continueHarness = makeHarness(guidance);
      const session = {
        sessionId: SESSION_ID,
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
      };
      await continueHarness.service.continueSession({
        ...session,
        prompt: 'continue',
      });
      expect(continueHarness.resumeSession.mock.calls[0][1].preset).toBe(
        preset,
      );

      const resumeHarness = makeHarness(guidance);
      await resumeHarness.service.resumeSession({ ...session, activate: true });
      expect(resumeHarness.resumeSession.mock.calls[0][1].preset).toBe(preset);
    },
  );

  it.each([{ surfaceMode: true }, { mcpToolProfile: 'apps' as const }])(
    'keeps special-surface continuations on the preset route (%j)',
    async (surface) => {
      const h = makeHarness('Project guidance');
      await h.service.continueSession({
        sessionId: SESSION_ID,
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
        prompt: 'continue',
        ...surface,
      });
      expect(h.resumeSession.mock.calls[0][1]).not.toHaveProperty('preset');
    },
  );

  it.each(['continue', 'resume'] as const)(
    'keeps a persisted child on the preset route with an empty registry on %s',
    async (operation) => {
      const h = makeHarness('Project guidance', { isChildSession: true });
      const session = {
        sessionId: SESSION_ID,
        tabId: TAB_ID,
        workspacePath: WORKSPACE,
      };
      if (operation === 'continue') {
        await h.service.continueSession({ ...session, prompt: 'continue' });
      } else {
        await h.service.resumeSession({ ...session, activate: true });
      }
      expect(h.resumeSession.mock.calls[0][1]).toMatchObject({
        knownSessionChild: true,
      });
      expect(h.resumeSession.mock.calls[0][1]).not.toHaveProperty('preset');
    },
  );

  describe('answer audience on resume (TASK_2026_2652)', () => {
    const session = {
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
    };
    const resume = async (
      h: ReturnType<typeof makeHarness>,
      operation: 'continue' | 'resume',
      extra: Partial<ChatContinueParams> = {},
    ) => {
      if (operation === 'continue') {
        await h.service.continueSession({
          ...session,
          prompt: 'continue',
          ...extra,
        });
      } else {
        await h.service.resumeSession({ ...session, activate: true, ...extra });
      }
      return h.resumeSession.mock.calls[0][1] as Record<string, unknown>;
    };

    it.each(['continue', 'resume'] as const)(
      'marks a main chat %s as answering the user',
      async (operation) => {
        const config = await resume(makeHarness(), operation);
        expect(config).toMatchObject({
          answerAudience: 'user',
          visualReports: { enabled: true, selectedStyleName: null },
        });
      },
    );

    it.each(['continue', 'resume'] as const)(
      'keeps a known child resumed from its tab as agent on %s',
      async (operation) => {
        const h = makeHarness(undefined, { isChildSession: true });
        const config = await resume(h, operation);
        expect(config).toMatchObject({ knownSessionChild: true });
        expect(config).not.toHaveProperty('answerAudience');
        expect(config).not.toHaveProperty('visualReports');
      },
    );

    it.each([{ surfaceMode: true }, { mcpToolProfile: 'apps' as const }])(
      'keeps a special-surface continuation as agent (%j)',
      async (surface) => {
        const config = await resume(makeHarness(), 'continue', surface);
        expect(config).not.toHaveProperty('answerAudience');
        expect(config).not.toHaveProperty('visualReports');
      },
    );
  });

  describe('one style selection read for the style and the gate (TASK_2026_2652)', () => {
    type FieldsOptions = {
      selectedStyleName?: string | null;
      selectionWorkspacePath?: string;
    };
    /**
     * A scope-aware fake of the activation service. `read` stands for the
     * persisted selection; `resolveSessionFields` reads it only when the caller
     * passes no `selectedStyleName`, then waits for a discovery step.
     */
    function activation(
      read: (path?: string) => string | null,
      duringDiscovery: () => void = () => undefined,
    ) {
      return {
        resolveSessionFields: jest.fn(async (options: FieldsOptions) => {
          const selected =
            options.selectedStyleName === undefined
              ? read(options.selectionWorkspacePath)
              : options.selectedStyleName;
          await Promise.resolve();
          duringDiscovery();
          return selected ? { outputStyleName: selected } : {};
        }),
        resolveVisualReports: jest.fn((path?: string) => ({
          enabled: true,
          selectedStyleName: read(path),
        })),
      };
    }
    const session = {
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      workspacePath: WORKSPACE,
    };
    async function run(
      h: Harness,
      operation: 'start' | 'continue' | 'resume',
    ): Promise<Record<string, unknown>> {
      if (operation === 'start') {
        await h.service.startSession({
          tabId: TAB_ID,
          prompt: 'start',
          workspacePath: WORKSPACE,
        });
        return h.startChatSession.mock.calls[0][0];
      }
      if (operation === 'continue') {
        await h.service.continueSession({ ...session, prompt: 'continue' });
      } else {
        await h.service.resumeSession({ ...session, activate: true });
      }
      return h.resumeSession.mock.calls[0][1];
    }

    it.each(['start', 'continue', 'resume'] as const)(
      'feeds the gate the applied selection when the active and session workspaces differ (%s)',
      async (operation) => {
        // Two open folders: the active one selects "Visual Reports", the
        // session's own folder selects "Concise".
        const fake = activation((path) =>
          path === undefined ? 'Visual Reports' : 'Concise',
        );
        const config = await run(makeHarness(undefined, null, fake), operation);
        expect(config['outputStyleName']).toBe('Visual Reports');
        expect(config['visualReports']).toEqual({
          enabled: true,
          selectedStyleName: 'Visual Reports',
        });
        expect(fake.resolveVisualReports).toHaveBeenCalledTimes(1);
        expect(fake.resolveVisualReports).toHaveBeenCalledWith();
      },
    );

    it.each(['start', 'continue', 'resume'] as const)(
      'keeps the first read when the selection changes during discovery (%s)',
      async (operation) => {
        let selected = 'Visual Reports';
        const fake = activation(
          () => selected,
          () => {
            selected = 'Concise';
          },
        );
        const config = await run(makeHarness(undefined, null, fake), operation);
        expect(config['outputStyleName']).toBe('Visual Reports');
        expect(config['visualReports']).toEqual({
          enabled: true,
          selectedStyleName: 'Visual Reports',
        });
      },
    );

    it('passes null through as "no style selected"', async () => {
      const fake = activation(() => null);
      const config = await run(makeHarness(undefined, null, fake), 'start');
      expect(fake.resolveSessionFields).toHaveBeenCalledWith({
        workspaceRoot: WORKSPACE,
        selectedStyleName: null,
      });
      expect(config).not.toHaveProperty('outputStyleName');
    });

    it('reads the style as before for a non-main chat', async () => {
      const fake = activation(() => 'Concise');
      const h = makeHarness(undefined, null, fake);
      await h.service.continueSession({
        ...session,
        prompt: 'continue',
        surfaceMode: true,
      });
      expect(fake.resolveSessionFields).toHaveBeenCalledWith({
        workspaceRoot: WORKSPACE,
      });
      expect(fake.resolveVisualReports).not.toHaveBeenCalled();
      expect(h.resumeSession.mock.calls[0][1]).toMatchObject({
        outputStyleName: 'Concise',
      });
    });
  });

  it.each([true, false, undefined])(
    'forwards %p unchanged on chat:start',
    async (ptahUiFence) => {
      const h = makeHarness();
      await h.service.startSession(
        flagParams(
          { tabId: TAB_ID, prompt: 'start', workspacePath: WORKSPACE },
          ptahUiFence,
        ),
      );

      expectFlag(h.startChatSession.mock.calls[0][0], ptahUiFence);
    },
  );

  it.each([true, false, undefined])(
    'forwards %p unchanged on chat:continue resume',
    async (ptahUiFence) => {
      const h = makeHarness();
      await h.service.continueSession(
        flagParams(
          {
            tabId: TAB_ID,
            sessionId: SESSION_ID,
            prompt: 'continue',
            workspacePath: WORKSPACE,
          },
          ptahUiFence,
        ),
      );

      expectFlag(h.resumeSession.mock.calls[0][1], ptahUiFence);
    },
  );

  it.each([true, false, undefined])(
    'forwards %p unchanged on chat:resume activation',
    async (ptahUiFence) => {
      const h = makeHarness();
      await h.service.resumeSession(
        flagParams(
          {
            tabId: TAB_ID,
            sessionId: SESSION_ID,
            workspacePath: WORKSPACE,
            activate: true,
          },
          ptahUiFence,
        ),
      );

      expectFlag(h.resumeSession.mock.calls[0][1], ptahUiFence);
    },
  );
});
