/**
 * Prompt isolation (TASK_2027_077): a user-defined ACP agent is sent the
 * user's text and nothing else. Each case runs the same call for a custom agent
 * and for a built-in provider session, whose behaviour must not change.
 */
import 'reflect-metadata';

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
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

import {
  customAcpProviderId,
  type ChatContinueParams,
  type PhaseDispatchV1,
  type SessionId,
} from '@ptah-extension/shared';
import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { ChatSessionService } from './chat-session.service';
import { isPromptIsolatedProvider } from './prompt-isolation';

const CUSTOM = {
  providerId: customAcpProviderId('my-agent'),
  profile: 'custom-acp',
} as const;
const BUILT_IN = { providerId: 'copilot-cli', profile: 'copilot' } as const;
type Provider = typeof CUSTOM | typeof BUILT_IN;

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'ptah-isolation-')));
const WORKTREE = join(ROOT, 'child');
mkdirSync(WORKTREE);
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const SESSION_ID = 'b5399ba8-e06d-417c-bac4-aba5add0555c' as SessionId;
const TAB_ID = 'f69cb197-0798-40bc-ac0c-6f7591e0a894';
const USER_TEXT = '  Fix the login page\n\nand keep   my spacing. ';
const NOTE = '[SYSTEM CONTEXT - INTERRUPTED AGENTS]\n\n';

const PHASE: PhaseDispatchV1 = {
  version: 1,
  kind: 'review',
  text: 'PHASE TEXT',
  definition: {
    version: 1,
    kind: 'review',
    input: ['task'],
    deliverable: ['report'],
    verdict: ['done'],
    acceptanceStep: ['check'],
    requiredCapabilities: [],
    machineCapabilities: [],
    toolProfile: { disallowedTools: ['Write'], permission: 'allow' },
    discipline: {
      method: 'Review.',
      outputContract: 'Report.',
      returnValue: 'Evidence.',
      refusals: 'Report.',
      escalationProtocol: 'Ask.',
    },
  },
  toolProfile: { disallowedTools: ['Write'], permission: 'allow' },
  skills: [{ name: 'my-skill', path: 'skill.md', text: 'SKILL TEXT' }],
};

function harness(
  provider: Provider,
  options: { live?: boolean; workspaceProviderId?: string } = {},
) {
  const live = options.live ?? false;
  const stream = () =>
    (async function* () {
      /* no events */
    })();
  const startChatSession = jest.fn().mockImplementation(async () => stream());
  const resumeSession = jest.fn().mockImplementation(async () => stream());
  const sendMessageToSession = jest.fn().mockResolvedValue(undefined);
  const commit = jest.fn().mockResolvedValue(undefined);
  const release = jest.fn();
  const prepare = jest.fn();
  const routeFollowUpSlashCommand = jest.fn(async () => null);
  // Every queue method is a spy that answers `undefined`.
  const queueMethods: Record<string, jest.Mock> = {};
  const followUpQueue = new Proxy(queueMethods, {
    get: (target, key: string) => (target[key] ??= jest.fn()),
  });
  const injectInterruptedAgentsContext = jest.fn(async (prompt: string) => ({
    prompt: NOTE + prompt,
    injected: true,
    commit,
    release,
  }));
  const service: ChatSessionService = Object.assign(
    Object.create(ChatSessionService.prototype),
    {
      driverLock: createFakeDriverLockCoordinator(),
      logger: {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
      sentryService: { captureException: jest.fn() },
      ptahCli: {
        hasSession: () => false,
        handleContinue: async () => ({ error: '__NOT_PTAH_CLI__' }),
      },
      sessionMetadataStore: {
        get: async () => ({
          sessionId: SESSION_ID,
          workspaceId: ROOT,
          pluginConfigAncestorRoots: [],
          providerSessionExecution: {
            version: 1,
            sessionId: SESSION_ID,
            runtime: 'provider-session',
            providerId: provider.providerId,
            workspaceId: ROOT,
            providerSession: { profile: provider.profile },
          },
        }),
      },
      subagentRegistry: {
        isResumeStateHydrated: () => true,
        getInterruptedBySession: () => [],
      },
      historyRead: { resolveSessionFolder: async () => ROOT },
      sdkContext: {
        isMcpServerRunning: () => false,
        resolveEnhancedPromptsContent: async () => undefined,
      },
      codeExecutionMcp: { getPort: () => null },
      sdkAdapter: {
        isSessionActive: () => live,
        startChatSession,
        resumeSession,
        sendMessageToSession,
      },
      streamBroadcaster: {
        isStreaming: () => live,
        streamEventsToWebview: jest.fn(),
      },
      runtimeProfile: {
        prepare: prepare.mockImplementation(async (config: object) => ({
          runtime: 'provider-session',
          seed: {
            ...provider,
            consumer: 'chat',
            workspacePath: ROOT,
            workspaceId: ROOT,
            model: 'default',
          },
          workspacePath: ROOT,
          cwd: ROOT,
          config,
        })),
      },
      activeProvider: {
        resolveActiveAuthForPath: () => ({
          providerId: options.workspaceProviderId ?? provider.providerId,
        }),
      },
      slashCommandInterceptor: {
        intercept: () => ({ action: 'passthrough' }),
      },
      slashCommandRouter: { routeFollowUpSlashCommand },
      followUpQueue,
      outputStyleActivation: {
        resolveSessionFields: async () => ({}),
        resolveVisualReports: () => ({
          enabled: false,
          selectedStyleName: null,
        }),
      },
      modelSettings: { selectedModel: { get: () => 'default' } },
      workspaceProvider: createMockWorkspaceProvider({ folders: [ROOT] }),
      platformInfo: {
        type: 'electron',
        extensionPath: join(tmpdir(), 'ptah-app'),
        globalStoragePath: join(tmpdir(), 'ptah-storage'),
      },
      pendingLineage: new Map(),
      pendingChildHandoffs: new Map(),
      subagentContextInjector: { injectInterruptedAgentsContext },
    },
  );
  return {
    service,
    prepare,
    startChatSession,
    resumeSession,
    sendMessageToSession,
    routeFollowUpSlashCommand,
    injectInterruptedAgentsContext,
    commit,
    release,
  };
}

const phaseLaunch = (h: ReturnType<typeof harness>) =>
  h.service.startAgentChildSession({
    tabId: TAB_ID,
    workspaceRoot: ROOT,
    worktreePath: WORKTREE,
    prompt: USER_TEXT,
    sessionName: 'Child',
    phase: PHASE,
  });

const handoff = (h: ReturnType<typeof harness>) =>
  h.service.startHandoffSession({
    tabId: TAB_ID,
    workspaceRoot: ROOT,
    cwd: ROOT,
    prompt: USER_TEXT,
    sessionName: 'Handoff',
  });

const followUp: ChatContinueParams = {
  prompt: USER_TEXT,
  sessionId: SESSION_ID,
  tabId: TAB_ID,
  workspacePath: ROOT,
  files: ['src/main.ts'],
};

describe('chat prompt isolation for a custom ACP agent', () => {
  it('sends a first message as the user wrote it', async () => {
    const h = harness(CUSTOM);

    await expect(
      h.service.startSession({
        prompt: USER_TEXT,
        tabId: TAB_ID,
        workspacePath: ROOT,
        options: { files: ['src/main.ts'] },
      }),
    ).resolves.toMatchObject({ success: true });

    expect(h.startChatSession).toHaveBeenCalledTimes(1);
    expect(h.startChatSession.mock.calls[0][0]).toMatchObject({
      prompt: USER_TEXT,
      files: ['src/main.ts'],
    });
  });

  it('refuses a child session, so the child contract is never sent', async () => {
    const h = harness(CUSTOM);

    await expect(phaseLaunch(h)).resolves.toEqual({
      success: false,
      error: 'Custom agents do not support child sessions.',
    });

    expect(h.startChatSession).not.toHaveBeenCalled();
  });

  it('refuses to prepare a child route', async () => {
    const h = harness(CUSTOM);

    await expect(
      h.service.prepareAgentChildSession({
        workspaceRoot: ROOT,
        worktreePath: WORKTREE,
      }),
    ).rejects.toThrow('Custom agents do not support child sessions.');
  });

  it('refuses a handoff into the agent', async () => {
    const h = harness(CUSTOM);

    await expect(handoff(h)).resolves.toEqual({
      success: false,
      error: 'Custom agents do not support handoff sessions.',
    });

    expect(h.startChatSession).not.toHaveBeenCalled();
  });

  it.each([
    ['child session', phaseLaunch],
    ['handoff', handoff],
  ])(
    'refuses a %s when the workspace switches to the agent during the launch',
    async (_name, launch) => {
      const h = harness(CUSTOM, { workspaceProviderId: 'copilot-cli' });

      await expect(launch(h)).resolves.toMatchObject({ success: false });

      expect(h.prepare).toHaveBeenCalledTimes(1);
      expect(h.startChatSession).not.toHaveBeenCalled();
    },
  );

  it('adds no interrupted-agents note to a follow-up, and keeps the agents', async () => {
    const h = harness(CUSTOM, { live: true });

    await expect(h.service.continueSession(followUp)).resolves.toMatchObject({
      success: true,
    });

    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      SESSION_ID,
      USER_TEXT,
      expect.objectContaining({ files: ['src/main.ts'] }),
    );
    expect(h.injectInterruptedAgentsContext).not.toHaveBeenCalled();
  });

  it.each(['/plan the login page', '/etc/hosts is wrong', '/clear'])(
    'sends the follow-up %j as text, also through the queue',
    async (prompt) => {
      const h = harness(CUSTOM, { live: true });

      await expect(
        h.service.continueSession({ ...followUp, prompt }),
      ).resolves.toMatchObject({ success: true });
      await expect(
        h.service.continueSession({
          ...followUp,
          prompt,
          queueIntent: 'next-turn',
          clientMessageId: 'message-1',
        }),
      ).resolves.toMatchObject({ success: true });

      expect(h.sendMessageToSession.mock.calls.map((call) => call[1])).toEqual([
        prompt,
        prompt,
      ]);
      expect(h.routeFollowUpSlashCommand).not.toHaveBeenCalled();
    },
  );

  it('resumes a stored session with the user text only', async () => {
    const h = harness(CUSTOM);

    await expect(h.service.continueSession(followUp)).resolves.toMatchObject({
      success: true,
    });

    expect(h.resumeSession).toHaveBeenCalledTimes(1);
    expect(h.resumeSession.mock.calls[0][1]).toMatchObject({
      prompt: USER_TEXT,
      files: ['src/main.ts'],
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.injectInterruptedAgentsContext).not.toHaveBeenCalled();
  });
});

describe('chat prompts of a built-in provider session stay as they were', () => {
  it('appends phase and skill text on a phase launch', async () => {
    const h = harness(BUILT_IN);

    await expect(phaseLaunch(h)).resolves.toMatchObject({ success: true });

    expect(h.startChatSession.mock.calls[0][0].prompt).toBe(
      `${USER_TEXT}\n\nPHASE TEXT\n\nSkill my-skill:\nSKILL TEXT`,
    );
  });

  it('starts a handoff with its text', async () => {
    const h = harness(BUILT_IN);

    await expect(handoff(h)).resolves.toMatchObject({ success: true });

    expect(h.startChatSession.mock.calls[0][0].prompt).toBe(USER_TEXT);
  });

  it('puts the interrupted-agents note before a follow-up and commits it', async () => {
    const h = harness(BUILT_IN, { live: true });

    await expect(h.service.continueSession(followUp)).resolves.toMatchObject({
      success: true,
    });

    expect(h.sendMessageToSession.mock.calls[0][1]).toBe(NOTE + USER_TEXT);
    expect(h.commit).toHaveBeenCalledTimes(1);
  });

  it('refuses a slash follow-up in the queue', async () => {
    const h = harness(BUILT_IN, { live: true });
    const prompt = '/plan the login page';

    await expect(
      h.service.continueSession({
        ...followUp,
        prompt,
        queueIntent: 'next-turn',
        clientMessageId: 'message-1',
      }),
    ).resolves.toMatchObject({ success: false, errorCode: 'INVALID_PARAMS' });
  });

  it('hands the interrupted agents back after a native resume', async () => {
    const h = harness(BUILT_IN);

    await expect(h.service.continueSession(followUp)).resolves.toMatchObject({
      success: true,
    });

    expect(h.resumeSession.mock.calls[0][1].prompt).toBe(USER_TEXT);
    expect(h.release).toHaveBeenCalledTimes(1);
  });
});

describe('isPromptIsolatedProvider', () => {
  it.each([
    [customAcpProviderId('my-agent'), true],
    ['acp-', false],
    ['copilot-cli', false],
    ['antigravity-cli', false],
    ['ptah-pi', false],
    ['anthropic', false],
    ['', false],
    [undefined, false],
    [null, false],
  ])('%s -> %s', (providerId, expected) => {
    expect(isPromptIsolatedProvider(providerId)).toBe(expected);
  });
});
