import 'reflect-metadata';

jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    PARENT_SESSION_PURGE: Symbol.for('ParentSessionPurge'),
  },
}));

import type {
  JsonlReaderService,
  SdkAgentAdapter,
  SessionMetadataStore,
  SessionStatsReaderService,
  SessionTitleService,
  SessionTurnStateRegistry,
} from '@ptah-extension/agent-sdk';
import type { ParentSessionPurge } from '@ptah-extension/cli-agent-runtime';
import type {
  BotRunRepository,
  StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import type { SessionId } from '@ptah-extension/shared';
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
import type { TurnChangeSetStore } from '../chat/change-set/turn-change-set.store';
import type { ChatSessionService } from '../chat/session/chat-session.service';
import type { SessionMcpStatusRegistry } from '../chat/session/session-mcp-status.registry';
import { SessionRpcHandlers } from './session-rpc.handlers';

const BOT_SESSION = '66666666-7777-4888-8999-aaaaaaaaaaaa' as SessionId;
const ORDINARY_SESSION = '77777777-8888-4999-8aaa-bbbbbbbbbbbb' as SessionId;
const WORKSPACE = '/tmp/workspace';

function botLink(): StoredBotSessionLink {
  return {
    id: 'link-1',
    conversationId: 'conv-1',
    ordinal: 1,
    tabId: 'tab-bot',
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

  const metadataStore = {
    get: jest.fn(async (id: string) => ({
      sessionId: id,
      name: 'Session',
      workspaceId: WORKSPACE,
      createdAt: 1,
      lastActiveAt: 2,
      totalCost: 0,
      totalTokens: { input: 0, output: 0 },
    })),
    getForWorkspace: jest.fn().mockResolvedValue([]),
    delete: jest.fn().mockResolvedValue(undefined),
    rename: jest.fn().mockResolvedValue(undefined),
    getCliSessionsForRestore: jest.fn().mockResolvedValue([]),
    getAgentOutputPage: jest.fn(),
  } as unknown as jest.Mocked<SessionMetadataStore>;

  const sdkAdapter = {
    forkSession: jest
      .fn()
      .mockResolvedValue({ sessionId: '88888888-9999-4aaa-8bbb-cccccccccccc' }),
    rewindFiles: jest.fn().mockResolvedValue({
      canRewind: true,
      filesChanged: [],
      insertions: 0,
      deletions: 0,
    }),
    isSessionActive: jest.fn().mockReturnValue(true),
  } as unknown as jest.Mocked<SdkAgentAdapter>;

  const chatSession = {
    recordSessionStop: jest.fn(),
    gateSessionAccount: jest.fn().mockResolvedValue(undefined),
    ensureSessionActiveForRewind: jest
      .fn()
      .mockResolvedValue({ alreadyActive: true }),
  } as unknown as jest.Mocked<ChatSessionService>;

  const purge = {
    beginDelete: jest.fn().mockResolvedValue(undefined),
    markMetadataDeleted: jest.fn().mockResolvedValue(undefined),
    finishDelete: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<ParentSessionPurge>;

  const runRepository: Pick<BotRunRepository, 'findLinkBySession'> = {
    findLinkBySession: jest.fn((id: string) =>
      id === BOT_SESSION ? botLink() : null,
    ),
  };
  const guard = new BotSessionOwnershipGuard(runRepository, null, null);

  const handlers = new SessionRpcHandlers(
    logger as unknown as Logger,
    rpc as unknown as RpcHandler,
    metadataStore,
    {} as SessionStatsReaderService,
    sentry as unknown as SentryService,
    createMockWorkspaceProvider({ folders: [WORKSPACE] }),
    {} as never,
    {
      type: 'electron',
      extensionPath: '/tmp/ptah',
      globalStoragePath: '/tmp/storage',
      workspaceStoragePath: '/tmp/workspace',
    } as never,
    sdkAdapter,
    chatSession,
    { get: jest.fn() } as unknown as SessionTurnStateRegistry,
    {
      get: jest.fn().mockReturnValue(null),
    } as unknown as SessionMcpStatusRegistry,
    {} as SessionTitleService,
    {
      removeSession: jest.fn().mockResolvedValue(undefined),
    } as unknown as TurnChangeSetStore,
    {} as JsonlReaderService,
    purge,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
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

  return { call, metadataStore, sdkAdapter, chatSession, purge };
}

describe('SessionRpcHandlers — bot ownership guard', () => {
  it('refuses session:delete, session:forkSession, and session:rewindFiles for bot-owned sessions with BOT_SESSION_OWNED', async () => {
    const h = buildSuite();

    await expect(
      h.call('session:delete', { sessionId: BOT_SESSION }),
    ).rejects.toMatchObject({
      errorCode: 'BOT_SESSION_OWNED',
    });
    await expect(
      h.call('session:forkSession', { sessionId: BOT_SESSION }),
    ).rejects.toBeInstanceOf(RpcUserError);
    await expect(
      h.call('session:forkSession', { sessionId: BOT_SESSION }),
    ).rejects.toMatchObject({
      errorCode: 'BOT_SESSION_OWNED',
    });
    await expect(
      h.call('session:rewindFiles', {
        sessionId: BOT_SESSION,
        userMessageId: '11111111-2222-4333-8444-555555555555',
      }),
    ).rejects.toMatchObject({
      errorCode: 'BOT_SESSION_OWNED',
    });

    expect(h.purge.beginDelete).not.toHaveBeenCalled();
    expect(h.metadataStore.delete).not.toHaveBeenCalled();
    expect(h.sdkAdapter.forkSession).not.toHaveBeenCalled();
    expect(h.sdkAdapter.rewindFiles).not.toHaveBeenCalled();
  });

  it('allows session:load on bot sessions and normal mutations on ordinary sessions', async () => {
    const h = buildSuite();

    await expect(
      h.call('session:load', { sessionId: BOT_SESSION }),
    ).resolves.toMatchObject({
      sessionId: BOT_SESSION,
    });

    await expect(
      h.call('session:forkSession', { sessionId: ORDINARY_SESSION }),
    ).resolves.toMatchObject({
      newSessionId: '88888888-9999-4aaa-8bbb-cccccccccccc',
    });
  });
});
