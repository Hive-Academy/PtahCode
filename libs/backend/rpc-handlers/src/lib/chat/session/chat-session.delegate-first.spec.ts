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
  type SessionIdResolvedCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type {
  AIMessageOptions,
  QueuedFollowUpSnapshot,
  QueuedFollowUpStateChange,
  SessionId,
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
const MESSAGE = '33333333-4444-4555-8666-777777777777';

type ResolvedListener = Parameters<
  SessionIdResolvedCallbackRegistry['register']
>[0];

function makeHarness(opts: { busy?: boolean } = {}) {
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
  const resetUserMessage = jest.fn();
  const held: QueuedFollowUpSnapshot[] = [];
  let onFollowUp: ((change: QueuedFollowUpStateChange) => void) | undefined;
  const adapter = {
    startChatSession: jest.fn().mockResolvedValue({}),
    resumeSession: jest.fn().mockResolvedValue({}),
    isSessionActive: jest.fn().mockReturnValue(true),
    // A busy provider holds a follow-up and reports it as queued.
    sendMessageToSession: jest.fn(
      async (
        sessionId: SessionId,
        content: string,
        options?: AIMessageOptions,
      ) => {
        const clientMessageId = options?.clientMessageId;
        if (!options?.queueIntent || !clientMessageId) return;
        held.push({ clientMessageId, content });
        onFollowUp?.({ sessionId, clientMessageId, state: 'queued' });
      },
    ),
    interruptSession: jest.fn().mockResolvedValue(undefined),
    onQueuedFollowUpState: (next: typeof onFollowUp) => {
      onFollowUp = next;
      return () => undefined;
    },
    listQueuedFollowUps: () => held,
    withdrawQueuedFollowUp: jest.fn(),
  };
  const record = {
    tabId: TAB,
    realSessionId: SESSION,
    query: {},
    abortController: new AbortController(),
    rootSessionState: opts.busy ? 'running' : 'idle',
    turnInFlight: opts.busy === true,
    messageQueue: [],
  };
  const lifecycle = {
    find: (id: string) => (id === SESSION || id === TAB ? record : undefined),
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
    { resolveSessionFolder: jest.fn().mockResolvedValue(WORKSPACE) } as never,
    {
      hydrateResumeState: () => 0,
      isResumeStateHydrated: () => true,
      getResumableBySession: () => [],
      getInterruptedBySession: () => [],
    } as never,
    { intercept: () => ({ action: 'passthrough' }) } as never,
    {
      get: async (id: string) =>
        id === SESSION
          ? { workspaceId: WORKSPACE, workingDirectory: WORKSPACE }
          : null,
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
    { routeFollowUpSlashCommand: jest.fn().mockResolvedValue(null) } as never,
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
    { register: () => () => undefined } as never,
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
    new ChatFollowUpQueueService(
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
    ),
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
    adapter,
    delegateFirst,
    begin,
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
});
