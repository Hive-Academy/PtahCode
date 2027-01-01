import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
/**
 * ChatSessionService — backend-owned follow-up queue (TASK_2026_884).
 *
 * `chat:continue` with `queueIntent: 'next-turn'` hands the follow-up to the
 * adapter at once, while a turn runs: never refused as busy, never
 * interrupting that turn. `chat:abort` withdraws every held item, FIFO,
 * BEFORE it interrupts, and returns the confirmed withdrawals.
 *
 * Uses the REAL `ChatFollowUpQueueService` over a fake adapter whose
 * `sendMessageToSession` holds a queued send the way a busy provider does.
 */

import 'reflect-metadata';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Same reason as the sibling specs: the cli-agent-runtime barrel pulls
// workspace-intelligence, whose `import.meta.url` ts-jest cannot parse.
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
  AIMessageOptions,
  ChatContinueParams,
  QueuedFollowUpSnapshot,
  QueuedFollowUpStateChange,
  SessionId,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';

import { createMockModelSettings } from '../../../test-utils/mock-settings';
import { SessionAdmissionRefusedError } from '@ptah-extension/agent-sdk';
import { ChatFollowUpQueueService } from '../follow-up/chat-follow-up-queue.service';
import { ChatSessionService } from './chat-session.service';
import { SessionMcpStatusRegistry } from './session-mcp-status.registry';
import { createPinFixture } from '../../../test-utils/user-lane-pin-fixture';

const TEST_ROOT = mkdtempSync(join(tmpdir(), 'ptah-follow-up-queue-'));
afterAll(() => rmSync(TEST_ROOT, { recursive: true, force: true }));
mkdirSync(join(TEST_ROOT, 'project'), { recursive: true });
const WORKSPACE = `${TEST_ROOT}/project`;
const SESSION_ID = '0d4c3f0e-6a51-4c55-9a8e-2d3f8c1b7a10' as SessionId;
const TAB_ID = '5b0f6c2e-1d7a-4f3b-8e9c-a1b2c3d4e5f6';
const OTHER_TAB = '6c1a7d3f-2e8b-4a4c-9f0d-b2c3d4e5f6a7';
const ID_1 = '33333333-4444-4555-8666-777777777777';
const ID_2 = '44444444-5555-4666-8777-888888888888';

interface HarnessOptions {
  provider?: boolean | 'pi';
  pins?: ReturnType<typeof createPinFixture>;
  /** A turn runs: a queued send is held instead of admitted. */
  busy?: boolean;
  /** Tab of the live Claude registration of SESSION_ID, if any. */
  registeredTab?: string;
  streamAttached?: boolean;
  /** Enable the autopilot mode previously affected by stop-text detection. */
  autopilot?: boolean;
  sendMessageToSession?: jest.Mock;
  interruptSession?: jest.Mock;
  ptahCli?: boolean;
  /** `SDK_SESSION_LIFECYCLE_MANAGER`: the liveness probe and pending holds. */
  lifecycle?: FakeLifecycle;
}

/**
 * The two `SessionLifecycleManager` members `chat:continue` uses for client
 * message ids: `live` stands for the record's five slots, `pending` for the
 * sixth (pending admission) state.
 */
interface FakeLifecycle {
  readonly live: Set<string>;
  readonly pending: Map<string, number>;
  find(): undefined;
  hasLiveClientMessage(sessionId: SessionId, clientMessageId: string): boolean;
  holdPendingAdmission(sessionId: SessionId, clientMessageId: string): void;
  releasePendingAdmission(sessionId: SessionId, clientMessageId: string): void;
}

function fakeLifecycle(): FakeLifecycle {
  const live = new Set<string>();
  const pending = new Map<string, number>();
  return {
    live,
    pending,
    find: () => undefined,
    hasLiveClientMessage: (_sessionId, id) =>
      live.has(id) || (pending.get(id) ?? 0) > 0,
    holdPendingAdmission: (_sessionId, id) => {
      pending.set(id, (pending.get(id) ?? 0) + 1);
    },
    releasePendingAdmission: (_sessionId, id) => {
      const count = (pending.get(id) ?? 0) - 1;
      if (count > 0) pending.set(id, count);
      else pending.delete(id);
    },
  };
}

function makeHarness(opts: HarnessOptions = {}) {
  const logger = createMockLogger();
  let registration =
    opts.registeredTab !== undefined
      ? { tabId: opts.registeredTab, realSessionId: SESSION_ID }
      : undefined;
  const held: QueuedFollowUpSnapshot[] = [];
  let listener: ((change: QueuedFollowUpStateChange) => void) | null = null;
  const broadcastMessage = jest.fn().mockResolvedValue(undefined);
  const sendMessageToSession =
    opts.sendMessageToSession ??
    jest.fn(
      async (
        sessionId: SessionId,
        content: string,
        options?: AIMessageOptions,
      ) => {
        if (opts.busy && options?.queueIntent && options.clientMessageId) {
          held.push({ clientMessageId: options.clientMessageId, content });
          listener?.({
            sessionId,
            clientMessageId: options.clientMessageId,
            state: 'queued',
          });
        } else if (options?.queueIntent && options.clientMessageId) {
          listener?.({
            sessionId,
            clientMessageId: options.clientMessageId,
            state: 'delivered',
          });
        }
      },
    );
  const withdrawQueuedFollowUp = jest.fn(
    async (_sessionId: SessionId, clientMessageId: string) => {
      const index = held.findIndex(
        (i) => i.clientMessageId === clientMessageId,
      );
      if (index < 0) return false;
      held.splice(index, 1);
      return true;
    },
  );
  const interruptSession =
    opts.interruptSession ?? jest.fn().mockResolvedValue(undefined);
  const interruptCurrentTurn = jest.fn().mockResolvedValue(true);
  const adapter = {
    resumeSession: jest.fn(),
    isSessionActive: jest.fn().mockReturnValue(true),
    sendMessageToSession,
    interruptSession,
    interruptCurrentTurn,
    endSession: jest.fn().mockResolvedValue(undefined),
    onQueuedFollowUpState: (
      next: (change: QueuedFollowUpStateChange) => void,
    ) => {
      listener = next;
      return () => {
        listener = null;
      };
    },
    listQueuedFollowUps: () => held,
    withdrawQueuedFollowUp,
  };
  const liveSessions = opts.provider
    ? {
        resolve: () =>
          ({
            kind: 'resolved',
            session: {
              runtime: 'provider-session',
              sessionId: SESSION_ID,
              tabId: TAB_ID,
            },
          }) as const,
      }
    : undefined;
  const followUpQueue = new ChatFollowUpQueueService(
    logger as never,
    { sendMessage: jest.fn(), broadcastMessage },
    adapter as never,
    {
      find: (id: string) => (id === SESSION_ID ? registration : undefined),
    } as never,
    null,
    null,
    undefined,
    liveSessions,
  );
  const driverLock = createFakeDriverLockCoordinator();
  const broadcasterNoteTabClosed = jest.fn();

  const service = new ChatSessionService(
    logger as never,
    { broadcastMessage: jest.fn().mockResolvedValue(undefined) } as never,
    {
      get: jest.fn(),
      getWithDefault: jest.fn((key: string, fallback: unknown) => {
        if (!opts.autopilot) return fallback;
        if (key === 'autopilot.enabled') return true;
        if (key === 'autopilot.permissionLevel') return 'yolo';
        return fallback;
      }),
    } as never,
    adapter as never,
    { captureException: jest.fn() } as never,
    { getPort: jest.fn().mockReturnValue(0) } as never,
    {
      resolveSessionFolder: jest.fn().mockResolvedValue(WORKSPACE),
      readForResume: jest.fn().mockResolvedValue({
        resolvedWorkspacePath: WORKSPACE,
        events: [{ id: 'partial' }],
        stats: null,
      }),
    } as never,
    {
      hydrateResumeState: jest.fn().mockReturnValue(0),
      registerFromHistoryEvents: jest.fn().mockReturnValue(0),
      isResumeStateHydrated: jest.fn().mockReturnValue(true),
      getResumableBySession: jest.fn().mockReturnValue([]),
      getInterruptedBySession: jest.fn().mockReturnValue([]),
    } as never,
    {
      intercept: jest.fn().mockReturnValue({ action: 'passthrough' }),
    } as never,
    {
      get: jest.fn().mockResolvedValue(
        opts.provider
          ? {
              providerId: 'antigravity-cli',
              providerSessionExecution: {
                runtime: 'provider-session',
                providerSession: {
                  profile: opts.provider === 'pi' ? 'pi' : 'antigravity',
                },
              },
            }
          : null,
      ),
      getCliSessionsForRestore: jest.fn().mockResolvedValue([]),
      saveResumeState: jest.fn().mockResolvedValue(undefined),
    } as never,
    createMockWorkspaceProvider({ folders: [WORKSPACE] }) as never,
    {
      type: 'cli',
      extensionPath: '/tmp/ptah',
      globalStoragePath: '/tmp/storage',
      workspaceStoragePath: '/tmp/workspace',
    } as never,
    { isMcpServerRunning: jest.fn().mockReturnValue(false) } as never,
    {
      handleContinue: jest
        .fn()
        .mockResolvedValue(
          opts.ptahCli
            ? { success: true, sessionId: SESSION_ID }
            : { error: '__NOT_PTAH_CLI__' },
        ),
      hasSession: jest.fn().mockReturnValue(opts.ptahCli === true),
      handleAbort: jest.fn().mockResolvedValue({ error: '__NOT_PTAH_CLI__' }),
    } as never,
    {
      streamEventsToWebview: jest.fn(),
      // A live broadcast loop: the session is mid-turn or idle-but-attached.
      isStreaming: jest.fn((id: string) =>
        opts.provider ? id === TAB_ID : opts.streamAttached !== false,
      ),
      noteTabClosed: broadcasterNoteTabClosed,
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
    createMockModelSettings() as never,
    { getProviderKey: jest.fn().mockResolvedValue(undefined) } as never,
    {
      resolveStoredModel: jest.fn(
        (_p: string, model: string) => model || 'default',
      ),
      resolveProviderProfileForWorkspace: jest
        .fn()
        .mockResolvedValue(undefined),
    } as never,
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
    undefined,
    driverLock as never,
    undefined,
    followUpQueue,
    undefined,
    undefined,
    opts.lifecycle as never,
    undefined, // turn state registry
    liveSessions,
    opts.pins?.recorder,
  );
  const bind = jest.spyOn(followUpQueue, 'bind');
  const withdrawAll = jest.spyOn(followUpQueue, 'withdrawAllForStop');
  return {
    service,
    followUpQueue,
    held,
    broadcastMessage,
    sendMessageToSession,
    interruptSession,
    interruptCurrentTurn,
    withdrawQueuedFollowUp,
    driverLock,
    bind,
    withdrawAll,
    broadcasterNoteTabClosed,
    replaceRegistration: (tabId: string) => {
      registration = { tabId, realSessionId: SESSION_ID };
    },
    emitState: (change: QueuedFollowUpStateChange) => listener?.(change),
  };
}

function queued(prompt: string, clientMessageId = ID_1): ChatContinueParams {
  return {
    tabId: TAB_ID,
    sessionId: SESSION_ID,
    prompt,
    clientMessageId,
    queueIntent: 'next-turn',
  };
}

describe('ChatSessionService — backend-owned follow-up queue', () => {
  it('records each authored admission once across generated sends, receipt retries and delivery', async () => {
    const pins = createPinFixture();
    const note = jest.spyOn(pins.registry, 'noteUserMessage');
    const h = makeHarness({ pins, busy: true, registeredTab: TAB_ID });
    const first = queued('use Gemini');
    await expect(h.service.continueSession(first)).resolves.toMatchObject({
      success: true,
      queueState: 'queued',
    });
    expect(pins.verify(SESSION_ID, 'antigravity')).toBe('named');
    await expect(
      h.service.continueSession({
        ...queued('Resume Codex', ID_2),
        origin: 'generated',
      }),
    ).resolves.toMatchObject({ success: true, queueState: 'queued' });
    expect(pins.verify(SESSION_ID, 'antigravity')).toBe('named');
    expect(pins.verify(SESSION_ID, 'codex')).toBe('not-named');

    await expect(
      h.service.continueSession(
        queued('use Codex', 'eb17e1b1-8999-421b-98a3-5dc26e985ba6'),
      ),
    ).resolves.toMatchObject({ success: true, queueState: 'queued' });
    await expect(h.service.continueSession(first)).resolves.toMatchObject({
      success: true,
    });
    h.emitState({
      sessionId: SESSION_ID,
      clientMessageId: ID_1,
      state: 'delivered',
    });
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(3);
    expect(note.mock.calls.map(([message]) => message.text)).toEqual([
      'use Gemini',
      'use Codex',
    ]);
    expect(pins.verify(SESSION_ID, 'antigravity')).toBe('not-named');
    expect(pins.verify(SESSION_ID, 'codex')).toBe('named');
  });

  it('records a successful Ptah CLI next-turn admission', async () => {
    const h = makeHarness({ ptahCli: true });
    await expect(
      h.service.continueSession(queued('next')),
    ).resolves.toMatchObject({ success: true });
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('delivered');
  });
  it('keeps an adapter-held send committed while abandonment races its reply', async () => {
    let resolveSend: (() => void) | undefined;
    const sendMessageToSession = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const h = makeHarness({
      busy: true,
      registeredTab: TAB_ID,
      sendMessageToSession,
    });
    const pending = h.service.continueSession(queued('next'));
    for (let i = 0; i < 20 && !resolveSend; i++) await Promise.resolve();
    expect(resolveSend).toBeDefined();
    h.followUpQueue.abandonPending(SESSION_ID, TAB_ID, ID_1);
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('pending');
    expect(h.followUpQueue.isCommitted(SESSION_ID, ID_1)).toBe(true);
    h.followUpQueue.acceptResumed(SESSION_ID, TAB_ID, ID_1);
    resolveSend?.();
    await pending;
  });

  it('reuses a delivered native resume receipt without sending a second turn', async () => {
    const h = makeHarness({
      busy: false,
      registeredTab: TAB_ID,
      streamAttached: false,
    });
    Object.defineProperty(h.service, 'autoResumeIfInactive', {
      value: async () => ({ justResumed: true, promptDelivered: true }),
    });
    await h.service.continueSession(queued('next'));
    await expect(
      h.service.continueSession(queued('next')),
    ).resolves.toMatchObject({
      success: true,
      queueState: 'admitted',
      deduplicated: true,
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    await expect(
      h.service.continueSession(queued('changed')),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'FOLLOW_UP_ID_CONFLICT',
    });
  });
  it('refuses a follow-up whose preparation crosses Stop', async () => {
    const h = makeHarness({ busy: true });
    let releaseDrive: ((value: string) => void) | undefined;
    jest.spyOn(h.driverLock, 'beginDrive').mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseDrive = resolve;
        }),
    );
    const send = h.service.continueSession(queued('late'));
    await Promise.resolve();
    await h.service.abortSession({ sessionId: SESSION_ID });
    releaseDrive?.('drive');
    await expect(send).resolves.toMatchObject({
      success: false,
      cancelled: true,
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });
  it('refuses a replaced registration during admission before SDK send', async () => {
    const h = makeHarness({ busy: true, registeredTab: TAB_ID });
    let releaseDrive: ((value: string) => void) | undefined;
    jest.spyOn(h.driverLock, 'beginDrive').mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseDrive = resolve;
        }),
    );
    const send = h.service.continueSession(queued('next'));
    await Promise.resolve();
    h.replaceRegistration(TAB_ID);
    releaseDrive?.('drive');
    await expect(send).resolves.toMatchObject({
      success: false,
      errorCode: 'SESSION_CHANGED',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });
  it('refuses an absent-to-present same-tab registration during admission', async () => {
    const h = makeHarness({ busy: true });
    let releaseDrive: ((value: string) => void) | undefined;
    jest.spyOn(h.driverLock, 'beginDrive').mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseDrive = resolve;
        }),
    );
    const send = h.service.continueSession(queued('next'));
    await Promise.resolve();
    h.replaceRegistration(TAB_ID);
    releaseDrive?.('drive');
    await expect(send).resolves.toMatchObject({
      success: false,
      errorCode: 'SESSION_CHANGED',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });
  it('accepts a same-tab registration created by its own successful resume', async () => {
    const h = makeHarness({
      busy: true,
      registeredTab: TAB_ID,
      streamAttached: false,
    });
    Object.defineProperty(h.service, 'autoResumeIfInactive', {
      value: async () => {
        h.replaceRegistration(TAB_ID);
        return { justResumed: true };
      },
    });
    await expect(
      h.service.continueSession(queued('next')),
    ).resolves.toMatchObject({ success: true });
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });
  it('keeps a delivered receipt after native resume admission ends for a timed-out renderer', async () => {
    const h = makeHarness({
      busy: false,
      registeredTab: TAB_ID,
      streamAttached: false,
    });
    Object.defineProperty(h.service, 'autoResumeIfInactive', {
      value: async () => ({ justResumed: true, promptDelivered: true }),
    });
    await expect(
      h.service.continueSession(queued('next')),
    ).resolves.toMatchObject({
      success: true,
      queueState: 'admitted',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('delivered');
    expect(
      h.followUpQueue.receipt(SESSION_ID, OTHER_TAB, ID_1),
    ).toBeUndefined();
  });
  it('refuses SDK send after atomic abandonment of a pending admission', async () => {
    const h = makeHarness({ busy: true, registeredTab: TAB_ID });
    let releaseDrive: ((value: string) => void) | undefined;
    jest.spyOn(h.driverLock, 'beginDrive').mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseDrive = resolve;
        }),
    );
    const send = h.service.continueSession(queued('next'));
    await Promise.resolve();
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('pending');
    h.followUpQueue.abandonPending(SESSION_ID, TAB_ID, ID_1);
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('rejected');
    releaseDrive?.('drive');
    await expect(send).resolves.toMatchObject({
      success: false,
      errorCode: 'SESSION_CHANGED',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('returns accepted receipt when abandonment arrives after admission', async () => {
    const h = makeHarness({
      busy: false,
      registeredTab: TAB_ID,
      streamAttached: false,
    });
    Object.defineProperty(h.service, 'autoResumeIfInactive', {
      value: async () => ({ justResumed: true, promptDelivered: true }),
    });
    await h.service.continueSession(queued('next'));
    h.followUpQueue.abandonPending(SESSION_ID, TAB_ID, ID_1);
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('delivered');
  });
  it('keeps a typed rejected receipt after refused admission ends', async () => {
    const pins = createPinFixture();
    const note = jest.spyOn(pins.registry, 'noteUserMessage');
    const h = makeHarness({ pins, busy: true, registeredTab: OTHER_TAB });
    await expect(
      h.service.continueSession(queued('use Gemini')),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
    });
    expect(note).not.toHaveBeenCalled();
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('rejected');
    expect(h.followUpQueue.receiptErrorCode(SESSION_ID, TAB_ID, ID_1)).toBe(
      'SESSION_NOT_FOUND',
    );
  });
  it('keeps receipts scoped to the submitting tab after ownership transfers', async () => {
    const h = makeHarness({ busy: true, registeredTab: TAB_ID });
    await h.service.continueSession(queued('first', ID_1));
    h.replaceRegistration(OTHER_TAB);
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('queued');
    expect(
      h.followUpQueue.receipt(SESSION_ID, OTHER_TAB, ID_1),
    ).toBeUndefined();
    h.followUpQueue.bind(SESSION_ID, OTHER_TAB, ID_2);
    h.emitState({
      sessionId: SESSION_ID,
      clientMessageId: ID_2,
      state: 'delivered',
    });
    expect(h.followUpQueue.receipt(SESSION_ID, OTHER_TAB, ID_2)).toBe(
      'delivered',
    );
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_2)).toBeUndefined();
  });
  it('reports an unfinished admission as pending to its submitting tab only', () => {
    const h = makeHarness();
    h.followUpQueue.beginAdmission(SESSION_ID, TAB_ID, ID_1);
    h.followUpQueue.beginAdmission(SESSION_ID, TAB_ID, ID_1);
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('pending');
    expect(
      h.followUpQueue.receipt(SESSION_ID, OTHER_TAB, ID_1),
    ).toBeUndefined();
    h.followUpQueue.endAdmission(SESSION_ID, ID_1);
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBe('pending');
    h.followUpQueue.endAdmission(SESSION_ID, ID_1);
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBeUndefined();
  });
  it('accepts a queued follow-up while a turn runs and reports it held', async () => {
    const h = makeHarness({ busy: true });

    await expect(
      h.service.continueSession(queued('then add tests')),
    ).resolves.toEqual({
      success: true,
      sessionId: SESSION_ID,
      queueState: 'queued',
      queuedMessageId: ID_1,
    });

    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      SESSION_ID,
      'then add tests',
      expect.objectContaining({
        clientMessageId: ID_1,
        queueIntent: 'next-turn',
      }),
    );
    // Bound before the send, so the adapter's `queued` push found its tab.
    expect(h.bind.mock.invocationCallOrder[0]).toBeLessThan(
      h.sendMessageToSession.mock.invocationCallOrder[0],
    );
    expect(h.broadcastMessage).toHaveBeenCalledWith(
      'chat:queued-message-state',
      {
        sessionId: SESSION_ID,
        tabId: TAB_ID,
        clientMessageId: ID_1,
        state: 'queued',
      },
    );
    expect(h.interruptSession).not.toHaveBeenCalled();
    expect(h.interruptCurrentTurn).not.toHaveBeenCalled();
  });

  it('never interrupts the running turn for a stop-like queued text', async () => {
    const h = makeHarness({ busy: true, autopilot: true });

    await expect(
      h.service.continueSession(queued('stop')),
    ).resolves.toMatchObject({
      success: true,
      queueState: 'queued',
    });
    expect(h.interruptCurrentTurn).not.toHaveBeenCalled();
  });

  it('delivers ordinary stop-like text without interrupting in autopilot', async () => {
    const h = makeHarness({ busy: true, autopilot: true });

    await expect(
      h.service.continueSession({
        tabId: TAB_ID,
        sessionId: SESSION_ID,
        prompt: 'stop',
      }),
    ).resolves.toMatchObject({ success: true });
    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      SESSION_ID,
      'stop',
      expect.anything(),
    );
    expect(h.interruptCurrentTurn).not.toHaveBeenCalled();
  });

  it('reports admitted when the idle session started the turn at once', async () => {
    const h = makeHarness({ busy: false });

    await expect(h.service.continueSession(queued('next'))).resolves.toEqual({
      success: true,
      sessionId: SESSION_ID,
      enqueued: true,
      queueState: 'admitted',
    });
    expect(h.followUpQueue.list(SESSION_ID, TAB_ID)).toEqual([]);
  });

  it('keeps the pre-queue contract for a send without queueIntent', async () => {
    const h = makeHarness({ busy: true });
    await expect(
      h.service.continueSession({
        tabId: TAB_ID,
        sessionId: SESSION_ID,
        prompt: 'more',
      }),
    ).resolves.toEqual({
      success: true,
      sessionId: SESSION_ID,
      enqueued: true,
    });
    expect(h.sendMessageToSession.mock.calls[0][2]).not.toHaveProperty(
      'queueIntent',
    );
  });

  it('refuses an idle-only send on a busy session with TURN_IN_FLIGHT', async () => {
    const h = makeHarness({
      busy: true,
      sendMessageToSession: jest
        .fn()
        .mockRejectedValue(
          new SessionAdmissionRefusedError('busy', SESSION_ID),
        ),
    });

    await expect(
      h.service.continueSession({
        tabId: TAB_ID,
        sessionId: SESSION_ID,
        prompt: 'more',
        admission: 'require-idle',
      }),
    ).resolves.toEqual({
      success: false,
      sessionId: SESSION_ID,
      errorCode: 'TURN_IN_FLIGHT',
      error: 'A turn is running. The message was not sent.',
      attachmentsNeverAdmitted: true,
    });
    expect(h.sendMessageToSession.mock.calls[0][2]).toMatchObject({
      admission: 'require-idle',
    });
    expect(h.sendMessageToSession.mock.calls[0][2]).not.toHaveProperty(
      'queueIntent',
    );
  });

  it('reports SESSION_ENDED when an idle-only send finds the session gone', async () => {
    const h = makeHarness({
      busy: true,
      sendMessageToSession: jest
        .fn()
        .mockRejectedValue(
          new SessionAdmissionRefusedError('session-ended', SESSION_ID),
        ),
    });

    await expect(
      h.service.continueSession({
        tabId: TAB_ID,
        sessionId: SESSION_ID,
        prompt: 'more',
        admission: 'require-idle',
      }),
    ).resolves.toMatchObject({ success: false, errorCode: 'SESSION_ENDED' });
  });

  it('never interrupts the running turn for a stop-like idle-only send', async () => {
    const h = makeHarness({
      busy: true,
      autopilot: true,
      sendMessageToSession: jest
        .fn()
        .mockRejectedValue(
          new SessionAdmissionRefusedError('busy', SESSION_ID),
        ),
    });

    await expect(
      h.service.continueSession({
        tabId: TAB_ID,
        sessionId: SESSION_ID,
        prompt: 'stop',
        admission: 'require-idle',
      }),
    ).resolves.toMatchObject({ success: false, errorCode: 'TURN_IN_FLIGHT' });
    expect(h.interruptCurrentTurn).not.toHaveBeenCalled();
    expect(h.interruptSession).not.toHaveBeenCalled();
  });

  it('refuses a session registered to another tab without sending', async () => {
    const h = makeHarness({ busy: true, registeredTab: OTHER_TAB });

    await expect(
      h.service.continueSession(queued('next')),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'SESSION_NOT_FOUND',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.driverLock.beginDrive).not.toHaveBeenCalled();
  });

  it('refuses to queue a slash command', async () => {
    const h = makeHarness({ busy: true });

    await expect(
      h.service.continueSession(queued('/compact')),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'INVALID_PARAMS',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('drops the binding when the send fails', async () => {
    const h = makeHarness({
      busy: true,
      sendMessageToSession: jest.fn().mockRejectedValue(new Error('closed')),
    });

    await expect(
      h.service.continueSession(queued('next')),
    ).resolves.toMatchObject({
      success: false,
    });
    // An unbound id is unowned again: another tab may now queue on the session.
    expect(() =>
      h.followUpQueue.assertTabOwnsSession(SESSION_ID, OTHER_TAB),
    ).not.toThrow();
  });

  it('Stop withdraws every held item FIFO before it interrupts', async () => {
    const h = makeHarness({ busy: true });
    await h.service.continueSession(queued('first', ID_1));
    await h.service.continueSession(queued('second', ID_2));

    await expect(
      h.service.abortSession({ sessionId: SESSION_ID }),
    ).resolves.toEqual({
      success: true,
      withdrawn: [
        { clientMessageId: ID_1, content: 'first', tabId: TAB_ID },
        { clientMessageId: ID_2, content: 'second', tabId: TAB_ID },
      ],
    });
    expect(h.withdrawQueuedFollowUp.mock.calls.map((call) => call[1])).toEqual([
      ID_1,
      ID_2,
    ]);
    const lastWithdraw = Math.max(
      ...h.withdrawQueuedFollowUp.mock.invocationCallOrder,
    );
    expect(lastWithdraw).toBeLessThan(
      h.interruptSession.mock.invocationCallOrder[0],
    );
    expect(h.held).toEqual([]);
  });

  it('Stop leaves out an item a turn already claimed', async () => {
    const h = makeHarness({ busy: true });
    await h.service.continueSession(queued('first', ID_1));
    await h.service.continueSession(queued('second', ID_2));
    h.withdrawQueuedFollowUp.mockImplementationOnce(async () => false);

    await expect(
      h.service.abortSession({ sessionId: SESSION_ID }),
    ).resolves.toEqual({
      success: true,
      withdrawn: [{ clientMessageId: ID_2, content: 'second', tabId: TAB_ID }],
    });
  });

  it('a failed interrupt still returns the withdrawn text', async () => {
    const h = makeHarness({
      busy: true,
      interruptSession: jest
        .fn()
        .mockRejectedValue(new Error('interrupt failed')),
    });
    await h.service.continueSession(queued('first', ID_1));

    await expect(
      h.service.abortSession({ sessionId: SESSION_ID }),
    ).resolves.toMatchObject({
      success: false,
      withdrawn: [{ clientMessageId: ID_1, content: 'first' }],
    });
  });

  it('Stop with nothing held keeps the pre-queue reply', async () => {
    const h = makeHarness({ busy: true });
    await expect(
      h.service.abortSession({ sessionId: SESSION_ID }),
    ).resolves.toEqual({
      success: true,
    });
    expect(h.withdrawAll).toHaveBeenCalledWith(SESSION_ID);
  });

  describe('chat:tab-closed (#1577)', () => {
    it.each([
      ['Claude or Codex', undefined],
      ['Pi', 'pi'],
      ['Antigravity', true],
    ] as const)(
      'keeps a streaming %s session that another view still shows, and ends it on the last close',
      async (_name, provider) => {
        const h = makeHarness({ busy: true, ...(provider && { provider }) });
        h.followUpQueue.noteTabSession(SESSION_ID, TAB_ID);
        h.followUpQueue.noteTabSession(SESSION_ID, OTHER_TAB);
        const close = (tabId: string, stillDisplayed: boolean) =>
          h.service.abortSession({
            sessionId: SESSION_ID,
            source: 'tab-close',
            tabId,
            stillDisplayed,
          });

        await expect(close(TAB_ID, true)).resolves.toEqual({ success: true });

        expect(h.interruptSession).not.toHaveBeenCalled();
        expect(h.withdrawAll).not.toHaveBeenCalled();
        expect(h.followUpQueue.isTabBoundToSession(SESSION_ID, TAB_ID)).toBe(
          false,
        );
        expect(h.followUpQueue.isTabBoundToSession(SESSION_ID, OTHER_TAB)).toBe(
          true,
        );

        await close(OTHER_TAB, false);
        expect(h.interruptSession).toHaveBeenCalledWith(
          SESSION_ID,
          'tab-close',
        );
      },
    );

    it('keeps the Pi interrupt on a tab reset', async () => {
      const h = makeHarness({ busy: true, provider: 'pi' });
      await h.service.abortSession({
        sessionId: SESSION_ID,
        source: 'tab-reset',
        tabId: TAB_ID,
        stillDisplayed: true,
      });
      expect(h.interruptSession).toHaveBeenCalledTimes(1);
    });

    it('forgets pending reader resync on a tab reset or rebind', () => {
      const h = makeHarness({ busy: true, provider: true });
      for (const tabId of [TAB_ID, OTHER_TAB, 'reset', 'rebound']) {
        h.followUpQueue.noteTabSession(SESSION_ID, tabId);
      }
      h.followUpQueue.markProviderOverflow(SESSION_ID, TAB_ID);
      h.followUpQueue.clearTabBinding('reset', SESSION_ID);
      h.followUpQueue.noteTabSession('other', 'rebound');
      expect(h.followUpQueue.takeProviderResync('reset')).toBeUndefined();
      expect(h.followUpQueue.takeProviderResync('rebound')).toBeUndefined();
      expect(h.followUpQueue.takeProviderResync(TAB_ID)).toBeUndefined();
      expect(h.followUpQueue.takeProviderResync(OTHER_TAB)).toBe(SESSION_ID);
      expect(h.followUpQueue.takeProviderResync(OTHER_TAB)).toBeUndefined();
    });

    it('binds the admitted provider tab even after a failed history read', () => {
      const h = makeHarness({ busy: true, provider: true });
      h.followUpQueue.noteTabSession('old', TAB_ID);
      h.followUpQueue.assertTabOwnsSession(SESSION_ID, TAB_ID);
      expect(h.followUpQueue.isTabBoundToSession(SESSION_ID, TAB_ID)).toBe(
        true,
      );
      expect(() =>
        h.followUpQueue.assertTabOwnsSession(SESSION_ID, OTHER_TAB),
      ).toThrow();
    });

    it.each(['tab-close', 'tab-reset'] as const)(
      'releases the actual tab before admission on %s',
      async (source) => {
        const h = makeHarness({ busy: true, provider: true });
        h.followUpQueue.noteTabSession(SESSION_ID, TAB_ID);
        h.followUpQueue.noteTabSession(SESSION_ID, OTHER_TAB);
        await h.service.abortSession({
          sessionId: SESSION_ID,
          source,
          tabId: OTHER_TAB,
          stillDisplayed: true,
        });
        expect(h.interruptSession).not.toHaveBeenCalled();
        expect(h.followUpQueue.isTabBoundToSession(SESSION_ID, TAB_ID)).toBe(
          true,
        );
        expect(h.followUpQueue.isTabBoundToSession(SESSION_ID, OTHER_TAB)).toBe(
          false,
        );
      },
    );

    it.each([true, false])(
      'stops despite a stale binding (legacy caller %s)',
      async (legacy) => {
        const h = makeHarness({ busy: true, provider: true });
        h.followUpQueue.noteTabSession(SESSION_ID, TAB_ID);
        h.followUpQueue.noteTabSession(SESSION_ID, OTHER_TAB);
        await h.service.abortSession({
          sessionId: SESSION_ID,
          source: 'tab-close',
          ...(legacy ? {} : { tabId: TAB_ID, stillDisplayed: false }),
        });
        expect(h.interruptSession).toHaveBeenCalledTimes(1);
      },
    );

    it('ends the session on a carry-over abort without a tab id, and keeps other sessions bound', async () => {
      const h = makeHarness({ busy: true, provider: true });
      const otherSession = '7f0c2f0e-5a53-4a0b-9a51-0d5b8b6f3c11';
      h.followUpQueue.noteTabSession(SESSION_ID, TAB_ID);
      h.followUpQueue.noteTabSession(otherSession, OTHER_TAB);
      await h.service.abortSession({
        sessionId: SESSION_ID,
        source: 'carry-over',
      });
      expect(h.interruptSession).toHaveBeenCalledTimes(1);
      expect(h.followUpQueue.isTabBoundToSession(otherSession, OTHER_TAB)).toBe(
        true,
      );
    });

    it('queues only for tabs that opened a running provider session, even before the first item', async () => {
      const h = makeHarness({ busy: true, provider: true });
      h.followUpQueue.noteTabSession(SESSION_ID, TAB_ID);
      const release = h.followUpQueue.beginProviderReplay(
        SESSION_ID,
        OTHER_TAB,
      );
      expect(h.followUpQueue.isProviderView(SESSION_ID, OTHER_TAB)).toBe(true);
      expect(() =>
        h.followUpQueue.assertTabOwnsSession(SESSION_ID, OTHER_TAB),
      ).toThrow();
      release?.();
      expect(h.followUpQueue.isProviderView(SESSION_ID, OTHER_TAB)).toBe(false);
      await h.service.continueSession(queued('first'));
      await expect(
        h.service.resumeSession({
          sessionId: SESSION_ID,
          tabId: OTHER_TAB,
          workspacePath: WORKSPACE,
          activate: true,
        }),
      ).resolves.toMatchObject({ success: true, events: [{ id: 'partial' }] });
      await expect(
        h.service.continueSession({
          ...queued('second', ID_2),
          tabId: OTHER_TAB,
        }),
      ).resolves.toMatchObject({ success: true, queueState: 'queued' });
      expect(h.held.map((item) => item.content)).toEqual(['first', 'second']);
      await h.service.noteTabClosed({
        tabId: OTHER_TAB,
        sessionId: SESSION_ID,
      });
      expect(() =>
        h.followUpQueue.assertTabOwnsSession(SESSION_ID, OTHER_TAB),
      ).toThrow();
      expect(h.interruptSession).not.toHaveBeenCalled();
    });

    it('keeps the running provider and queue when the streaming tab closes, then stops on last close', async () => {
      const h = makeHarness({ busy: true, provider: true });
      h.followUpQueue.noteTabSession(SESSION_ID, TAB_ID);
      await h.service.continueSession(queued('first'));
      await expect(
        h.service.resumeSession({
          sessionId: SESSION_ID,
          tabId: OTHER_TAB,
          workspacePath: WORKSPACE,
        }),
      ).resolves.toMatchObject({ success: true });
      await h.service.abortSession({
        sessionId: SESSION_ID,
        source: 'tab-close',
        tabId: TAB_ID,
        stillDisplayed: true,
      });
      expect(h.interruptSession).not.toHaveBeenCalled();
      expect(h.withdrawAll).not.toHaveBeenCalled();
      expect(h.followUpQueue.isTabBoundToSession(SESSION_ID, TAB_ID)).toBe(
        false,
      );
      expect(h.followUpQueue.isTabBoundToSession(SESSION_ID, OTHER_TAB)).toBe(
        true,
      );
      await expect(
        h.service.continueSession({
          ...queued('second', ID_2),
          tabId: OTHER_TAB,
        }),
      ).resolves.toMatchObject({ success: true, queueState: 'queued' });
      await h.service.abortSession({
        sessionId: SESSION_ID,
        source: 'tab-close',
        tabId: OTHER_TAB,
        stillDisplayed: false,
      });
      expect(h.interruptSession).toHaveBeenCalledTimes(1);
    });
    it("drops only the closed tab's binding and never interrupts the session", async () => {
      const h = makeHarness();
      h.followUpQueue.noteTabSession(SESSION_ID, OTHER_TAB);
      expect(h.followUpQueue.isTabBoundToSession(SESSION_ID, OTHER_TAB)).toBe(
        true,
      );

      await expect(
        h.service.noteTabClosed({ tabId: OTHER_TAB, sessionId: SESSION_ID }),
      ).resolves.toEqual({ success: true });

      expect(h.followUpQueue.isTabBoundToSession(SESSION_ID, OTHER_TAB)).toBe(
        false,
      );
      expect(h.interruptSession).not.toHaveBeenCalled();
    });

    it('is a no-op when the tab was never bound', async () => {
      const h = makeHarness();
      await expect(
        h.service.noteTabClosed({ tabId: OTHER_TAB, sessionId: SESSION_ID }),
      ).resolves.toEqual({ success: true });
    });

    it('delegates the closed tab/session pair to the stream broadcaster', async () => {
      const h = makeHarness();

      await expect(
        h.service.noteTabClosed({ tabId: OTHER_TAB, sessionId: SESSION_ID }),
      ).resolves.toEqual({ success: true });

      expect(h.broadcasterNoteTabClosed).toHaveBeenCalledTimes(1);
      expect(h.broadcasterNoteTabClosed).toHaveBeenCalledWith(
        OTHER_TAB,
        SESSION_ID,
      );
    });
  });

  it.each([
    ['carry-over', 'internal-abort'],
    ['tab-close', 'tab-close'],
    ['tab-reset', 'internal-abort'],
  ] as const)(
    'never infers a tab for %s without a tab id',
    async (source, cause) => {
      const h = makeHarness({ busy: true, provider: true });
      h.followUpQueue.noteTabSession(SESSION_ID, TAB_ID);
      h.followUpQueue.noteTabSession(SESSION_ID, 'stale');
      const lookup = jest.spyOn(h.followUpQueue, 'providerStreamTab');
      const clear = jest.spyOn(h.followUpQueue, 'clearTabBinding');

      await expect(
        h.service.abortSession({
          sessionId: SESSION_ID,
          source,
          ...(source === 'carry-over' ? {} : { stillDisplayed: true }),
        }),
      ).resolves.toEqual({ success: true });

      expect(lookup).not.toHaveBeenCalled();
      expect(clear).not.toHaveBeenCalled();
      expect(h.withdrawAll).toHaveBeenCalledWith(SESSION_ID);
      expect(h.interruptSession).toHaveBeenCalledTimes(1);
      expect(h.interruptSession).toHaveBeenCalledWith(SESSION_ID, cause);
    },
  );
});

describe('ChatSessionService — client message ids already live (P2-D63)', () => {
  function plain(prompt: string, clientMessageId = ID_1): ChatContinueParams {
    return { tabId: TAB_ID, sessionId: SESSION_ID, prompt, clientMessageId };
  }

  it('refuses a next-turn follow-up X while a plain continuation X is live (recheck A)', async () => {
    const lifecycle = fakeLifecycle();
    let resolvePlain: (() => void) | undefined;
    const sendMessageToSession = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePlain = resolve;
        }),
    );
    const h = makeHarness({
      busy: true,
      registeredTab: TAB_ID,
      sendMessageToSession,
      lifecycle,
    });
    const first = h.service.continueSession(plain('first'));
    for (let i = 0; i < 20 && !resolvePlain; i++) await Promise.resolve();
    expect(resolvePlain).toBeDefined();

    // The plain send registered no follow-up receipt: `queueIntent` alone
    // must not let the repeat share X with it.
    await expect(
      h.service.continueSession(queued('second')),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'FOLLOW_UP_ID_CONFLICT',
    });
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.followUpQueue.receipt(SESSION_ID, TAB_ID, ID_1)).toBeUndefined();

    // The plain send itself queued: refused still, now from its record slot.
    lifecycle.live.add(ID_1);
    resolvePlain?.();
    await expect(first).resolves.toMatchObject({ success: true });
    await expect(
      h.service.continueSession(queued('second')),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'FOLLOW_UP_ID_CONFLICT',
    });
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('refuses a plain continuation X while a next-turn follow-up X is live', async () => {
    const lifecycle = fakeLifecycle();
    const h = makeHarness({ busy: true, registeredTab: TAB_ID, lifecycle });
    await expect(
      h.service.continueSession(queued('held')),
    ).resolves.toMatchObject({
      success: true,
      queueState: 'queued',
    });
    lifecycle.live.add(ID_1);
    await expect(
      h.service.continueSession(plain('plain')),
    ).resolves.toMatchObject({
      success: false,
      errorCode: 'FOLLOW_UP_ID_CONFLICT',
    });
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('still deduplicates a genuine next-turn repeat of a live follow-up', async () => {
    const lifecycle = fakeLifecycle();
    const h = makeHarness({ busy: true, registeredTab: TAB_ID, lifecycle });
    await h.service.continueSession(queued('held'));
    lifecycle.live.add(ID_1);
    await expect(
      h.service.continueSession(queued('held')),
    ).resolves.toMatchObject({
      success: true,
      queueState: 'queued',
      deduplicated: true,
    });
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('keeps an in-flight continuation live until its send resolves (recheck B)', async () => {
    const lifecycle = fakeLifecycle();
    let resolveSend: (() => void) | undefined;
    const sendMessageToSession = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const h = makeHarness({
      busy: true,
      registeredTab: TAB_ID,
      sendMessageToSession,
      lifecycle,
    });
    const pending = h.service.continueSession(plain('next'));
    // Live from the first synchronous step, before any await of admission.
    expect(lifecycle.hasLiveClientMessage(SESSION_ID, ID_1)).toBe(true);
    for (let i = 0; i < 20 && !resolveSend; i++) await Promise.resolve();
    // A concurrent failure of another turn probes here: still live.
    expect(lifecycle.hasLiveClientMessage(SESSION_ID, ID_1)).toBe(true);
    resolveSend?.();
    await expect(pending).resolves.toMatchObject({ success: true });
    expect(lifecycle.pending.size).toBe(0);
  });

  it('clears the pending hold at once when the send fails', async () => {
    const lifecycle = fakeLifecycle();
    const h = makeHarness({
      busy: true,
      registeredTab: TAB_ID,
      lifecycle,
      sendMessageToSession: jest
        .fn()
        .mockRejectedValue(new Error('send failed')),
    });
    await expect(
      h.service.continueSession(plain('next')),
    ).resolves.toMatchObject({
      success: false,
    });
    expect(lifecycle.pending.size).toBe(0);
    expect(lifecycle.hasLiveClientMessage(SESSION_ID, ID_1)).toBe(false);
  });
});
