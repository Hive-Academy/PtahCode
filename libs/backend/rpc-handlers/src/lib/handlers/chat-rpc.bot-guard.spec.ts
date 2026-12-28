import 'reflect-metadata';

jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    SESSION_SPAWNER: Symbol.for('SessionSpawner'),
  },
}));

import type { SdkPermissionHandler } from '@ptah-extension/agent-sdk';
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
    failure: null,
    createdAt: 1,
    endedAt: null,
  };
}

function buildSuite() {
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

  const runRepository: Pick<BotRunRepository, 'findLinkBySession'> = {
    findLinkBySession: jest.fn((id: string) =>
      id === BOT_SESSION || id === BOT_TAB ? botLink() : null,
    ),
  };
  const guard = new BotSessionOwnershipGuard(runRepository, null, null);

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
    guard,
  );
  handlers.register();

  const call = (method: string, params: unknown) => {
    const found = (rpc.registerMethod as jest.Mock).mock.calls.find(
      ([name]: [string]) => name === method,
    );
    if (!found) throw new Error(`Missing handler ${method}`);
    return (found[1] as (p: unknown) => Promise<unknown>)(params);
  };

  return { call, session, historyRead, carryOver, followUpQueue };
}

describe('ChatRpcHandlers — bot ownership guard', () => {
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
});
