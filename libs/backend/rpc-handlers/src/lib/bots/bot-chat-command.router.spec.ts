import 'reflect-metadata';
import { resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import * as ts from 'typescript';
import type {
  BotConversation,
  BotDefinitionV2,
  BotRun,
} from '@ptah-extension/shared';
import { RpcUserError } from '@ptah-extension/vscode-core';
import {
  BotConversationService,
  BotDomainError,
  type BotHostEvent,
  type BotSessionHostPort,
} from '@ptah-extension/bots';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  MIGRATIONS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  type BotConversationSnapshot,
  type SqliteDatabase,
  type StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import {
  BOT_CHAT_METHOD_CLASSES,
  BotChatCommandRouter,
  type BotChatConversationPort,
  type BotChatCommandRouterDependencies,
  type BotRoutedMethod,
  type BotRoutedParams,
} from './bot-chat-command.router';
import {
  BotSessionOwnershipGuard,
  type BotOwnershipInspection,
} from './bot-session-ownership.guard';
import type { GuardSource } from '../remote-access/rpc-caller-context';

const BOT_ID = '0b0b0b0b-1111-4222-8333-444444444444';
const CONVERSATION_ID = 'c0c0c0c0-1111-4222-8333-444444444444';
const LINK_ID = '1a1a1a1a-1111-4222-8333-444444444444';
const BOT_TAB = '11111111-2222-4333-8444-555555555555';
const BOT_SESSION = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const OTHER_TAB = '22222222-3333-4444-8555-666666666666';
const ORDINARY_SESSION = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
const RUN_ID = 'aaaaaaaa-1111-4222-8333-444444444444';
const QUEUED_RUN_ID = 'bbbbbbbb-1111-4222-8333-444444444444';
const CLIENT_MSG_ID = '33333333-4444-4555-8666-777777777777';
const WORKSPACE = '/workspace/project';

const DESKTOP: GuardSource = { kind: 'desktop' };
const REMOTE: GuardSource = { kind: 'remote', deviceId: 'd', clientId: 'c' };

function run(overrides: Partial<BotRun> = {}): BotRun {
  return {
    id: RUN_ID,
    sequence: 1,
    kind: 'message',
    source: 'ui',
    state: 'running',
    prompt: 'hello',
    botName: 'Helper',
    revision: 1,
    config: null,
    steersRunId: null,
    sessionId: BOT_SESSION,
    error: null,
    queuedAt: 1,
    startedAt: 2,
    endedAt: null,
    ...overrides,
  };
}

function conversation(
  overrides: Partial<BotConversation> = {},
): BotConversation {
  return {
    id: CONVERSATION_ID,
    botId: BOT_ID,
    botName: 'Helper',
    workspaceRoot: WORKSPACE,
    phase: 'working',
    currentRevision: 1,
    activeRun: run(),
    queued: [run({ id: QUEUED_RUN_ID, state: 'queued', prompt: 'later' })],
    activeLink: {
      id: LINK_ID,
      ordinal: 1,
      tabId: BOT_TAB,
      sessionId: BOT_SESSION,
      state: 'active',
      predecessorId: null,
      successorId: null,
      failure: null,
      createdAt: 1,
      endedAt: null,
    },
    rolloverPrompt: null,
    lastRolloverFailure: null,
    ...overrides,
  };
}

function botInspection(
  overrides: Partial<Extract<BotOwnershipInspection, { owned: true }>> = {},
): BotOwnershipInspection {
  return {
    owned: true,
    botId: BOT_ID,
    workspaceRoot: WORKSPACE,
    conversationId: CONVERSATION_ID,
    linkId: LINK_ID,
    linkTabId: BOT_TAB,
    linkKind: 'direct',
    lookupFailed: false,
    conflicting: false,
    ...overrides,
  };
}

function fakeConversation() {
  const current = conversation();
  return {
    message: jest.fn(async () => ({
      run: run({ id: QUEUED_RUN_ID, state: 'queued' }),
      conversation: current,
    })),
    stop: jest.fn(async () => ({
      stoppedRunId: RUN_ID,
      cancelled: current.queued,
      conversation: current,
    })),
    status: jest.fn(async () => ({ conversation: current })),
    rollover: jest.fn(async () => ({
      conversation: current,
      outcome: 'rolled-over' as const,
    })),
    withdraw: jest.fn(async () => ({ withdrawn: true, conversation: current })),
    promoteToSteer: jest.fn(async () => ({
      promoted: true,
      conversation: current,
    })),
  };
}

function setup(
  inspection: BotOwnershipInspection = botInspection(),
  options: Partial<
    Pick<
      BotChatCommandRouterDependencies,
      'source' | 'newId' | 'resolveConversation'
    >
  > = {},
) {
  const service = fakeConversation();
  const history = {
    readForResume: jest.fn(async () => ({
      events: [],
      stats: null,
      resolvedWorkspacePath: WORKSPACE,
    })),
  };
  const ownership = {
    inspectOwnership: jest.fn(async () => inspection),
    assertCanStartOrdinaryChat: jest.fn(async () => ({
      degradedFreshStart: false,
    })),
  };
  const logger = createMockLogger();
  const router = new BotChatCommandRouter({
    ownership,
    logger,
    resolveConversation: () => service as unknown as BotChatConversationPort,
    resolveHistory: () =>
      history as unknown as ReturnType<
        BotChatCommandRouterDependencies['resolveHistory']
      >,
    newId: () => CLIENT_MSG_ID,
    ...options,
  });
  return { router, service, history, ownership, logger };
}

const BOT_IDS = { sessionId: BOT_SESSION, tabId: BOT_TAB };
const ORDINARY_IDS = { sessionId: ORDINARY_SESSION, tabId: OTHER_TAB };

const ROUTED: { [M in BotRoutedMethod]?: BotRoutedParams[M] } = {
  'chat:continue': {
    sessionId: BOT_SESSION as never,
    tabId: BOT_TAB,
    prompt: 'hi',
    clientMessageId: CLIENT_MSG_ID,
  },
  'chat:resume': { sessionId: BOT_SESSION as never, tabId: BOT_TAB },
  'chat:abort': {
    sessionId: BOT_SESSION as never,
    tabId: BOT_TAB,
    source: 'stop-button',
  },
  'chat:queued-list': { sessionId: BOT_SESSION as never, tabId: BOT_TAB },
  'chat:queued-steer': {
    sessionId: BOT_SESSION as never,
    tabId: BOT_TAB,
    clientMessageId: QUEUED_RUN_ID,
  },
  'chat:queued-withdraw': {
    sessionId: BOT_SESSION as never,
    tabId: BOT_TAB,
    clientMessageId: QUEUED_RUN_ID,
  },
};
const ROUTED_METHODS = Object.keys(ROUTED) as BotRoutedMethod[];

function routeAny(
  router: BotChatCommandRouter,
  method: BotRoutedMethod,
  ids: { sessionId?: string; tabId?: string },
  params: unknown,
  source: GuardSource = DESKTOP,
) {
  return router.route(method, ids, params as never, source);
}

describe('BotChatCommandRouter — command table rows', () => {
  it.each(ROUTED_METHODS)(
    '%s on an ordinary session answers ordinary and calls no bot service',
    async (method) => {
      const { router, service } = setup({ owned: false, unverified: false });
      await expect(
        routeAny(router, method, ORDINARY_IDS, ROUTED[method]),
      ).resolves.toEqual({ kind: 'ordinary' });
      for (const fn of Object.values(service)) {
        expect(fn).not.toHaveBeenCalled();
      }
    },
  );

  it('chat:continue on a bot session queues a bot run and starts no turn by itself', async () => {
    const { router, service } = setup();
    const routed = await routeAny(
      router,
      'chat:continue',
      BOT_IDS,
      ROUTED['chat:continue'],
    );
    expect(service.message).toHaveBeenCalledWith(
      {
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        prompt: 'hi',
        clientMessageId: CLIENT_MSG_ID,
        mode: 'queue',
      },
      'ui',
      'tab',
    );
    expect(routed).toEqual({
      kind: 'handled',
      result: {
        success: true,
        sessionId: BOT_SESSION,
        queueState: 'queued',
        queuedMessageId: QUEUED_RUN_ID,
      },
    });
  });

  it('chat:continue refuses typed slash text on a bot session', async () => {
    const { router, service } = setup();
    await expect(
      routeAny(router, 'chat:continue', BOT_IDS, {
        ...ROUTED['chat:continue'],
        prompt: '/compact',
      }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    expect(service.message).not.toHaveBeenCalled();
    expect(service.rollover).not.toHaveBeenCalled();
  });

  it('chat:continue passes the chat files and images to the bot service', async () => {
    const { router, service } = setup();
    const image = { data: 'aGVsbG8=', mediaType: 'image/png' };
    await routeAny(router, 'chat:continue', BOT_IDS, {
      ...ROUTED['chat:continue'],
      files: ['/workspace/project/a.ts'],
      images: [image],
    });
    expect(service.message).toHaveBeenCalledWith(
      {
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        prompt: 'hi',
        clientMessageId: CLIENT_MSG_ID,
        mode: 'queue',
        files: ['/workspace/project/a.ts'],
        images: [image],
      },
      'ui',
      'tab',
    );
  });

  it('chat:continue records a voice send with channel voice', async () => {
    const { router, service } = setup();
    await routeAny(router, 'chat:continue', BOT_IDS, {
      ...ROUTED['chat:continue'],
      voice: true,
    });
    expect(service.message).toHaveBeenCalledWith(
      expect.not.objectContaining({ voice: expect.anything() }),
      'ui',
      'voice',
    );
  });

  it.each([
    [undefined, false, 'ui', 'tab'],
    [undefined, true, 'ui', 'voice'],
    ['ui', false, 'ui', 'tab'],
    ['ui', true, 'ui', 'voice'],
    ['cli', false, 'cli', 'cli'],
    ['cli', true, 'cli', 'cli'],
  ] as const)(
    'chat:continue with host source %s (voice=%s) records source %s and channel %s',
    async (source, voice, expectedSource, expectedChannel) => {
      const { router, service } = setup(
        botInspection(),
        source === undefined ? {} : { source },
      );
      await routeAny(router, 'chat:continue', BOT_IDS, {
        ...ROUTED['chat:continue'],
        ...(voice ? { voice: true } : {}),
      });
      expect(service.message).toHaveBeenCalledTimes(1);
      expect(service.message).toHaveBeenCalledWith(
        expect.objectContaining({ botId: BOT_ID, mode: 'queue' }),
        expectedSource,
        expectedChannel,
      );
    },
  );

  it('chat:continue with attachments from a remote caller stays refused', async () => {
    const { router, service } = setup();
    await expect(
      routeAny(
        router,
        'chat:continue',
        BOT_IDS,
        { ...ROUTED['chat:continue'], files: ['/workspace/project/a.ts'] },
        REMOTE,
      ),
    ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    expect(service.message).not.toHaveBeenCalled();
  });

  it('chat:continue maps /rollover to the bot rollover', async () => {
    const { router, service } = setup();
    await expect(
      routeAny(router, 'chat:continue', BOT_IDS, {
        ...ROUTED['chat:continue'],
        prompt: ' /rollover ',
      }),
    ).resolves.toMatchObject({ kind: 'handled', result: { success: true } });
    expect(service.rollover).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(service.message).not.toHaveBeenCalled();
  });

  it('chat:start with a bot tab id is refused; an ordinary tab is ordinary', async () => {
    const { router, ownership } = setup();
    ownership.assertCanStartOrdinaryChat.mockRejectedValueOnce(
      new RpcUserError('owned', 'BOT_SESSION_OWNED'),
    );
    await expect(
      routeAny(router, 'chat:start', { tabId: BOT_TAB }, { tabId: BOT_TAB }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    await expect(
      routeAny(
        router,
        'chat:start',
        { tabId: OTHER_TAB },
        { tabId: OTHER_TAB },
      ),
    ).resolves.toEqual({ kind: 'ordinary' });
  });

  it('chat:resume reads the active link history with no activation', async () => {
    const { router, service, history } = setup();
    const routed = await routeAny(router, 'chat:resume', BOT_IDS, {
      ...ROUTED['chat:resume'],
      activate: true,
    });
    expect(service.status).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(history.readForResume).toHaveBeenCalledWith(BOT_SESSION, {
      includeBlockOwners: false,
    });
    expect(routed).toEqual({
      kind: 'handled',
      result: {
        success: true,
        sessionId: BOT_SESSION,
        events: [],
        stats: null,
        activated: false,
      },
    });
    expect(service.message).not.toHaveBeenCalled();
  });

  it('chat:resume on a link with no session yet answers an empty history', async () => {
    const { router, service, history } = setup();
    service.status.mockResolvedValueOnce({
      conversation: conversation({
        activeLink: { ...conversation().activeLink!, sessionId: null },
      }),
    });
    await expect(
      routeAny(router, 'chat:resume', BOT_IDS, ROUTED['chat:resume']),
    ).resolves.toEqual({
      kind: 'handled',
      result: { success: true, events: [], stats: null, activated: false },
    });
    expect(history.readForResume).not.toHaveBeenCalled();
  });

  it('chat:abort from the stop button stops the bot run', async () => {
    const { router, service } = setup();
    await expect(
      routeAny(router, 'chat:abort', BOT_IDS, ROUTED['chat:abort']),
    ).resolves.toEqual({ kind: 'handled', result: { success: true } });
    expect(service.stop).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
  });

  it.each(['tab-close', 'tab-reset'] as const)(
    'chat:abort with %s is a no-op release that keeps the queue',
    async (source) => {
      const { router, service } = setup();
      await expect(
        routeAny(router, 'chat:abort', BOT_IDS, {
          sessionId: BOT_SESSION,
          tabId: BOT_TAB,
          source,
        }),
      ).resolves.toEqual({ kind: 'handled', result: { success: true } });
      expect(service.stop).not.toHaveBeenCalled();
      expect(service.withdraw).not.toHaveBeenCalled();
    },
  );

  it.each([
    'carry-over',
    'workspace-remove',
    'apps-stop',
    'apps-reset',
    'command-center',
    'worker',
    undefined,
  ] as const)(
    'chat:abort from source %s on a bot session is refused, never a stop',
    async (source) => {
      const { router, service } = setup();
      await expect(
        routeAny(router, 'chat:abort', BOT_IDS, {
          sessionId: BOT_SESSION,
          tabId: BOT_TAB,
          ...(source ? { source } : {}),
        }),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
      expect(service.stop).not.toHaveBeenCalled();
    },
  );

  it('chat:queued-list lists the queued bot runs by run id', async () => {
    const { router } = setup();
    await expect(
      routeAny(router, 'chat:queued-list', BOT_IDS, ROUTED['chat:queued-list']),
    ).resolves.toEqual({
      kind: 'handled',
      result: {
        items: [{ clientMessageId: QUEUED_RUN_ID, content: 'later' }],
      },
    });
  });

  it('chat:queued-steer promotes the queued run to steer', async () => {
    const { router, service } = setup();
    await expect(
      routeAny(
        router,
        'chat:queued-steer',
        BOT_IDS,
        ROUTED['chat:queued-steer'],
      ),
    ).resolves.toEqual({ kind: 'handled', result: { ok: true } });
    expect(service.promoteToSteer).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      runId: QUEUED_RUN_ID,
    });
    service.promoteToSteer.mockResolvedValueOnce({
      promoted: false,
      conversation: conversation(),
    });
    await expect(
      routeAny(
        router,
        'chat:queued-steer',
        BOT_IDS,
        ROUTED['chat:queued-steer'],
      ),
    ).resolves.toEqual({
      kind: 'handled',
      result: { ok: false, code: 'NOT_QUEUED' },
    });
  });

  it('chat:queued-withdraw withdraws the queued run', async () => {
    const { router, service } = setup();
    await expect(
      routeAny(
        router,
        'chat:queued-withdraw',
        BOT_IDS,
        ROUTED['chat:queued-withdraw'],
      ),
    ).resolves.toEqual({ kind: 'handled', result: { withdrawn: true } });
    expect(service.withdraw).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      runId: QUEUED_RUN_ID,
    });
  });

  it.each(['chat:queued-steer', 'chat:queued-withdraw'] as const)(
    '%s without a run id is refused with BOT_RUN_REQUIRED',
    async (method) => {
      const { router, service } = setup();
      await expect(
        routeAny(router, method, BOT_IDS, {
          sessionId: BOT_SESSION,
          tabId: BOT_TAB,
          clientMessageId: 'held-1',
        }),
      ).rejects.toMatchObject({ errorCode: 'BOT_RUN_REQUIRED' });
      expect(service.withdraw).not.toHaveBeenCalled();
      expect(service.promoteToSteer).not.toHaveBeenCalled();
    },
  );

  it.each(['chat:carry-over', 'chat:carry-over-check'] as const)(
    '%s is refused on a bot session and ordinary otherwise',
    async (method) => {
      const bot = setup();
      await expect(
        routeAny(bot.router, method, BOT_IDS, { sessionId: BOT_SESSION }),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
      const ordinary = setup({ owned: false, unverified: false });
      await expect(
        routeAny(ordinary.router, method, ORDINARY_IDS, {
          sessionId: ORDINARY_SESSION,
        }),
      ).resolves.toEqual({ kind: 'ordinary' });
    },
  );

  it.each(ROUTED_METHODS)(
    '%s from another tab than the link tab is refused',
    async (method) => {
      const { router, service } = setup();
      await expect(
        routeAny(
          router,
          method,
          { sessionId: BOT_SESSION, tabId: OTHER_TAB },
          { ...ROUTED[method], tabId: OTHER_TAB },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
      for (const fn of Object.values(service)) {
        expect(fn).not.toHaveBeenCalled();
      }
    },
  );
});

describe('BotChatCommandRouter — remote source', () => {
  it.each(ROUTED_METHODS)(
    'refuses %s on a bot session from a remote source',
    async (method) => {
      const { router, service } = setup();
      await expect(
        routeAny(router, method, BOT_IDS, ROUTED[method], REMOTE),
      ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
      for (const fn of Object.values(service)) {
        expect(fn).not.toHaveBeenCalled();
      }
    },
  );

  it.each(ROUTED_METHODS)(
    'keeps %s ordinary for an ordinary session from a remote source',
    async (method) => {
      const { router } = setup({ owned: false, unverified: false });
      await expect(
        routeAny(router, method, ORDINARY_IDS, ROUTED[method], REMOTE),
      ).resolves.toEqual({ kind: 'ordinary' });
    },
  );
});

describe('BotChatCommandRouter — delegation links', () => {
  it.each([
    ['chat:continue'],
    ['chat:abort'],
    ['chat:queued-steer'],
    ['chat:queued-withdraw'],
  ] as const)('refuses the write %s', async (method) => {
    const { router, service } = setup(
      botInspection({ linkKind: 'delegation' }),
    );
    await expect(
      routeAny(router, method, BOT_IDS, ROUTED[method]),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    for (const fn of Object.values(service)) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('refuses /rollover on a delegation link', async () => {
    const { router, service } = setup(
      botInspection({ linkKind: 'delegation' }),
    );
    await expect(
      routeAny(router, 'chat:continue', BOT_IDS, {
        ...ROUTED['chat:continue'],
        prompt: '/rollover',
      }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    expect(service.rollover).not.toHaveBeenCalled();
  });

  it.each([['chat:resume'], ['chat:queued-list']] as const)(
    'refuses the read %s, which would return the direct conversation',
    async (method) => {
      const { router, service } = setup(
        botInspection({ linkKind: 'delegation' }),
      );
      await expect(
        routeAny(router, method, BOT_IDS, ROUTED[method]),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
      expect(service.status).not.toHaveBeenCalled();
    },
  );
});

describe('BotChatCommandRouter — fail closed', () => {
  it.each(ROUTED_METHODS)(
    'refuses %s with BOT_POLICY_UNAVAILABLE when ownership is unverified',
    async (method) => {
      const { router } = setup({ owned: false, unverified: true });
      await expect(
        routeAny(router, method, ORDINARY_IDS, ROUTED[method]),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    },
  );

  it.each(['botId', 'workspaceRoot', 'conversationId'] as const)(
    'refuses a bot session whose %s cannot be read',
    async (field) => {
      const { router, service } = setup(
        botInspection({ [field]: undefined, lookupFailed: true }),
      );
      await expect(
        routeAny(router, 'chat:continue', BOT_IDS, ROUTED['chat:continue']),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
      expect(service.message).not.toHaveBeenCalled();
    },
  );

  it('refuses a conflicting identity and bot evidence without a link', async () => {
    for (const inspection of [
      botInspection({ conflicting: true }),
      botInspection({ linkKind: 'unknown', conversationId: undefined }),
    ]) {
      const { router, service } = setup(inspection);
      await expect(
        routeAny(router, 'chat:continue', BOT_IDS, ROUTED['chat:continue']),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
      expect(service.message).not.toHaveBeenCalled();
    }
  });
});

/** A bot run store with one direct link, as `bots:open` leaves it. */
function linkStore(
  overrides: {
    findLinkBySession?: (id: string) => StoredBotSessionLink | null;
    findConversationById?: (id: string) => BotConversationSnapshot | null;
  } = {},
) {
  const link: StoredBotSessionLink = {
    ...conversation().activeLink!,
    sessionId: null,
    conversationId: CONVERSATION_ID,
    handoffSummary: null,
    runtimeKey: null,
    runtimeSessionId: null,
  };
  return {
    findLinkBySession: jest.fn(
      overrides.findLinkBySession ??
        ((id: string) => (id === BOT_TAB ? link : null)),
    ),
    findConversationById: jest.fn(
      overrides.findConversationById ??
        ((id: string) =>
          id === CONVERSATION_ID
            ? ({
                conversation: {
                  id: CONVERSATION_ID,
                  botId: BOT_ID,
                  workspaceRoot: WORKSPACE,
                },
                activeLink: link,
                candidateLink: null,
                activeRun: null,
                queued: [],
              } as unknown as BotConversationSnapshot)
            : null),
    ),
  };
}

function realRouter(
  store: ReturnType<typeof linkStore> | Record<string, unknown>,
  extra: {
    association?: unknown;
    metadataStore?: unknown;
  } = {},
) {
  const guard = new BotSessionOwnershipGuard(
    store as never,
    (extra.association ?? null) as never,
    (extra.metadataStore ?? null) as never,
    null,
    null,
  );
  const service = fakeConversation();
  const router = new BotChatCommandRouter({
    ownership: guard,
    logger: createMockLogger(),
    resolveConversation: () => service as unknown as BotChatConversationPort,
    resolveHistory: () =>
      ({
        readForResume: jest.fn(async () => ({ events: [], stats: null })),
      }) as never,
    newId: () => CLIENT_MSG_ID,
  });
  return { router, service };
}

describe('BotChatCommandRouter — real ownership guard', () => {
  it('bots:open then chat:start with that tab id is refused', async () => {
    const { router } = realRouter(linkStore());
    await expect(
      routeAny(router, 'chat:start', { tabId: BOT_TAB }, { tabId: BOT_TAB }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
  });

  it('a send in a fresh bots:open tab goes to the bot run queue', async () => {
    const { router, service } = realRouter(linkStore());
    await expect(
      routeAny(
        router,
        'chat:continue',
        { sessionId: BOT_TAB, tabId: BOT_TAB },
        { ...ROUTED['chat:continue'], sessionId: BOT_TAB },
      ),
    ).resolves.toMatchObject({ kind: 'handled' });
    expect(service.message).toHaveBeenCalledWith(
      expect.objectContaining({ botId: BOT_ID, workspaceRoot: WORKSPACE }),
      'ui',
      'tab',
    );
  });

  it('fails closed when the conversation lookup is missing on a run-less link', async () => {
    const store = linkStore();
    const { router, service } = realRouter({
      findLinkBySession: store.findLinkBySession,
    });
    await expect(
      routeAny(
        router,
        'chat:continue',
        { sessionId: BOT_TAB, tabId: BOT_TAB },
        ROUTED['chat:continue'],
      ),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    expect(service.message).not.toHaveBeenCalled();
  });

  it('fails closed when the conversation lookup throws', async () => {
    const { router, service } = realRouter(
      linkStore({
        findConversationById: () => {
          throw new Error('db down');
        },
      }),
    );
    await expect(
      routeAny(
        router,
        'chat:continue',
        { sessionId: BOT_TAB, tabId: BOT_TAB },
        ROUTED['chat:continue'],
      ),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    expect(service.message).not.toHaveBeenCalled();
  });

  it('fails closed when the link store throws on an unproven id', async () => {
    const { router } = realRouter(
      linkStore({
        findLinkBySession: () => {
          throw new Error('db down');
        },
      }),
    );
    for (const method of ROUTED_METHODS) {
      await expect(
        routeAny(router, method, BOT_IDS, ROUTED[method]),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    }
  });

  it('fails closed when the association store throws on an unproven id', async () => {
    const { router } = realRouter(
      linkStore({ findLinkBySession: () => null }),
      {
        association: {
          get: () => {
            throw new Error('db down');
          },
        },
      },
    );
    await expect(
      routeAny(router, 'chat:continue', BOT_IDS, ROUTED['chat:continue']),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
  });

  it('fails closed when the metadata store throws on an unproven id', async () => {
    const { router } = realRouter(
      linkStore({ findLinkBySession: () => null }),
      {
        metadataStore: {
          get: async () => {
            throw new Error('db down');
          },
        },
      },
    );
    await expect(
      routeAny(router, 'chat:resume', BOT_IDS, ROUTED['chat:resume']),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
  });

  it('keeps an ordinary session ordinary when every store answers', async () => {
    const { router } = realRouter(linkStore());
    for (const method of ROUTED_METHODS) {
      await expect(
        routeAny(router, method, ORDINARY_IDS, ROUTED[method]),
      ).resolves.toEqual({ kind: 'ordinary' });
    }
  });
});

/**
 * Reads the shared RPC registry with the TypeScript checker and returns every
 * method whose params type has a `sessionId` or `tabId` property.
 */
function sessionScopedMethodsFromRegistry(): string[] {
  const root = resolve(__dirname, '../../../../../..');
  const file = resolve(root, 'libs/shared/src/lib/types/rpc.types.ts');
  const base = ts.readConfigFile(
    resolve(root, 'tsconfig.base.json'),
    ts.sys.readFile,
  );
  const parsed = ts.parseJsonConfigFileContent(
    {
      compilerOptions: {
        ...(base.config?.compilerOptions ?? {}),
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
    },
    ts.sys,
    root,
  );
  const program = ts.createProgram([file], parsed.options);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  let registry: ts.InterfaceDeclaration | undefined;
  source?.forEachChild((node) => {
    if (
      ts.isInterfaceDeclaration(node) &&
      node.name.text === 'RpcMethodRegistry'
    ) {
      registry = node;
    }
  });
  if (!registry) throw new Error('RpcMethodRegistry not found');
  const declaration = registry;
  const methods: string[] = [];
  for (const entry of checker.getPropertiesOfType(
    checker.getTypeAtLocation(declaration.name),
  )) {
    const params = checker
      .getTypeOfSymbolAtLocation(entry, declaration)
      .getProperty('params');
    if (!params) continue;
    const type = checker.getTypeOfSymbolAtLocation(params, declaration);
    const parts = type.isUnion() ? type.types : [type];
    if (
      parts.some(
        (part) => part.getProperty('sessionId') || part.getProperty('tabId'),
      )
    ) {
      methods.push(entry.name);
    }
  }
  return methods.sort();
}

describe('BOT_CHAT_METHOD_CLASSES', () => {
  it('classifies every registered RPC method that takes a session or tab id', () => {
    const scoped = sessionScopedMethodsFromRegistry();
    // The registry must resolve; an empty list would mean a broken read.
    expect(scoped.length).toBeGreaterThan(30);
    const classified = Object.keys(BOT_CHAT_METHOD_CLASSES).sort();
    const missing = scoped.filter((method) => !classified.includes(method));
    const stale = classified.filter((method) => !scoped.includes(method));
    expect({ missing, stale }).toEqual({ missing: [], stale: [] });
    for (const value of Object.values(BOT_CHAT_METHOD_CLASSES)) {
      expect(['routed', 'read', 'refused', 'unchanged', 'no-op']).toContain(
        value,
      );
    }
  });

  it('classes the routed and refused rows of the command table', () => {
    for (const method of ROUTED_METHODS) {
      expect(
        BOT_CHAT_METHOD_CLASSES[method as keyof typeof BOT_CHAT_METHOD_CLASSES],
      ).toBe('routed');
    }
    for (const method of [
      'chat:start',
      'chat:carry-over',
      'chat:carry-over-check',
      'session:forkSession',
      'session:rewindFiles',
      'session:rename',
      'config:model-switch',
      'config:autopilot-toggle',
      'peerSession:send',
      'subagent:background',
    ] as const) {
      expect(BOT_CHAT_METHOD_CLASSES[method]).toBe('refused');
    }
    expect(BOT_CHAT_METHOD_CLASSES['session:delete']).toBe('unchanged');
    expect(BOT_CHAT_METHOD_CLASSES['chat:history-page']).toBe('read');
  });
});

describe('BotChatCommandRouter — review fixes', () => {
  it.each([
    ['failed', null, 'PROVIDER_SESSION_RUNTIME_FAILED'],
    ['failed', 'PROVIDER_SESSION_UNAVAILABLE', 'PROVIDER_SESSION_UNAVAILABLE'],
    [
      'failed',
      'raw reason at /home/user/secret',
      'PROVIDER_SESSION_RUNTIME_FAILED',
    ],
    ['stopped', null, 'SESSION_ENDED'],
    ['cancelled', null, 'SESSION_ENDED'],
    ['interrupted', 'SESSION_ENDED', 'SESSION_ENDED'],
  ] as const)(
    'chat:continue answers a failure when the run ended %s (%s) at dispatch',
    async (state, error, errorCode) => {
      const { router, service } = setup();
      service.message.mockResolvedValueOnce({
        run: run({ id: QUEUED_RUN_ID, state, error }),
        conversation: conversation(),
      });
      const routed = await routeAny(
        router,
        'chat:continue',
        BOT_IDS,
        ROUTED['chat:continue'],
      );
      expect(routed).toEqual({
        kind: 'handled',
        result: {
          success: false,
          sessionId: BOT_SESSION,
          error: 'The bot message did not complete.',
          errorCode,
        },
      });
    },
  );

  it('chat:continue answers admitted for a run that started', async () => {
    const { router, service } = setup();
    service.message.mockResolvedValueOnce({
      run: run({ id: QUEUED_RUN_ID, state: 'running' }),
      conversation: conversation(),
    });
    await expect(
      routeAny(router, 'chat:continue', BOT_IDS, ROUTED['chat:continue']),
    ).resolves.toEqual({
      kind: 'handled',
      result: { success: true, sessionId: BOT_SESSION, queueState: 'admitted' },
    });
  });

  it('logs an unknown error by reference and throws a fixed RpcUserError', async () => {
    const { router, history, logger } = setup();
    history.readForResume.mockRejectedValueOnce(
      new Error('ENOENT: /home/user/.claude/projects/secret.jsonl'),
    );
    const result = routeAny(
      router,
      'chat:resume',
      BOT_IDS,
      ROUTED['chat:resume'],
    );
    await expect(result).rejects.toBeInstanceOf(RpcUserError);
    await expect(result).rejects.toMatchObject({
      message: 'Bot request failed.',
      errorCode: 'PERSISTENCE_UNAVAILABLE',
    });
    expect(logger.error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(jest.mocked(logger.error).mock.calls);
    expect(logged).not.toContain('/home/user');
    expect(logged).not.toContain(BOT_SESSION);
    expect(logged).toContain('chat:resume');
  });

  it('keeps the RpcUserError and BotDomainError mapping', async () => {
    const { router, service, logger } = setup();
    service.withdraw.mockRejectedValueOnce(
      new BotDomainError('PERSISTENCE_UNAVAILABLE', 'disk at /home/user'),
    );
    await expect(
      routeAny(
        router,
        'chat:queued-withdraw',
        BOT_IDS,
        ROUTED['chat:queued-withdraw'],
      ),
    ).rejects.toMatchObject({
      message: 'Bot storage is unavailable.',
      errorCode: 'PERSISTENCE_UNAVAILABLE',
    });
    service.withdraw.mockRejectedValueOnce(
      new RpcUserError('Kept as is.', 'INVALID_PARAMS'),
    );
    await expect(
      routeAny(
        router,
        'chat:queued-withdraw',
        BOT_IDS,
        ROUTED['chat:queued-withdraw'],
      ),
    ).rejects.toMatchObject({
      message: 'Kept as is.',
      errorCode: 'INVALID_PARAMS',
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('chat:queued-list receipt compares the client message id of the run', async () => {
    const { router, service } = setup();
    service.status.mockResolvedValue({
      conversation: conversation({
        queued: [
          run({
            id: QUEUED_RUN_ID,
            state: 'queued',
            prompt: 'later',
            clientMessageId: CLIENT_MSG_ID,
          }),
        ],
      }),
    });
    await expect(
      routeAny(router, 'chat:queued-list', BOT_IDS, {
        ...ROUTED['chat:queued-list'],
        clientMessageId: CLIENT_MSG_ID,
      }),
    ).resolves.toEqual({
      kind: 'handled',
      result: { items: [], receipt: 'queued' },
    });
    await expect(
      routeAny(router, 'chat:queued-list', BOT_IDS, {
        ...ROUTED['chat:queued-list'],
        clientMessageId: QUEUED_RUN_ID,
      }),
    ).resolves.toEqual({ kind: 'handled', result: { items: [] } });
  });
});

describe('BotChatCommandRouter — link state', () => {
  /** The stale tab's link after a rollover moved the conversation on. */
  function staleStore(state: StoredBotSessionLink['state']) {
    const stale: StoredBotSessionLink = {
      id: LINK_ID,
      conversationId: CONVERSATION_ID,
      ordinal: 1,
      tabId: BOT_TAB,
      sessionId: BOT_SESSION,
      state,
      predecessorId: null,
      successorId: null,
      handoffSummary: null,
      runtimeKey: null,
      runtimeSessionId: null,
      failure: null,
      createdAt: 1,
      endedAt: null,
    };
    return linkStore({
      findLinkBySession: (id: string) =>
        id === BOT_TAB || id === BOT_SESSION ? stale : null,
    });
  }

  const DRIVING = [
    'chat:continue',
    'chat:abort',
    'chat:queued-steer',
    'chat:queued-withdraw',
    'chat:resume',
    'chat:queued-list',
  ] as const;

  describe.each(['superseded', 'failed', 'candidate'] as const)(
    'a %s link',
    (state) => {
      it.each(DRIVING)('refuses %s from its tab', async (method) => {
        const { router, service } = realRouter(staleStore(state));
        await expect(
          routeAny(router, method, BOT_IDS, ROUTED[method]),
        ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
        for (const fn of Object.values(service)) {
          expect(fn).not.toHaveBeenCalled();
        }
      });

      it.each(['tab-close', 'tab-reset'] as const)(
        'releases the tab on a %s abort and leaves the bot alone',
        async (source) => {
          const { router, service } = realRouter(staleStore(state));
          await expect(
            routeAny(router, 'chat:abort', BOT_IDS, {
              ...ROUTED['chat:abort'],
              source,
            }),
          ).resolves.toEqual({ kind: 'handled', result: { success: true } });
          for (const fn of Object.values(service)) {
            expect(fn).not.toHaveBeenCalled();
          }
        },
      );

      it.each(['stop-button', 'carry-over', undefined] as const)(
        'still refuses a %s abort',
        async (source) => {
          const { router, service } = realRouter(staleStore(state));
          await expect(
            routeAny(router, 'chat:abort', BOT_IDS, {
              ...ROUTED['chat:abort'],
              source,
            }),
          ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
          expect(service.stop).not.toHaveBeenCalled();
        },
      );

      it('still refuses a remote or conflicting tab release', async () => {
        const remote = realRouter(staleStore(state));
        await expect(
          routeAny(
            remote.router,
            'chat:abort',
            BOT_IDS,
            { ...ROUTED['chat:abort'], source: 'tab-close' },
            REMOTE,
          ),
        ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
        const conflicting = setup(
          botInspection({ linkKind: 'unknown', conflicting: true }),
        );
        await expect(
          routeAny(conflicting.router, 'chat:abort', BOT_IDS, {
            ...ROUTED['chat:abort'],
            source: 'tab-close',
          }),
        ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
        expect(remote.service.stop).not.toHaveBeenCalled();
        expect(conflicting.service.stop).not.toHaveBeenCalled();
      });

      it('stays bot owned for chat:start', async () => {
        const { router } = realRouter(staleStore(state));
        await expect(
          routeAny(
            router,
            'chat:start',
            { tabId: BOT_TAB },
            { tabId: BOT_TAB },
          ),
        ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
      });
    },
  );

  it.each(DRIVING)('routes %s on an active link', async (method) => {
    const { router } = realRouter(staleStore('active'));
    await expect(
      routeAny(router, method, BOT_IDS, ROUTED[method]),
    ).resolves.toMatchObject({ kind: 'handled' });
  });
});

describe('BotChatCommandRouter — queued item ids', () => {
  const OTHER_RUN_ID = 'cccccccc-1111-4222-8333-444444444444';
  const OTHER_CLIENT_ID = '44444444-5555-4666-8777-888888888888';

  function queuedSetup() {
    const fixture = setup();
    fixture.service.status.mockResolvedValue({
      conversation: conversation({
        queued: [
          run({
            id: QUEUED_RUN_ID,
            state: 'queued',
            prompt: 'later',
            clientMessageId: CLIENT_MSG_ID,
          }),
        ],
      }),
    });
    return fixture;
  }

  const TARGET = { botId: BOT_ID, workspaceRoot: WORKSPACE };

  it('withdraws by the original client message id of the chat queue', async () => {
    const { router, service } = queuedSetup();
    await expect(
      routeAny(router, 'chat:queued-withdraw', BOT_IDS, {
        ...ROUTED['chat:queued-withdraw'],
        clientMessageId: CLIENT_MSG_ID,
      }),
    ).resolves.toEqual({ kind: 'handled', result: { withdrawn: true } });
    expect(service.status).toHaveBeenCalledWith(TARGET);
    expect(service.withdraw).toHaveBeenCalledWith({
      ...TARGET,
      runId: QUEUED_RUN_ID,
    });
  });

  it('withdraws and promotes a queued send with attachments by its chat message id', async () => {
    const { router, service } = queuedSetup();
    service.message.mockResolvedValueOnce({
      run: run({
        id: QUEUED_RUN_ID,
        state: 'queued',
        prompt: 'later',
        clientMessageId: CLIENT_MSG_ID,
      }),
      conversation: conversation(),
    });
    await expect(
      routeAny(router, 'chat:continue', BOT_IDS, {
        ...ROUTED['chat:continue'],
        files: ['/workspace/project/a.ts'],
        images: [{ data: 'aGVsbG8=', mediaType: 'image/png' }],
      }),
    ).resolves.toMatchObject({
      kind: 'handled',
      result: { queueState: 'queued', queuedMessageId: QUEUED_RUN_ID },
    });
    expect(service.message).toHaveBeenCalledWith(
      expect.objectContaining({
        clientMessageId: CLIENT_MSG_ID,
        files: ['/workspace/project/a.ts'],
        images: [{ data: 'aGVsbG8=', mediaType: 'image/png' }],
      }),
      'ui',
      'tab',
    );
    for (const method of [
      'chat:queued-steer',
      'chat:queued-withdraw',
    ] as const) {
      await routeAny(router, method, BOT_IDS, {
        ...ROUTED[method],
        clientMessageId: CLIENT_MSG_ID,
      });
    }
    expect(service.promoteToSteer).toHaveBeenCalledWith({
      ...TARGET,
      runId: QUEUED_RUN_ID,
    });
    expect(service.withdraw).toHaveBeenCalledWith({
      ...TARGET,
      runId: QUEUED_RUN_ID,
    });
  });

  it('promotes by the original client message id of the chat queue', async () => {
    const { router, service } = queuedSetup();
    await expect(
      routeAny(router, 'chat:queued-steer', BOT_IDS, {
        ...ROUTED['chat:queued-steer'],
        clientMessageId: CLIENT_MSG_ID,
      }),
    ).resolves.toEqual({ kind: 'handled', result: { ok: true } });
    expect(service.status).toHaveBeenCalledWith(TARGET);
    expect(service.promoteToSteer).toHaveBeenCalledWith({
      ...TARGET,
      runId: QUEUED_RUN_ID,
    });
  });

  it.each(['chat:queued-steer', 'chat:queued-withdraw'] as const)(
    '%s still accepts the run id that chat:queued-list names',
    async (method) => {
      const { router, service } = queuedSetup();
      await expect(
        routeAny(router, method, BOT_IDS, {
          ...ROUTED[method],
          clientMessageId: QUEUED_RUN_ID,
        }),
      ).resolves.toMatchObject({ kind: 'handled' });
      const call =
        method === 'chat:queued-steer'
          ? service.promoteToSteer
          : service.withdraw;
      expect(call).toHaveBeenCalledWith({ ...TARGET, runId: QUEUED_RUN_ID });
    },
  );

  it.each([
    ['a run of another conversation', OTHER_RUN_ID],
    ['a client message id of another conversation', OTHER_CLIENT_ID],
    ['an id that is not queued', RUN_ID],
  ])('answers not queued for %s', async (_label, id) => {
    const { router, service } = queuedSetup();
    await expect(
      routeAny(router, 'chat:queued-steer', BOT_IDS, {
        ...ROUTED['chat:queued-steer'],
        clientMessageId: id,
      }),
    ).resolves.toEqual({
      kind: 'handled',
      result: { ok: false, code: 'NOT_QUEUED' },
    });
    await expect(
      routeAny(router, 'chat:queued-withdraw', BOT_IDS, {
        ...ROUTED['chat:queued-withdraw'],
        clientMessageId: id,
      }),
    ).resolves.toEqual({ kind: 'handled', result: { withdrawn: false } });
    expect(service.promoteToSteer).not.toHaveBeenCalled();
    expect(service.withdraw).not.toHaveBeenCalled();
  });

  it('answers not queued when the conversation has no snapshot', async () => {
    const { router, service } = setup();
    service.status.mockResolvedValue({ conversation: null } as never);
    await expect(
      routeAny(router, 'chat:queued-withdraw', BOT_IDS, {
        ...ROUTED['chat:queued-withdraw'],
        clientMessageId: QUEUED_RUN_ID,
      }),
    ).resolves.toEqual({ kind: 'handled', result: { withdrawn: false } });
    expect(service.withdraw).not.toHaveBeenCalled();
  });
});

describe('BotChatCommandRouter — message id of chat:continue', () => {
  const GENERATED_ID = '55555555-6666-4777-8888-999999999999';

  it('refuses a message id that is not a UUID instead of replacing it', async () => {
    const { router, service } = setup();
    await expect(
      routeAny(router, 'chat:continue', BOT_IDS, {
        ...ROUTED['chat:continue'],
        clientMessageId: 'msg_1700000000000_abc1234',
      }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    expect(service.message).not.toHaveBeenCalled();
  });

  it.each([
    ['generates an id for a message without one', undefined, GENERATED_ID],
    ['passes a UUID through', CLIENT_MSG_ID, CLIENT_MSG_ID],
  ])('%s', async (_label, clientMessageId, expected) => {
    const { router, service } = setup(botInspection(), {
      newId: () => GENERATED_ID,
    });
    await routeAny(router, 'chat:continue', BOT_IDS, {
      ...ROUTED['chat:continue'],
      clientMessageId,
    });
    expect(service.message).toHaveBeenCalledWith(
      expect.objectContaining({ clientMessageId: expected }),
      'ui',
      'tab',
    );
  });

  it.each([
    ['completed', null, { settled: true }],
    ['steered', null, { settled: true }],
    ['steered', run(), { queueState: 'admitted' }],
    ['running', run(), { queueState: 'admitted' }],
  ] as const)(
    'answers the retry of a %s run by what still streams (row %#)',
    async (state, activeRun, expected) => {
      const { router, service } = setup();
      service.message.mockResolvedValueOnce({
        run: run({ state }),
        conversation: conversation({ activeRun }),
      });
      await expect(
        routeAny(router, 'chat:continue', BOT_IDS, ROUTED['chat:continue']),
      ).resolves.toEqual({
        kind: 'handled',
        result: { success: true, sessionId: BOT_SESSION, ...expected },
      });
    },
  );
});

describe('BotChatCommandRouter — retry after a lost reply', () => {
  const HOST_SESSION = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
  let raw: DatabaseSync;

  beforeEach(() => {
    raw = new DatabaseSync(':memory:');
  });
  afterEach(() => raw.close());

  function openDatabase(): SqliteDatabase {
    raw.exec('PRAGMA foreign_keys = ON');
    for (const version of [84, 105, 108]) {
      const migration = MIGRATIONS.find((entry) => entry.version === version);
      if (!migration?.sql) throw new Error(`Migration ${version} missing`);
      raw.exec(migration.sql);
    }
    const db: SqliteDatabase = {
      exec: (text) => raw.exec(text),
      prepare: (text) => {
        const stmt = raw.prepare(text);
        const values = (params: unknown[]) => params as SQLInputValue[];
        return {
          run: (...params: unknown[]) => {
            const result = stmt.run(...values(params));
            return {
              changes: Number(result.changes),
              lastInsertRowid: result.lastInsertRowid,
            };
          },
          get: (...params: unknown[]) => stmt.get(...values(params)),
          all: (...params: unknown[]) => stmt.all(...values(params)),
          iterate: (...params: unknown[]) => stmt.iterate(...values(params)),
        };
      },
      pragma: (text) => raw.exec(`PRAGMA ${text}`),
      close: () => raw.close(),
      get open() {
        return raw.isOpen;
      },
      get inTransaction() {
        return raw.isTransaction;
      },
      transaction: (fn) => fn,
    };
    // 0110 rebuilds `bot_conversations` in code and writes the ledger itself.
    raw.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    const delegation = MIGRATIONS.find((entry) => entry.version === 110);
    if (!delegation?.run) throw new Error('Migration 110 missing');
    delegation.run(db);
    return db;
  }

  function realConversation() {
    const db = openDatabase();
    const logger = { debug: jest.fn() };
    const botRepository = new SqliteBotRepository({ db }, logger);
    const runRepository = new SqliteBotRunRepository({ db }, logger);
    const bot: BotDefinitionV2 = {
      schemaVersion: 2,
      id: BOT_ID,
      revision: 1,
      name: 'Helper',
      description: '',
      instructions: 'Follow instructions.',
      scope: { kind: 'workspace', workspaceRoot: WORKSPACE },
      runtime: { kind: 'default' },
      memoryScope: { kind: 'private' },
      skills: [],
      toolRequirements: { allow: [], deny: [] },
      triggers: [],
      approvalRules: { mode: 'ask' },
      enabled: true,
      createdAt: 1000,
      updatedAt: 1000,
      archivedAt: null,
      origin: { kind: 'manual' },
    };
    botRepository.save(bot, null);
    const listeners = new Set<(event: BotHostEvent) => void>();
    const start = jest.fn(async () => ({
      started: true as const,
      sessionId: HOST_SESSION,
    }));
    const send = jest.fn(async () => ({ sent: true as const }));
    const sessionHost: BotSessionHostPort = {
      resolve: async () => ({
        ok: true,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        hostDeny: [],
      }),
      start,
      send,
      retireForRevision: async () => undefined,
      retireUnboundSession: async () => true,
      interruptTurn: async () => true,
      end: async () => undefined,
      contextUsage: () => null,
      summarize: async () => ({ ok: true, text: 'Handoff summary' }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      isTurnActive: () => true,
    };
    const service = new BotConversationService({
      botRepository,
      runRepository,
      workspaceAuthorization: { authorize: async (root) => root },
      sessionHost,
    });
    const { router } = setup(botInspection(), {
      resolveConversation: () => service,
    });
    return {
      router,
      service,
      runRepository,
      start,
      send,
      emit: (event: BotHostEvent) =>
        listeners.forEach((listener) => listener(event)),
    };
  }

  const runCount = (): number =>
    Number(
      (raw.prepare('SELECT COUNT(*) AS n FROM bot_runs').get() as { n: number })
        .n,
    );

  it('starts exactly one host run for a retry with the same message id', async () => {
    const { router, service, start, send, emit } = realConversation();
    const target = { botId: BOT_ID, workspaceRoot: WORKSPACE };
    const attempt = () =>
      routeAny(
        router,
        'chat:continue',
        { tabId: BOT_TAB },
        ROUTED['chat:continue'],
      );

    await attempt(); // The host accepted it, but its reply never arrived.
    await expect(attempt()).resolves.toMatchObject({
      result: { success: true, queueState: 'admitted' },
    });
    const running = (await service.status(target)).conversation?.activeRun;
    emit({
      type: 'turn-settled',
      sessionId: HOST_SESSION,
      runId: running?.id,
      outcome: 'completed',
    });
    await new Promise((settled) => setTimeout(settled, 15));
    await expect(attempt()).resolves.toMatchObject({
      result: { success: true, settled: true },
    });

    expect(start).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(runCount()).toBe(1);
    service.dispose();
  });

  it('keeps the retry apart from a delegated task of the same bot with the same message id', async () => {
    const { router, service, runRepository, start, send, emit } =
      realConversation();
    const target = { botId: BOT_ID, workspaceRoot: WORKSPACE };
    const attempt = () =>
      routeAny(
        router,
        'chat:continue',
        { tabId: BOT_TAB },
        ROUTED['chat:continue'],
      );
    const delegation = runRepository.openDelegationConversation({
      ...target,
      spawnId: 'spawn-1',
      tabId: OTHER_TAB,
      callerCap: {
        callerSessionId: ORDINARY_SESSION,
        level: 'ask',
        deny: [],
        attended: true,
      },
    });
    const delegated = runRepository.enqueue({
      conversationId: delegation.conversation.id,
      clientMessageId: CLIENT_MSG_ID,
      source: 'ui',
      prompt: 'delegated work',
    });
    if (delegated.status !== 'enqueued') throw new Error('Not enqueued');

    await expect(attempt()).resolves.toMatchObject({
      result: { success: true, queueState: 'admitted' },
    });
    const { conversation } = await service.status(target);
    expect(conversation?.activeRun?.id).not.toBe(delegated.run.id);
    emit({
      type: 'turn-settled',
      sessionId: HOST_SESSION,
      runId: conversation?.activeRun?.id,
      outcome: 'completed',
    });
    await new Promise((settled) => setTimeout(settled, 15));
    await expect(attempt()).resolves.toMatchObject({
      result: { success: true, settled: true },
    });

    expect(start).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(runCount()).toBe(2); // One direct run and the delegated one.
    service.dispose();
  });
});
