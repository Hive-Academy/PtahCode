import 'reflect-metadata';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Same stub as chat-session-session-folder.spec: the barrel pulls a module
// that ts-jest's CJS transform cannot parse.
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
import { container } from 'tsyringe';
import { SessionTurnStateRegistry } from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  ParentDeliveryDrainerService,
} from '@ptah-extension/cli-agent-runtime';
import {
  PLATFORM_TOKENS,
  type IStateStorage,
} from '@ptah-extension/platform-core';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import {
  MESSAGE_TYPES,
  type AgentSessionResumeConfig,
  type FlatStreamEventUnion,
  type IAgentAdapter,
  type SessionId,
} from '@ptah-extension/shared';
import { TOKENS } from '@ptah-extension/vscode-core';

import { createMockModelSettings } from '../../../test-utils/mock-settings';

import { ChatStreamBroadcaster } from '../streaming/chat-stream-broadcaster.service';
import { ChatFollowUpQueueService } from '../follow-up/chat-follow-up-queue.service';
import { SessionRpcHandlers } from '../../handlers/session-rpc.handlers';
import { ChatSessionService } from './chat-session.service';
import { ParentActivationHostAdapter } from './parent-activation-host.adapter';

const sessionId = 'b572d211-51fb-4569-bcac-bec17c12cbb8' as SessionId;
const tabId = 'parent-tab';
const otherTab = 'other-tab';
const otherSession = 'dddddddd-2222-4333-8444-555555555555' as SessionId;
const deliveryId = 'lane-delivery:fixed-parent-completion';
const body = 'The CLI lane finished.';

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

type UserIntent = { readonly end: () => void };
type UserActivation = {
  beginUserIntent(sessionId: string, tabId: string): UserIntent;
  withUserActivation<T>(
    intent: UserIntent,
    session: SessionId,
    tab: string,
    run: () => Promise<T>,
  ): Promise<T>;
};

function harness(options?: {
  useRealAutoResume?: boolean;
  workspacePath?: string;
}) {
  const workspacePath = options?.workspacePath ?? '/work/tree';
  type BroadcasterArgs = ConstructorParameters<typeof ChatStreamBroadcaster>;
  let token: string | null = 'initial';
  const closeInitial = deferred<Error | undefined>();
  const turnComplete = deferred<void>();
  const closeReplacement = deferred<void>();
  const replacementInput = deferred<{
    body: string;
    deliveryId: string | undefined;
  }>();
  const yielded = deferred<{ body: string; deliveryId: string | undefined }>();
  const broadcasts = jest.fn(async (type: string) => {
    if (type === MESSAGE_TYPES.CHAT_COMPLETE) turnComplete.resolve();
  });
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } satisfies Pick<BroadcasterArgs[0], 'debug' | 'info' | 'warn' | 'error'>;
  const ptahCli = {
    hasSession: () => false,
    deleteSession: jest.fn(),
    handleAbort: jest.fn(async () => ({ success: true })),
  } satisfies Pick<
    BroadcasterArgs[6],
    'hasSession' | 'deleteSession' | 'handleAbort'
  >;
  const sentry = { captureException: jest.fn() } satisfies Pick<
    BroadcasterArgs[4],
    'captureException'
  >;
  const adapter = {
    isSessionActive: () => token !== null,
    getSessionToken: jest.fn(() => token),
    endSessionIfTokenMatches: jest.fn(
      async (_id: SessionId, expected: string) => {
        if (token !== expected) return false;
        token = null;
        return true;
      },
    ),
    interruptSession: jest.fn(async () => {
      token = null;
      closeReplacement.resolve();
    }),
    sendMessageToSession: jest.fn(
      async (
        _id: SessionId,
        message: string,
        options?: Parameters<IAgentAdapter['sendMessageToSession']>[2],
      ) => {
        if (token !== 'replacement')
          throw new Error('No replacement SDK iterator');
        replacementInput.resolve({
          body: message,
          deliveryId: options?.clientMessageId,
        });
      },
    ),
    resumeSession: jest.fn(
      async (
        _id?: SessionId,
        _config?: AgentSessionResumeConfig,
      ): Promise<
        AsyncGenerator<FlatStreamEventUnion, void, unknown> & {
          readonly createdSessionToken?: string;
        }
      > => {
        token = 'replacement';
        return replacementEvents();
      },
    ),
  };
  const turnState = new SessionTurnStateRegistry();
  const broadcast = new ChatStreamBroadcaster(
    logger as unknown as BroadcasterArgs[0],
    {
      broadcastMessage: broadcasts,
      sendMessage: jest.fn(async () => undefined),
    },
    adapter as unknown as IAgentAdapter,
    {} as BroadcasterArgs[3],
    sentry as unknown as BroadcasterArgs[4],
    {} as BroadcasterArgs[5],
    ptahCli as unknown as BroadcasterArgs[6],
    turnState,
  );
  const turnEnd = {
    eventType: 'message_complete',
    sessionId,
    messageId: 'turn',
    id: 'turn-end',
    timestamp: Date.now(),
  } satisfies FlatStreamEventUnion;
  async function* initialEvents(): AsyncGenerator<FlatStreamEventUnion> {
    yield turnEnd;
    const error = await closeInitial.promise;
    if (error) throw error;
  }
  async function* replacementEvents(): AsyncGenerator<FlatStreamEventUnion> {
    const input = await Promise.race([
      replacementInput.promise,
      closeReplacement.promise,
    ]);
    if (input) {
      yielded.resolve(input);
      yield turnEnd;
    }
    await closeReplacement.promise;
  }

  let replacementLoop: Promise<void> | undefined;
  const initialLoop = broadcast.streamEventsToWebview(
    tabId as SessionId,
    initialEvents(),
    tabId,
  );
  const autoResumeIfInactive = async () => {
    if (adapter.isSessionActive()) return { justResumed: false };
    const events = await adapter.resumeSession();
    replacementLoop = broadcast.streamEventsToWebview(sessionId, events, tabId);
    return { justResumed: true };
  };
  const historyRead = {
    resolveSessionFolder: jest.fn(async () => workspacePath),
    readForResume: jest.fn(async () => ({
      events: [],
      resolvedWorkspacePath: workspacePath,
    })),
  };
  type QueueArgs = ConstructorParameters<typeof ChatFollowUpQueueService>;
  const followUpQueue = new ChatFollowUpQueueService(
    logger as unknown as QueueArgs[0],
    {} as QueueArgs[1],
    adapter as unknown as QueueArgs[2],
  );
  followUpQueue.noteTabSession(sessionId, tabId);
  const metadataStore = {
    get: jest.fn(async (): Promise<object | undefined> => undefined),
    getCliSessionsForRestore: jest.fn(async () => []),
  };
  const service = Object.assign(Object.create(ChatSessionService.prototype), {
    logger,
    ptahCli,
    sdkAdapter: adapter,
    streamBroadcaster: broadcast,
    sessionMetadataStore: metadataStore,
    followUpQueue,
    subagentRegistry: {
      hydrateResumeState: () => 0,
      registerFromHistoryEvents: () => 0,
      getResumableBySession: () => [],
    },
    historyRead,
    gateAccount: jest.fn(async () => undefined),
    driverLock: {
      beginDrive: jest.fn(async () => 'attempt'),
      abandonDrive: jest.fn(async () => undefined),
      settleDrive: jest.fn(async () => undefined),
      assertDriveHeld: jest.fn(async () => undefined),
    },
    ...(options?.useRealAutoResume
      ? {
          workspaceProvider: createMockWorkspaceProvider({
            folders: [workspacePath],
          }),
          platformInfo: {
            type: 'cli',
            extensionPath: '/tmp/ptah',
            globalStoragePath: '/tmp/storage',
            workspaceStoragePath: '/tmp/workspace',
          },
          sdkContext: {
            isMcpServerRunning: () => false,
            resolveEnhancedPromptsContent: jest.fn(async () => undefined),
          },
          codeExecutionMcp: { getPort: () => 0 },
          outputStyleActivation: {
            resolveSessionFields: jest.fn(async () => ({})),
            resolveVisualReports: jest.fn(() => ({
              enabled: false,
              selectedStyleName: null,
            })),
          },
          modelSettings: createMockModelSettings(),
          workspaceProviderProfileResolver: {
            resolveStoredModel: jest.fn(
              (_p: string, m: string) => m || 'default',
            ),
            resolveProviderProfileForWorkspace: jest.fn(async () => ({
              providerId: 'anthropic',
              model: 'claude-sonnet-4-5',
            })),
          },
          pendingLineage: new Map(),
        }
      : { autoResumeIfInactive }),
  }) as ChatSessionService;
  const host = new ParentActivationHostAdapter(service);

  return {
    adapter,
    host,
    historyRead,
    followUpQueue,
    yielded: yielded.promise,
    resumeHistory: (id: SessionId) =>
      service.resumeSession({
        sessionId: id,
        tabId,
        workspacePath,
        activate: false,
      }),
    deleteSession: async () => {
      let deleteRpc:
        ((params: { sessionId: SessionId }) => Promise<unknown>) | undefined;
      const handlers = Object.assign(
        Object.create(SessionRpcHandlers.prototype),
        {
          rpcHandler: {
            registerMethod: (_name: string, handler: typeof deleteRpc) => {
              deleteRpc = handler;
            },
          },
          logger,
          metadataStore,
          chatSession: service,
          // An ordinary session: the required ownership guard admits it.
          botOwnershipGuard: { assertNotBotOwned: async () => undefined },
          authorizeSessionAccess: async () => ({ workspaceId: '/work' }),
          beginMessagingPurge: async () => {
            expect(followUpQueue.stopGeneration(sessionId)).toBeGreaterThan(0);
          },
          sessionFileLock: {
            run: (_id: string, cleanup: () => Promise<void>) => cleanup(),
          },
          deleteMetadataAndTranscripts: async () => {
            metadataStore.get.mockResolvedValue(undefined);
          },
          finishMessagingPurge: async () => undefined,
          removeTurnChangeSets: async () => undefined,
        },
      ) as { registerSessionDelete(): void };
      handlers.registerSessionDelete();
      if (!deleteRpc) throw new Error('Missing session:delete handler');
      return deleteRpc({ sessionId });
    },
    activate: () =>
      host.activateParentForDelivery({
        parentSessionId: sessionId,
        deliveryId,
      }),
    openIntent(session: SessionId, tab: string) {
      const activation = service as unknown as UserActivation;
      return activation.beginUserIntent(session, tab);
    },
    noteTabClosed: (tab: string, session: SessionId) =>
      service.noteTabClosed({ tabId: tab, sessionId: session }),
    async endInitial(error?: Error) {
      await turnComplete.promise;
      closeInitial.resolve(error);
      await initialLoop;
    },
    async resumeAsUser() {
      const activation = service as unknown as UserActivation;
      const intent = activation.beginUserIntent(sessionId, tabId);
      try {
        await activation.withUserActivation(
          intent,
          sessionId,
          tabId,
          autoResumeIfInactive,
        );
      } finally {
        intent.end();
      }
    },
    stop: (id: string, source: 'stop-button' | 'tab-close' | 'tab-reset') =>
      service.abortSession({ sessionId: id as SessionId, source }),
    async dispose() {
      closeInitial.resolve(undefined);
      closeReplacement.resolve();
      await Promise.all([initialLoop, replacementLoop]);
    },
  };
}

describe('offline parent delivery activation', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });
  afterEach(async () => {
    await h.dispose();
  });

  it('delivers a durable completion to the replacement SDK iterator after normal EOF', async () => {
    await h.endInitial();
    expect(h.adapter.isSessionActive()).toBe(false);
    const state = new Map<string, unknown>();
    const storage = {
      get: <T>(key: string) => state.get(key) as T | undefined,
      keys: () => [...state.keys()],
      update: async (key: string, value: unknown) => {
        if (value === undefined) state.delete(key);
        else state.set(key, value);
      },
    } satisfies Pick<IStateStorage, 'get' | 'keys' | 'update'>;
    const child = container.createChildContainer();
    child.register(TOKENS.LOGGER, {
      useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });
    child.register(PLATFORM_TOKENS.STATE_STORAGE, { useValue: storage });
    child.register(TOKENS.AGENT_ADAPTER, { useValue: h.adapter });
    child.registerInstance(PLATFORM_TOKENS.DI_CONTAINER, child);
    child.registerInstance(
      CLI_AGENT_RUNTIME_TOKENS.PARENT_ACTIVATION_HOST,
      h.host,
    );
    expect(
      container.isRegistered(CLI_AGENT_RUNTIME_TOKENS.PARENT_ACTIVATION_HOST),
    ).toBe(false);
    const drainer = child.resolve(ParentDeliveryDrainerService);
    try {
      const queued = await drainer.enqueue({
        id: deliveryId,
        parentSessionId: sessionId,
        agentId: 'cli-lane',
        kind: 'completion',
        dedupeKey: deliveryId,
        body,
        createdAt: Date.now(),
      });
      expect(queued).toMatchObject({ id: deliveryId });
      await drainer.drain(sessionId);
      expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
      expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);
      await expect(h.yielded).resolves.toEqual({ body, deliveryId });
    } finally {
      drainer.dispose();
    }
  });

  it('shares one runtime with a concurrent user resume', async () => {
    await h.endInitial();
    const reading = deferred<void>();
    const folder = deferred<string>();
    h.historyRead.resolveSessionFolder.mockImplementation(async () => {
      reading.resolve();
      return folder.promise;
    });
    const activation = h.activate();
    await reading.promise;
    const user = h.resumeAsUser();
    folder.resolve('/work/tree');
    await expect(activation).resolves.toEqual({
      activated: false,
      reason: 'user-active',
    });
    await user;
    expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    [sessionId, 'stop-button'],
    [tabId, 'tab-close'],
  ] as const)('declines after chat:abort of %s from %s', async (id, source) => {
    await h.endInitial();
    await h.stop(id, source);
    await expect(h.activate()).resolves.toEqual({
      activated: false,
      reason: 'stopped',
    });
    expect(h.adapter.resumeSession).not.toHaveBeenCalled();
  });

  it('ends a session relaunched after a stop during resume', async () => {
    await h.endInitial();
    const launched = deferred<void>();
    const release = deferred<void>();
    const resume = h.adapter.resumeSession.getMockImplementation();
    if (!resume) throw new Error('Missing fake resume');
    h.adapter.resumeSession.mockImplementation(async () => {
      launched.resolve();
      await release.promise;
      return resume();
    });
    const activation = h.activate();
    await launched.promise;
    await h.stop(tabId, 'tab-close');
    release.resolve();
    await expect(activation).resolves.toEqual({
      activated: false,
      reason: 'stopped',
    });
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      sessionId,
      'user-stop',
    );
    expect(h.adapter.isSessionActive()).toBe(false);
  });

  it('declines when the recorded tab now owns another session', async () => {
    await h.endInitial();
    const other = 'dddddddd-2222-4333-8444-555555555555' as SessionId;
    h.followUpQueue.noteTabSession(other, tabId);
    await expect(h.activate()).resolves.toEqual({
      activated: false,
      reason: 'not-owned',
    });
    await expect(h.resumeHistory(other)).resolves.toMatchObject({
      success: true,
    });
    await expect(h.resumeHistory(sessionId)).resolves.toMatchObject({
      success: true,
    });
    await expect(h.activate()).resolves.toEqual({
      activated: false,
      reason: 'not-owned',
    });
    expect(h.adapter.resumeSession).not.toHaveBeenCalled();
  });

  it('declines when a concurrent chat:resume of another session starts before this SDK resume settles (#1580)', async () => {
    await h.endInitial();
    const resumed = deferred<void>();
    const release = deferred<void>();
    const resume = h.adapter.resumeSession.getMockImplementation();
    if (!resume) throw new Error('Missing fake resume');
    h.adapter.resumeSession.mockImplementation(async () => {
      resumed.resolve();
      await release.promise;
      return resume();
    });
    const activation = h.activate();
    await resumed.promise; // S1's SDK resume is in flight (past both cancelled() checkpoints).

    const other = 'dddddddd-2222-4333-8444-555555555555' as SessionId;
    const reading = deferred<{
      events: never[];
      resolvedWorkspacePath: string;
    }>();
    h.historyRead.readForResume.mockImplementationOnce(() => reading.promise);
    // chat:resume(other, tabId) starts and registers its user intent for
    // `tabId` synchronously; its (slow) history read has not resolved yet.
    const otherResume = h.resumeHistory(other);

    release.resolve(); // S1's SDK resume finishes before `other`'s history read does.
    await expect(activation).resolves.toEqual({
      activated: false,
      reason: 'user-active',
    });

    reading.resolve({ events: [], resolvedWorkspacePath: '/work/tree' });
    await expect(otherResume).resolves.toMatchObject({ success: true });
    expect(h.followUpQueue.isTabBoundToSession(other, tabId)).toBe(true);
  });

  it('does not end its own just-resumed stream for a concurrent same-session history load (#1580)', async () => {
    await h.endInitial();
    const resumed = deferred<void>();
    const release = deferred<void>();
    const resume = h.adapter.resumeSession.getMockImplementation();
    if (!resume) throw new Error('Missing fake resume');
    h.adapter.resumeSession.mockImplementation(async () => {
      resumed.resolve();
      await release.promise;
      return resume();
    });
    const activation = h.activate();
    await resumed.promise; // S1's SDK resume is in flight.

    const reading = deferred<{
      events: never[];
      resolvedWorkspacePath: string;
    }>();
    h.historyRead.readForResume.mockImplementationOnce(() => reading.promise);
    // chat:resume(sessionId, tabId) for the *same* session (e.g. the webview
    // re-reading its own transcript) starts and registers its own user
    // intent — this must not be mistaken for a different, competing session.
    const ownResume = h.resumeHistory(sessionId);

    release.resolve(); // S1's SDK resume finishes before this history read does.
    await expect(activation).resolves.toEqual({ activated: true });

    reading.resolve({ events: [], resolvedWorkspacePath: '/work/tree' });
    await expect(ownResume).resolves.toMatchObject({ success: true });
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
  });

  it('does not contend for the recovering tab when a session id equals its tab id (#1634)', async () => {
    await h.endInitial();
    const resumed = deferred<void>();
    const release = deferred<void>();
    const resume = h.adapter.resumeSession.getMockImplementation();
    if (!resume) throw new Error('Missing fake resume');
    h.adapter.resumeSession.mockImplementation(async () => {
      resumed.resolve();
      await release.promise;
      return resume();
    });
    const activation = h.activate();
    await resumed.promise; // S1's SDK resume is in flight.

    // An unrelated session whose UUID equals the recovering tab's id opens a
    // chat:resume in another tab. It holds no intent for this tab, so it must
    // not be mistaken for a contest that ends the stream just resumed.
    const intent = h.openIntent(tabId as SessionId, 'other-tab');
    try {
      release.resolve();
      await expect(activation).resolves.toEqual({ activated: true });
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    } finally {
      intent.end();
    }
  });

  it('declines after tab-reset even after the follow-up stop receipt expires', async () => {
    await h.endInitial();
    await h.stop(sessionId, 'tab-reset');
    await expect(h.activate()).resolves.toEqual({
      activated: false,
      reason: 'stopped',
    });
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_001);
    try {
      expect(h.followUpQueue.stopGeneration(sessionId)).toBe(0);
      await expect(h.activate()).resolves.toEqual({
        activated: false,
        reason: 'stopped',
      });
      expect(h.adapter.resumeSession).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it('ends the relaunched SDK session when session:delete runs during launch', async () => {
    await h.endInitial();
    const launched = deferred<void>();
    const release = deferred<void>();
    const resume = h.adapter.resumeSession.getMockImplementation();
    if (!resume) throw new Error('Missing fake resume');
    h.adapter.resumeSession.mockImplementation(async () => {
      launched.resolve();
      await release.promise;
      return resume();
    });
    const activation = h.activate();
    await launched.promise;
    try {
      await expect(h.deleteSession()).resolves.toMatchObject({ success: true });
    } finally {
      release.resolve();
    }
    await expect(activation).resolves.toEqual({
      activated: false,
      reason: 'stopped',
    });
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      sessionId,
      'user-stop',
    );
    expect(h.adapter.isSessionActive()).toBe(false);
  });

  it.each(['Provider failed', 'Operation aborted'])(
    'declines an unclean end (%s)',
    async (message) => {
      await h.endInitial(new Error(message));
      await expect(h.activate()).resolves.toEqual({
        activated: false,
        reason: 'no-clean-end',
      });
      expect(h.adapter.resumeSession).not.toHaveBeenCalled();
    },
  );

  it('does not treat EOF after a streaming user stop as a clean end', async () => {
    await h.stop(tabId, 'stop-button');
    await h.endInitial();
    await expect(h.activate()).resolves.toEqual({
      activated: false,
      reason: 'no-clean-end',
    });
    expect(h.adapter.resumeSession).not.toHaveBeenCalled();
  });

  it('returns a resume failure to the caller', async () => {
    await h.endInitial();
    h.adapter.resumeSession.mockRejectedValueOnce(new Error('resume failed'));
    await expect(h.activate()).resolves.toEqual({
      activated: false,
      reason: 'resume-failed',
      detail: 'resume failed',
    });
  });

  it('declines a parent delivery into a tab reported closed', async () => {
    await h.endInitial();
    await expect(h.noteTabClosed(tabId, sessionId)).resolves.toEqual({
      success: true,
    });

    await expect(h.activate()).resolves.toEqual({
      activated: false,
      reason: 'stopped',
    });
    expect(h.adapter.resumeSession).not.toHaveBeenCalled();
  });

  it.each([
    ['another tab for the same session', otherTab, sessionId],
    ['another session on the closed tab', tabId, otherSession],
  ] as const)(
    'keeps recovery eligible when the close names %s',
    async (_label, tab, session) => {
      await h.endInitial();
      await expect(h.noteTabClosed(tab, session)).resolves.toEqual({
        success: true,
      });

      await expect(h.activate()).resolves.toEqual({ activated: true });
      expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
    },
  );

  it('Major 1 (real autoResumeIfInactive): opening the same parent history during billing does not end the recovered parent query or block delivery', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'ptah-parent-real-resume-'));
    const workspaceDir = join(tempRoot, 'workspace');
    mkdirSync(workspaceDir, { recursive: true });
    const realHarness = harness({
      useRealAutoResume: true,
      workspacePath: workspaceDir,
    });
    try {
      await realHarness.endInitial();
      realHarness.adapter.getSessionToken.mockClear();
      realHarness.adapter.endSessionIfTokenMatches.mockClear();

      const state = new Map<string, unknown>();
      const storage = {
        get: <T>(key: string) => state.get(key) as T | undefined,
        keys: () => [...state.keys()],
        update: async (key: string, value: unknown) => {
          if (value === undefined) state.delete(key);
          else state.set(key, value);
        },
      } satisfies Pick<IStateStorage, 'get' | 'keys' | 'update'>;
      const child = container.createChildContainer();
      child.register(TOKENS.LOGGER, {
        useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      });
      child.register(PLATFORM_TOKENS.STATE_STORAGE, { useValue: storage });
      child.register(TOKENS.AGENT_ADAPTER, { useValue: realHarness.adapter });
      child.registerInstance(PLATFORM_TOKENS.DI_CONTAINER, child);
      child.registerInstance(
        CLI_AGENT_RUNTIME_TOKENS.PARENT_ACTIVATION_HOST,
        realHarness.host,
      );
      const drainer = child.resolve(ParentDeliveryDrainerService);

      const billingStarted = deferred<void>();
      const releaseBilling = deferred<void>();
      const defaultResume =
        realHarness.adapter.resumeSession.getMockImplementation();
      if (!defaultResume) throw new Error('Missing fake resume');
      realHarness.adapter.resumeSession.mockImplementationOnce(
        async (id, config) => {
          // Real autoResumeIfInactive must NOT wire checkBeforeDispatch for non-bot parent recovery.
          expect(config?.checkBeforeDispatch).toBeUndefined();
          const stream = await defaultResume(id, config);
          // Simulate billing await after the replacement parent query is already registered.
          billingStarted.resolve();
          await releaseBilling.promise;
          return stream;
        },
      );

      try {
        await drainer.enqueue({
          id: deliveryId,
          parentSessionId: sessionId,
          agentId: 'cli-lane',
          kind: 'completion',
          dedupeKey: deliveryId,
          body,
          createdAt: Date.now(),
        });

        const drainPromise = drainer.drain(sessionId);
        await billingStarted.promise;

        // Open the same parent session's history while the SDK resume awaits billing.
        // beginUserIntent sets watch.userArrived = true, so preflight() now reports 'user-active'.
        const reading = deferred<{
          events: never[];
          resolvedWorkspacePath: string;
        }>();
        realHarness.historyRead.readForResume.mockImplementationOnce(
          () => reading.promise,
        );
        const ownHistoryOpen = realHarness.resumeHistory(sessionId);

        releaseBilling.resolve();
        await drainPromise;

        expect(
          realHarness.adapter.endSessionIfTokenMatches,
        ).not.toHaveBeenCalled();
        expect(realHarness.adapter.interruptSession).not.toHaveBeenCalled();
        expect(realHarness.adapter.isSessionActive()).toBe(true);
        // Broadcaster performs the sole getSessionToken lookup during attachment.
        expect(realHarness.adapter.getSessionToken).toHaveBeenCalledTimes(1);
        expect(realHarness.adapter.sendMessageToSession).toHaveBeenCalledTimes(
          1,
        );
        await expect(realHarness.yielded).resolves.toEqual({
          body,
          deliveryId,
        });

        reading.resolve({ events: [], resolvedWorkspacePath: workspaceDir });
        await expect(ownHistoryOpen).resolves.toMatchObject({ success: true });
      } finally {
        drainer.dispose();
      }
    } finally {
      await realHarness.dispose();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
