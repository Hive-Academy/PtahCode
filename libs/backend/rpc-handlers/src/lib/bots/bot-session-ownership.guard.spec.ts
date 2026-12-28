import 'reflect-metadata';
import type {
  SessionLifecycleManager,
  SessionMetadata,
  SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import type { BotTombstoneReader } from '@ptah-extension/bots';
import type { IBotSessionAssociation } from '@ptah-extension/memory-contracts';
import type {
  BotRunRepository,
  StoredBotRun,
  StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import { RpcUserError } from '@ptah-extension/vscode-core';
import {
  BOT_SESSION_OWNED_MESSAGE,
  BotSessionOwnershipGuard,
} from './bot-session-ownership.guard';

const BOT_UUID = '11111111-2222-4333-8444-555555555555';

function makeLink(
  overrides: Partial<StoredBotSessionLink> = {},
): StoredBotSessionLink {
  return {
    id: 'link-1',
    conversationId: 'conv-1',
    ordinal: 1,
    tabId: 'tab-bot',
    sessionId: 'sdk-bot',
    state: 'active',
    predecessorId: null,
    successorId: null,
    handoffSummary: null,
    failure: null,
    createdAt: 1,
    endedAt: null,
    ...overrides,
  };
}

function makeRun(overrides: Partial<StoredBotRun> = {}): StoredBotRun {
  return {
    id: 'run-1',
    conversationId: 'conv-1',
    linkId: 'link-1',
    botId: BOT_UUID,
    revision: 1,
    botName: 'Reviewer',
    sequence: 1,
    kind: 'message',
    trigger: 'manual',
    source: 'ui',
    state: 'completed',
    prompt: 'Hello',
    clientMessageId: 'msg-1',
    config: null,
    steersRunId: null,
    sessionId: 'sdk-bot',
    hostPid: null,
    hostStartedAt: null,
    error: null,
    queuedAt: 1,
    startedAt: 2,
    endedAt: 3,
    ...overrides,
  };
}

function makeLiveRecord(input: {
  tabId: string;
  realSessionId: string | null;
  botId?: string;
  aborted?: boolean;
  retired?: boolean;
}) {
  const controller = new AbortController();
  if (input.aborted) controller.abort();
  return {
    tabId: input.tabId,
    realSessionId: input.realSessionId,
    abortController: controller,
    retired: input.retired ?? false,
    config: input.botId ? { botId: input.botId } : {},
  };
}

function ordinaryMeta(
  sessionId: string,
  extra: Partial<SessionMetadata> = {},
): SessionMetadata {
  return {
    sessionId,
    name: 'Ordinary',
    workspaceId: '/ws',
    createdAt: 1,
    lastActiveAt: 2,
    totalCost: 0,
    totalTokens: { input: 0, output: 0 },
    sessionKind: 'ordinary',
    ...extra,
  };
}

describe('BotSessionOwnershipGuard', () => {
  it('allows ordinary sessions absent from run links, provenance, and metadata botId', async () => {
    const runRepo = {
      findLinkBySession: jest.fn(() => null),
    } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
    const association = {
      get: jest.fn(() => null),
    } satisfies Pick<IBotSessionAssociation, 'get'>;
    const metadataStore = {
      get: jest.fn(async () => null),
    } as unknown as Pick<SessionMetadataStore, 'get'>;

    const guard = new BotSessionOwnershipGuard(
      runRepo,
      association,
      metadataStore,
    );
    await expect(
      guard.assertNotBotOwned({ sessionId: 's-1', tabId: 't-1' }),
    ).resolves.toBeUndefined();
    expect(runRepo.findLinkBySession).toHaveBeenCalledTimes(2);
  });

  it('refuses with BOT_SESSION_OWNED when run link matches sessionId or tabId', async () => {
    const runRepo = {
      findLinkBySession: jest.fn((id: string) =>
        id === 'tab-bot' ? makeLink() : null,
      ),
    } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
    const guard = new BotSessionOwnershipGuard(runRepo, null, null);

    await expect(
      guard.assertNotBotOwned({ sessionId: 'other', tabId: 'tab-bot' }),
    ).rejects.toMatchObject({
      name: 'RpcUserError',
      errorCode: 'BOT_SESSION_OWNED',
      message: BOT_SESSION_OWNED_MESSAGE,
    });
  });

  it('refuses with BOT_SESSION_OWNED when provenance association or metadata botId matches', async () => {
    const runRepo = {
      findLinkBySession: jest.fn(() => null),
    } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
    const association = {
      get: jest.fn((id: string) =>
        id === 'sdk-bot'
          ? {
              state: 'active' as const,
              sessionId: 'sdk-bot',
              role: 'root' as const,
              botId: BOT_UUID,
              workspaceRoot: '/ws',
              parentSessionId: null,
              viaAlias: null,
            }
          : null,
      ),
    } satisfies Pick<IBotSessionAssociation, 'get'>;
    const guardFromAssoc = new BotSessionOwnershipGuard(
      runRepo,
      association,
      null,
    );
    await expect(
      guardFromAssoc.assertNotBotOwned({ sessionId: 'sdk-bot' }),
    ).rejects.toMatchObject({
      errorCode: 'BOT_SESSION_OWNED',
    });

    const metadataStore = {
      get: jest.fn(async (id: string) =>
        id === 'sdk-meta' ? ({ botId: BOT_UUID } as never) : null,
      ),
    } as unknown as Pick<SessionMetadataStore, 'get'>;
    const guardFromMeta = new BotSessionOwnershipGuard(
      runRepo,
      null,
      metadataStore,
    );
    await expect(
      guardFromMeta.assertNotBotOwned({ sessionId: 'sdk-meta' }),
    ).rejects.toBeInstanceOf(RpcUserError);
    await expect(
      guardFromMeta.assertNotBotOwned({ sessionId: 'sdk-meta' }),
    ).rejects.toMatchObject({
      errorCode: 'BOT_SESSION_OWNED',
    });
  });

  describe('degraded mode when ownership lookup throws', () => {
    it('allows positively ordinary persisted session and live ordinary session when bot store throws', async () => {
      const throwingRunRepo = {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
      const throwingAssoc = {
        get: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      } satisfies Pick<IBotSessionAssociation, 'get'>;
      const metadataStore = {
        get: jest.fn(async (id: string) =>
          id === 'ordinary-persisted'
            ? ordinaryMeta('ordinary-persisted')
            : null,
        ),
      } as unknown as Pick<SessionMetadataStore, 'get'>;
      const sessionLifecycle = {
        findMatches: jest.fn((id: string) =>
          id === 'ordinary-live' || id === 'tab-live'
            ? [
                makeLiveRecord({
                  tabId: 'tab-live',
                  realSessionId: 'ordinary-live',
                }) as never,
              ]
            : [],
        ),
      } satisfies Pick<SessionLifecycleManager, 'findMatches'>;

      const guard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        throwingAssoc,
        metadataStore,
        null,
        sessionLifecycle,
      );

      // Persisted ordinary session (e.g. session:delete or chat:resume) -> allowed
      await expect(
        guard.assertNotBotOwned({ sessionId: 'ordinary-persisted' }),
      ).resolves.toBeUndefined();
      await expect(
        guard.assertNotBotOwned({
          sessionId: 'ordinary-persisted',
          tabId: 'fresh-resume-tab',
        }),
      ).resolves.toBeUndefined();

      // Live ordinary session matching both sessionId and tabId -> allowed
      await expect(
        guard.assertNotBotOwned({
          sessionId: 'ordinary-live',
          tabId: 'tab-live',
        }),
      ).resolves.toBeUndefined();
    });

    it('still refuses bot-marked session when another store throws', async () => {
      const throwingRunRepo = {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
      const association = {
        get: jest.fn(() => null),
      } satisfies Pick<IBotSessionAssociation, 'get'>;
      const metadataStore = {
        get: jest.fn(async (id: string) =>
          id === 'bot-sess'
            ? ({
                sessionId: 'bot-sess',
                botId: BOT_UUID,
                sessionKind: 'bot',
              } as SessionMetadata)
            : null,
        ),
      } as unknown as Pick<SessionMetadataStore, 'get'>;

      const guard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        association,
        metadataStore,
      );

      await expect(
        guard.assertNotBotOwned({ sessionId: 'bot-sess', tabId: 'tab-1' }),
      ).rejects.toMatchObject({
        errorCode: 'BOT_SESSION_OWNED',
      });
    });

    it('fails closed with BOT_POLICY_UNAVAILABLE for unknown, legacy unmarked, or conflicting ids when store throws', async () => {
      const throwingRunRepo = {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
      const metadataStore = {
        get: jest.fn(async (id: string) => {
          if (id === 'legacy-unmarked') {
            return {
              sessionId: 'legacy-unmarked',
              name: 'Legacy',
              workspaceId: '/ws',
              createdAt: 1,
              lastActiveAt: 2,
              totalCost: 0,
              totalTokens: { input: 0, output: 0 },
            } as SessionMetadata;
          }
          if (id === 'ordinary-1') return ordinaryMeta('ordinary-1');
          return null;
        }),
      } as unknown as Pick<SessionMetadataStore, 'get'>;
      const sessionLifecycle = {
        findMatches: jest.fn((id: string) =>
          id === 'tab-other'
            ? [
                makeLiveRecord({
                  tabId: 'tab-other',
                  realSessionId: 'different-session',
                }) as never,
              ]
            : [],
        ),
      } satisfies Pick<SessionLifecycleManager, 'findMatches'>;

      const guard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        null,
        metadataStore,
        null,
        sessionLifecycle,
      );

      // Unknown id -> refused
      await expect(
        guard.assertNotBotOwned({ sessionId: 'unknown-id' }),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

      // New chat:start tabId with no ordinary identity -> refused
      await expect(
        guard.assertNotBotOwned({ tabId: 'brand-new-tab' }),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

      // Missing botId alone on legacy metadata is NOT proof of ordinary -> refused
      await expect(
        guard.assertNotBotOwned({ sessionId: 'legacy-unmarked' }),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

      // Conflicting live tabId -> refused
      await expect(
        guard.assertNotBotOwned({
          sessionId: 'ordinary-1',
          tabId: 'tab-other',
        }),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    });
  });

  describe('tombstoned bot deletion mode (allowTombstonedBot)', () => {
    it('allows inactive session deletion only when bot is verified tombstoned', async () => {
      const runRepo = {
        findLinkBySession: jest.fn((id: string) =>
          id === 'sdk-bot' ? makeLink() : null,
        ),
        activeOrLatestRun: jest.fn(() => makeRun({ state: 'completed' })),
      };
      const botRepo: BotTombstoneReader = {
        isTombstoned: jest.fn((id: string) => id === BOT_UUID),
      };
      const guard = new BotSessionOwnershipGuard(
        runRepo,
        null,
        null,
        botRepo,
        null,
      );

      await expect(
        guard.assertNotBotOwned(
          { sessionId: 'sdk-bot' },
          { allowTombstonedBot: true, isSessionActive: () => false },
        ),
      ).resolves.toBeUndefined();
      expect(botRepo.isTombstoned).toHaveBeenCalledWith(BOT_UUID);

      // Normal chat/resume/fork operations remain refused even for tombstoned bots.
      await expect(
        guard.assertNotBotOwned({ sessionId: 'sdk-bot' }),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    });

    it('refuses deletion when bot is archived/active/missing, or when session has a live run or active host session', async () => {
      const runRepo = {
        findLinkBySession: jest.fn(() => makeLink()),
        activeOrLatestRun: jest.fn(() => makeRun({ state: 'completed' })),
      };
      const botRepo: BotTombstoneReader = {
        isTombstoned: jest.fn(() => false),
      };
      const guard = new BotSessionOwnershipGuard(
        runRepo,
        null,
        null,
        botRepo,
        null,
      );

      // Active / archived / missing bot -> refused
      await expect(
        guard.assertNotBotOwned(
          { sessionId: 'sdk-bot' },
          { allowTombstonedBot: true, isSessionActive: () => false },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

      // Tombstoned bot, but host session is still active -> refused
      (botRepo.isTombstoned as jest.Mock).mockReturnValue(true);
      await expect(
        guard.assertNotBotOwned(
          { sessionId: 'sdk-bot' },
          { allowTombstonedBot: true, isSessionActive: () => true },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

      // Tombstoned bot, host inactive, but persisted run is still running -> refused
      runRepo.activeOrLatestRun.mockReturnValue(makeRun({ state: 'running' }));
      await expect(
        guard.assertNotBotOwned(
          { sessionId: 'sdk-bot' },
          { allowTombstonedBot: true, isSessionActive: () => false },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
    });

    it('allows deletion for purged-history tombstoned bot session identified via metadata/association when inactive', async () => {
      const runRepo = {
        findLinkBySession: jest.fn(() => null),
      };
      const metadataStore = {
        get: jest.fn(async () => ({
          sessionId: 'sdk-purged',
          botId: BOT_UUID,
          sessionKind: 'bot' as const,
        })),
      } as unknown as Pick<SessionMetadataStore, 'get'>;
      const botRepo: BotTombstoneReader = {
        isTombstoned: jest.fn((id: string) => id === BOT_UUID),
      };
      const guard = new BotSessionOwnershipGuard(
        runRepo,
        null,
        metadataStore as unknown as Pick<SessionMetadataStore, 'get'>,
        botRepo,
        null,
      );

      await expect(
        guard.assertNotBotOwned(
          { sessionId: 'sdk-purged' },
          { allowTombstonedBot: true, isSessionActive: () => false },
        ),
      ).resolves.toBeUndefined();
    });
  });
});
