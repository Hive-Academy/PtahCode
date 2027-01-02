import 'reflect-metadata';

jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    SESSION_SPAWNER: Symbol.for('SessionSpawner'),
  },
}));

import type {
  SdkPermissionHandler,
  SessionLifecycleManager,
  SessionMetadata,
  SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import type { IBotSessionAssociation } from '@ptah-extension/memory-contracts';
import type {
  BotRunRepository,
  StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import type { ISessionAttachmentGuard } from '@ptah-extension/platform-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  RpcUserError,
  type Logger,
  type RpcHandler,
  type SentryService,
} from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  createMockSentryService,
  type MockRpcHandler,
} from '@ptah-extension/vscode-core/testing';
import { container as rootContainer, type InjectionToken } from 'tsyringe';
import {
  BOT_CHAT_COMMAND_ROUTER_TOKEN,
  BotChatCommandRouter,
} from '../bots/bot-chat-command.router';
import { BotSessionOwnershipGuard } from '../bots/bot-session-ownership.guard';
import type { ChatFollowUpQueueService } from '../chat/follow-up/chat-follow-up-queue.service';
import type { ChatPtahCliService } from '../chat/ptah-cli/chat-ptah-cli.service';
import type { ChatCarryOverService } from '../chat/session/chat-carry-over.service';
import type { ChatHistoryReadService } from '../chat/session/chat-history-read.service';
import type { ChatSessionService } from '../chat/session/chat-session.service';
import type { ChatStreamBroadcaster } from '../chat/streaming/chat-stream-broadcaster.service';
import { ChatRpcHandlers } from './chat-rpc.handlers';

const BOT_TAB = '11111111-2222-4333-8444-555555555555';
const BOT_SESSION = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const ORDINARY_TAB = '22222222-3333-4444-8555-666666666666';
const ORDINARY_SESSION = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
const CLIENT_MSG_ID = '33333333-4444-4555-8666-777777777777';

function botLink(): StoredBotSessionLink {
  return {
    id: 'link-1',
    conversationId: 'conv-1',
    ordinal: 1,
    tabId: BOT_TAB,
    sessionId: BOT_SESSION,
    state: 'active',
    predecessorId: null,
    successorId: null,
    handoffSummary: null,
    runtimeKey: null,
    runtimeSessionId: null,
    failure: null,
    createdAt: 1,
    endedAt: null,
  };
}

function buildSuite(options?: {
  runRepository?: Pick<BotRunRepository, 'findLinkBySession'> | null;
  association?: Pick<IBotSessionAssociation, 'get'> | null;
  metadataStore?: Pick<SessionMetadataStore, 'get'> | null;
  sessionLifecycle?: Partial<
    Pick<SessionLifecycleManager, 'findMatches' | 'find'>
  > | null;
}) {
  const rpc: MockRpcHandler = createMockRpcHandler();
  const sentry = createMockSentryService();
  const logger = createMockLogger();

  const session = {
    startSession: jest.fn().mockResolvedValue({ success: true }),
    continueSession: jest
      .fn()
      .mockResolvedValue({ success: true, sessionId: ORDINARY_SESSION }),
    resumeSession: jest.fn().mockResolvedValue({ success: true, events: [] }),
    abortSession: jest.fn().mockResolvedValue({ success: true }),
    noteTabClosed: jest.fn().mockResolvedValue({ success: true }),
    getRunningAgents: jest.fn().mockResolvedValue({ agents: [] }),
    listBackgroundAgents: jest.fn().mockResolvedValue({ agents: [] }),
  } as unknown as jest.Mocked<ChatSessionService>;

  const historyRead = {
    readPage: jest.fn().mockResolvedValue({
      events: [],
      olderCursor: null,
      resumableSubagents: [],
    }),
  } as unknown as jest.Mocked<ChatHistoryReadService>;

  const carryOver = {
    check: jest.fn().mockResolvedValue({ eligible: false }),
    carryOver: jest.fn().mockResolvedValue({
      success: true,
      providerId: 'anthropic',
      providerName: 'Anthropic',
    }),
  } as unknown as jest.Mocked<
    Pick<ChatCarryOverService, 'check' | 'carryOver'>
  >;

  const followUpQueue = {
    list: jest.fn().mockReturnValue([]),
    withdraw: jest.fn().mockResolvedValue(true),
    steer: jest.fn().mockResolvedValue({ ok: true }),
    abandonPending: jest.fn(),
    isCommitted: jest.fn().mockReturnValue(false),
    receiptErrorCode: jest.fn(),
    receipt: jest.fn(),
  } as unknown as jest.Mocked<
    Pick<
      ChatFollowUpQueueService,
      | 'list'
      | 'withdraw'
      | 'steer'
      | 'abandonPending'
      | 'isCommitted'
      | 'receiptErrorCode'
      | 'receipt'
    >
  >;

  const runRepository: Pick<BotRunRepository, 'findLinkBySession'> | null =
    options && 'runRepository' in options
      ? (options.runRepository ?? null)
      : {
          findLinkBySession: jest.fn((id: string) =>
            id === BOT_SESSION || id === BOT_TAB ? botLink() : null,
          ),
        };
  const guard = new BotSessionOwnershipGuard(
    runRepository,
    options?.association ?? null,
    options?.metadataStore ?? null,
    null,
    options?.sessionLifecycle ?? null,
  );

  const handlers = new ChatRpcHandlers(
    logger as unknown as Logger,
    rpc as unknown as RpcHandler,
    sentry as unknown as SentryService,
    {} as ChatPtahCliService,
    {} as ChatStreamBroadcaster,
    session,
    historyRead,
    { isAttached: () => false } as unknown as ISessionAttachmentGuard,
    { listPendingQuestions: () => [] } as unknown as SdkPermissionHandler,
    carryOver,
    null,
    null,
    followUpQueue,
    undefined,
    undefined,
    // The real router over the real guard. No test here reaches the bot
    // service: each bot case is refused before a conversation call.
    new BotChatCommandRouter({
      ownership: guard,
      resolveConversation: () => {
        throw new Error('The bot conversation service must not be called');
      },
      resolveHistory: () => historyRead,
      logger: createMockLogger(),
    }),
  );
  handlers.register();

  const call = (method: string, params: unknown) => {
    const found = (rpc.registerMethod as jest.Mock).mock.calls.find(
      ([name]: [string]) => name === method,
    );
    if (!found) throw new Error(`Missing handler ${method}`);
    return (found[1] as (p: unknown) => Promise<unknown>)(params);
  };

  return { call, session, historyRead, carryOver, followUpQueue, logger };
}

describe('ChatRpcHandlers — bot ownership guard', () => {
  it('fails resolution when the composition has no bot chat command router', () => {
    const c = rootContainer.createChildContainer();
    const params = (Reflect.getOwnMetadata(
      'injectionTokens',
      ChatRpcHandlers,
    ) ?? {}) as Record<string, { token: InjectionToken }>;
    for (const { token } of Object.values(params)) {
      if (token === BOT_CHAT_COMMAND_ROUTER_TOKEN) continue;
      c.register(token, { useValue: {} });
    }
    const types = (Reflect.getMetadata('design:paramtypes', ChatRpcHandlers) ??
      []) as unknown[];
    types.forEach((type, index) => {
      if (!(String(index) in params) && typeof type === 'function') {
        c.register(type as InjectionToken, { useValue: {} });
      }
    });

    expect(() => c.resolve(ChatRpcHandlers)).toThrow(
      /PtahBotChatCommandRouter/,
    );

    const router: Pick<BotChatCommandRouter, 'route'> = { route: jest.fn() };
    c.register(BOT_CHAT_COMMAND_ROUTER_TOKEN, { useValue: router });
    expect(c.resolve(ChatRpcHandlers)).toBeInstanceOf(ChatRpcHandlers);
  });

  it('refuses chat:start, chat:continue, chat:resume, and chat:abort on bot-owned sessions with BOT_SESSION_OWNED', async () => {
    const h = buildSuite();

    await expect(
      h.call('chat:start', { tabId: BOT_TAB, prompt: 'hi' }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    await expect(
      h.call('chat:continue', {
        sessionId: BOT_SESSION,
        tabId: ORDINARY_TAB,
        prompt: 'hi',
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    await expect(
      h.call('chat:resume', {
        sessionId: BOT_SESSION,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    await expect(
      h.call('chat:abort', {
        sessionId: BOT_SESSION,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

    expect(h.session.startSession).not.toHaveBeenCalled();
    expect(h.session.continueSession).not.toHaveBeenCalled();
    expect(h.session.resumeSession).not.toHaveBeenCalled();
    expect(h.session.abortSession).not.toHaveBeenCalled();
  });

  it('refuses queued follow-up and carry-over RPCs on bot-owned sessions with BOT_SESSION_OWNED', async () => {
    const h = buildSuite();

    await expect(
      h.call('chat:queued-list', {
        sessionId: BOT_SESSION,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toBeInstanceOf(RpcUserError);
    await expect(
      h.call('chat:queued-withdraw', {
        sessionId: BOT_SESSION,
        tabId: ORDINARY_TAB,
        clientMessageId: CLIENT_MSG_ID,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    await expect(
      h.call('chat:queued-steer', {
        sessionId: BOT_SESSION,
        tabId: ORDINARY_TAB,
        clientMessageId: CLIENT_MSG_ID,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    await expect(
      h.call('chat:carry-over-check', {
        sessionId: BOT_SESSION,
        workspacePath: '/ws',
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    await expect(
      h.call('chat:carry-over', {
        sessionId: BOT_SESSION,
        tabId: ORDINARY_TAB,
        workspacePath: '/ws',
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

    expect(h.followUpQueue.list).not.toHaveBeenCalled();
    expect(h.followUpQueue.withdraw).not.toHaveBeenCalled();
    expect(h.followUpQueue.steer).not.toHaveBeenCalled();
    expect(h.carryOver.check).not.toHaveBeenCalled();
    expect(h.carryOver.carryOver).not.toHaveBeenCalled();
  });

  it('allows reading history on bot sessions and normal chat on ordinary sessions', async () => {
    const h = buildSuite();

    await expect(
      h.call('chat:history-page', {
        sessionId: BOT_SESSION,
        cursor: '0',
      }),
    ).resolves.toMatchObject({ events: [] });
    expect(h.historyRead.readPage).toHaveBeenCalledTimes(1);

    await expect(
      h.call('chat:start', { tabId: ORDINARY_TAB, prompt: 'hi' }),
    ).resolves.toEqual({ success: true });
    await expect(
      h.call('chat:continue', {
        sessionId: ORDINARY_SESSION,
        tabId: ORDINARY_TAB,
        prompt: 'hi',
      }),
    ).resolves.toMatchObject({ success: true });
    await expect(
      h.call('chat:abort', {
        sessionId: ORDINARY_SESSION,
        tabId: ORDINARY_TAB,
      }),
    ).resolves.toEqual({ success: true });
  });

  it('P2: allows fresh chat:start with the caller tabId when link repository throws, while refusing existing metadata, known bot evidence, and uncertain resume', async () => {
    const LEGACY_TAB = '44444444-5555-4666-8777-888888888888';
    const h = buildSuite({
      runRepository: {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      },
      metadataStore: {
        get: jest.fn(async (id: string) => {
          if (id === BOT_SESSION) {
            return {
              sessionId: BOT_SESSION,
              botId: '99999999-aaaa-4bbb-8ccc-dddddddddddd',
              sessionKind: 'bot',
            } as SessionMetadata;
          }
          if (id === LEGACY_TAB) {
            return {
              sessionId: LEGACY_TAB,
              name: 'Legacy',
              workspaceId: '/ws',
              createdAt: 1,
              lastActiveAt: 2,
              totalCost: 0,
              totalTokens: { input: 0, output: 0 },
            } as SessionMetadata;
          }
          if (id === ORDINARY_SESSION) {
            return {
              sessionId: ORDINARY_SESSION,
              name: 'Ordinary',
              workspaceId: '/ws',
              createdAt: 1,
              lastActiveAt: 2,
              totalCost: 0,
              totalTokens: { input: 0, output: 0 },
              sessionKind: 'ordinary',
            } as SessionMetadata;
          }
          return null;
        }),
      } as unknown as Pick<SessionMetadataStore, 'get'>,
    });

    await expect(
      h.call('chat:start', { tabId: ORDINARY_TAB, prompt: 'hello' }),
    ).resolves.toEqual({ success: true });
    expect(h.session.startSession).toHaveBeenCalledTimes(1);
    expect(h.session.startSession).toHaveBeenCalledWith({
      tabId: ORDINARY_TAB,
      prompt: 'hello',
    });
    expect(h.logger.warn).toHaveBeenCalled();

    // Existing unmarked metadata on the tab is still refused during degraded bot-store failure.
    await expect(
      h.call('chat:start', { tabId: LEGACY_TAB, prompt: 'hello' }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    expect(h.session.startSession).toHaveBeenCalledTimes(1);

    // Follow-up on the created ordinary session succeeds once ordinary metadata exists.
    await expect(
      h.call('chat:continue', {
        sessionId: ORDINARY_SESSION,
        tabId: ORDINARY_TAB,
        prompt: 'follow up',
      }),
    ).resolves.toMatchObject({ success: true });

    // Known bot session evidence still refuses even on chat:start.
    await expect(
      h.call('chat:start', { tabId: BOT_SESSION, prompt: 'hijack' }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

    // Uncertain resume and continue keep failing closed.
    const UNCERTAIN_SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await expect(
      h.call('chat:resume', {
        sessionId: UNCERTAIN_SESSION,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    await expect(
      h.call('chat:continue', {
        sessionId: UNCERTAIN_SESSION,
        tabId: ORDINARY_TAB,
        prompt: 'follow up',
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    expect(h.session.resumeSession).not.toHaveBeenCalled();
    expect(h.session.continueSession).toHaveBeenCalledTimes(1);
  });

  it('P2: allows fresh chat:start with the caller tabId when provenance association throws separately, while keeping bot links and uncertain resume refused', async () => {
    const h = buildSuite({
      association: {
        get: jest.fn(() => {
          throw new Error('SQLITE_BUSY');
        }),
      },
    });

    await expect(
      h.call('chat:start', { tabId: ORDINARY_TAB, prompt: 'hello' }),
    ).resolves.toEqual({ success: true });
    expect(h.session.startSession).toHaveBeenCalledWith({
      tabId: ORDINARY_TAB,
      prompt: 'hello',
    });
    expect(h.logger.warn).toHaveBeenCalled();

    await expect(
      h.call('chat:start', { tabId: BOT_TAB, prompt: 'hijack' }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

    await expect(
      h.call('chat:resume', {
        sessionId: ORDINARY_SESSION,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    expect(h.session.resumeSession).not.toHaveBeenCalled();
  });

  it('U4: allows chat:abort on a starting ordinary tab (sessionId=A, tabId=A, null realSessionId) during bot-store outage while keeping bot/empty/replaced records and resume/continue refused', async () => {
    let liveRecordsForTab: Array<{
      tabId: string;
      realSessionId: string | null;
      abortController: AbortController;
      retired: boolean;
      config: { botId?: string };
    }> = [
      {
        tabId: ORDINARY_TAB,
        realSessionId: null,
        abortController: new AbortController(),
        retired: false,
        config: {},
      },
    ];
    let linkThrows = true;
    const assocThrows = true;
    let metaForTab: SessionMetadata | null = null;

    const h = buildSuite({
      runRepository: {
        findLinkBySession: jest.fn(() => {
          if (linkThrows) throw new Error('SQLITE_CORRUPT');
          return botLink();
        }),
      },
      association: {
        get: jest.fn(() => {
          if (assocThrows) throw new Error('SQLITE_BUSY');
          return null;
        }),
      },
      metadataStore: {
        get: jest.fn(async () => metaForTab),
      } as unknown as Pick<SessionMetadataStore, 'get'>,
      sessionLifecycle: {
        findMatches: jest.fn((id: string) =>
          id === ORDINARY_TAB ? (liveRecordsForTab as never) : [],
        ),
      },
    });

    // (1) Abort with sessionId=A, tabId=A, live ordinary starting record, stores throwing -> dispatched once
    await expect(
      h.call('chat:abort', {
        sessionId: ORDINARY_TAB,
        tabId: ORDINARY_TAB,
        source: 'tab-close',
      }),
    ).resolves.toEqual({ success: true });
    expect(h.session.abortSession).toHaveBeenCalledTimes(1);
    expect(h.session.abortSession).toHaveBeenCalledWith({
      sessionId: ORDINARY_TAB,
      tabId: ORDINARY_TAB,
      source: 'tab-close',
    });

    // (4) Resume and continue with the same pair during the outage stay refused
    await expect(
      h.call('chat:resume', {
        sessionId: ORDINARY_TAB,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    await expect(
      h.call('chat:continue', {
        sessionId: ORDINARY_TAB,
        tabId: ORDINARY_TAB,
        prompt: 'hi',
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    expect(h.session.resumeSession).not.toHaveBeenCalled();
    expect(h.session.continueSession).not.toHaveBeenCalled();

    // (2a) Live record is a bot record -> refused
    liveRecordsForTab = [
      {
        tabId: ORDINARY_TAB,
        realSessionId: null,
        abortController: new AbortController(),
        retired: false,
        config: { botId: BOT_TAB },
      },
    ];
    await expect(
      h.call('chat:abort', {
        sessionId: ORDINARY_TAB,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

    // (2b) Bot metadata exists -> refused
    liveRecordsForTab = [
      {
        tabId: ORDINARY_TAB,
        realSessionId: null,
        abortController: new AbortController(),
        retired: false,
        config: {},
      },
    ];
    metaForTab = {
      sessionId: ORDINARY_TAB,
      botId: BOT_TAB,
      sessionKind: 'bot',
    } as SessionMetadata;
    await expect(
      h.call('chat:abort', {
        sessionId: ORDINARY_TAB,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    metaForTab = null;

    // (2c) Link matches while association throws -> refused
    linkThrows = false;
    await expect(
      h.call('chat:abort', {
        sessionId: ORDINARY_TAB,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    linkThrows = true;

    // (3) No live record -> refused with BOT_POLICY_UNAVAILABLE
    liveRecordsForTab = [];
    await expect(
      h.call('chat:abort', {
        sessionId: ORDINARY_TAB,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

    // (5) Replaced / second live record for A -> refused
    liveRecordsForTab = [
      {
        tabId: ORDINARY_TAB,
        realSessionId: null,
        abortController: new AbortController(),
        retired: false,
        config: {},
      },
      {
        tabId: BOT_TAB,
        realSessionId: ORDINARY_TAB,
        abortController: new AbortController(),
        retired: false,
        config: {},
      },
    ];
    await expect(
      h.call('chat:abort', {
        sessionId: ORDINARY_TAB,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

    liveRecordsForTab = [
      {
        tabId: ORDINARY_TAB,
        realSessionId: ORDINARY_SESSION,
        abortController: new AbortController(),
        retired: false,
        config: {},
      },
    ];
    await expect(
      h.call('chat:abort', {
        sessionId: ORDINARY_TAB,
        tabId: ORDINARY_TAB,
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

    expect(h.session.abortSession).toHaveBeenCalledTimes(1);
  });
});
