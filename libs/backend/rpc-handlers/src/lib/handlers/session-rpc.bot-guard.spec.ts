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
import type { BotTombstoneReader } from '@ptah-extension/bots';
import type {
  BotRunRepository,
  StoredBotRun,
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
import { container as rootContainer, type InjectionToken } from 'tsyringe';
import {
  BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
  BotSessionOwnershipGuard,
} from '../bots/bot-session-ownership.guard';
import type { TurnChangeSetStore } from '../chat/change-set/turn-change-set.store';
import type { ChatSessionService } from '../chat/session/chat-session.service';
import type { SessionMcpStatusRegistry } from '../chat/session/session-mcp-status.registry';
import { SessionRpcHandlers } from './session-rpc.handlers';

const BOT_ID = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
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
    runtimeKey: null,
    runtimeSessionId: null,
    failure: null,
    createdAt: 1,
    endedAt: null,
  };
}

function buildSuite(options?: {
  tombstoned?: boolean;
  runState?: StoredBotRun['state'];
  sessionActive?: boolean;
  runRepository?: Pick<
    BotRunRepository,
    'findLinkBySession' | 'activeOrLatestRun'
  > | null;
  metadataMissing?: boolean;
}) {
  const rpc: MockRpcHandler = createMockRpcHandler();
  const sentry = createMockSentryService();
  const logger = createMockLogger();

  const metadataStore = {
    get: jest.fn(async (id: string) => {
      if (options?.metadataMissing) return null;
      return {
        sessionId: id,
        name: 'Session',
        workspaceId: WORKSPACE,
        createdAt: 1,
        lastActiveAt: 2,
        totalCost: 0,
        totalTokens: { input: 0, output: 0 },
        ...(id === BOT_SESSION
          ? { botId: BOT_ID, sessionKind: 'bot' as const }
          : { sessionKind: 'ordinary' as const }),
      };
    }),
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
    isSessionActive: jest.fn().mockReturnValue(options?.sessionActive ?? true),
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

  const runRepository: Pick<
    BotRunRepository,
    'findLinkBySession' | 'activeOrLatestRun'
  > | null =
    options && 'runRepository' in options
      ? (options.runRepository ?? null)
      : {
          findLinkBySession: jest.fn((id: string) =>
            id === BOT_SESSION ? botLink() : null,
          ),
          activeOrLatestRun: jest.fn(() => ({
            id: 'run-1',
            conversationId: 'conv-1',
            linkId: 'link-1',
            botId: BOT_ID,
            revision: 1,
            botName: 'Bot',
            sequence: 1,
            kind: 'message',
            trigger: 'manual',
            source: 'ui',
            state: options?.runState ?? 'completed',
            prompt: 'Hi',
            clientMessageId: 'msg-1',
            config: null,
            steersRunId: null,
            sessionId: BOT_SESSION,
            hostPid: null,
            hostStartedAt: null,
            inputTokens: null,
            outputTokens: null,
            costUsd: null,
            costSource: null,
            runtimeHandle: null,
            resultText: null,
            transcriptRef: null,
            error: null,
            queuedAt: 1,
            startedAt: 2,
            endedAt: 3,
          })),
        };
  const botRepository: BotTombstoneReader = {
    isTombstoned: jest.fn(() => options?.tombstoned ?? false),
  };
  const guard = new BotSessionOwnershipGuard(
    runRepository,
    null,
    metadataStore,
    botRepository,
    null,
  );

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
  it('fails resolution when the composition has no ownership guard', () => {
    const c = rootContainer.createChildContainer();
    const params = (Reflect.getOwnMetadata(
      'injectionTokens',
      SessionRpcHandlers,
    ) ?? {}) as Record<string, { token: InjectionToken }>;
    for (const { token } of Object.values(params)) {
      if (token === BOT_SESSION_OWNERSHIP_GUARD_TOKEN) continue;
      c.register(token, { useValue: {} });
    }
    const types = (Reflect.getMetadata(
      'design:paramtypes',
      SessionRpcHandlers,
    ) ?? []) as unknown[];
    types.forEach((type, index) => {
      if (!(String(index) in params) && typeof type === 'function') {
        c.register(type as InjectionToken, { useValue: {} });
      }
    });

    expect(() => c.resolve(SessionRpcHandlers)).toThrow(
      /PtahBotSessionOwnershipGuard/,
    );

    c.register(BOT_SESSION_OWNERSHIP_GUARD_TOKEN, {
      useValue: { assertNotBotOwned: jest.fn() },
    });
    expect(c.resolve(SessionRpcHandlers)).toBeInstanceOf(SessionRpcHandlers);
  });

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

  it('refuses session:rename for a bot-owned session with BOT_SESSION_OWNED', async () => {
    const h = buildSuite();

    await expect(
      h.call('session:rename', { sessionId: BOT_SESSION, name: 'Renamed' }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    expect(h.metadataStore.rename).not.toHaveBeenCalled();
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

  it('allows session:delete for an inactive session of a tombstoned bot, while keeping fork/rewind refused', async () => {
    const h = buildSuite({
      tombstoned: true,
      runState: 'completed',
      sessionActive: false,
    });

    await expect(
      h.call('session:forkSession', { sessionId: BOT_SESSION }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    await expect(
      h.call('session:rewindFiles', {
        sessionId: BOT_SESSION,
        userMessageId: '11111111-2222-4333-8444-555555555555',
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

    await expect(
      h.call('session:delete', { sessionId: BOT_SESSION }),
    ).resolves.toMatchObject({ success: true });
    expect(h.purge.beginDelete).toHaveBeenCalledWith(BOT_SESSION);
    expect(h.metadataStore.delete).toHaveBeenCalledWith(BOT_SESSION);
  });

  it('refuses session:delete for a tombstoned bot when the session is active or has a live run', async () => {
    const activeSdk = buildSuite({
      tombstoned: true,
      runState: 'completed',
      sessionActive: true,
    });
    await expect(
      activeSdk.call('session:delete', { sessionId: BOT_SESSION }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    expect(activeSdk.metadataStore.delete).not.toHaveBeenCalled();

    const liveRun = buildSuite({
      tombstoned: true,
      runState: 'running',
      sessionActive: false,
    });
    await expect(
      liveRun.call('session:delete', { sessionId: BOT_SESSION }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    expect(liveRun.metadataStore.delete).not.toHaveBeenCalled();
  });

  it('keeps session:delete refused for an archived (non-tombstoned) bot even when inactive', async () => {
    const archived = buildSuite({
      tombstoned: false,
      runState: 'completed',
      sessionActive: false,
    });
    await expect(
      archived.call('session:delete', { sessionId: BOT_SESSION }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    expect(archived.metadataStore.delete).not.toHaveBeenCalled();
  });

  it('P2: still refuses session:delete with BOT_POLICY_UNAVAILABLE when bot store throws for an uncertain session', async () => {
    const uncertain = buildSuite({
      metadataMissing: true,
      runRepository: {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
        activeOrLatestRun: jest.fn(() => null),
      },
    });
    await expect(
      uncertain.call('session:delete', { sessionId: ORDINARY_SESSION }),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    expect(uncertain.purge.beginDelete).not.toHaveBeenCalled();
    expect(uncertain.metadataStore.delete).not.toHaveBeenCalled();
  });
});
