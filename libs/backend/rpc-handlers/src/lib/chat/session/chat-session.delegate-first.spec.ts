import 'reflect-metadata';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The cli-agent-runtime barrel pulls workspace-intelligence, whose
// `import.meta.url` ts-jest cannot parse.
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  ProjectType: {},
  Framework: {},
  MonorepoType: {},
  FileType: {},
}));

import {
  DelegateFirstService,
  SessionAdmissionRefusedError,
  type SessionIdResolvedCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import {
  VOICE_AGENT_PREFERENCES_HEADING,
  CHAT_DELEGATE_FIRST_PERSONA,
  type AIMessageOptions,
  type ChatStartParams,
  type PermissionLevel,
  type QueuedFollowUpSnapshot,
  type QueuedFollowUpStateChange,
  type SessionId,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { createFakeDriverLockCoordinator } from '../../../test-utils/fake-driver-lock-coordinator';
import { createMockModelSettings } from '../../../test-utils/mock-settings';
import { ChatFollowUpQueueService } from '../follow-up/chat-follow-up-queue.service';
import { ChatSessionService } from './chat-session.service';
import { SessionMcpStatusRegistry } from './session-mcp-status.registry';
import { UserLaneSubmissionRecorder } from './user-lane-submission-recorder';

const TEST_ROOT = mkdtempSync(join(tmpdir(), 'ptah-delegate-first-'));
afterAll(() => rmSync(TEST_ROOT, { recursive: true, force: true }));
const WORKSPACE = join(TEST_ROOT, 'project');
mkdirSync(WORKSPACE);

const TAB = '5b0f6c2e-1d7a-4f3b-8e9c-a1b2c3d4e5f6';
const NEW_TAB = '6c1a7d3f-2e8b-4a4c-9f0d-b2c3d4e5f6a7';
const SESSION = '0d4c3f0e-6a51-4c55-9a8e-2d3f8c1b7a10' as SessionId;
const NEW_SESSION = '7d2b8e4a-3f9c-4b5d-8a1e-c3d4e5f6a7b8' as SessionId;
const MESSAGE = '33333333-4444-4555-8666-777777777777';

type ResolvedListener = Parameters<
  SessionIdResolvedCallbackRegistry['register']
>[0];

function makeHarness(
  opts: {
    busy?: boolean;
    permissionLevel?: PermissionLevel;
    globalLevel?: PermissionLevel;
    isChildMetadata?: boolean;
    providerId?: string;
    metadataProviderId?: string;
    wireSessionIdResolved?: boolean;
  } = {},
) {
  // The global (autopilot) level a query without a level starts at.
  let globalLevel: PermissionLevel = opts.globalLevel ?? 'yolo';
  const endListeners: Array<
    (event: {
      sessionId: string;
      cause: string;
      workspaceRoot?: string;
    }) => void
  > = [];
  const logger = createMockLogger();
  const resolvedListeners: ResolvedListener[] = [];
  const resolvedEvents = {
    register: (listener: ResolvedListener) => {
      resolvedListeners.push(listener);
      return () => undefined;
    },
  };
  const workspace = createMockWorkspaceProvider({ folders: [WORKSPACE] });
  const settings = createMockWorkspaceProvider({ folders: [] });
  settings.getConfiguration.mockReturnValue(true);
  const delegateFirst = new DelegateFirstService(
    resolvedEvents,
    logger as unknown as Logger,
    undefined,
    settings,
  );
  const begin = jest.spyOn(delegateFirst, 'begin');
  const setMode = jest.spyOn(delegateFirst, 'setMode');
  const markChildSession = jest.fn().mockResolvedValue(undefined);
  const metadataGet = jest.fn(async (id: string) =>
    id === SESSION
      ? {
          workspaceId: WORKSPACE,
          workingDirectory: WORKSPACE,
          ...(opts.metadataProviderId
            ? { providerId: opts.metadataProviderId }
            : {}),
          ...(opts.isChildMetadata ? { isChildSession: true } : {}),
        }
      : null,
  );
  const resetUserMessage = jest.fn();
  const held: QueuedFollowUpSnapshot[] = [];
  let onFollowUp: ((change: QueuedFollowUpStateChange) => void) | undefined;
  const record: {
    tabId: string;
    realSessionId: SessionId;
    query: object;
    abortController: AbortController;
    rootSessionState: 'running' | 'idle';
    turnInFlight: boolean;
    messageQueue: unknown[];
    config?: { systemPrompt?: string };
    permissionLevel?: PermissionLevel;
  } = {
    tabId: TAB,
    realSessionId: SESSION,
    query: {},
    abortController: new AbortController(),
    rootSessionState: opts.busy ? 'running' : 'idle',
    turnInFlight: opts.busy === true,
    messageQueue: [],
    ...(opts.permissionLevel ? { permissionLevel: opts.permissionLevel } : {}),
  };
  // The interrupt deregisters the record, as the real teardown does; the
  // replacement query registers a new one.
  let registered = true;
  const adapter = {
    startChatSession: jest.fn(async (config: { systemPrompt?: string }) => {
      record.config = config;
      return {};
    }),
    resumeSession: jest.fn(
      async (
        _sessionId: SessionId,
        config: {
          systemPrompt?: string;
          permissionLevel?: PermissionLevel;
          resolvePermissionLevel?: () => PermissionLevel | undefined;
        },
      ) => {
        registered = true;
        record.config = config;
        return {};
      },
    ),
    isSessionActive: jest.fn().mockReturnValue(true),
    // A busy provider holds a follow-up and reports it as queued.
    sendMessageToSession: jest.fn(
      async (
        sessionId: SessionId,
        content: string,
        options?: AIMessageOptions,
      ) => {
        if (options?.admission === 'require-idle' && record.turnInFlight) {
          throw new SessionAdmissionRefusedError('busy', sessionId);
        }
        const clientMessageId = options?.clientMessageId;
        if (!options?.queueIntent || !clientMessageId) return;
        held.push({ clientMessageId, content });
        onFollowUp?.({ sessionId, clientMessageId, state: 'queued' });
      },
    ),
    interruptSession: jest.fn(async () => {
      registered = false;
    }),
    onQueuedFollowUpState: (next: typeof onFollowUp) => {
      onFollowUp = next;
      return () => undefined;
    },
    listQueuedFollowUps: () => held,
    // Removes a held item before claim, as the provider queue does.
    withdrawQueuedFollowUp: jest.fn(
      async (sessionId: SessionId, clientMessageId: string) => {
        const index = held.findIndex(
          (item) => item.clientMessageId === clientMessageId,
        );
        if (index < 0) return false;
        held.splice(index, 1);
        onFollowUp?.({ sessionId, clientMessageId, state: 'withdrawn' });
        return true;
      },
    ),
  };
  const extraRecords = new Map<string, typeof record>();
  const lifecycle = {
    find: (id: string) => {
      if (registered && (id === SESSION || id === TAB)) return record;
      return extraRecords.get(id);
    },
    hasLiveClientMessage: () => false,
    holdPendingAdmission: jest.fn(),
    releasePendingAdmission: jest.fn(),
  };
  const submissions = new UserLaneSubmissionRecorder(
    undefined,
    undefined,
    undefined,
    {
      noteUserMessage: (ref) => {
        resetUserMessage();
        delegateFirst.noteUserMessage(ref);
      },
      captureUserMessage: (ref) => {
        const reset = delegateFirst.captureUserMessage(ref);
        return () => {
          resetUserMessage();
          reset();
        };
      },
    },
  );
  const followUpQueue = new ChatFollowUpQueueService(
    logger as never,
    {
      sendMessage: jest.fn(),
      broadcastMessage: jest.fn().mockResolvedValue(undefined),
    } as never,
    adapter as never,
    lifecycle as never,
    undefined,
    undefined,
    submissions,
  );
  const routeFollowUpSlashCommand = jest.fn().mockResolvedValue(null);
  const service = new ChatSessionService(
    logger as never,
    { broadcastMessage: jest.fn().mockResolvedValue(undefined) } as never,
    {
      get: jest.fn(),
      getWithDefault: (_key: string, fallback: unknown) => fallback,
    } as never,
    adapter as never,
    { captureException: jest.fn() } as never,
    { getPort: () => 4321 } as never,
    {
      resolveSessionFolder: jest.fn().mockResolvedValue(WORKSPACE),
      readForResume: jest.fn().mockResolvedValue({
        resolvedWorkspacePath: WORKSPACE,
        events: [],
        stats: null,
        staleSnapshot: false,
      }),
    } as never,
    {
      hydrateResumeState: () => 0,
      isResumeStateHydrated: () => true,
      registerFromHistoryEvents: () => 0,
      getResumableBySession: () => [],
      getInterruptedBySession: () => [],
    } as never,
    { intercept: () => ({ action: 'passthrough' }) } as never,
    {
      get: metadataGet,
      saveResumeState: jest.fn().mockResolvedValue(undefined),
      markChildSession,
    } as never,
    workspace as never,
    {
      type: 'cli',
      extensionPath: '/tmp/ptah',
      globalStoragePath: '/tmp/storage',
      workspaceStoragePath: '/tmp/workspace',
    } as never,
    {
      isMcpServerRunning: () => false,
      resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(undefined),
    } as never,
    {
      handleContinue: jest.fn().mockResolvedValue({
        success: false,
        error: '__NOT_PTAH_CLI__',
      }),
      hasSession: () => false,
    } as never,
    { streamEventsToWebview: jest.fn(), isStreaming: () => true } as never,
    {
      injectInterruptedAgentsContext: async (prompt: string) => ({
        prompt,
        injected: false,
        commit: async () => undefined,
        release: () => undefined,
      }),
    } as never,
    { routeFollowUpSlashCommand } as never,
    createMockModelSettings() as never,
    { getProviderKey: jest.fn().mockResolvedValue(undefined) } as never,
    {
      resolveStoredModel: (_path: string, model: string) => model || 'default',
      resolveProviderProfileForWorkspace: jest
        .fn()
        .mockResolvedValue(undefined),
    } as never,
    {
      resolveSessionFields: jest.fn().mockResolvedValue({}),
      resolveVisualReports: () => ({ enabled: false, selectedStyleName: null }),
    } as never,
    new SessionMcpStatusRegistry(),
    { register: () => () => undefined } as never,
    {
      register: (listener: (typeof endListeners)[number]) => {
        endListeners.push(listener);
        return () => undefined;
      },
    } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    opts.providerId
      ? ({
          resolveActiveAuthForPath: () => ({ providerId: opts.providerId }),
        } as never)
      : undefined,
    undefined,
    undefined,
    undefined,
    opts.wireSessionIdResolved
      ? (resolvedEvents as never)
      : ({ register: () => () => undefined } as never),
    createFakeDriverLockCoordinator(),
    undefined,
    followUpQueue,
    undefined,
    undefined,
    lifecycle as never,
    undefined,
    undefined,
    submissions,
    // The Pi child consent and the provider-session chat adapter.
    undefined,
    undefined,
    delegateFirst,
    undefined,
    { registerRoot: jest.fn(), get: () => null } as never,
    { getPermissionLevel: () => globalLevel },
  );

  let edits = 0;
  /** Whether a direct edit of a new file passes: each one needs a small edit. */
  const editsNewFile = () => {
    edits += 1;
    return delegateFirst.request(
      { tabId: TAB, sessionId: SESSION },
      `tool-${edits}`,
      { files: [join(WORKSPACE, `file-${edits}.ts`)], lines: 1 },
    ).allow;
  };
  return {
    service,
    workspace,
    logger,
    adapter,
    routeFollowUpSlashCommand,
    record,
    deregister: () => {
      registered = false;
    },
    setGlobalLevel: (level: PermissionLevel) => {
      globalLevel = level;
    },
    endSession: (sessionId: string, extra: object = {}) =>
      endListeners.forEach((listener) =>
        listener({
          sessionId,
          cause: 'stream-exit',
          workspaceRoot: WORKSPACE,
          ...extra,
        }),
      ),
    followUpQueue,
    delegateFirst,
    begin,
    setMode,
    metadataGet,
    markChildSession,
    registerLive: (
      tabId: string,
      sessionId: SessionId,
      config?: { systemPrompt?: string },
      permissionLevel?: PermissionLevel,
    ) => {
      const entry = {
        tabId,
        realSessionId: sessionId,
        query: {},
        abortController: new AbortController(),
        rootSessionState: 'idle' as const,
        turnInFlight: false,
        messageQueue: [],
        ...(config ? { config } : {}),
        ...(permissionLevel ? { permissionLevel } : {}),
      };
      extraRecords.set(tabId, entry);
      extraRecords.set(sessionId, entry);
    },
    removeLive: (tabId: string, sessionId: SessionId) => {
      extraRecords.delete(tabId);
      extraRecords.delete(sessionId);
    },
    resetUserMessage,
    editsNewFile,
    emitFollowUp: (change: QueuedFollowUpStateChange) => onFollowUp?.(change),
    resolve: (tabId: string, realSessionId: string) =>
      resolvedListeners.forEach((listener) =>
        listener({ tabId, realSessionId } as Parameters<ResolvedListener>[0]),
      ),
  };
}

type Harness = ReturnType<typeof makeHarness>;

const startChild = (h: Harness, tabId = TAB) =>
  h.service.startAgentChildSession({
    tabId,
    workspaceRoot: WORKSPACE,
    worktreePath: WORKSPACE,
    prompt: 'task text',
    sessionName: 'child',
  });

/** A live child session whose small edit is used. */
async function gatedChild(opts?: { busy?: boolean }): Promise<Harness> {
  const h = makeHarness(opts);
  expect(await startChild(h)).toEqual({ success: true });
  h.resolve(TAB, SESSION);
  expect(h.editsNewFile()).toBe(true);
  expect(h.editsNewFile()).toBe(false);
  return h;
}

describe('ChatSessionService and delegate-first', () => {
  it.each(['continue', 'activate', 'slash'] as const)(
    'marks a session that only the delegate-first registry knows as a child on %s',
    async (operation) => {
      const h = makeHarness();
      await startChild(h);
      h.resolve(TAB, SESSION);
      h.deregister();
      h.adapter.isSessionActive.mockReturnValue(false);
      const session = { tabId: TAB, sessionId: SESSION };
      if (operation === 'activate') {
        await h.service.resumeSession({
          ...session,
          workspacePath: WORKSPACE,
          activate: true,
        });
      } else {
        await h.service.continueSession({
          ...session,
          prompt: operation === 'slash' ? '/compact' : 'next',
        });
      }
      // The router turns this flag into `knownSessionChild`.
      expect(
        operation === 'slash'
          ? h.routeFollowUpSlashCommand.mock.calls[0]?.[4]
          : h.adapter.resumeSession.mock.calls[0]?.[1],
      ).toEqual(
        expect.objectContaining(
          operation === 'slash'
            ? { isChildSession: true }
            : { knownSessionChild: true },
        ),
      );
    },
  );

  describe('on a provider carry-over', () => {
    const carry = (
      h: Harness,
      provider = 'openrouter',
      delegateFirst?: 'delegate-first' | 'hands-on',
    ) =>
      h.service.startSession(
        {
          tabId: TAB,
          workspacePath: WORKSPACE,
          prompt: 'summary',
          ...(delegateFirst ? { delegateFirst } : {}),
        },
        { expectedProviderId: provider, sourceSessionId: SESSION },
      );
    async function oldChat(
      mode?: 'delegate-first' | 'hands-on',
      provider = 'openrouter',
    ) {
      const h = makeHarness({ providerId: provider });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'hello',
      });
      h.resolve(TAB, SESSION);
      if (mode) h.delegateFirst.setMode({ sessionId: SESSION }, mode);
      h.adapter.startChatSession.mockClear();
      return h;
    }
    const opening = (h: Harness) => [
      h.adapter.startChatSession.mock.calls[0]?.[0].systemPrompt,
      h.delegateFirst.sessionState({ tabId: TAB }),
    ];

    it('keeps the mode and persona of the old chat', async () => {
      const h = await oldChat('delegate-first');
      expect((await carry(h)).success).toBe(true);
      expect(opening(h)).toEqual([
        CHAT_DELEGATE_FIRST_PERSONA,
        { kind: 'chat', mode: 'delegate-first' },
      ]);
    });

    it.each([
      ['delegate-first', 'hands-on', undefined],
      ['hands-on', 'delegate-first', CHAT_DELEGATE_FIRST_PERSONA],
    ] as const)(
      'an unsent switch wins: stored %s, tab %s',
      async (stored, tab, persona) => {
        const h = await oldChat(stored);
        await carry(h, 'openrouter', tab);
        expect(opening(h)).toEqual([persona, { kind: 'chat', mode: tab }]);
      },
    );

    it('starts with no mode on a provider that does not support it', async () => {
      const h = await oldChat('delegate-first', 'openai-codex');
      await carry(h, 'openai-codex', 'delegate-first');
      expect(opening(h)).toEqual([undefined, { kind: 'chat' }]);
    });

    it('keeps a child a child, with no chat persona', async () => {
      const h = makeHarness({
        providerId: 'openrouter',
        wireSessionIdResolved: true,
      });
      await startChild(h);
      h.resolve(TAB, SESSION);
      h.adapter.startChatSession.mockClear();
      await carry(h, 'openrouter', 'delegate-first');
      expect(opening(h)).toEqual([
        undefined,
        { kind: 'child', mode: 'delegate-first' },
      ]);
      h.resolve(TAB, NEW_SESSION);
      expect(h.markChildSession).toHaveBeenCalledWith(
        NEW_SESSION,
        WORKSPACE,
        undefined,
      );
    });

    it('does not mark a later session when the child start failed', async () => {
      const h = makeHarness({
        providerId: 'openrouter',
        wireSessionIdResolved: true,
      });
      await startChild(h);
      h.resolve(TAB, SESSION);
      h.adapter.startChatSession.mockRejectedValueOnce(new Error('failed'));
      expect((await carry(h)).success).toBe(false);
      h.resolve(TAB, NEW_SESSION);
      expect(h.markChildSession).not.toHaveBeenCalled();
    });
  });

  it('records a child before the query starts', async () => {
    const h = makeHarness();
    h.adapter.startChatSession.mockImplementation(async () => {
      expect(h.delegateFirst.isActive({ tabId: TAB })).toBe(true);
      return {};
    });
    expect(await startChild(h)).toEqual({ success: true });
    expect(h.begin.mock.calls).toEqual([[TAB, 'child']]);
  });

  it('records nothing for a refused child', async () => {
    const h = makeHarness();
    const result = await h.service.startAgentChildSession({
      tabId: TAB,
      workspaceRoot: join(TEST_ROOT, 'closed'),
      worktreePath: WORKSPACE,
      prompt: 'task text',
      sessionName: 'child',
    });
    expect(result.success).toBe(false);
    expect(h.begin).not.toHaveBeenCalled();
  });

  it.each([
    ['a normal chat', {}],
    ['a Command Center chat', { sessionRole: 'command-center' as const }],
  ])('clears the child record of a tab reused by %s', async (_label, extra) => {
    const h = await gatedChild();
    const result = await h.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
      ...extra,
    });
    expect(result.success).toBe(true);
    expect(h.begin).toHaveBeenLastCalledWith(TAB, 'chat');
    expect(h.delegateFirst.isActive({ tabId: TAB })).toBe(false);

    const next = 'a7e1f0d2-3b4c-4d5e-8f60-718293a4b5c6';
    h.resolve(TAB, next);
    expect(h.delegateFirst.isActive({ tabId: TAB, sessionId: next })).toBe(
      false,
    );
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(true);
  });

  it.each([
    [
      'the folder',
      (h: Harness) =>
        h.service.startSession({
          tabId: TAB,
          workspacePath: join(TEST_ROOT, 'closed'),
          prompt: 'hello',
        }),
    ],
    [
      'the launch preparation',
      (h: Harness) => {
        Object.assign(h.service, {
          buildMcpServersOverride: jest
            .fn()
            .mockRejectedValue(new Error('no config')),
        });
        return h.service.startSession({
          tabId: TAB,
          workspacePath: WORKSPACE,
          prompt: 'hello',
        });
      },
    ],
  ])(
    'keeps the record of the live session when %s refuses a chat start',
    async (_label, start) => {
      const h = await gatedChild();
      expect((await start(h)).success).toBe(false);
      expect(h.adapter.startChatSession).toHaveBeenCalledTimes(1);
      expect(h.delegateFirst.isActive({ tabId: TAB })).toBe(true);
      expect(h.editsNewFile()).toBe(false);
    },
  );

  it.each([
    ['an idle', false],
    ['a busy', true],
  ])(
    'sends a user message to %s child without a restart',
    async (_label, busy) => {
      const h = await gatedChild({ busy });
      const params = {
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'also fix the test',
        clientMessageId: MESSAGE,
        ...(busy ? { queueIntent: 'next-turn' as const } : {}),
      };
      const result = await h.service.continueSession(params);

      expect(result.error).toBeUndefined();
      expect(result).toMatchObject({
        success: true,
        ...(busy ? { queueState: 'queued' } : {}),
      });
      expect(result).not.toHaveProperty('sessionRolePending');
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
      expect(h.adapter.resumeSession).not.toHaveBeenCalled();
      expect(h.adapter.startChatSession).toHaveBeenCalledTimes(1);
      if (busy) {
        expect(h.editsNewFile()).toBe(false);
        h.emitFollowUp({
          sessionId: SESSION,
          clientMessageId: MESSAGE,
          state: 'delivered',
        });
      }
      expect(h.editsNewFile()).toBe(true);
      expect(h.editsNewFile()).toBe(false);
      expect(h.resetUserMessage).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the small edit used when the adapter rejects a direct send', async () => {
    const h = await gatedChild();
    h.adapter.sendMessageToSession.mockRejectedValueOnce(
      new Error('send refused'),
    );
    const result = await h.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'try again',
      clientMessageId: MESSAGE,
    });

    expect(result.success).toBe(false);
    expect(h.editsNewFile()).toBe(false);
    expect(h.resetUserMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['steered', true],
    ['withdrawn', false],
    ['failed', false],
  ] as const)(
    'resets a queued follow-up only when claimed (%s)',
    async (state, resets) => {
      const h = await gatedChild({ busy: true });
      const result = await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'also fix the test',
        clientMessageId: MESSAGE,
        queueIntent: 'next-turn',
      });
      expect(result).toMatchObject({ success: true, queueState: 'queued' });
      expect(h.editsNewFile()).toBe(false);

      h.emitFollowUp({ sessionId: SESSION, clientMessageId: MESSAGE, state });
      // A repeated or late delivery must not reset a finished receipt.
      expect(h.editsNewFile()).toBe(resets);
      h.emitFollowUp({
        sessionId: SESSION,
        clientMessageId: MESSAGE,
        state: 'delivered',
      });
      expect(h.editsNewFile()).toBe(false);
      expect(h.resetUserMessage).toHaveBeenCalledTimes(resets ? 1 : 0);
    },
  );

  it('resets an idle follow-up once when the adapter delivers before resolving', async () => {
    const h = await gatedChild();
    h.adapter.sendMessageToSession.mockImplementationOnce(async () => {
      expect(h.editsNewFile()).toBe(false);
      h.emitFollowUp({
        sessionId: SESSION,
        clientMessageId: MESSAGE,
        state: 'delivered',
      });
      expect(h.editsNewFile()).toBe(true);
    });
    const result = await h.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'also fix the test',
      clientMessageId: MESSAGE,
      queueIntent: 'next-turn',
    });
    expect(result).toMatchObject({ success: true, queueState: 'admitted' });
    expect(h.editsNewFile()).toBe(false);
    expect(h.resetUserMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the second send fails', 1, () => Promise.reject(new Error('refused'))],
    ['the second send has no queue entry yet', 1, () => Promise.resolve()],
    ['the first send fails', 0, () => Promise.reject(new Error('refused'))],
  ])(
    'resets once for two overlapping calls when %s',
    async (_label, failing, outcome) => {
      const h = await gatedChild({ busy: true });
      const hold = h.adapter.sendMessageToSession.getMockImplementation();
      const releases: Array<() => void> = [];
      h.adapter.sendMessageToSession.mockImplementation(async (...args) => {
        const index = releases.length;
        await new Promise<void>((resolve) => releases.push(resolve));
        return index === failing ? outcome() : hold?.(...args);
      });
      const send = () =>
        h.service.continueSession({
          tabId: TAB,
          sessionId: SESSION,
          prompt: 'also fix the test',
          clientMessageId: MESSAGE,
          queueIntent: 'next-turn',
        });
      const calls = [send(), send()];
      while (releases.length < 2) await new Promise(setImmediate);

      releases[failing]();
      expect((await calls[failing]).success).toBe(false);
      releases[1 - failing]();
      expect(await calls[1 - failing]).toMatchObject({
        success: true,
        queueState: 'queued',
      });
      expect(h.editsNewFile()).toBe(false);

      h.emitFollowUp({
        sessionId: SESSION,
        clientMessageId: MESSAGE,
        state: 'delivered',
      });
      expect(h.editsNewFile()).toBe(true);
      expect(h.resetUserMessage).toHaveBeenCalledTimes(1);
    },
  );

  it('releases a duplicate that no queue entry accepted, so a failed first send leaves no reset', async () => {
    const h = await gatedChild({ busy: true });
    const releases: Array<() => void> = [];
    h.adapter.sendMessageToSession.mockImplementation(async () => {
      const index = releases.length;
      await new Promise<void>((resolve) => releases.push(resolve));
      if (index === 0) throw new Error('refused');
    });
    const send = () =>
      h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'also fix the test',
        clientMessageId: MESSAGE,
        queueIntent: 'next-turn',
      });
    const calls = [send(), send()];
    while (releases.length < 2) await new Promise(setImmediate);

    releases[1]();
    expect((await calls[1]).success).toBe(false);
    releases[0]();
    expect((await calls[0]).success).toBe(false);

    // Nothing was accepted, so a late event must not reset the allowance.
    h.emitFollowUp({
      sessionId: SESSION,
      clientMessageId: MESSAGE,
      state: 'delivered',
    });
    expect(h.editsNewFile()).toBe(false);
    expect(h.resetUserMessage).not.toHaveBeenCalled();
  });

  it('keeps the small edit used after a generated message', async () => {
    const h = await gatedChild();
    const result = await h.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'continue',
      origin: 'generated',
    });
    expect(result.success).toBe(true);
    expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.editsNewFile()).toBe(false);
  });

  it.each([
    ['the SDK session id', true],
    ['the tab id, which resolves during the preflight', false],
  ])('copies the record on a handoff from %s', async (_label, resolved) => {
    const h = makeHarness();
    await startChild(h);
    if (resolved) h.resolve(TAB, SESSION);
    h.begin.mockClear();
    const handoff = h.service.startHandoffSession({
      sourceSessionId: resolved ? SESSION : (TAB as SessionId),
      tabId: NEW_TAB,
      workspaceRoot: WORKSPACE,
      cwd: WORKSPACE,
      prompt: 'continue the work',
      sessionName: 'Continued',
    });
    if (!resolved) h.resolve(TAB, SESSION);

    expect(await handoff).toEqual({ success: true });
    expect(h.begin).not.toHaveBeenCalled();
    expect(h.delegateFirst.isActive({ tabId: NEW_TAB })).toBe(true);
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(true);
  });

  it('does not record delegate-first for a start on an unsupported provider', async () => {
    const h = makeHarness({ providerId: 'openai-codex' });
    Object.assign(h.service, {
      runtimeProfile: {
        prepare: async () => ({
          runtime: 'codex-app-server',
          seed: { providerId: 'openai-codex' },
          workspacePath: WORKSPACE,
          cwd: WORKSPACE,
          config: {},
        }),
        publishRuntimeNotices: async () => undefined,
      },
    });

    await h.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
      delegateFirst: 'delegate-first',
    });
    expect(h.begin.mock.calls).toEqual([[TAB, 'chat']]);
  });

  it('starts, toggles, and resumes an ordinary chat in delegate-first mode while ignoring Command Center', async () => {
    const h = makeHarness();

    const startResult = await h.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
      delegateFirst: 'delegate-first',
    });
    expect(startResult.success).toBe(true);
    expect(h.begin).toHaveBeenLastCalledWith(TAB, 'chat', 'delegate-first');
    expect(h.delegateFirst.isActive({ tabId: TAB })).toBe(true);

    h.resolve(TAB, SESSION);
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(true);

    // Toggle to hands-on on continue
    const offResult = await h.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'fix directly',
      delegateFirst: 'hands-on',
    });
    expect(offResult.success).toBe(true);
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(false);

    // Toggle back to delegate-first on activating resume
    h.adapter.isSessionActive.mockReturnValue(false);
    const resumeResult = await h.service.resumeSession({
      tabId: TAB,
      sessionId: SESSION,
      workspacePath: WORKSPACE,
      activate: true,
      delegateFirst: 'delegate-first',
      systemPrompt: 'delegate rules',
    });
    expect(resumeResult.success).toBe(true);
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(true);
    expect(h.adapter.resumeSession).toHaveBeenLastCalledWith(
      SESSION,
      expect.objectContaining({ systemPrompt: 'delegate rules' }),
    );

    // Command Center ignores delegateFirst override
    await h.service.startSession({
      tabId: NEW_TAB,
      workspacePath: WORKSPACE,
      prompt: 'status',
      sessionRole: 'command-center',
      delegateFirst: 'delegate-first',
    });
    expect(h.begin).toHaveBeenLastCalledWith(NEW_TAB, 'chat');
    expect(h.delegateFirst.isActive({ tabId: NEW_TAB })).toBe(false);
  });

  describe('host voice preferences', () => {
    const session = {
      tabId: TAB,
      sessionId: SESSION,
      workspacePath: WORKSPACE,
    };
    const command = { sessionRole: 'command-center' as const };
    const delegate = { delegateFirst: 'delegate-first' as const };
    const suffix = '\n\n' + VOICE_AGENT_PREFERENCES_HEADING + '\nBe brief';
    it.each([
      ['saved', '  Be brief  ', suffix],
      ['empty', '', ''],
      ['blank', ' \t\n', ''],
      ['invalid', 32, ''],
      ['too long', 'x'.repeat(2001), ''],
      ['failed', new Error('unavailable'), ''],
    ] as const)(
      'uses %s preferences on start, continue, activation and rewind',
      async (_label, value, extra) => {
        const h = makeHarness();
        h.workspace.getConfiguration.mockImplementation(
          (_section: string, key: string) => {
            if (key !== 'voice.agentPreferences') return undefined;
            if (value instanceof Error) throw value;
            return value;
          },
        );
        const systemPrompt = 'rules ' + VOICE_AGENT_PREFERENCES_HEADING;
        const expected = systemPrompt + extra;
        const start = await h.service.startSession({
          ...session,
          ...command,
          prompt: 'hello',
          options: { systemPrompt },
        });
        expect(start.success).toBe(true);
        expect(h.record.config?.systemPrompt).toBe(expected);
        h.resolve(TAB, SESSION);
        h.adapter.isSessionActive.mockReturnValue(false);
        const continued = await h.service.continueSession({
          ...session,
          ...command,
          systemPrompt,
          prompt: 'again',
        });
        const resumed = await h.service.resumeSession({
          ...session,
          ...command,
          activate: true,
          systemPrompt,
        });
        const rewind = await h.service.ensureSessionActiveForRewind(
          SESSION,
          TAB,
          WORKSPACE,
          systemPrompt,
          command.sessionRole,
        );
        expect(
          h.adapter.resumeSession.mock.calls.map(
            ([, config]) => config.systemPrompt,
          ),
        ).toEqual([expected, expected, expected]);
        expect(
          JSON.stringify([
            start,
            continued,
            resumed,
            rewind,
            h.adapter.sendMessageToSession.mock.calls,
          ]),
        ).not.toContain('Be brief');
      },
    );

    it.each([command, delegate])(
      'composes the Ptah CLI persona on start and fresh resume for %j',
      async (context) => {
        const h = makeHarness();
        h.workspace.getConfiguration.mockReturnValue('Be brief');
        const handleStart = jest.fn(async (_params: ChatStartParams) => ({
          result: { success: true },
        }));
        Object.assign((h.service as unknown as { ptahCli: object }).ptahCli, {
          handleStart,
          registerResumedSession: jest.fn(),
        });
        const start = {
          ...session,
          ...context,
          ptahCliId: 'agent',
          prompt: 'hello',
          options: { systemPrompt: 'rules' },
        };
        await h.service.startSession(start);
        await h.service.startSession({ ...start, mcpToolProfile: 'apps' });
        expect(
          handleStart.mock.calls.map(
            ([params]) => params.options?.systemPrompt,
          ),
        ).toEqual(['rules' + suffix, 'rules']);

        h.adapter.isSessionActive.mockReturnValue(false);
        for (const value of ['Write clearly', '']) {
          h.workspace.getConfiguration.mockReturnValue(value);
          await h.service.resumeSession({
            ...session,
            ...context,
            ptahCliId: 'agent',
            activate: true,
            systemPrompt: 'rules',
          });
        }
        expect(
          h.adapter.resumeSession.mock.calls.map(
            ([, config]) => config.systemPrompt,
          ),
        ).toEqual([
          'rules\n\n' + VOICE_AGENT_PREFERENCES_HEADING + '\nWrite clearly',
          'rules',
        ]);
      },
    );

    it.each([
      ['Be brief', 'Be brief'],
      ['prefix 01234567890123456789 suffix', '01234567890123456789'],
    ])(
      'redacts a provider echo of %s even after the setting changes',
      async (value, echo) => {
        const h = makeHarness();
        h.workspace.getConfiguration.mockReturnValue(value);
        const reject = async () => {
          h.workspace.getConfiguration.mockReturnValue('');
          throw new Error('Invalid ' + echo);
        };
        h.adapter.startChatSession.mockImplementationOnce(reject);
        const start = await h.service.startSession({
          ...session,
          ...command,
          prompt: 'hello',
          options: { systemPrompt: 'rules' },
        });
        h.workspace.getConfiguration.mockReturnValue(value);
        h.adapter.isSessionActive.mockReturnValue(false);
        h.adapter.resumeSession.mockImplementationOnce(reject);
        const resume = await h.service.continueSession({
          ...session,
          ...command,
          prompt: 'again',
          systemPrompt: 'rules',
        });
        for (const result of [start, resume]) {
          expect(result.error).toBe(
            'The provider rejected the session instructions.',
          );
        }
        expect(
          JSON.stringify(
            [h.logger.error.mock.calls, h.logger.warn.mock.calls],
            (_key, item) => (item instanceof Error ? item.message : item),
          ),
        ).not.toContain(echo);
      },
    );

    it.each([command, delegate])(
      'refreshes idle instructions once per change for %j',
      async (context) => {
        const h = makeHarness();
        await h.service.startSession({
          ...session,
          ...context,
          prompt: 'hello',
          options: { systemPrompt: 'rules' },
        });
        h.resolve(TAB, SESSION);
        const next = () =>
          h.service.continueSession({
            ...session,
            ...context,
            prompt: 'again',
            systemPrompt: 'rules',
          });
        h.workspace.getConfiguration.mockReturnValue('Be brief');
        h.record.turnInFlight = true;
        const queued = await h.service.continueSession({
          ...session,
          ...context,
          prompt: 'queued',
          systemPrompt: 'rules',
          queueIntent: 'next-turn',
          clientMessageId: MESSAGE,
        });
        expect(queued.queueState).toBe('queued');
        expect(h.adapter.interruptSession).not.toHaveBeenCalled();
        h.emitFollowUp({
          sessionId: SESSION,
          clientMessageId: MESSAGE,
          state: 'delivered',
        });
        h.record.turnInFlight = false;
        await next();
        expect(h.record.config?.systemPrompt).toBe('rules' + suffix);
        await next();
        expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
        h.workspace.getConfiguration.mockReturnValue('');
        await next();
        expect(h.record.config?.systemPrompt).toBe('rules');
        expect(h.adapter.resumeSession).toHaveBeenCalledTimes(2);
      },
    );

    it('keeps provider echoes out of start and resume errors and logs', async () => {
      const h = makeHarness();
      h.workspace.getConfiguration.mockReturnValue('Be brief');
      h.adapter.startChatSession.mockImplementationOnce(async (config) => {
        throw new Error('Invalid ' + config.systemPrompt);
      });
      const start = await h.service.startSession({
        ...session,
        ...command,
        prompt: 'hello',
        options: { systemPrompt: 'rules' },
      });
      h.adapter.isSessionActive.mockReturnValue(false);
      h.adapter.resumeSession.mockImplementationOnce(async (_, config) => {
        throw new Error(JSON.stringify(config));
      });
      const resumed = await h.service.continueSession({
        ...session,
        ...command,
        prompt: 'again',
        systemPrompt: 'rules',
      });
      expect(start.success).toBe(false);
      expect(resumed.success).toBe(false);
      expect(
        JSON.stringify(
          [start, resumed, h.logger.error.mock.calls, h.logger.warn.mock.calls],
          (_key, value) => (value instanceof Error ? value.message : value),
        ),
      ).not.toContain('Be brief');
    });

    it('uses the bound delegate-first mode on rewind', async () => {
      const h = makeHarness();
      h.workspace.getConfiguration.mockReturnValue('Be brief');
      await h.service.startSession({
        ...session,
        ...delegate,
        prompt: 'hello',
        options: { systemPrompt: CHAT_DELEGATE_FIRST_PERSONA },
      });
      h.resolve(TAB, SESSION);
      h.adapter.isSessionActive.mockReturnValue(false);
      await h.service.ensureSessionActiveForRewind(
        SESSION,
        TAB,
        WORKSPACE,
        CHAT_DELEGATE_FIRST_PERSONA,
      );
      expect(h.adapter.resumeSession.mock.calls[0]?.[1].systemPrompt).toBe(
        CHAT_DELEGATE_FIRST_PERSONA + suffix,
      );
    });

    it('keeps ordinary chats, absent personas, children and bots unchanged', async () => {
      const h = makeHarness({ isChildMetadata: true });
      h.workspace.getConfiguration.mockReturnValue('Be brief');
      await h.service.startSession({
        ...session,
        prompt: 'hello',
        options: { systemPrompt: 'rules' },
      });
      expect(h.record.config?.systemPrompt).toBe('rules');
      await h.service.startSession({ ...session, ...command, prompt: 'hello' });
      expect(h.record.config?.systemPrompt).toBeUndefined();
      h.adapter.isSessionActive.mockReturnValue(false);
      await h.service.resumeSession({
        ...session,
        ...command,
        activate: true,
        systemPrompt: 'child',
      });
      expect(h.record.config?.systemPrompt).toBe('child');
      await h.service.startBotSession({
        ...session,
        botId: 'bot',
        model: 'default',
        prompt: 'hello',
        systemPrompt: 'bot rules',
      });
      expect(h.record.config?.systemPrompt).toBe('bot rules');
    });
  });

  it('restarts an idle live query when delegateFirst changes the systemPrompt on continue', async () => {
    const h = makeHarness();
    await h.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
    });
    h.resolve(TAB, SESSION);

    await h.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'now delegate this',
      delegateFirst: 'delegate-first',
      systemPrompt: 'delegate rules',
    });
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      SESSION,
      'stream-exit',
    );
    expect(h.adapter.resumeSession).toHaveBeenCalledWith(
      SESSION,
      expect.objectContaining({ systemPrompt: 'delegate rules' }),
    );
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(true);
  });

  it('does not restart on an untouched chat, a second send with the same mode, or a busy query', async () => {
    // 1. Untouched chat (delegateFirst omitted)
    const untouched = makeHarness();
    await untouched.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
    });
    untouched.resolve(TAB, SESSION);
    await untouched.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'follow up',
    });
    expect(untouched.adapter.interruptSession).not.toHaveBeenCalled();
    expect(untouched.adapter.resumeSession).not.toHaveBeenCalled();

    // 2. Second send with the same delegate-first mode
    const sameMode = makeHarness();
    await sameMode.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
      delegateFirst: 'delegate-first',
      options: { systemPrompt: 'delegate rules' },
    });
    sameMode.resolve(TAB, SESSION);
    await sameMode.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'second turn',
      delegateFirst: 'delegate-first',
      systemPrompt: 'delegate rules',
    });
    expect(sameMode.adapter.interruptSession).not.toHaveBeenCalled();
    expect(sameMode.adapter.resumeSession).not.toHaveBeenCalled();

    // 3. Busy query (toggling while a turn is running does not interrupt/restart)
    const busy = makeHarness({ busy: true });
    await busy.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
    });
    busy.resolve(TAB, SESSION);
    const queued = await busy.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'next turn',
      clientMessageId: MESSAGE,
      queueIntent: 'next-turn',
      delegateFirst: 'delegate-first',
      systemPrompt: 'delegate rules',
    });
    expect(queued.success).toBe(true);
    expect(busy.adapter.interruptSession).not.toHaveBeenCalled();
    expect(busy.adapter.resumeSession).not.toHaveBeenCalled();
  });

  it('restarts an idle live query with no systemPrompt when switching delegateFirst off', async () => {
    const h = makeHarness();
    await h.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
      delegateFirst: 'delegate-first',
      options: { systemPrompt: 'delegate rules' },
    });
    h.resolve(TAB, SESSION);
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(true);

    await h.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'handle directly',
      delegateFirst: 'hands-on',
    });
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      SESSION,
      'stream-exit',
    );
    expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
    const resumeConfig = h.adapter.resumeSession.mock.calls[0]?.[1];
    expect(resumeConfig).not.toHaveProperty('systemPrompt');
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(false);
  });

  it('does not change delegateFirst mode when a send is refused with TURN_IN_FLIGHT', async () => {
    const h = makeHarness({ busy: true });
    await h.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
    });
    h.resolve(TAB, SESSION);
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(false);

    const refused = await h.service.continueSession({
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'blocked while busy',
      admission: 'require-idle',
      delegateFirst: 'delegate-first',
      systemPrompt: 'delegate rules',
    });
    expect(refused).toMatchObject({
      success: false,
      errorCode: 'TURN_IN_FLIGHT',
    });
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(false);
    expect(
      h.delegateFirst.sessionState({ sessionId: SESSION })?.mode,
    ).toBeUndefined();
  });

  describe('a follow-up held behind the running turn', () => {
    type Mode = 'delegate-first' | 'hands-on';
    const modeOf = (h: Harness) =>
      h.delegateFirst.sessionState({ sessionId: SESSION })?.mode;

    /** A busy ordinary chat in `running` mode, with a follow-up in `queued` mode held. */
    async function heldFollowUp(running: Mode, queued: Mode) {
      const h = makeHarness({ busy: true });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'hello',
        delegateFirst: running,
      });
      h.resolve(TAB, SESSION);
      expect(modeOf(h)).toBe(running);
      const result = await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'next turn',
        clientMessageId: MESSAGE,
        queueIntent: 'next-turn',
        delegateFirst: queued,
      });
      expect(result).toMatchObject({ success: true, queueState: 'queued' });
      return h;
    }

    it.each([
      ['delegate-first', 'hands-on'],
      ['hands-on', 'delegate-first'],
    ] as const)(
      'keeps the running %s gate and applies %s when a turn claims the message',
      async (running, queued) => {
        const h = await heldFollowUp(running, queued);
        expect(modeOf(h)).toBe(running);
        expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(
          running === 'delegate-first',
        );

        h.emitFollowUp({
          sessionId: SESSION,
          clientMessageId: MESSAGE,
          state: 'delivered',
        });
        expect(modeOf(h)).toBe(queued);
        expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(
          queued === 'delegate-first',
        );
      },
    );

    it('addresses the session only when the tab moved to another conversation before the claim', async () => {
      const h = await heldFollowUp('delegate-first', 'hands-on');
      const setMode = jest.spyOn(h.delegateFirst, 'setMode');
      h.followUpQueue.noteTabSession('other-session', TAB);

      h.emitFollowUp({
        sessionId: SESSION,
        clientMessageId: MESSAGE,
        state: 'delivered',
      });
      expect(setMode).toHaveBeenCalledTimes(1);
      expect(setMode).toHaveBeenCalledWith(
        { sessionId: SESSION },
        'hands-on',
        'chat',
      );
      expect(modeOf(h)).toBe('hands-on');
    });

    it.each([
      [
        'withdrawn',
        (h: Harness) => h.followUpQueue.withdraw(SESSION, TAB, MESSAGE),
      ],
      [
        'withdrawn by Stop',
        (h: Harness) => h.followUpQueue.withdrawAllForStop(SESSION),
      ],
      [
        'steered into the running turn',
        (h: Harness) =>
          h.emitFollowUp({
            sessionId: SESSION,
            clientMessageId: MESSAGE,
            state: 'steered',
          }),
      ],
      [
        'failed',
        (h: Harness) =>
          h.emitFollowUp({
            sessionId: SESSION,
            clientMessageId: MESSAGE,
            state: 'failed',
            reason: 'Session ended',
          }),
      ],
      [
        'retired with its session',
        (h: Harness) => h.followUpQueue.retireSession(SESSION),
      ],
    ])('never applies the mode of a message %s', async (_label, leave) => {
      const h = await heldFollowUp('delegate-first', 'hands-on');
      await leave(h);
      expect(modeOf(h)).toBe('delegate-first');

      // A late claim event for the same id finds no binding left.
      h.emitFollowUp({
        sessionId: SESSION,
        clientMessageId: MESSAGE,
        state: 'delivered',
      });
      expect(modeOf(h)).toBe('delegate-first');
    });

    it('applies the mode at once when the message starts its own turn (admitted)', async () => {
      const h = makeHarness({ busy: true });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'hello',
        delegateFirst: 'delegate-first',
      });
      h.resolve(TAB, SESSION);
      h.adapter.sendMessageToSession.mockImplementationOnce(async () => {
        h.emitFollowUp({
          sessionId: SESSION,
          clientMessageId: MESSAGE,
          state: 'delivered',
        });
      });

      const result = await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'next turn',
        clientMessageId: MESSAGE,
        queueIntent: 'next-turn',
        delegateFirst: 'hands-on',
      });
      expect(result).toMatchObject({ success: true, queueState: 'admitted' });
      expect(modeOf(h)).toBe('hands-on');
    });

    it('keeps no mode change for a Command Center follow-up at claim', async () => {
      const h = makeHarness({ busy: true });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'hello',
        delegateFirst: 'delegate-first',
      });
      h.resolve(TAB, SESSION);
      const result = await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'next turn',
        clientMessageId: MESSAGE,
        queueIntent: 'next-turn',
        sessionRole: 'command-center',
        delegateFirst: 'hands-on',
      });
      expect(result).toMatchObject({ success: true, queueState: 'queued' });
      h.emitFollowUp({
        sessionId: SESSION,
        clientMessageId: MESSAGE,
        state: 'delivered',
      });
      expect(modeOf(h)).toBe('delegate-first');
    });
  });

  it('returns effective delegateFirst and child flags in chat:resume and protects child gates', async () => {
    const h = makeHarness();

    // Untouched session omits both fields
    const untouchedResume = await h.service.resumeSession({
      tabId: NEW_TAB,
      sessionId: SESSION,
      workspacePath: WORKSPACE,
    });
    expect(untouchedResume.delegateFirst).toBeUndefined();
    expect(untouchedResume.isChildSession).toBeUndefined();

    // Persisted/active delegate-first chat returns 'delegate-first' on passive resume
    await h.service.startSession({
      tabId: TAB,
      workspacePath: WORKSPACE,
      prompt: 'hello',
      delegateFirst: 'delegate-first',
    });
    h.resolve(TAB, SESSION);
    const dfResume = await h.service.resumeSession({
      tabId: NEW_TAB,
      sessionId: SESSION,
      workspacePath: WORKSPACE,
    });
    expect(dfResume.delegateFirst).toBe('delegate-first');
    expect(dfResume.isChildSession).toBeUndefined();

    // Child session returns isChildSession: true and ignores hands-on overrides
    await startChild(h);
    h.resolve(TAB, SESSION);
    const childResume = await h.service.resumeSession({
      tabId: NEW_TAB,
      sessionId: SESSION,
      workspacePath: WORKSPACE,
      activate: true,
      delegateFirst: 'hands-on',
    });
    expect(childResume.isChildSession).toBe(true);
    expect(childResume.delegateFirst).toBe('delegate-first');
    expect(h.delegateFirst.isActive({ sessionId: SESSION })).toBe(true);
  });

  describe('the permission level of a restarted idle live query', () => {
    type Cause = 'delegate-first' | 'session role' | 'question cards';
    const causeParams: Record<Cause, object> = {
      'delegate-first': {
        delegateFirst: 'delegate-first',
        systemPrompt: 'delegate rules',
      },
      'session role': { sessionRole: 'command-center' },
      'question cards': { questionCards: 'page' },
    };

    /**
     * Restarts a live chat through `cause` and returns the level the
     * replacement query was resumed with. `chat:continue` carries no level:
     * without one, the adapter seeds the global default (the
     * `permissionHandler.getPermissionLevel()` fallback of the executor).
     */
    async function restartedLevel(
      level: PermissionLevel,
      cause: Cause,
      extra: {
        toggleTo?: PermissionLevel;
        callerLevel?: PermissionLevel;
        globalLevel?: PermissionLevel;
      } = {},
    ): Promise<PermissionLevel | undefined> {
      const h = makeHarness({
        permissionLevel: level,
        globalLevel: extra.globalLevel,
      });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'hello',
      });
      h.resolve(TAB, SESSION);
      // A mid-session toggle writes the live record, as
      // SessionControlService.setSessionPermissionLevel does.
      if (extra.toggleTo) h.record.permissionLevel = extra.toggleTo;
      await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'next',
        ...causeParams[cause],
        ...(extra.callerLevel ? { permissionLevel: extra.callerLevel } : {}),
      } as Parameters<ChatSessionService['continueSession']>[0]);
      expect(h.adapter.interruptSession).toHaveBeenCalledWith(
        SESSION,
        'stream-exit',
      );
      expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
      return h.adapter.resumeSession.mock.calls[0]?.[1]?.permissionLevel;
    }

    it.each<[PermissionLevel, Cause]>([
      ['ask', 'delegate-first'],
      ['plan', 'delegate-first'],
      ['ask', 'session role'],
      ['plan', 'question cards'],
    ])(
      'keeps the %s level of the chat over the global default for a %s restart',
      async (level, cause) => {
        expect(await restartedLevel(level, cause)).toBe(level);
      },
    );

    it('keeps the own yolo level of a full-auto chat, not a stricter global default', async () => {
      // The restart must not change the level the user runs the chat at.
      expect(
        await restartedLevel('yolo', 'delegate-first', { globalLevel: 'ask' }),
      ).toBe('yolo');
    });

    it('uses a level the user set between the two messages', async () => {
      expect(
        await restartedLevel('ask', 'delegate-first', { toggleTo: 'plan' }),
      ).toBe('plan');
    });

    it.each<[PermissionLevel, PermissionLevel, PermissionLevel]>([
      ['plan', 'yolo', 'plan'],
      ['ask', 'auto-edit', 'ask'],
      ['yolo', 'ask', 'ask'],
    ])(
      'a %s chat with a caller level %s resumes at the stricter %s',
      async (level, callerLevel, expected) => {
        expect(
          await restartedLevel(level, 'question cards', { callerLevel }),
        ).toBe(expected);
      },
    );

    const delegateTurn = {
      tabId: TAB,
      sessionId: SESSION,
      prompt: 'next',
      delegateFirst: 'delegate-first',
      systemPrompt: 'delegate rules',
    } as const;

    async function liveChat(
      level: PermissionLevel,
      globalLevel?: PermissionLevel,
    ): Promise<Harness> {
      const h = makeHarness({ permissionLevel: level, globalLevel });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'hello',
      });
      h.resolve(TAB, SESSION);
      return h;
    }

    const resumedLevels = (h: Harness) =>
      h.adapter.resumeSession.mock.calls.map(
        (call) => call[1]?.permissionLevel,
      );

    it('keeps the level for the retry after the replacement resume failed', async () => {
      const h = await liveChat('ask');
      h.adapter.resumeSession.mockRejectedValueOnce(
        new Error('prepare failed'),
      );
      expect((await h.service.continueSession(delegateTurn)).success).toBe(
        false,
      );
      // The old query is gone and no replacement registered.
      h.adapter.isSessionActive.mockReturnValue(false);
      expect(
        (await h.service.continueSession({ ...delegateTurn, prompt: 'retry' }))
          .success,
      ).toBe(true);
      expect(resumedLevels(h)).toEqual(['ask', 'ask']);
    });

    describe('when the chat closes around a failed restart', () => {
      const reopenedLevel = async (
        h: Harness,
        failRestart: (close: () => Promise<unknown>) => Promise<unknown>,
        stillDisplayed = false,
      ) => {
        Object.assign((h.service as unknown as { ptahCli: object }).ptahCli, {
          handleAbort: async () => ({ error: '__NOT_PTAH_CLI__' }),
        });
        await failRestart(() =>
          h.service.abortSession({
            sessionId: SESSION,
            tabId: TAB,
            source: 'tab-close',
            stillDisplayed,
          }),
        );
        h.adapter.isSessionActive.mockReturnValue(false);
        await h.service.continueSession({ ...delegateTurn, tabId: NEW_TAB });
        return resumedLevels(h).at(-1);
      };

      it.each([
        [false, 'ask'],
        [true, 'yolo'],
      ] as const)(
        'handles a close after the failure (another tab shows it: %s)',
        async (stillDisplayed, expected) => {
          const h = await liveChat('yolo', 'ask');
          h.adapter.resumeSession.mockRejectedValueOnce(
            new Error('prepare failed'),
          );
          const level = await reopenedLevel(
            h,
            async (close) => {
              await h.service.continueSession(delegateTurn);
              h.adapter.isSessionActive.mockReturnValue(false);
              await close();
            },
            stillDisplayed,
          );
          expect(h.adapter.resumeSession).toHaveBeenCalledTimes(2);
          expect(level).toBe(expected);
        },
      );

      it('keeps no level after a close while the old query is interrupted', async () => {
        const h = await liveChat('yolo', 'ask');
        h.adapter.resumeSession.mockRejectedValueOnce(
          new Error('prepare failed'),
        );
        const level = await reopenedLevel(h, async (close) => {
          h.adapter.interruptSession.mockImplementationOnce(async () => {
            await close();
          });
          await h.service.continueSession(delegateTurn);
        });
        expect(h.adapter.resumeSession).toHaveBeenCalledTimes(2);
        expect(level).toBeUndefined();
      });
    });

    describe('on a slash relaunch', () => {
      const slash = {
        tabId: TAB,
        sessionId: SESSION,
        prompt: '/compact',
      };
      type Resolve = () => PermissionLevel | undefined;

      /**
       * Runs a slash command. `during` stands for the relaunch: it gets the
       * level resolver and returns whether the new query started.
       */
      async function relaunch(
        h: Harness,
        during: (resolve: Resolve) => boolean | Promise<boolean>,
      ) {
        h.routeFollowUpSlashCommand.mockImplementationOnce(
          async (...args: unknown[]) => {
            const params = args[4] as { resolvePermissionLevel?: Resolve };
            const started = await during(
              params.resolvePermissionLevel ?? (() => undefined),
            );
            return started
              ? { success: true, sessionId: SESSION, startedQuery: true }
              : { success: false, sessionId: SESSION, error: 'failed' };
          },
        );
        return h.service.continueSession(slash);
      }
      async function slashLevel(h: Harness, atRetire?: () => void) {
        let level: PermissionLevel | undefined;
        await relaunch(h, (resolve) => {
          resolve();
          atRetire?.();
          level = resolve();
          return true;
        });
        return level;
      }

      it.each([
        ['ask', 'yolo'],
        ['plan', 'yolo'],
        ['yolo', 'ask'],
      ] as const)(
        'keeps the live level %s when the global level is %s',
        async (level, globalLevel) => {
          expect(await slashLevel(await liveChat(level, globalLevel))).toBe(
            level,
          );
        },
      );

      it('takes a looser level the user set on the live chat before the old query is retired', async () => {
        const h = await liveChat('ask', 'ask');
        let level: PermissionLevel | undefined;
        await relaunch(h, (resolve) => {
          h.record.permissionLevel = 'yolo';
          resolve();
          h.deregister();
          level = resolve();
          return true;
        });
        expect(level).toBe('yolo');
      });

      it('does not loosen when the old record changes while it ends, unless the user chose it', async () => {
        const h = await liveChat('ask', 'yolo');
        const retire = () => {
          h.deregister();
          h.record.permissionLevel = 'yolo';
        };
        expect(await slashLevel(h, retire)).toBe('ask');
        const chosen = await liveChat('ask', 'yolo');
        expect(
          await slashLevel(chosen, () => {
            chosen.deregister();
            chosen.service.applyExplicitRestartLevel(SESSION, 'yolo');
          }),
        ).toBe('yolo');
      });

      it('holds a choice whose save is pending as a cap only', async () => {
        const h = await liveChat('ask', 'yolo');
        const release = h.service.capStartLevel(SESSION, 'yolo');
        h.record.permissionLevel = 'ask';
        expect(
          await slashLevel(h, () => {
            h.record.permissionLevel = 'yolo';
          }),
        ).toBe('ask');
        release();
        h.record.permissionLevel = 'ask';
        const releasePlan = h.service.capStartLevel(TAB, 'plan');
        expect(await slashLevel(h)).toBe('plan');
        releasePlan();
      });

      it('uses the level that a failed live restart kept, or the newer choice of the user', async () => {
        for (const choice of [undefined, 'plan', 'yolo'] as const) {
          const h = await liveChat('ask', 'yolo');
          h.adapter.resumeSession.mockRejectedValueOnce(
            new Error('prepare failed'),
          );
          await h.service.continueSession(delegateTurn);
          h.adapter.isSessionActive.mockReturnValue(false);
          if (choice) h.service.applyExplicitRestartLevel(SESSION, choice);
          expect(await slashLevel(h)).toBe(choice ?? 'ask');
        }
      });

      it('uses the level that an ended query recorded, or the newer choice of the user', async () => {
        for (const choice of [undefined, 'yolo'] as const) {
          const h = await liveChat('ask', 'yolo');
          h.deregister();
          h.adapter.isSessionActive.mockReturnValue(false);
          h.endSession(SESSION, { permissionLevel: 'ask' });
          if (choice) h.service.applyExplicitRestartLevel(SESSION, choice);
          expect(await slashLevel(h)).toBe(choice ?? 'ask');
        }
      });

      it('gives no level when nothing is known of the chat', async () => {
        const h = await liveChat('ask', 'yolo');
        h.deregister();
        h.adapter.isSessionActive.mockReturnValue(false);
        expect(await slashLevel(h)).toBeUndefined();
      });

      it('keeps the level for the next message after the relaunch failed', async () => {
        const h = await liveChat('ask', 'yolo');
        await relaunch(h, (resolve) => {
          resolve();
          h.deregister();
          h.endSession(SESSION, { permissionLevel: 'ask' });
          h.adapter.isSessionActive.mockReturnValue(false);
          return false;
        });
        await h.service.continueSession({ ...delegateTurn, prompt: 'retry' });
        expect(resumedLevels(h)).toEqual(['ask']);
      });

      it('keeps no looser level when the chat closes after the relaunch failed', async () => {
        const h = await liveChat('yolo', 'ask');
        Object.assign((h.service as unknown as { ptahCli: object }).ptahCli, {
          handleAbort: async () => ({ error: '__NOT_PTAH_CLI__' }),
        });
        await relaunch(h, (resolve) => {
          resolve();
          h.deregister();
          h.endSession(SESSION, { permissionLevel: 'yolo' });
          h.adapter.isSessionActive.mockReturnValue(false);
          return false;
        });
        await h.service.abortSession({
          sessionId: SESSION,
          tabId: TAB,
          source: 'tab-close',
          stillDisplayed: false,
        });
        await h.service.continueSession({ ...delegateTurn, tabId: NEW_TAB });
        expect(resumedLevels(h)).toEqual(['ask']);
      });

      it('drops the kept level once the relaunch started', async () => {
        const h = await liveChat('ask', 'yolo');
        h.adapter.resumeSession.mockRejectedValueOnce(
          new Error('prepare failed'),
        );
        await h.service.continueSession(delegateTurn);
        h.adapter.isSessionActive.mockReturnValue(false);
        expect(await slashLevel(h)).toBe('ask');
        expect(await slashLevel(h)).toBeUndefined();
      });

      describe('while the save of a looser choice is pending', () => {
        /** The live record shows the choice before its save ends. */
        async function pendingRaise(globalLevel: PermissionLevel) {
          const h = await liveChat('ask', globalLevel);
          const release = h.service.capStartLevel(SESSION, 'yolo');
          h.record.permissionLevel = 'yolo';
          return { h, release };
        }

        it.each(['ask', 'yolo'] as const)(
          'keeps the level of the chat when the save fails (global level %s)',
          async (globalLevel) => {
            const { h, release } = await pendingRaise(globalLevel);
            const levels: (PermissionLevel | undefined)[] = [];
            await relaunch(h, (resolve) => {
              levels.push(resolve());
              h.deregister();
              release();
              levels.push(resolve());
              return true;
            });
            expect(levels).toEqual(['ask', 'ask']);
          },
        );

        it('uses the choice when it is saved before the old query is retired', async () => {
          const { h, release } = await pendingRaise('ask');
          let level: PermissionLevel | undefined;
          await relaunch(h, (resolve) => {
            release();
            level = resolve();
            return true;
          });
          expect(level).toBe('yolo');
        });

        it('uses the choice when it is saved while the relaunch prepares', async () => {
          const { h, release } = await pendingRaise('ask');
          const level = await slashLevel(h, () => {
            h.deregister();
            h.service.applyExplicitRestartLevel(SESSION, 'yolo');
            release();
          });
          expect(level).toBe('yolo');
        });

        it('keeps the level of the chat for the next message when the relaunch fails too', async () => {
          const { h, release } = await pendingRaise('yolo');
          await relaunch(h, (resolve) => {
            resolve();
            h.deregister();
            h.adapter.isSessionActive.mockReturnValue(false);
            return false;
          });
          release();
          await h.service.continueSession({ ...delegateTurn, prompt: 'retry' });
          expect(resumedLevels(h)).toEqual(['ask']);
        });

        it('keeps the level of the chat when its query ended by itself', async () => {
          const { h, release } = await pendingRaise('yolo');
          h.deregister();
          h.adapter.isSessionActive.mockReturnValue(false);
          h.endSession(SESSION, { permissionLevel: 'yolo' });
          release();
          expect(await slashLevel(h)).toBe('ask');
        });
      });

      describe('when the chat closes during a relaunch that fails', () => {
        const close = (h: Harness, stillDisplayed = false) =>
          h.service.abortSession({
            sessionId: SESSION,
            tabId: TAB,
            source: 'tab-close',
            stillDisplayed,
          });

        async function levelAfterReopen(
          during: (h: Harness) => unknown,
        ): Promise<PermissionLevel | undefined> {
          const h = await liveChat('yolo', 'ask');
          Object.assign((h.service as unknown as { ptahCli: object }).ptahCli, {
            handleAbort: async () => ({ error: '__NOT_PTAH_CLI__' }),
          });
          await relaunch(h, async (resolve) => {
            resolve();
            h.deregister();
            h.endSession(SESSION, {
              cause: 'parent-stop',
              permissionLevel: 'yolo',
            });
            h.adapter.isSessionActive.mockReturnValue(false);
            await during(h);
            return false;
          });
          await h.service.continueSession({ ...delegateTurn, tabId: NEW_TAB });
          expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
          return resumedLevels(h)[0];
        }

        it('keeps no level after a close with no registered query', async () => {
          expect(await levelAfterReopen((h) => close(h))).toBeUndefined();
        });

        it('keeps no level after a close that ends the new query', async () => {
          expect(
            await levelAfterReopen(async (h) => {
              h.registerLive(TAB, SESSION);
              h.adapter.interruptSession.mockImplementationOnce(async () => {
                h.removeLive(TAB, SESSION);
                h.endSession(SESSION, {
                  cause: 'tab-close',
                  permissionLevel: 'yolo',
                });
              });
              await close(h);
            }),
          ).toBeUndefined();
        });

        it('keeps no level after the workspace closed', async () => {
          expect(
            await levelAfterReopen((h) =>
              h.endSession(SESSION, {
                cause: 'workspace-close',
                permissionLevel: 'yolo',
              }),
            ),
          ).toBeUndefined();
        });

        it('keeps the level while another tab still shows the chat', async () => {
          expect(await levelAfterReopen((h) => close(h, true))).toBe('yolo');
        });
      });

      describe('when two relaunches of the chat overlap', () => {
        it('keeps a choice of the user after the second relaunch was refused', async () => {
          const h = await liveChat('ask', 'ask');
          let level: PermissionLevel | undefined;
          await relaunch(h, async (resolve) => {
            resolve();
            await relaunch(h, () => false);
            h.deregister();
            h.service.applyExplicitRestartLevel(SESSION, 'yolo');
            level = resolve();
            return true;
          });
          expect(level).toBe('yolo');
        });

        it('gives a choice of the user to both relaunches', async () => {
          const h = await liveChat('yolo', 'ask');
          const levels: (PermissionLevel | undefined)[] = [];
          await relaunch(h, async (first) => {
            await relaunch(h, (second) => {
              h.deregister();
              h.service.applyExplicitRestartLevel(SESSION, 'plan');
              levels.push(second());
              return true;
            });
            levels.push(first());
            return true;
          });
          expect(levels).toEqual(['plan', 'plan']);
        });

        it('uses the level of the query that the other relaunch started', async () => {
          const h = await liveChat('ask', 'ask');
          let level: PermissionLevel | undefined;
          await relaunch(h, async (resolve) => {
            h.deregister();
            h.registerLive(TAB, SESSION, undefined, 'plan');
            level = resolve();
            return true;
          });
          expect(level).toBe('plan');
        });

        it('drops the level that a failed relaunch kept once the other one started', async () => {
          const h = await liveChat('yolo', 'ask');
          await relaunch(h, async (first) => {
            await relaunch(h, (second) => {
              second();
              h.deregister();
              h.adapter.isSessionActive.mockReturnValue(false);
              return false;
            });
            first();
            return true;
          });
          await h.service.continueSession({ ...delegateTurn, prompt: 'later' });
          expect(resumedLevels(h)).toEqual([undefined]);
        });
      });
    });

    it.each([
      ['fails', 'ask'],
      ['succeeds', 'yolo'],
    ] as const)(
      'a live restart during a pending save of yolo in an ask chat, when the save %s, starts at %s',
      async (outcome, expected) => {
        const h = await liveChat('ask', 'yolo');
        const release = h.service.capStartLevel(SESSION, 'yolo');
        h.record.permissionLevel = 'yolo';
        h.adapter.interruptSession.mockImplementationOnce(async () => {
          h.deregister();
          if (outcome === 'succeeds')
            h.service.applyExplicitRestartLevel(SESSION, 'yolo');
          release();
        });
        await h.service.continueSession(delegateTurn);
        const config = h.adapter.resumeSession.mock.calls[0]?.[1];
        expect([
          config?.permissionLevel,
          config?.resolvePermissionLevel?.(),
        ]).toEqual([expected, expected]);
      },
    );

    it('clears the kept level once a resume succeeded', async () => {
      const h = await liveChat('ask');
      await h.service.continueSession(delegateTurn);
      h.deregister();
      h.adapter.isSessionActive.mockReturnValue(false);
      await h.service.continueSession({ ...delegateTurn, prompt: 'later' });
      // A dead-record resume keeps today's behaviour once nothing is kept.
      expect(resumedLevels(h)).toEqual(['ask', undefined]);
    });

    it('keeps a stricter level the user set while the old query was ending', async () => {
      const h = await liveChat('ask');
      h.adapter.interruptSession.mockImplementationOnce(async () => {
        h.record.permissionLevel = 'plan';
        h.deregister();
      });
      await h.service.continueSession(delegateTurn);
      expect(resumedLevels(h)).toEqual(['plan']);
    });

    it('does not loosen the early level when the old record is lowered while it ends', async () => {
      const h = await liveChat('plan');
      h.adapter.interruptSession.mockImplementationOnce(async () => {
        h.record.permissionLevel = 'yolo';
        h.deregister();
      });
      await h.service.continueSession(delegateTurn);
      expect(resumedLevels(h)).toEqual(['plan']);
    });

    it('takes a stricter global level the user chose while the old query ended', async () => {
      const h = await liveChat('ask', 'yolo');
      h.adapter.interruptSession.mockImplementationOnce(async () => {
        h.deregister();
        // config:autopilot-toggle with no live record sets the global level.
        h.setGlobalLevel('plan');
      });
      await h.service.continueSession(delegateTurn);
      expect(resumedLevels(h)).toEqual(['plan']);
    });

    it('takes a stricter global level chosen between a failed resume and its retry', async () => {
      const h = await liveChat('ask', 'yolo');
      h.adapter.resumeSession.mockRejectedValueOnce(
        new Error('prepare failed'),
      );
      await h.service.continueSession(delegateTurn);
      h.adapter.isSessionActive.mockReturnValue(false);
      h.setGlobalLevel('plan');
      await h.service.continueSession({ ...delegateTurn, prompt: 'retry' });
      expect(resumedLevels(h)).toEqual(['ask', 'plan']);
    });

    it('keeps the level for a retry from another tab after the first tab closed', async () => {
      const h = await liveChat('ask');
      h.adapter.resumeSession.mockRejectedValueOnce(
        new Error('prepare failed'),
      );
      await h.service.continueSession(delegateTurn);
      h.adapter.isSessionActive.mockReturnValue(false);
      await h.service.noteTabClosed({ tabId: TAB, sessionId: SESSION });
      await h.service.continueSession({
        ...delegateTurn,
        tabId: NEW_TAB,
        prompt: 'retry',
      });
      expect(resumedLevels(h)).toEqual(['ask', 'ask']);
    });

    it('clears the kept level when the session ends', async () => {
      const h = await liveChat('ask');
      h.adapter.resumeSession.mockRejectedValueOnce(
        new Error('prepare failed'),
      );
      await h.service.continueSession(delegateTurn);
      h.adapter.isSessionActive.mockReturnValue(false);
      h.endSession(SESSION);
      await h.service.continueSession({ ...delegateTurn, prompt: 'later' });
      expect(resumedLevels(h)).toEqual(['ask', undefined]);
    });

    it('reads the level of a Claude session when the routing adapter knows none', async () => {
      const h = makeHarness({ permissionLevel: 'plan' });
      Object.assign(h.adapter, { getPermissionLevel: () => undefined });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'hello',
      });
      h.resolve(TAB, SESSION);
      await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'next',
        delegateFirst: 'delegate-first',
        systemPrompt: 'delegate rules',
      });
      expect(h.adapter.resumeSession.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ permissionLevel: 'plan' }),
      );
    });

    it('replaces a pending restart yolo level with ask when the user selects ask explicitly with unchanged global ask', async () => {
      const h = await liveChat('yolo', 'ask');
      h.adapter.resumeSession.mockRejectedValueOnce(
        new Error('prepare failed'),
      );
      await h.service.continueSession(delegateTurn);
      h.adapter.isSessionActive.mockReturnValue(false);
      // Global remains 'ask' (unchanged); user explicitly selects 'ask' for this chat.
      h.service.applyExplicitRestartLevel(SESSION, 'ask');
      await h.service.continueSession({ ...delegateTurn, prompt: 'retry' });
      expect(resumedLevels(h)).toEqual(['yolo', 'ask']);
    });

    it('an explicit user choice for the chat wins in both directions when there is no live record: restart at ask, user selects yolo, retry resumes at yolo', async () => {
      const h = await liveChat('ask', 'plan');
      h.adapter.resumeSession.mockRejectedValueOnce(
        new Error('prepare failed'),
      );
      await h.service.continueSession(delegateTurn);
      h.adapter.isSessionActive.mockReturnValue(false);
      h.service.applyExplicitRestartLevel(SESSION, 'yolo');
      await h.service.continueSession({ ...delegateTurn, prompt: 'retry' });
      expect(resumedLevels(h)).toEqual(['ask', 'yolo']);
    });

    it('sees the explicit level on reopen from another tab before process exit (including when targeted by tab alias)', async () => {
      const h = await liveChat('yolo', 'ask');
      h.adapter.resumeSession.mockRejectedValueOnce(
        new Error('prepare failed'),
      );
      await h.service.continueSession(delegateTurn);
      h.adapter.isSessionActive.mockReturnValue(false);
      h.service.applyExplicitRestartLevel(TAB, 'ask');
      await h.service.noteTabClosed({ tabId: TAB, sessionId: SESSION });
      await h.service.resumeSession({
        tabId: NEW_TAB,
        sessionId: SESSION,
        workspacePath: WORKSPACE,
        activate: true,
      });
      expect(resumedLevels(h)).toEqual(['yolo', 'ask']);
    });

    it('leaves the restart level and stricter-only merge unchanged when no explicit toggle occurs', async () => {
      const h = await liveChat('yolo', 'ask');
      h.adapter.resumeSession.mockRejectedValueOnce(
        new Error('prepare failed'),
      );
      await h.service.continueSession(delegateTurn);
      h.adapter.isSessionActive.mockReturnValue(false);
      // Global becomes stricter after the restart failed; no explicit chat toggle.
      h.setGlobalLevel('plan');
      await h.service.continueSession({ ...delegateTurn, prompt: 'retry' });
      expect(resumedLevels(h)).toEqual(['yolo', 'plan']);
    });

    it('applies an explicit yolo -> ask toggle made during async preparation of the first live restart with unchanged global ask, then clears it on success', async () => {
      const h = await liveChat('yolo', 'ask');
      let prepPaused!: () => void;
      let releasePrep!: () => void;
      const paused = new Promise<void>((resolve) => {
        prepPaused = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        releasePrep = resolve;
      });
      let pausedOnce = false;
      h.metadataGet.mockImplementation(async () => {
        if (h.adapter.interruptSession.mock.calls.length > 0 && !pausedOnce) {
          pausedOnce = true;
          prepPaused();
          await gate;
        }
        return { workspaceId: WORKSPACE, workingDirectory: WORKSPACE };
      });

      const pending = h.service.continueSession(delegateTurn);
      await paused;
      // Global remains 'ask' (unchanged); explicit chat toggle lands while first restart prepares.
      h.service.applyExplicitRestartLevel(SESSION, 'ask');
      releasePrep();

      expect((await pending).success).toBe(true);
      expect(resumedLevels(h)).toEqual(['ask']);

      // Success deleted the explicit choice; a subsequent dead-record resume gets no kept level.
      h.deregister();
      h.adapter.isSessionActive.mockReturnValue(false);
      await h.service.continueSession({ ...delegateTurn, prompt: 'after' });
      expect(resumedLevels(h)).toEqual(['ask', undefined]);
    });

    it.each<[PermissionLevel, PermissionLevel]>([
      ['ask', 'ask'],
      ['plan', 'plan'],
      ['auto-edit', 'ask'],
    ])(
      'uses the choice %s as %s when the chat closes while the first live restart prepares',
      async (choice, expected) => {
        const h = await liveChat('yolo', 'ask');
        Object.assign((h.service as unknown as { ptahCli: object }).ptahCli, {
          handleAbort: async () => ({ error: '__NOT_PTAH_CLI__' }),
        });
        let changed = false;
        h.metadataGet.mockImplementation(async () => {
          if (h.adapter.interruptSession.mock.calls.length > 0 && !changed) {
            changed = true;
            h.service.applyExplicitRestartLevel(SESSION, choice);
            await h.service.abortSession({
              sessionId: SESSION,
              tabId: TAB,
              source: 'tab-close',
              stillDisplayed: false,
            });
          }
          return { workspaceId: WORKSPACE, workingDirectory: WORKSPACE };
        });

        await h.service.continueSession(delegateTurn);
        expect(changed).toBe(true);
        expect(resumedLevels(h)).toEqual([expected]);
      },
    );

    it('applies an explicit ask -> yolo toggle made during async preparation of the first live restart', async () => {
      const h = await liveChat('ask', 'plan');
      let prepPaused!: () => void;
      let releasePrep!: () => void;
      const paused = new Promise<void>((resolve) => {
        prepPaused = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        releasePrep = resolve;
      });
      let pausedOnce = false;
      h.metadataGet.mockImplementation(async () => {
        if (h.adapter.interruptSession.mock.calls.length > 0 && !pausedOnce) {
          pausedOnce = true;
          prepPaused();
          await gate;
        }
        return { workspaceId: WORKSPACE, workingDirectory: WORKSPACE };
      });

      const pending = h.service.continueSession(delegateTurn);
      await paused;
      h.service.applyExplicitRestartLevel(SESSION, 'yolo');
      releasePrep();

      expect((await pending).success).toBe(true);
      expect(resumedLevels(h)).toEqual(['yolo']);
    });

    it.each<[PermissionLevel, PermissionLevel]>([
      ['yolo', 'plan'],
      ['ask', 'yolo'],
    ])(
      'gives the adapter a change from %s to %s made while resumeSession prepares',
      async (level, choice) => {
        const h = await liveChat(level, level);
        const seeded: (PermissionLevel | undefined)[] = [];
        h.adapter.resumeSession.mockImplementationOnce(async (_id, config) => {
          seeded.push(config.permissionLevel);
          await Promise.resolve();
          h.setGlobalLevel(choice);
          h.service.applyExplicitRestartLevel(SESSION, choice);
          seeded.push(config.resolvePermissionLevel?.());
          return {};
        });
        expect((await h.service.continueSession(delegateTurn)).success).toBe(
          true,
        );
        expect(seeded).toEqual([level, choice]);
      },
    );

    it('caps the replacement at a pending choice only while its save runs', async () => {
      const h = await liveChat('auto-edit', 'auto-edit');
      const seen: (PermissionLevel | undefined)[] = [];
      h.adapter.resumeSession.mockImplementationOnce(async (_id, config) => {
        const read = () => void seen.push(config.resolvePermissionLevel?.());
        const releaseLooser = h.service.capStartLevel(SESSION, 'yolo');
        read();
        const release = h.service.capStartLevel(TAB, 'plan');
        read();
        release();
        releaseLooser();
        read();
        const other = h.service.capStartLevel('another-chat', 'plan');
        read();
        other();
        return {};
      });
      await h.service.continueSession(delegateTurn);
      expect(seen).toEqual(['auto-edit', 'plan', 'auto-edit', 'auto-edit']);
    });

    describe('an automatic resume after the query ended', () => {
      type Resume = (h: Harness) => Promise<unknown>;
      const continuation: Resume = async (h) => {
        // The end event starts the resume in the background.
        const deadline = Date.now() + 4_000;
        while (!h.adapter.resumeSession.mock.calls.length) {
          if (Date.now() > deadline) break;
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
      };
      const watchdog: Resume = (h) =>
        h.service.recoverAfterWatchdogStop({
          sessionId: SESSION,
          tabId: TAB,
          prompt: 'continue',
          senderName: 'Ptah recovery',
          endedAt: Date.now(),
        });

      async function ended(level: PermissionLevel, resume: Resume) {
        const h = await liveChat(level, level);
        h.followUpQueue.noteTabSession(SESSION, TAB);
        h.deregister();
        h.adapter.isSessionActive.mockReturnValue(false);
        h.endSession(SESSION, {
          permissionLevel: level,
          ...(resume === continuation
            ? {
                pendingContinuation: {
                  tabId: TAB,
                  text: 'continue',
                  yieldedAt: Date.now(),
                },
              }
            : {}),
        });
        return h;
      }
      const start = (h: Harness) => {
        const config = h.adapter.resumeSession.mock.calls[0]?.[1];
        return [config?.permissionLevel, config?.resolvePermissionLevel?.()];
      };

      it.each([
        ['continuation', continuation],
        ['watchdog', watchdog],
      ])(
        '%s: keeps the ended ask level when the global level becomes yolo',
        async (_name, resume) => {
          const h = await ended('ask', resume);
          h.setGlobalLevel('yolo');
          await resume(h);
          expect(start(h)[0]).toBe('ask');
        },
      );

      it('takes a stricter global level chosen before it starts', async () => {
        const h = await ended('yolo', continuation);
        h.setGlobalLevel('plan');
        await continuation(h);
        expect(start(h)[0]).toBe('plan');
      });

      it('takes a looser level the user chose for this chat', async () => {
        const h = await ended('ask', continuation);
        h.setGlobalLevel('yolo');
        h.service.applyExplicitRestartLevel(SESSION, 'yolo');
        await continuation(h);
        expect(start(h)[0]).toBe('yolo');
      });

      it('keeps the level of a query that ends before resumeSession returns', async () => {
        const h = await liveChat('ask', 'ask');
        h.adapter.resumeSession.mockImplementationOnce(async () => {
          h.endSession(SESSION, { permissionLevel: 'ask' });
          return {};
        });
        await h.service.continueSession(delegateTurn);
        h.deregister();
        h.adapter.isSessionActive.mockReturnValue(false);
        h.adapter.resumeSession.mockClear();
        h.setGlobalLevel('yolo');
        await watchdog(h);
        expect(start(h)[0]).toBe('ask');
      });

      it.each([
        [false, undefined],
        [true, 'ask'],
      ])(
        'a tab close after the query ended (still shown elsewhere: %s) leaves the level %s',
        async (stillDisplayed, expected) => {
          const h = await ended('ask', watchdog);
          await h.service.abortSession({
            sessionId: SESSION,
            tabId: TAB,
            source: 'tab-close',
            stillDisplayed,
          });
          const levels = (
            h.service as unknown as {
              recoveryLevels?: Map<string, { level: PermissionLevel }>;
            }
          ).recoveryLevels;
          expect(levels?.get(SESSION)?.level).toBe(expected);
        },
      );

      it.each([
        [false, undefined],
        [true, 'ask'],
      ])(
        'a tab close while the query is ending (still shown elsewhere: %s) leaves the level %s',
        async (stillDisplayed, expected) => {
          const h = await liveChat('ask', 'ask');
          Object.assign(h.record, { ending: true });
          await h.service.abortSession({
            sessionId: SESSION,
            tabId: TAB,
            source: 'tab-close',
            stillDisplayed,
          });
          h.endSession(SESSION, { cause: 'user-stop', permissionLevel: 'ask' });
          const levels = (
            h.service as unknown as {
              recoveryLevels?: Map<string, { level: PermissionLevel }>;
            }
          ).recoveryLevels;
          expect(levels?.get(SESSION)?.level).toBe(expected);
        },
      );

      it.each([
        ['before the interrupt returns', false],
        ['after the close returned', true],
      ])(
        'a query that ends on its own during the close of its last tab leaves no level (event %s)',
        async (_name, late) => {
          const h = await liveChat('ask', 'ask');
          Object.assign((h.service as unknown as { ptahCli: object }).ptahCli, {
            handleAbort: async () => ({ error: '__NOT_PTAH_CLI__' }),
          });
          const end = () => {
            h.deregister();
            h.endSession(SESSION, { permissionLevel: 'ask' });
          };
          h.adapter.interruptSession.mockImplementationOnce(async () => {
            if (late) Object.assign(h.record, { ending: true });
            else end();
          });
          await h.service.abortSession({
            sessionId: SESSION,
            tabId: TAB,
            source: 'tab-close',
          });
          expect(h.adapter.interruptSession).toHaveBeenCalledTimes(1);
          if (late) end();
          const levels = (
            h.service as unknown as { recoveryLevels?: Map<string, unknown> }
          ).recoveryLevels;
          expect(levels?.has(SESSION) ?? false).toBe(false);
        },
      );

      it('leaves a resume by the user at the global level', async () => {
        const h = await ended('ask', watchdog);
        h.setGlobalLevel('yolo');
        await h.service.continueSession(delegateTurn);
        expect(start(h)).toEqual([undefined, undefined]);
      });
    });

    it('applies an explicit toggle made during interruptSession after the old record deregistered (yolo -> ask and ask -> yolo)', async () => {
      const hAsk = await liveChat('yolo', 'ask');
      hAsk.adapter.interruptSession.mockImplementationOnce(async () => {
        hAsk.deregister();
        hAsk.service.applyExplicitRestartLevel(SESSION, 'ask');
      });
      expect((await hAsk.service.continueSession(delegateTurn)).success).toBe(
        true,
      );
      expect(resumedLevels(hAsk)).toEqual(['ask']);

      const hYolo = await liveChat('ask', 'plan');
      hYolo.adapter.interruptSession.mockImplementationOnce(async () => {
        hYolo.deregister();
        hYolo.service.applyExplicitRestartLevel(SESSION, 'yolo');
      });
      expect((await hYolo.service.continueSession(delegateTurn)).success).toBe(
        true,
      );
      expect(resumedLevels(hYolo)).toEqual(['yolo']);
    });
  });

  describe('child session protection across restart, metadata, and handoff', () => {
    it('never stores a persisted child session without an in-memory record as kind chat on continue or queued claim', async () => {
      const h = makeHarness({ isChildMetadata: true });

      const direct = await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'next',
        delegateFirst: 'delegate-first',
      });
      expect(direct.success).toBe(true);
      expect(h.setMode).not.toHaveBeenCalled();
      expect(
        h.delegateFirst.sessionState({ sessionId: SESSION }),
      ).toBeUndefined();

      const busy = makeHarness({ busy: true, isChildMetadata: true });
      const queued = await busy.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'queued next',
        clientMessageId: MESSAGE,
        queueIntent: 'next-turn',
        delegateFirst: 'hands-on',
      });
      expect(queued).toMatchObject({ success: true, queueState: 'queued' });
      busy.emitFollowUp({
        sessionId: SESSION,
        clientMessageId: MESSAGE,
        state: 'delivered',
      });
      expect(busy.setMode).not.toHaveBeenCalled();
      expect(
        busy.delegateFirst.sessionState({ sessionId: SESSION }),
      ).toBeUndefined();
    });

    it('does not restart a live in-memory child when chat:continue carries delegateFirst and a different systemPrompt', async () => {
      const h = makeHarness();
      await startChild(h);
      h.resolve(TAB, SESSION);
      h.record.config = { systemPrompt: 'child prompt' };

      await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'baseline',
      });
      const baselineReads = h.metadataGet.mock.calls.length;
      h.metadataGet.mockClear();

      const result = await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'next',
        delegateFirst: 'delegate-first',
        systemPrompt: 'ordinary chat persona',
      });

      expect(result.success).toBe(true);
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
      expect(h.adapter.resumeSession).not.toHaveBeenCalled();
      expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(2);
      expect(h.delegateFirst.sessionState({ sessionId: SESSION })?.kind).toBe(
        'child',
      );
      expect(h.metadataGet).toHaveBeenCalledTimes(baselineReads);
    });

    it('does not restart a live persisted child without an in-memory record when chat:continue carries delegateFirst and a different systemPrompt', async () => {
      const h = makeHarness({ isChildMetadata: true });
      h.record.config = { systemPrompt: 'child prompt' };

      const result = await h.service.continueSession({
        tabId: TAB,
        sessionId: SESSION,
        prompt: 'next',
        delegateFirst: 'delegate-first',
        systemPrompt: 'ordinary chat persona',
      });

      expect(result.success).toBe(true);
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
      expect(h.adapter.resumeSession).not.toHaveBeenCalled();
      expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(h.setMode).not.toHaveBeenCalled();
      expect(
        h.delegateFirst.sessionState({ sessionId: SESSION }),
      ).toBeUndefined();
    });

    it('keeps the handoff successor of a child session as a child without restarting or overwriting its kind', async () => {
      const h = makeHarness();
      await startChild(h);
      h.resolve(TAB, SESSION);

      h.workspace.getConfiguration.mockReturnValue('Be brief');
      const handoff = await h.service.startHandoffSession({
        sourceSessionId: SESSION,
        tabId: NEW_TAB,
        workspaceRoot: WORKSPACE,
        cwd: WORKSPACE,
        prompt: 'continue the work',
        sessionName: 'Continued',
      });
      expect(handoff).toEqual({ success: true });
      expect(
        h.adapter.startChatSession.mock.calls.at(-1)?.[0]?.systemPrompt,
      ).toBeUndefined();

      h.resolve(NEW_TAB, NEW_SESSION);
      h.registerLive(NEW_TAB, NEW_SESSION, { systemPrompt: 'child successor' });

      const continued = await h.service.continueSession({
        tabId: NEW_TAB,
        sessionId: NEW_SESSION,
        prompt: 'follow up',
        delegateFirst: 'hands-on',
        systemPrompt: 'ordinary chat persona',
      });
      expect(continued.success).toBe(true);
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
      expect(h.adapter.resumeSession).not.toHaveBeenCalled();
      expect(
        h.delegateFirst.sessionState({ sessionId: NEW_SESSION })?.kind,
      ).toBe('child');
      expect(h.delegateFirst.isActive({ sessionId: NEW_SESSION })).toBe(true);

      const resumed = await h.service.resumeSession({
        tabId: NEW_TAB,
        sessionId: NEW_SESSION,
        workspacePath: WORKSPACE,
        activate: true,
        delegateFirst: 'hands-on',
      });
      expect(resumed.isChildSession).toBe(true);
      expect(resumed.delegateFirst).toBe('delegate-first');
    });

    it('marks stored metadata as isChildSession when a child handoff successor resolves its SDK id', async () => {
      const h = makeHarness({ wireSessionIdResolved: true });
      await startChild(h);
      h.resolve(TAB, SESSION);

      const handoff = await h.service.startHandoffSession({
        sourceSessionId: SESSION,
        tabId: NEW_TAB,
        workspaceRoot: WORKSPACE,
        cwd: WORKSPACE,
        prompt: 'continue the work',
        sessionName: 'Continued',
      });
      expect(handoff).toEqual({ success: true });

      h.resolve(NEW_TAB, NEW_SESSION);
      expect(h.markChildSession).toHaveBeenCalledWith(
        NEW_SESSION,
        WORKSPACE,
        'Continued',
      );
    });

    it('clears pending child handoff markers when the session ends before ID resolution', async () => {
      const h = makeHarness({ wireSessionIdResolved: true });
      await startChild(h);
      h.resolve(TAB, SESSION);

      const handoff = await h.service.startHandoffSession({
        sourceSessionId: SESSION,
        tabId: NEW_TAB,
        workspaceRoot: WORKSPACE,
        cwd: WORKSPACE,
        prompt: 'continue the work',
        sessionName: 'Continued',
      });
      expect(handoff).toEqual({ success: true });

      // Session ends before its SDK id resolves (SessionControl emits tabId as sessionId).
      h.endSession(NEW_TAB);

      // A subsequent resolution for the same tabId must not mark child metadata.
      h.resolve(NEW_TAB, NEW_SESSION);
      expect(h.markChildSession).not.toHaveBeenCalled();
    });
  });

  describe('handoff and inactive resume delegate-first persona (PR #2208 round 5)', () => {
    it('launches a delegate-first chat handoff successor with the chat delegate-first persona and does not restart on the next send', async () => {
      const h = makeHarness({ providerId: 'anthropic' });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'start',
        delegateFirst: 'delegate-first',
      });
      h.resolve(TAB, SESSION);

      h.workspace.getConfiguration.mockReturnValue('Be brief');
      const handoff = await h.service.startHandoffSession({
        sourceSessionId: SESSION,
        tabId: NEW_TAB,
        workspaceRoot: WORKSPACE,
        cwd: WORKSPACE,
        prompt: 'continue the work',
        sessionName: 'Continued',
      });
      expect(handoff).toEqual({ success: true });
      const launchConfig = h.adapter.startChatSession.mock.calls.at(-1)?.[0];
      expect(launchConfig).toEqual(
        expect.objectContaining({
          systemPrompt:
            CHAT_DELEGATE_FIRST_PERSONA +
            '\n\n' +
            VOICE_AGENT_PREFERENCES_HEADING +
            '\nBe brief',
        }),
      );

      h.resolve(NEW_TAB, NEW_SESSION);
      h.registerLive(NEW_TAB, NEW_SESSION, launchConfig);

      const continued = await h.service.continueSession({
        tabId: NEW_TAB,
        sessionId: NEW_SESSION,
        prompt: 'follow up',
        delegateFirst: 'delegate-first',
        systemPrompt: CHAT_DELEGATE_FIRST_PERSONA,
      });
      expect(continued.success).toBe(true);
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
      expect(h.adapter.resumeSession).not.toHaveBeenCalled();
    });

    it.each([
      {
        label: 'hands-on ordinary chat',
        startExtra: { delegateFirst: 'hands-on' as const },
        handoffExtra: {},
        providerId: 'anthropic',
      },
      {
        label: 'unsupported provider (openai-codex)',
        startExtra: { delegateFirst: 'delegate-first' as const },
        handoffExtra: {},
        providerId: 'openai-codex',
      },
      {
        label: 'Command Center session',
        startExtra: {
          delegateFirst: 'delegate-first' as const,
          sessionRole: 'command-center' as const,
        },
        handoffExtra: { sessionRole: 'command-center' as const },
        providerId: 'anthropic',
      },
    ])(
      'does not inject the chat delegate-first persona on handoff for $label',
      async ({ startExtra, handoffExtra, providerId }) => {
        const h = makeHarness({ providerId });
        await h.service.startSession({
          tabId: TAB,
          workspacePath: WORKSPACE,
          prompt: 'start',
          ...startExtra,
        });
        h.resolve(TAB, SESSION);

        const handoff = await h.service.startHandoffSession({
          sourceSessionId: SESSION,
          tabId: NEW_TAB,
          workspaceRoot: WORKSPACE,
          cwd: WORKSPACE,
          prompt: 'continue',
          sessionName: 'Continued',
          ...handoffExtra,
        });
        expect(handoff).toEqual({ success: true });
        expect(
          h.adapter.startChatSession.mock.calls.at(-1)?.[0]?.systemPrompt,
        ).toBeUndefined();
      },
    );

    it('derives the chat delegate-first persona on activating chat:resume without systemPrompt/delegateFirst and avoids restarting on the next send', async () => {
      const h = makeHarness({ providerId: 'anthropic' });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'start',
        delegateFirst: 'delegate-first',
      });
      h.resolve(TAB, SESSION);
      h.deregister();
      h.adapter.isSessionActive.mockReturnValue(false);

      const resumed = await h.service.resumeSession({
        sessionId: SESSION,
        tabId: NEW_TAB,
        workspacePath: WORKSPACE,
        activate: true,
      });
      expect(resumed.activated).toBe(true);
      expect(resumed.delegateFirst).toBe('delegate-first');
      expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
      expect(h.adapter.resumeSession.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          systemPrompt: CHAT_DELEGATE_FIRST_PERSONA,
        }),
      );

      h.adapter.isSessionActive.mockReturnValue(true);
      h.registerLive(
        NEW_TAB,
        SESSION,
        h.adapter.resumeSession.mock.calls[0]?.[1],
      );
      const continued = await h.service.continueSession({
        tabId: NEW_TAB,
        sessionId: SESSION,
        prompt: 'next message',
        delegateFirst: 'delegate-first',
        systemPrompt: CHAT_DELEGATE_FIRST_PERSONA,
      });
      expect(continued.success).toBe(true);
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
      expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
    });

    it('derives the chat delegate-first persona on inactive continueSession when neither systemPrompt nor delegateFirst is sent', async () => {
      const h = makeHarness({ providerId: 'anthropic' });
      await h.service.startSession({
        tabId: TAB,
        workspacePath: WORKSPACE,
        prompt: 'start',
        delegateFirst: 'delegate-first',
      });
      h.resolve(TAB, SESSION);
      h.deregister();
      h.adapter.isSessionActive.mockReturnValue(false);

      const continued = await h.service.continueSession({
        tabId: NEW_TAB,
        sessionId: SESSION,
        prompt: 'worker turn',
      });
      expect(continued.success).toBe(true);
      expect(h.adapter.resumeSession).toHaveBeenCalledTimes(1);
      expect(h.adapter.resumeSession.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          systemPrompt: CHAT_DELEGATE_FIRST_PERSONA,
        }),
      );
    });

    it('does not override an explicit systemPrompt or inject persona on inactive resume for hands-on, child, Command Center, or unsupported provider', async () => {
      // Explicit systemPrompt preserved
      const explicit = makeHarness({ providerId: 'anthropic' });
      explicit.delegateFirst.begin(TAB, 'chat', 'delegate-first');
      explicit.resolve(TAB, SESSION);
      explicit.deregister();
      explicit.adapter.isSessionActive.mockReturnValue(false);
      await explicit.service.continueSession({
        tabId: NEW_TAB,
        sessionId: SESSION,
        prompt: 'turn',
        systemPrompt: 'custom explicit prompt',
      });
      expect(explicit.adapter.resumeSession.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ systemPrompt: 'custom explicit prompt' }),
      );

      // Persisted child metadata never gets chat delegate-first persona even if a chat record existed
      const child = makeHarness({
        providerId: 'anthropic',
        isChildMetadata: true,
      });
      child.delegateFirst.begin(TAB, 'chat', 'delegate-first');
      child.resolve(TAB, SESSION);
      child.deregister();
      child.adapter.isSessionActive.mockReturnValue(false);
      await child.service.resumeSession({
        sessionId: SESSION,
        tabId: NEW_TAB,
        workspacePath: WORKSPACE,
        activate: true,
      });
      expect(
        child.adapter.resumeSession.mock.calls[0]?.[1]?.systemPrompt,
      ).toBeUndefined();

      // Unsupported provider never gets chat delegate-first persona
      const codex = makeHarness({ metadataProviderId: 'openai-codex' });
      codex.delegateFirst.begin(TAB, 'chat', 'delegate-first');
      codex.resolve(TAB, SESSION);
      codex.deregister();
      codex.adapter.isSessionActive.mockReturnValue(false);
      await codex.service.resumeSession({
        sessionId: SESSION,
        tabId: NEW_TAB,
        workspacePath: WORKSPACE,
        activate: true,
      });
      expect(
        codex.adapter.resumeSession.mock.calls[0]?.[1]?.systemPrompt,
      ).toBeUndefined();

      // Command Center role never gets chat delegate-first persona
      const cc = makeHarness({ providerId: 'anthropic' });
      cc.delegateFirst.begin(TAB, 'chat', 'delegate-first');
      cc.resolve(TAB, SESSION);
      cc.deregister();
      cc.adapter.isSessionActive.mockReturnValue(false);
      await cc.service.resumeSession({
        sessionId: SESSION,
        tabId: NEW_TAB,
        workspacePath: WORKSPACE,
        activate: true,
        sessionRole: 'command-center',
      });
      expect(
        cc.adapter.resumeSession.mock.calls[0]?.[1]?.systemPrompt,
      ).toBeUndefined();
    });
  });
});
