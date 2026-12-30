import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/**
 * ChatSessionService — `chat:continue` decides SLASH before it decides RESUME
 * (TASK_2026_350).
 *
 * Pre-fix ordering: `autoResumeIfInactive` ran first and, for an inactive
 * session, started a full SDK query in `idle+streamInput` mode — it never
 * forwards the prompt, so the executor could not know a slash command was
 * coming. The router then called `executeSlashCommand`, whose first act is to
 * end that just-started session; the teardown lost the interrupt race and
 * burned the full `Interrupt timed out (5s)`, then a SECOND query started with
 * `promptMode: "string (slash command + resume)"`. One `/orchestrate` cost two
 * CLI spawns and an 8524ms handler (log.log:2292-2364).
 *
 * `SessionQueryExecutor` already serves slash+resume in ONE query, so the fix
 * is to not ask for the resume. These specs pin (slash | plain) against all
 * THREE session states — nothing registered, live, and the dead record whose
 * broadcast loop already exited — because only `no record + slash` and
 * `dead record + slash` may change; the other four must be byte-identical to
 * the old behaviour.
 */

import 'reflect-metadata';

// `ChatSessionService` imports `@ptah-extension/cli-agent-runtime`, whose barrel
// transitively pulls `@ptah-extension/workspace-intelligence`. That lib's
// TreeSitter module evaluates `import.meta.url` at top level — a construct
// ts-jest's CJS transform cannot parse. Stub it (mirrors the sibling specs).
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
import type {
  ChatContinueParams,
  IAgentAdapter,
  SessionId,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { ModelSettings } from '@ptah-extension/settings-core';
import {
  CodexChatAdapterError,
  SlashCommandInterceptor,
  type StreamlessFollowUpAdmission,
} from '@ptah-extension/agent-sdk';

import { createMockModelSettings } from '../../../test-utils/mock-settings';
import { classifyCodexChatOptions } from '../codex-host/codex-chat-profile-options';
import { classifyProviderSessionChatOptions } from '../provider-session-host/provider-session-chat-options';
import { ChatSessionService } from './chat-session.service';
import { ChatSlashCommandRouterService } from './chat-slash-command-router.service';
import { SessionMcpStatusRegistry } from './session-mcp-status.registry';

const TEST_ROOT = mkdtempSync(join(tmpdir(), 'ptah-policy-fixture-'));
afterAll(() => rmSync(TEST_ROOT, { recursive: true, force: true }));
mkdirSync(join(TEST_ROOT, 'qa3elhamor'), { recursive: true });
const OPEN_FOLDER = `${TEST_ROOT}/qa3elhamor`;
const SESSION_ID = 'b5399ba8-e06d-417c-bac4-aba5add0555c' as SessionId;
const TAB_ID = 'f69cb197-0798-40bc-ac0c-6f7591e0a894';
const SLASH_PROMPT = '/orchestrate  asset-audit';

interface Harness {
  service: ChatSessionService;
  metadataStore: {
    get: jest.Mock;
    upgradeLegacyPluginConfigAncestorRoots: jest.Mock;
  };
  registerResolved: jest.Mock;
  registerEnd: jest.Mock;
  streamEventsToWebview: jest.Mock;
  startChatSession: jest.Mock;
  resumeSession: jest.Mock;
  sendMessageToSession: jest.Mock;
  endSession: jest.Mock;
  interruptSession: jest.Mock;
  interruptCurrentTurn: jest.Mock;
  routeFollowUpSlashCommand: jest.Mock;
}

/**
 * The two adapter/broadcaster answers that define the session's state. They are
 * SEPARATE inputs, not one `live` boolean, because their third combination —
 * `registered: true, streaming: false` — is a real state with its own branch:
 * a record whose broadcast loop already exited (the "corpse" /
 * "dead record" `autoResumeIfInactive` has a cleanup for). Collapsing them made
 * that quadrant unrepresentable, which is how it went untested.
 *
 *   registered:false, streaming:false → nothing registered
 *   registered:true,  streaming:true  → live
 *   registered:true,  streaming:false → dead record
 */
interface SessionState {
  registered: boolean;
  streaming: boolean;
}

const NO_RECORD: SessionState = { registered: false, streaming: false };
const LIVE: SessionState = { registered: true, streaming: true };
const DEAD_RECORD: SessionState = { registered: true, streaming: false };

function makeHarness(
  opts: SessionState,
  autopilot = false,
  session?: {
    metadata: Record<string, unknown>;
    folders?: string[];
    sessionRuntimeRouter?: StreamlessFollowUpAdmission;
    recovery?: boolean;
    codexStart?: boolean;
    nativeRuntime?: 'codex-app-server' | 'provider-session';
    turnInFlight?: boolean;
    rootSessionState?: 'running' | 'requires_action';
    readLiveWork?: () => readonly string[] | undefined;
    liveQuestionCards?: 'page' | 'cards';
    backgroundTasks?: { id: string; description: string }[];
  },
): Harness {
  const noop = jest.fn();
  const logger = createMockLogger() as unknown as Logger;
  const provider = createMockWorkspaceProvider({
    folders: session?.folders ?? [OPEN_FOLDER],
  });
  const metadataStore = {
    get: jest.fn().mockResolvedValue(session?.metadata ?? null),
    withCodexStartLineage: jest.fn(
      (_roots: readonly string[], start: () => Promise<unknown>) => start(),
    ),
    getCliSessionsForRestore: jest.fn().mockResolvedValue([]),
    saveResumeState: jest.fn().mockResolvedValue(undefined),
    upgradeLegacyPluginConfigAncestorRoots: jest
      .fn()
      .mockResolvedValue({ status: 'valid', roots: [] }),
  };
  const streamEnd = { tabId: TAB_ID, clean: true, endedAt: 1 };
  const registerResolved = jest.fn();
  const registerEnd = jest.fn();
  const streamEventsToWebview = jest.fn();

  const resumeSession = jest.fn().mockResolvedValue(
    (async function* () {
      /* no events */
    })(),
  );
  const startChatSession = jest.fn().mockResolvedValue(
    (async function* () {
      /* no events */
    })(),
  );
  const sendMessageToSession = jest.fn().mockResolvedValue(undefined);
  const endSession = jest.fn().mockResolvedValue(undefined);
  const interruptSession = jest.fn().mockResolvedValue(undefined);
  const interruptCurrentTurn = jest.fn().mockResolvedValue(true);

  const sdkAdapter = {
    startChatSession,
    isSessionActive: jest.fn(() => opts.registered),
    resumeSession,
    sendMessageToSession,
    endSession,
    interruptSession,
    interruptCurrentTurn,
  } as unknown as IAgentAdapter;

  // The router is terminal for every non-passthrough action, so a slash prompt
  // that reaches it never falls through to `sendMessageToSession`.
  const routeFollowUpSlashCommand = jest
    .fn()
    .mockImplementation(async (prompt: string) =>
      prompt.trim().startsWith('/')
        ? { success: true, sessionId: SESSION_ID }
        : null,
    );
  const handoffRecord = session?.readLiveWork && {
    tabId: TAB_ID,
    realSessionId: SESSION_ID,
    query: {},
    config: session.liveQuestionCards
      ? { questionCards: session.liveQuestionCards }
      : {},
    turnInFlight: session?.turnInFlight,
    rootSessionState: session?.rootSessionState,
    abortController: new AbortController(),
    messageQueue: [],
    activityHold: { readLiveWork: session.readLiveWork },
  };

  const service = new ChatSessionService(
    logger,
    { broadcastMessage: noop } as never,
    {
      get: noop,
      getWithDefault: jest
        .fn()
        .mockImplementation((key: string) =>
          key === 'autopilot.permissionLevel' ? 'yolo' : autopilot,
        ),
    } as unknown as ConfigManager,
    sdkAdapter,
    { captureException: jest.fn() } as unknown as SentryService,
    {
      getPort: jest.fn().mockReturnValue(0),
      ensureRegisteredForSubagents: jest
        .fn()
        .mockResolvedValue({ registered: true }),
    } as never,
    {
      readForResume: jest.fn().mockResolvedValue({
        events: [],
        resolvedWorkspacePath: OPEN_FOLDER,
      }),
      resolveSessionFolder: jest.fn().mockResolvedValue(OPEN_FOLDER),
    } as never,
    {
      getRunningBySession: jest.fn().mockReturnValue([]),
      recheckBackground: jest.fn(),
      getBackgroundAgents: jest.fn().mockReturnValue([]),
      restoreResumableBySession: jest.fn().mockReturnValue(0),
      hydrateResumeState: jest.fn().mockReturnValue(0),
      isResumeStateHydrated: jest.fn().mockReturnValue(true),
      getInterruptedBySession: jest.fn().mockReturnValue([]),
      registerFromHistoryEvents: jest.fn().mockReturnValue(0),
      getResumableBySession: jest.fn().mockReturnValue([]),
    } as unknown as SubagentRegistryService,
    session?.codexStart
      ? new SlashCommandInterceptor(logger)
      : ({
          intercept: jest.fn().mockReturnValue({ action: 'passthrough' }),
        } as never),
    metadataStore as never,
    provider as unknown as IWorkspaceProvider,
    {
      type: 'cli',
      extensionPath: '/tmp/ptah-app',
      globalStoragePath: '/tmp/ptah-storage',
      workspaceStoragePath: '/tmp/ptah-workspace-storage',
    } as never,
    {
      isMcpServerRunning: jest.fn().mockReturnValue(false),
      resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(undefined),
      resolvePluginPaths: jest.fn().mockReturnValue([]),
    } as never,
    {
      handleContinue: jest
        .fn()
        .mockResolvedValue({ error: '__NOT_PTAH_CLI__' }),
    } as never,
    {
      streamEventsToWebview,
      isStreaming: jest.fn(() => opts.streaming),
      getStreamEnd: () => streamEnd,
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
    { routeFollowUpSlashCommand } as never,
    createMockModelSettings() as unknown as ModelSettings,
    {
      getProviderKey: jest.fn().mockResolvedValue(null),
      setProviderKey: jest.fn().mockResolvedValue(undefined),
      deleteProviderKey: jest.fn().mockResolvedValue(undefined),
    } as never,
    {
      resolveStoredModel: jest.fn(
        (_path: string, model: string) => model || 'default',
      ),
      resolveProviderProfileForWorkspace: jest
        .fn()
        .mockResolvedValue(undefined),
    } as never,
    {
      resolveSessionFields: jest.fn().mockResolvedValue({}),
      resolveVisualReports: () => ({ enabled: false, selectedStyleName: null }),
    } as never,
    // SessionMcpStatusRegistry + its agent-sdk fan-out (TASK_2026_375 B4.3).
    // The constructor subscribes to the fan-out, so `register` must exist; a
    // real registry is cheap and keeps the stub honest.
    new SessionMcpStatusRegistry(),
    { register: jest.fn().mockReturnValue(() => undefined) } as never,
    { register: registerEnd } as never,
    { listTrackedAgents: () => [] } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    session?.codexStart || session?.nativeRuntime
      ? ({
          prepare: jest.fn().mockResolvedValue({
            runtime: session.nativeRuntime ?? 'codex-app-server',
            seed: { model: 'luna' },
          }),
          publishRuntimeNotices: jest.fn().mockResolvedValue(undefined),
        } as never)
      : undefined,
    session?.sessionRuntimeRouter,
    undefined,
    { register: registerResolved } as never,
    createFakeDriverLockCoordinator(),
    undefined,
    session?.recovery
      ? ({
          stoppedSince: () => false,
          isTabBoundToSession: () => true,
          clearTabBinding: jest.fn(),
          stopGeneration: () => 0,
          acceptedRetry: () => 'queued',
        } as never)
      : undefined,
    undefined,
    undefined,
    { find: () => handoffRecord } as never,
    {
      get: () => ({
        phase: 'idle',
        backgroundTasks: session?.backgroundTasks ?? [],
        sessionCrons: [],
      }),
    } as never,
  );

  return {
    service,
    registerResolved,
    registerEnd,
    metadataStore,
    streamEventsToWebview,
    startChatSession,
    resumeSession,
    sendMessageToSession,
    endSession,
    interruptSession,
    interruptCurrentTurn,
    routeFollowUpSlashCommand,
  };
}

function params(prompt: string): ChatContinueParams {
  return {
    prompt,
    sessionId: SESSION_ID,
    tabId: TAB_ID,
    workspacePath: OPEN_FOLDER,
  };
}

describe('chat:continue /session-handoff', () => {
  it('names running tasks and pluralizes the group without exposing task ids', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      readLiveWork: () => [],
      backgroundTasks: [
        { id: 'opaque-a', description: 'Compile' },
        { id: 'opaque-b', description: 'Run tests' },
      ],
    });
    const result = await h.service.continueSession(params('/session-handoff'));
    expect(result.error).toBe(
      'Work is still running: 2 background tasks (Compile, Run tests). Wait for it to finish or stop it, then run /session-handoff again. Nothing was closed.',
    );
  });

  it.each([
    {
      state: LIVE,
      work: ['task-a'],
      detail: 'Work is still running: 1 background tool.',
    },
    { state: LIVE, work: undefined, detail: 'could not check' },
    { state: DEAD_RECORD, work: [], detail: 'could not check' },
  ])(
    'keeps the query when reading $work (streaming: $state.streaming)',
    async ({ state, work, detail }) => {
      const h = makeHarness(state, false, {
        metadata: {},
        readLiveWork: () => work,
      });
      const result = await h.service.continueSession(
        params(' /session-handoff now'),
      );
      expect(result).toMatchObject({ success: false, sessionId: SESSION_ID });
      expect(result.error).toContain(detail);
      if (work?.length) {
        expect(result.errorCode).toBe('HANDOFF_WORK_RUNNING');
      } else {
        expect(result).not.toHaveProperty('errorCode');
        expect(result.error).toContain('press Stop');
      }
      expect(result.error).toContain('Nothing was closed.');
      expect(h.interruptSession).not.toHaveBeenCalled();
      expect(h.endSession).not.toHaveBeenCalled();
      expect(h.routeFollowUpSlashCommand).not.toHaveBeenCalled();
    },
  );

  it('routes the command when the live query is quiet', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      readLiveWork: () => [],
    });
    expect(await h.service.continueSession(params('/session-handoff'))).toEqual(
      { success: true, sessionId: SESSION_ID },
    );
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      detachStream: false,
      lateWork: ['late-task'],
      detail: '1 background tool.',
    },
    {
      detachStream: true,
      lateWork: ['late-task'],
      detail: '1 background tool.',
    },
    { detachStream: true, lateWork: undefined, detail: 'could not check' },
  ])(
    'refuses late work status $lateWork (stream detached: $detachStream)',
    async ({ detachStream, lateWork, detail }) => {
      const state = { ...LIVE };
      let work: readonly string[] | undefined = [];
      const h = makeHarness(state, false, {
        metadata: {},
        readLiveWork: () => work,
      });
      const logger = createMockLogger() as unknown as Logger;
      const executeSlashCommand = jest.fn(
        async (
          _id: SessionId,
          _command: string,
          config: {
            readQueryReplacementBlocker?: () => string | undefined;
          },
        ) => {
          const blocker = config.readQueryReplacementBlocker?.();
          if (blocker !== undefined) throw new Error(blocker);
          await h.endSession();
          return [];
        },
      );
      const router = new ChatSlashCommandRouterService(
        logger,
        { broadcastMessage: jest.fn() } as never,
        createMockModelSettings() as unknown as ModelSettings,
        { executeSlashCommand } as unknown as IAgentAdapter,
        new SlashCommandInterceptor(logger),
        {
          isMcpServerRunning: () => false,
          resolveEnhancedPromptsContent: async () => {
            await Promise.resolve();
            work = lateWork;
            state.streaming = !detachStream;
          },
        } as never,
        { streamEventsToWebview: h.streamEventsToWebview } as never,
        {
          resolveStoredModel: (_path: string, model: string) =>
            model || 'default',
          resolveProviderProfileForWorkspace: async () => undefined,
        } as never,
      );
      h.routeFollowUpSlashCommand.mockImplementation(
        router.routeFollowUpSlashCommand.bind(router),
      );

      const result = await h.service.continueSession(
        params('/session-handoff'),
      );

      expect(executeSlashCommand).toHaveBeenCalledTimes(1);
      if (lateWork) {
        expect(result.errorCode).toBe('HANDOFF_WORK_RUNNING');
      } else {
        expect(result).not.toHaveProperty('errorCode');
        expect(result.error).toContain('press Stop');
      }
      expect(result).toMatchObject({ success: false, sessionId: SESSION_ID });
      expect(result.error).toContain(detail);
      expect(result.error).toContain('Nothing was closed.');
      expect(h.endSession).not.toHaveBeenCalled();
      expect(h.interruptSession).not.toHaveBeenCalled();
      expect(h.streamEventsToWebview).not.toHaveBeenCalled();
    },
  );
});

describe('chat:continue — inactive session + slash command', () => {
  it('refuses an unavailable stored ancestor before any slash query', async () => {
    const ancestor = join(TEST_ROOT, 'unavailable-ancestor');
    mkdirSync(ancestor, { recursive: true });
    const h = makeHarness(NO_RECORD, false, {
      metadata: {
        workspaceId: OPEN_FOLDER,
        workingDirectory: OPEN_FOLDER,
        pluginConfigAncestorRoots: [ancestor],
      },
    });

    const result = await h.service.continueSession(params(SLASH_PROMPT));

    expect(result).toMatchObject({
      success: false,
      sessionId: SESSION_ID,
      errorCode: 'SESSION_FOLDER_UNAVAILABLE',
    });
    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.routeFollowUpSlashCommand).not.toHaveBeenCalled();
  });
  it('routes straight to the slash-command query: no resume, exactly one launch', async () => {
    const h = makeHarness(NO_RECORD);

    const result = await h.service.continueSession(params(SLASH_PROMPT));

    expect(result).toEqual({ success: true, sessionId: SESSION_ID });
    // The whole defect: this used to fire and spawn an idle+streamInput query
    // that was killed four log lines later.
    expect(h.resumeSession).not.toHaveBeenCalled();
    // The one launch, carrying the raw command.
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledTimes(1);
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledWith(
      SLASH_PROMPT,
      SESSION_ID,
      TAB_ID,
      OPEN_FOLDER,
      expect.objectContaining({ prompt: SLASH_PROMPT }),
    );
  });

  it('forwards ptahUiFence to the slash-command path before any resume decision', async () => {
    const h = makeHarness(NO_RECORD);

    await h.service.continueSession({
      ...params(SLASH_PROMPT),
      ptahUiFence: false,
    });

    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledWith(
      SLASH_PROMPT,
      SESSION_ID,
      TAB_ID,
      OPEN_FOLDER,
      expect.objectContaining({ ptahUiFence: false }),
    );
  });

  it('performs no teardown of its own — nothing for the 5s interrupt to wait on', async () => {
    const h = makeHarness(NO_RECORD);

    await h.service.continueSession(params(SLASH_PROMPT));

    // `autoResumeIfInactive`'s dead-record cleanup is what used to call
    // endSession here; the slash path never enters it.
    expect(h.endSession).not.toHaveBeenCalled();
    expect(h.interruptSession).not.toHaveBeenCalled();
    expect(h.interruptCurrentTurn).not.toHaveBeenCalled();
  });

  it('does not fall through to sendMessageToSession (the router is terminal)', async () => {
    const h = makeHarness(NO_RECORD);

    await h.service.continueSession(params(SLASH_PROMPT));

    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('treats a native slash command the same way — /clear needs no resumed session either', async () => {
    const h = makeHarness(NO_RECORD);

    await h.service.continueSession(params('/clear'));

    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledTimes(1);
  });
});

describe('chat:continue — inactive session + plain text (unchanged)', () => {
  it.each(['throw', 'malformed'] as const)(
    'keeps the running resume successful when legacy upgrade reports %s',
    async (failure) => {
      const h = makeHarness(NO_RECORD, false, {
        metadata: { workspaceId: TEST_ROOT, workingDirectory: OPEN_FOLDER },
        folders: [TEST_ROOT],
      });
      if (failure === 'throw') {
        h.metadataStore.upgradeLegacyPluginConfigAncestorRoots.mockRejectedValue(
          new Error('storage unavailable'),
        );
      } else {
        h.metadataStore.upgradeLegacyPluginConfigAncestorRoots.mockResolvedValue(
          {
            status: 'malformed',
          },
        );
      }

      const result = await h.service.continueSession(params('continue'));

      expect(result).toEqual({
        success: true,
        sessionId: SESSION_ID,
        enqueued: true,
      });
      expect(h.resumeSession).toHaveBeenCalledTimes(1);
      expect(h.streamEventsToWebview).toHaveBeenCalledTimes(1);
      expect(
        h.metadataStore.upgradeLegacyPluginConfigAncestorRoots,
      ).toHaveBeenCalledWith(SESSION_ID, [TEST_ROOT]);
    },
  );
  it('resumes exactly as before and sends the message', async () => {
    const h = makeHarness(NO_RECORD);

    const result = await h.service.continueSession(
      params('check the current project'),
    );

    expect(result).toEqual({
      success: true,
      sessionId: SESSION_ID,
      enqueued: true,
    });
    expect(h.resumeSession).toHaveBeenCalledTimes(1);
    expect(h.resumeSession).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({
        projectPath: OPEN_FOLDER,
        tabId: TAB_ID,
        prompt: 'check the current project',
      }),
    );
    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      SESSION_ID,
      'check the current project',
      { files: [], images: [] },
    );
  });

  it('surfaces a resume failure as a structured error and never reaches the router', async () => {
    const h = makeHarness(NO_RECORD);
    h.resumeSession.mockRejectedValue(new Error('boom: resume rejected'));

    const result = await h.service.continueSession(params('hello'));

    expect(result).toEqual({
      success: false,
      sessionId: SESSION_ID,
      error: 'boom: resume rejected',
      attachmentsNeverAdmitted: true,
    });
    expect(h.routeFollowUpSlashCommand).not.toHaveBeenCalled();
  });
});

describe('chat:continue — active session (unchanged)', () => {
  it('slash command: routes without resuming', async () => {
    const h = makeHarness(LIVE);

    const result = await h.service.continueSession(params(SLASH_PROMPT));

    expect(result).toEqual({ success: true, sessionId: SESSION_ID });
    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledTimes(1);
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    // The dead-record helper must be a no-op for a LIVE session: tearing this
    // one down would kill the stream the user is watching.
    expect(h.interruptSession).not.toHaveBeenCalled();
    expect(h.endSession).not.toHaveBeenCalled();
  });

  it('plain text: no resume, message sent', async () => {
    const h = makeHarness(LIVE);

    await h.service.continueSession(params('keep going'));

    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      SESSION_ID,
      'keep going',
      {
        files: [],
        images: [],
      },
    );
  });
});

/**
 * The fifth quadrant, added in judge round 1: `isSessionActive` true but
 * `isStreaming` false — a record whose broadcast loop already exited.
 *
 * `autoResumeIfInactive` has a cleanup for this, and the slash path skips that
 * method entirely, so without its own handling the only teardown would be
 * `executeSlashCommandQuery`'s unconditional `endSession` reaching a live `rec`
 * and running the interrupt race — the stall class this task removes.
 *
 * The teardown must be AWAITED, which is why the assertion is on
 * `interruptSession` and not `endSession`: `IAIProvider.endSession` returns
 * `void` (ai-provider.types.ts:280), so awaiting it does not wait for the
 * teardown and would leave the corpse registered for the slash query to tear
 * down a second time, concurrently.
 */
describe('chat:continue — dead record (registered, not streaming)', () => {
  it('preserves a stream attached while slash cleanup awaits metadata', async () => {
    const state = { ...DEAD_RECORD };
    const acceptsFollowUpWithoutStream = jest.fn(() => false);
    const h = makeHarness(state, false, {
      metadata: {},
      sessionRuntimeRouter: { acceptsFollowUpWithoutStream },
    });
    h.metadataStore.get.mockImplementation(async () => {
      if (acceptsFollowUpWithoutStream.mock.calls.length > 0) {
        await Promise.resolve();
        state.streaming = true;
      }
      return null;
    });

    await expect(
      h.service.continueSession(params(SLASH_PROMPT)),
    ).resolves.toEqual({
      success: true,
      sessionId: SESSION_ID,
    });
    expect(state.streaming).toBe(true);
    expect(h.interruptSession).not.toHaveBeenCalled();
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledTimes(1);
  });

  it('keeps a streamless Codex thread live when routing a slash command', async () => {
    const h = makeHarness(DEAD_RECORD, false, {
      metadata: { codexExecution: { runtime: 'codex-app-server' } },
    });

    await expect(
      h.service.continueSession(params('/compact')),
    ).resolves.toEqual({
      success: true,
      sessionId: SESSION_ID,
    });
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledTimes(1);
    expect(h.interruptSession).not.toHaveBeenCalled();
    expect(h.resumeSession).not.toHaveBeenCalled();
  });

  it('routes /compact without tearing down a busy native thread that refuses streamless admission', async () => {
    const acceptsFollowUpWithoutStream = jest.fn(() => false);
    const h = makeHarness(DEAD_RECORD, false, {
      metadata: { codexExecution: { runtime: 'codex-app-server' } },
      sessionRuntimeRouter: { acceptsFollowUpWithoutStream },
    });
    const refusal = {
      success: false,
      sessionId: SESSION_ID,
      errorCode: 'CODEX_BUSY',
    };
    h.routeFollowUpSlashCommand.mockImplementation(async () => {
      expect(h.interruptSession).not.toHaveBeenCalled();
      return refusal;
    });

    await expect(
      h.service.continueSession(params('/compact')),
    ).resolves.toEqual(refusal);
    expect(acceptsFollowUpWithoutStream).toHaveBeenCalledWith(SESSION_ID);
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledTimes(1);
    expect(h.endSession).not.toHaveBeenCalled();
    expect(h.resumeSession).not.toHaveBeenCalled();
  });

  it('slash command: ends the corpse via the AWAITED teardown, then routes — no resume', async () => {
    const h = makeHarness(DEAD_RECORD);

    const result = await h.service.continueSession(params(SLASH_PROMPT));

    expect(result).toEqual({ success: true, sessionId: SESSION_ID });
    expect(h.interruptSession).toHaveBeenCalledTimes(1);
    expect(h.interruptSession).toHaveBeenCalledWith(SESSION_ID, 'stream-exit');
    // The void, fire-and-forget teardown must NOT be the one used here.
    expect(h.endSession).not.toHaveBeenCalled();
    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledTimes(1);
  });

  it('slash command: the corpse is dead BEFORE the router runs', async () => {
    const h = makeHarness(DEAD_RECORD);

    let interruptedFirst = false;
    h.routeFollowUpSlashCommand.mockImplementation(async () => {
      interruptedFirst = h.interruptSession.mock.calls.length === 1;
      return { success: true, sessionId: SESSION_ID };
    });

    await h.service.continueSession(params(SLASH_PROMPT));

    // Ordering is the whole point: if the teardown had not completed by now,
    // `executeSlashCommandQuery` would find the record and race it again.
    expect(interruptedFirst).toBe(true);
  });

  it('slash command: a teardown failure is non-fatal — the command still runs', async () => {
    const h = makeHarness(DEAD_RECORD);
    h.interruptSession.mockRejectedValue(new Error('corpse would not die'));

    const result = await h.service.continueSession(params(SLASH_PROMPT));

    expect(result).toEqual({ success: true, sessionId: SESSION_ID });
    expect(h.routeFollowUpSlashCommand).toHaveBeenCalledTimes(1);
  });

  it('plain text: autoResumeIfInactive tears the corpse down with the AWAITED teardown, then resumes', async () => {
    const h = makeHarness(DEAD_RECORD);

    await h.service.continueSession(params('keep going'));

    expect(h.interruptSession).toHaveBeenCalledWith(SESSION_ID, 'stream-exit');
    // The void, fire-and-forget teardown is not used on either corpse path.
    expect(h.endSession).not.toHaveBeenCalled();
    expect(h.resumeSession).toHaveBeenCalledTimes(1);
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  /**
   * Ordering is the correctness content here, not a style preference.
   *
   * `resumeSession` registers the replacement under the SAME tabId, and
   * `SessionRegistry.remove` deletes by `rec.tabId` with no identity check. So a
   * corpse teardown still in flight when the replacement registers would evict
   * the replacement — a live session missing from the registry. The teardown
   * must be COMPLETE before the resume, which is only true if it was awaited.
   */
  it('plain text: the corpse is fully dead BEFORE the replacement registers', async () => {
    const h = makeHarness(DEAD_RECORD);

    let teardownFinishedFirst = false;
    let teardownDone = false;
    h.interruptSession.mockImplementation(async () => {
      // Force a real await boundary: a fire-and-forget teardown would let
      // resumeSession run before this resolves.
      await Promise.resolve();
      teardownDone = true;
    });
    h.resumeSession.mockImplementation(async () => {
      teardownFinishedFirst = teardownDone;
      return (async function* () {
        /* no events */
      })();
    });

    await h.service.continueSession(params('keep going'));

    expect(teardownFinishedFirst).toBe(true);
  });
});

it('sends a typed "stop" as an ordinary follow-up without interrupting the running turn', async () => {
  const { service, interruptCurrentTurn, sendMessageToSession } = makeHarness(
    LIVE,
    true,
  );
  await service.continueSession({
    sessionId: SESSION_ID,
    tabId: TAB_ID,
    prompt: 'stop',
    workspacePath: OPEN_FOLDER,
  } as ChatContinueParams);
  expect(interruptCurrentTurn).not.toHaveBeenCalled();
  expect(sendMessageToSession).toHaveBeenCalledTimes(1);
});

it('forwards a first-message skill through chat:start to the SDK adapter', async () => {
  const h = makeHarness(NO_RECORD, false, { metadata: {}, codexStart: true });
  const prompt = '/orchestration plan this task';
  await expect(
    h.service.startSession({
      tabId: TAB_ID,
      prompt,
      workspacePath: OPEN_FOLDER,
    }),
  ).resolves.toMatchObject({ success: true });
  expect(h.startChatSession).toHaveBeenCalledWith(
    expect.objectContaining({ prompt, runtime: 'codex-app-server' }),
  );
});

it('returns the typed Codex refusal for an unsupported first-message command', async () => {
  const h = makeHarness(NO_RECORD, false, { metadata: {}, codexStart: true });
  h.startChatSession.mockRejectedValueOnce(
    new CodexChatAdapterError('unsupported-command', 'open', {
      command: 'review',
    }),
  );
  await expect(
    h.service.startSession({
      tabId: TAB_ID,
      prompt: '/review',
      workspacePath: OPEN_FOLDER,
    }),
  ).resolves.toEqual({
    success: false,
    errorCode: 'CODEX_UNSUPPORTED_OPTION',
    error: 'Codex app-server does not support /review in Ptah chat.',
    attachmentsNeverAdmitted: true,
  });
});

describe('question mode of a live query', () => {
  const stored = { questionCards: 'page' };

  it.each([
    ['page', 'cards'],
    ['cards', 'page'],
    [undefined, 'page'],
  ] as const)(
    'rebuilds an idle query built with %s for a turn that asks for %s',
    async (built, asked) => {
      const h = makeHarness(LIVE, false, {
        metadata: stored,
        readLiveWork: () => [],
        liveQuestionCards: built,
      });
      const result = await h.service.continueSession({
        ...params('next'),
        questionCards: asked,
      });
      expect(result.success).toBe(true);
      expect(h.interruptSession).toHaveBeenCalledWith(
        SESSION_ID,
        'stream-exit',
      );
      expect(h.resumeSession).toHaveBeenCalledTimes(1);
      expect(h.resumeSession.mock.calls[0][1].questionCards).toBe(asked);
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['page', 'page'],
    ['cards', 'cards'],
    [undefined, 'cards'],
    ['page', undefined],
    ['cards', undefined],
  ] as const)(
    'reuses a live query built with %s for a turn that asks for %s',
    async (built, asked) => {
      const h = makeHarness(LIVE, false, {
        metadata: stored,
        readLiveWork: () => [],
        liveQuestionCards: built,
      });
      await h.service.continueSession({
        ...params('next'),
        ...(asked ? { questionCards: asked } : {}),
      });
      expect(h.interruptSession).not.toHaveBeenCalled();
      expect(h.resumeSession).not.toHaveBeenCalled();
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    },
  );

  it('never ends a busy query: the turn goes to it with the requested mode', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: stored,
      readLiveWork: () => ['agent'],
      liveQuestionCards: 'page',
    });
    await h.service.continueSession({
      ...params('next'),
      questionCards: 'cards',
    });
    expect(h.interruptSession).not.toHaveBeenCalled();
    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      SESSION_ID,
      'next',
      expect.objectContaining({ questionCards: 'cards' }),
    );
  });
});

describe('Command Center query policy', () => {
  const sessionRole = 'command-center' as const;
  const start = {
    tabId: TAB_ID,
    prompt: 'Delegate',
    workspacePath: OPEN_FOLDER,
  };

  it('strips the Claude role from native host options', () => {
    for (const classify of [
      classifyCodexChatOptions,
      classifyProviderSessionChatOptions,
    ]) {
      expect(classify({ sessionRole })).toMatchObject({
        stripped: ['sessionRole'],
        rejected: [],
      });
    }
  });

  it('keeps the same live role, then restarts without restrictions for Hands-on', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      readLiveWork: () => [],
    });
    expect(
      await h.service.startSession({ ...start, sessionRole }),
    ).toMatchObject({
      success: true,
      sessionRoleEnforced: true,
    });
    expect(h.startChatSession.mock.calls[0][0].sessionRole).toBe(sessionRole);
    expect(
      await h.service.continueSession({ ...params('status'), sessionRole }),
    ).toMatchObject({ success: true, sessionRoleEnforced: true });
    expect(h.interruptSession).not.toHaveBeenCalled();
    const result = await h.service.continueSession(params('Hands-on'));
    expect(result.success).toBe(true);
    expect(result).not.toHaveProperty('sessionRoleEnforced');
    expect(result).not.toHaveProperty('sessionRolePending');
    expect(h.interruptSession).toHaveBeenCalledWith(SESSION_ID, 'stream-exit');
    expect(h.resumeSession.mock.calls[0][1]).not.toHaveProperty('sessionRole');
    expect(h.interruptSession.mock.invocationCallOrder[0]).toBeLessThan(
      h.resumeSession.mock.invocationCallOrder[0],
    );
    await h.service.continueSession(params('still Hands-on'));
    expect(h.resumeSession).toHaveBeenCalledTimes(1);
  });

  it('resumes with the role when inactive or switching from an idle ordinary query', async () => {
    for (const state of [NO_RECORD, LIVE]) {
      const h = makeHarness(state, false, {
        metadata: {},
        readLiveWork: () => [],
      });
      const result = await h.service.continueSession({
        ...params('delegate'),
        sessionRole,
      });
      expect(result).toMatchObject({
        success: true,
        sessionRoleEnforced: true,
      });
      expect(result).not.toHaveProperty('sessionRolePending');
      expect(h.interruptSession).toHaveBeenCalledTimes(state === LIVE ? 1 : 0);
      expect(h.resumeSession.mock.calls[0][1].sessionRole).toBe(sessionRole);
    }
  });

  it('moves the role from tab to session and clears it when the query ends', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      readLiveWork: () => [],
    });
    await h.service.startSession({ ...start, sessionRole });
    h.registerResolved.mock.calls[0][0]({
      tabId: TAB_ID,
      realSessionId: SESSION_ID,
    });
    await h.service.continueSession({ ...params('status'), sessionRole });
    expect(h.interruptSession).not.toHaveBeenCalled();
    await h.registerEnd.mock.calls[0][0]({
      sessionId: SESSION_ID,
      workspaceRoot: OPEN_FOLDER,
    });
    await h.service.continueSession({ ...params('new query'), sessionRole });
    expect(h.interruptSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    { turnInFlight: true },
    { rootSessionState: 'running' as const },
    { rootSessionState: 'requires_action' as const },
  ])('leaves a busy query alone on role change (%j)', async (busy) => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      readLiveWork: () => [],
      ...busy,
    });
    const result = await h.service.startSession(start);
    expect(result).not.toHaveProperty('sessionRoleEnforced');
    expect(h.startChatSession.mock.calls[0][0]).not.toHaveProperty(
      'sessionRole',
    );
    expect(
      await h.service.continueSession({ ...params('delegate'), sessionRole }),
    ).not.toHaveProperty('sessionRoleEnforced');
    expect(h.interruptSession).not.toHaveBeenCalled();
    expect(h.resumeSession).not.toHaveBeenCalled();
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('reports pending Hands-on for direct and queued messages during background work', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      recovery: true,
      readLiveWork: () => ['agent'],
    });
    await h.service.startSession({ ...start, sessionRole });
    const direct = await h.service.continueSession(params('Hands-on'));
    expect(direct).toMatchObject({ success: true, sessionRolePending: true });
    const queued = await h.service.continueSession({
      ...params('later'),
      queueIntent: 'next-turn',
      clientMessageId: 'queued',
    });
    expect(queued).toMatchObject({
      queueState: 'queued',
      sessionRolePending: true,
    });
    expect(queued).not.toHaveProperty('sessionRoleEnforced');
    expect(h.interruptSession).not.toHaveBeenCalled();
  });

  it.each(['codex-app-server', 'provider-session'] as const)(
    'omits pending limits for a busy %s stream started without a role',
    async (nativeRuntime) => {
      const h = makeHarness(LIVE, false, {
        metadata: {},
        nativeRuntime,
        sessionRuntimeRouter: { acceptsFollowUpWithoutStream: () => false },
      });
      expect(await h.service.startSession(start)).toMatchObject({
        success: true,
      });
      const result = await h.service.continueSession({
        ...params('delegate'),
        sessionRole,
      });
      expect(result.success).toBe(true);
      expect(result).not.toHaveProperty('sessionRolePending');
      // TASK_2026_2470 (S-2): no restart can carry the role into this stream,
      // and there is no pending notice either. Reporting nothing left the
      // header showing the role with no warning at all, so the turn must say
      // that the role is not enforced.
      expect(result).toMatchObject({ sessionRoleEnforced: false });
    },
  );

  it('omits the pending hint for an ordinary live session', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      readLiveWork: () => ['agent'],
    });
    const result = await h.service.continueSession(params('ordinary'));
    expect(result.success).toBe(true);
    expect(result).not.toHaveProperty('sessionRolePending');
  });

  it('keeps the live query when background work is present or unknown', async () => {
    for (const work of [['background-agent'], undefined]) {
      const readLiveWork = jest.fn(() => work);
      const h = makeHarness(LIVE, false, { metadata: {}, readLiveWork });
      const result = await h.service.continueSession({
        ...params('delegate'),
        sessionRole,
      });
      expect(result.success).toBe(true);
      expect(result).not.toHaveProperty('sessionRoleEnforced');
      expect(result.sessionRolePending).toBe(true);
      expect(readLiveWork).toHaveBeenCalledWith({ includeWakeups: false });
      expect(h.interruptSession).not.toHaveBeenCalled();
      expect(h.resumeSession).not.toHaveBeenCalled();
    }
  });

  it.each(['parent', 'watchdog'])(
    'restores only the ended session role for %s recovery',
    async (path) => {
      for (const role of [sessionRole, undefined]) {
        const h = makeHarness(NO_RECORD, false, {
          metadata: {},
          recovery: true,
        });
        await h.service.startSession({ ...start, sessionRole: role });
        h.registerResolved.mock.calls[0][0]({
          tabId: TAB_ID,
          realSessionId: SESSION_ID,
        });
        await h.registerEnd.mock.calls[0][0]({
          sessionId: SESSION_ID,
          workspaceRoot: OPEN_FOLDER,
        });
        if (path === 'parent') {
          expect(
            await h.service.activateForParentDelivery(SESSION_ID, 'delivery'),
          ).toEqual({ activated: true });
        } else {
          expect(
            await h.service.recoverAfterWatchdogStop({
              sessionId: SESSION_ID,
              tabId: TAB_ID,
              prompt: 'resume',
              senderName: 'watchdog',
              endedAt: 1,
            }),
          ).toEqual({ recovered: true });
        }
        expect(h.resumeSession).toHaveBeenCalledTimes(1);
        const config = h.resumeSession.mock.calls[0][1];
        if (role) expect(config.sessionRole).toBe(role);
        else expect(config).not.toHaveProperty('sessionRole');
      }
    },
  );

  it.each(['Hands-on', 'tab closure'])(
    'forgets the recovery role after %s',
    async (change) => {
      const h = makeHarness(NO_RECORD, false, { metadata: {}, recovery: true });
      await h.service.startSession({ ...start, sessionRole });
      h.registerResolved.mock.calls[0][0]({
        tabId: TAB_ID,
        realSessionId: SESSION_ID,
      });
      const end = () =>
        h.registerEnd.mock.calls[0][0]({
          sessionId: SESSION_ID,
          workspaceRoot: OPEN_FOLDER,
        });
      await end();
      if (change === 'Hands-on') {
        expect(
          (await h.service.continueSession(params('Hands-on'))).success,
        ).toBe(true);
        await end();
      } else {
        await h.service.noteTabClosed({ tabId: TAB_ID, sessionId: SESSION_ID });
      }
      h.resumeSession.mockClear();
      expect(
        await h.service.activateForParentDelivery(SESSION_ID, 'delivery'),
      ).toEqual({ activated: true });
      expect(h.resumeSession.mock.calls[0][1]).not.toHaveProperty(
        'sessionRole',
      );
    },
  );

  it.each([false, true])(
    'updates recovery only when the slash starts a query (settled=%s)',
    async (settled) => {
      const h = makeHarness(NO_RECORD, false, { metadata: {}, recovery: true });
      await h.service.startSession({ ...start, sessionRole });
      h.registerResolved.mock.calls[0][0]({
        tabId: TAB_ID,
        realSessionId: SESSION_ID,
      });
      const end = () =>
        h.registerEnd.mock.calls[0][0]({
          sessionId: SESSION_ID,
          workspaceRoot: OPEN_FOLDER,
        });
      h.routeFollowUpSlashCommand.mockImplementationOnce(async () => {
        if (!settled) await end();
        return {
          success: true,
          sessionId: SESSION_ID,
          settled,
          ...(!settled && { startedQuery: true }),
        };
      });
      const result = await h.service.continueSession(params('/compact'));
      expect(result.success).toBe(true);
      expect(result).not.toHaveProperty('startedQuery');
      expect(result).not.toHaveProperty('sessionRoleEnforced');
      await end();
      expect(
        await h.service.activateForParentDelivery(SESSION_ID, 'delivery'),
      ).toEqual({ activated: true });
      expect(h.resumeSession).toHaveBeenCalledTimes(1);
      const config = h.resumeSession.mock.calls[0][1];
      if (settled) expect(config.sessionRole).toBe(sessionRole);
      else expect(config).not.toHaveProperty('sessionRole');
    },
  );

  it('keeps recovery restricted after /clear ends the query without replacing it', async () => {
    const h = makeHarness(NO_RECORD, false, { metadata: {}, recovery: true });
    await h.service.startSession({ ...start, sessionRole });
    h.registerResolved.mock.calls[0][0]({
      tabId: TAB_ID,
      realSessionId: SESSION_ID,
    });
    h.routeFollowUpSlashCommand.mockImplementationOnce(async () => {
      await h.registerEnd.mock.calls[0][0]({
        sessionId: SESSION_ID,
        workspaceRoot: OPEN_FOLDER,
      });
      return { success: true, sessionId: SESSION_ID };
    });
    expect(
      await h.service.continueSession({ ...params('/clear'), sessionRole }),
    ).toEqual({ success: true, sessionId: SESSION_ID });
    expect(
      await h.service.activateForParentDelivery(SESSION_ID, 'delivery'),
    ).toEqual({ activated: true });
    expect(h.resumeSession.mock.calls[0][1].sessionRole).toBe(sessionRole);
  });

  it('keeps the live role when a slash command starts no query', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      readLiveWork: () => [],
    });
    await h.service.startSession({ ...start, sessionRole });
    h.registerResolved.mock.calls[0][0]({
      tabId: TAB_ID,
      realSessionId: SESSION_ID,
    });
    expect(
      await h.service.continueSession({ ...params('/unknown'), sessionRole }),
    ).toEqual({ success: true, sessionId: SESSION_ID });
    expect(
      await h.service.continueSession({ ...params('status'), sessionRole }),
    ).toMatchObject({ sessionRoleEnforced: true });
    expect(h.interruptSession).not.toHaveBeenCalled();
  });

  it('retains a live session role when its original tab closes', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      readLiveWork: () => [],
    });
    await h.service.startSession({ ...start, sessionRole });
    h.registerResolved.mock.calls[0][0]({
      tabId: TAB_ID,
      realSessionId: SESSION_ID,
    });
    expect(
      await h.service.noteTabClosed({ tabId: TAB_ID, sessionId: SESSION_ID }),
    ).toEqual({ success: true });
    await h.service.continueSession({
      ...params('Hands-on'),
      tabId: 'other-tab',
    });
    expect(h.interruptSession).toHaveBeenCalledWith(SESSION_ID, 'stream-exit');
    expect(h.resumeSession.mock.calls[0][1]).not.toHaveProperty('sessionRole');
  });

  it('remembers unsupported enforcement after a native slash query', async () => {
    const h = makeHarness(LIVE, false, {
      metadata: {},
      readLiveWork: () => [],
    });
    h.routeFollowUpSlashCommand.mockResolvedValueOnce({
      success: true,
      sessionId: SESSION_ID,
      startedQuery: true,
      sessionRoleEnforced: false,
    });
    await h.service.continueSession({ ...params('/compact'), sessionRole });
    expect(
      await h.service.continueSession({ ...params('continue'), sessionRole }),
    ).toMatchObject({ success: true, sessionRoleEnforced: false });
    expect(h.interruptSession).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'recovers the requested role after a failed live restart (Hands-on=%s)',
    async (handsOn) => {
      const state = { ...LIVE };
      const h = makeHarness(state, false, {
        metadata: {},
        recovery: true,
        readLiveWork: () => [],
      });
      await h.service.startSession({
        ...start,
        sessionRole: handsOn ? sessionRole : undefined,
      });
      h.registerResolved.mock.calls[0][0]({
        tabId: TAB_ID,
        realSessionId: SESSION_ID,
      });
      h.interruptSession.mockImplementationOnce(async () => {
        Object.assign(state, NO_RECORD);
        await h.registerEnd.mock.calls[0][0]({
          sessionId: SESSION_ID,
          workspaceRoot: OPEN_FOLDER,
        });
      });
      h.resumeSession.mockRejectedValueOnce(new Error('resume failed'));
      const result = await h.service.continueSession({
        ...params('switch'),
        sessionRole: handsOn ? undefined : sessionRole,
      });
      expect(result.success).toBe(false);
      expect(h.interruptSession).toHaveBeenCalledTimes(1);
      expect(
        await h.service.activateForParentDelivery(SESSION_ID, 'delivery'),
      ).toEqual({ activated: true });
      expect(h.resumeSession).toHaveBeenCalledTimes(2);
      const config = h.resumeSession.mock.calls[1][1];
      if (handsOn) expect(config).not.toHaveProperty('sessionRole');
      else expect(config.sessionRole).toBe(sessionRole);
    },
  );

  it('clears earlier sessions and unresolved starts when their tab closes', async () => {
    const h = makeHarness(NO_RECORD, false, {
      metadata: {},
      recovery: true,
      readLiveWork: () => [],
    });
    await h.service.startSession({ ...start, sessionRole });
    h.registerResolved.mock.calls[0][0]({
      tabId: TAB_ID,
      realSessionId: SESSION_ID,
    });
    await h.registerEnd.mock.calls[0][0]({
      sessionId: SESSION_ID,
      workspaceRoot: OPEN_FOLDER,
    });
    await h.service.startSession({ ...start, sessionRole });
    await h.registerEnd.mock.calls[0][0]({
      sessionId: TAB_ID,
      workspaceRoot: OPEN_FOLDER,
    });
    await h.service.noteTabClosed({
      tabId: TAB_ID,
      sessionId: TAB_ID as SessionId,
    });
    for (const id of [SESSION_ID, TAB_ID]) {
      h.resumeSession.mockClear();
      expect(await h.service.activateForParentDelivery(id, 'delivery')).toEqual(
        { activated: true },
      );
      expect(h.resumeSession.mock.calls[0][1]).not.toHaveProperty(
        'sessionRole',
      );
    }
  });

  it('ignores ID resolution without a tab owner', async () => {
    const h = makeHarness(NO_RECORD, false, { metadata: {}, recovery: true });
    await h.service.startSession({ ...start, sessionRole });
    h.registerResolved.mock.calls[0][0]({
      previousSessionId: TAB_ID,
      realSessionId: SESSION_ID,
    });
    expect(
      await h.service.activateForParentDelivery(SESSION_ID, 'delivery'),
    ).toEqual({ activated: true });
    expect(h.resumeSession.mock.calls[0][1]).not.toHaveProperty('sessionRole');
  });

  it('clears the provisional role on tab reuse and on end before ID resolution', async () => {
    for (const reuse of [true, false]) {
      const h = makeHarness(LIVE, false, {
        metadata: {},
        readLiveWork: () => [],
      });
      await h.service.startSession({ ...start, sessionRole });
      if (reuse) await h.service.startSession(start);
      else
        await h.registerEnd.mock.calls[0][0]({
          sessionId: SESSION_ID,
          workspaceRoot: OPEN_FOLDER,
        });
      await h.service.continueSession(params('ordinary'));
      expect(h.interruptSession).not.toHaveBeenCalled();
    }
  });

  it('omits enforcement evidence for queued or failed continuations', async () => {
    const h = makeHarness(NO_RECORD, false, { metadata: {}, recovery: true });
    await h.service.startSession({ ...start, sessionRole });
    const queued = await h.service.continueSession({
      ...params('later'),
      sessionRole,
      queueIntent: 'next-turn',
      clientMessageId: 'queued',
    });
    expect(queued.queueState).toBe('queued');
    expect(queued).not.toHaveProperty('sessionRoleEnforced');
    h.resumeSession.mockRejectedValueOnce(new Error('resume failed'));
    const failed = await h.service.continueSession({
      ...params('failed'),
      sessionRole,
    });
    expect(failed.success).toBe(false);
    expect(failed).not.toHaveProperty('sessionRoleEnforced');
  });

  it('reports enforcement on activating resume only', async () => {
    const h = makeHarness(NO_RECORD);
    const request = { sessionId: SESSION_ID, tabId: TAB_ID, sessionRole };
    expect(await h.service.resumeSession(request)).not.toHaveProperty(
      'sessionRoleEnforced',
    );
    expect(
      await h.service.resumeSession({ ...request, activate: true }),
    ).toMatchObject({ activated: true, sessionRoleEnforced: true });
    expect(h.resumeSession.mock.calls[0][1].sessionRole).toBe(sessionRole);
  });

  it.each(['codex-app-server', 'provider-session'] as const)(
    'accepts the role and reports no enforcement on %s',
    async (nativeRuntime) => {
      const h = makeHarness(NO_RECORD, false, { metadata: {}, nativeRuntime });
      expect(
        await h.service.startSession({ ...start, sessionRole }),
      ).toMatchObject({ success: true, sessionRoleEnforced: false });
      expect(
        await h.service.continueSession({ ...params('continue'), sessionRole }),
      ).toMatchObject({ success: true, sessionRoleEnforced: false });
    },
  );
});

describe('Apps MCP tool profile threading', () => {
  it.each(['apps', undefined] as const)(
    'forwards %s to a new SDK session without adding absent keys',
    async (mcpToolProfile) => {
      const h = makeHarness(NO_RECORD);
      const result = await h.service.startSession({
        tabId: TAB_ID,
        prompt: 'Build an app',
        workspacePath: OPEN_FOLDER,
        ...(mcpToolProfile ? { mcpToolProfile } : {}),
      });
      expect(result.success).toBe(true);
      expect(h.startChatSession).toHaveBeenCalledTimes(1);
      const [config] = h.startChatSession.mock.calls[0];
      if (mcpToolProfile) expect(config.mcpToolProfile).toBe('apps');
      else expect(config).not.toHaveProperty('mcpToolProfile');
    },
  );

  it.each(['apps', undefined] as const)(
    'forwards %s on inactive-session resume',
    async (mcpToolProfile) => {
      const h = makeHarness(NO_RECORD);
      const result = await h.service.continueSession({
        ...params('Add a chart'),
        ...(mcpToolProfile ? { mcpToolProfile } : {}),
      });
      expect(result.success).toBe(true);
      expect(h.resumeSession).toHaveBeenCalledTimes(1);
      const [, config] = h.resumeSession.mock.calls[0];
      if (mcpToolProfile) expect(config.mcpToolProfile).toBe('apps');
      else expect(config).not.toHaveProperty('mcpToolProfile');
    },
  );

  it.each(['apps', undefined] as const)(
    'forwards %s inside the slash query sessionConfig',
    async (mcpToolProfile) => {
      const executeSlashCommand = jest.fn().mockResolvedValue(
        (async function* () {
          /* no events */
        })(),
      );
      const router = new ChatSlashCommandRouterService(
        createMockLogger() as unknown as Logger,
        { broadcastMessage: jest.fn() } as never,
        createMockModelSettings() as unknown as ModelSettings,
        { executeSlashCommand } as unknown as IAgentAdapter,
        {
          intercept: jest
            .fn()
            .mockReturnValue({ action: 'new-query', rawCommand: SLASH_PROMPT }),
        } as never,
        {
          isMcpServerRunning: jest.fn().mockReturnValue(true),
          resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(undefined),
        } as never,
        { streamEventsToWebview: jest.fn() } as never,
        {
          resolveStoredModel: jest.fn(
            (_path: string, model: string) => model || 'default',
          ),
          resolveProviderProfileForWorkspace: jest
            .fn()
            .mockResolvedValue(undefined),
        } as never,
      );
      const h = makeHarness(NO_RECORD, false, {
        metadata: { workspaceId: TEST_ROOT, workingDirectory: OPEN_FOLDER },
        folders: [TEST_ROOT],
      });
      h.routeFollowUpSlashCommand.mockImplementation(
        router.routeFollowUpSlashCommand.bind(router),
      );
      const result = await h.service.continueSession({
        ...params(SLASH_PROMPT),
        sessionRole: 'command-center',
        ...(mcpToolProfile ? { mcpToolProfile } : {}),
      });
      expect(result.success).toBe(true);
      expect(h.resumeSession).not.toHaveBeenCalled();
      expect(executeSlashCommand).toHaveBeenCalledTimes(1);
      const [, , { sessionConfig }] = executeSlashCommand.mock.calls[0];
      expect(result.sessionRoleEnforced).toBe(true);
      expect(result).not.toHaveProperty('startedQuery');
      expect(sessionConfig.sessionRole).toBe('command-center');
      expect(sessionConfig.pluginConfigAncestorRoots).toEqual([TEST_ROOT]);
      expect(
        h.metadataStore.upgradeLegacyPluginConfigAncestorRoots,
      ).toHaveBeenCalledWith(SESSION_ID, [TEST_ROOT]);
      if (mcpToolProfile) expect(sessionConfig.mcpToolProfile).toBe('apps');
      else expect(sessionConfig).not.toHaveProperty('mcpToolProfile');
    },
  );
});
