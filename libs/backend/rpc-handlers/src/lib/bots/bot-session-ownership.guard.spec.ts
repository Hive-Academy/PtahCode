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
    runtimeKey: null,
    runtimeSessionId: null,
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

  describe('inspectOwnership link state', () => {
    function inspectingGuard(link: StoredBotSessionLink) {
      const runRepo = {
        findLinkBySession: jest.fn((id: string) =>
          id === 'tab-bot' ? link : null,
        ),
        findConversationById: jest.fn(() => ({
          conversation: {
            id: 'conv-1',
            botId: BOT_UUID,
            workspaceRoot: '/ws',
          },
        })),
      };
      return new BotSessionOwnershipGuard(runRepo as never, null, null);
    }

    it('reports an active link as direct', async () => {
      const guard = inspectingGuard(makeLink());
      await expect(
        guard.inspectOwnership({ sessionId: 'tab-bot', tabId: 'tab-bot' }),
      ).resolves.toMatchObject({
        owned: true,
        linkKind: 'direct',
        linkId: 'link-1',
        linkTabId: 'tab-bot',
        botId: BOT_UUID,
        workspaceRoot: '/ws',
        conversationId: 'conv-1',
      });
    });

    it.each(['superseded', 'failed', 'candidate'] as const)(
      'reports a %s link as owned but never direct',
      async (state) => {
        const guard = inspectingGuard(makeLink({ state }));
        await expect(
          guard.inspectOwnership({ sessionId: 'tab-bot', tabId: 'tab-bot' }),
        ).resolves.toMatchObject({ owned: true, linkKind: 'unknown' });
      },
    );

    it.each(['superseded', 'failed', 'candidate'] as const)(
      'still refuses ordinary chat and chat:start on a %s link',
      async (state) => {
        const guard = inspectingGuard(makeLink({ state }));
        await expect(
          guard.assertNotBotOwned({ sessionId: 'tab-bot', tabId: 'tab-bot' }),
        ).rejects.toMatchObject({
          errorCode: 'BOT_SESSION_OWNED',
          message: BOT_SESSION_OWNED_MESSAGE,
        });
        await expect(
          guard.assertCanStartOrdinaryChat({ tabId: 'tab-bot' }),
        ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
      },
    );
  });

  it('reports a delegation link as delegation and refuses ordinary chat on it', async () => {
    const runRepo = {
      findLinkBySession: jest.fn((id: string) =>
        id === 'tab-lane' ? makeLink({ tabId: 'tab-lane' }) : null,
      ),
      findConversationById: jest.fn(() => ({
        conversation: {
          id: 'conv-1',
          botId: BOT_UUID,
          workspaceRoot: '/ws',
          kind: 'delegation',
        },
      })),
    };
    const guard = new BotSessionOwnershipGuard(runRepo as never, null, null);
    const ids = { sessionId: 'tab-lane', tabId: 'tab-lane' };

    await expect(guard.inspectOwnership(ids)).resolves.toMatchObject({
      owned: true,
      linkKind: 'delegation',
      conversationId: 'conv-1',
    });
    await expect(guard.assertNotBotOwned(ids)).rejects.toMatchObject({
      errorCode: 'BOT_SESSION_OWNED',
    });
    await expect(
      guard.assertCanStartOrdinaryChat({ tabId: 'tab-lane' }),
    ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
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

  describe('P2: assertCanStartOrdinaryChat degraded path (chat:start only)', () => {
    it('allows fresh ordinary chat:start when only runRepository throws and no live record, metadata, or bot evidence exists', async () => {
      const throwingRunRepo = {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
      const association = {
        get: jest.fn(() => null),
      } satisfies Pick<IBotSessionAssociation, 'get'>;
      const metadataStore = {
        get: jest.fn(async () => null),
      } as unknown as Pick<SessionMetadataStore, 'get'>;
      const sessionLifecycle = {
        findMatches: jest.fn(() => []),
      } satisfies Pick<SessionLifecycleManager, 'findMatches'>;

      const guard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        association,
        metadataStore,
        null,
        sessionLifecycle,
      );

      await expect(
        guard.assertCanStartOrdinaryChat({ tabId: 'brand-new-tab' }),
      ).resolves.toMatchObject({ degradedFreshStart: true });

      // Existing non-start mutations still fail closed on the same uncertain tab.
      await expect(
        guard.assertNotBotOwned({ tabId: 'brand-new-tab' }),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    });

    it('allows fresh ordinary chat:start when only provenance association throws and no live record, metadata, or bot evidence exists', async () => {
      const runRepo = {
        findLinkBySession: jest.fn(() => null),
      } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
      const throwingAssoc = {
        get: jest.fn(() => {
          throw new Error('SQLITE_BUSY');
        }),
      } satisfies Pick<IBotSessionAssociation, 'get'>;
      const metadataStore = {
        get: jest.fn(async () => null),
      } as unknown as Pick<SessionMetadataStore, 'get'>;

      const guard = new BotSessionOwnershipGuard(
        runRepo,
        throwingAssoc,
        metadataStore,
      );

      await expect(
        guard.assertCanStartOrdinaryChat({ tabId: 'brand-new-tab' }),
      ).resolves.toMatchObject({ degradedFreshStart: true });
    });

    it('still refuses chat:start when bot evidence exists, metadata store throws, or legacy unmarked metadata exists', async () => {
      const throwingRunRepo = {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
      const metadataStore = {
        get: jest.fn(async (id: string) => {
          if (id === 'bot-meta') {
            return {
              sessionId: 'bot-meta',
              botId: BOT_UUID,
              sessionKind: 'bot',
            } as SessionMetadata;
          }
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
          if (id === 'meta-throws') {
            throw new Error('DISK_IO');
          }
          return null;
        }),
      } as unknown as Pick<SessionMetadataStore, 'get'>;
      const sessionLifecycle = {
        findMatches: jest.fn((id: string) =>
          id === 'bot-live-tab'
            ? [
                makeLiveRecord({
                  tabId: 'bot-live-tab',
                  realSessionId: 'bot-live-sess',
                  botId: BOT_UUID,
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

      await expect(
        guard.assertCanStartOrdinaryChat({ tabId: 'bot-meta' }),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
      await expect(
        guard.assertCanStartOrdinaryChat({ tabId: 'bot-live-tab' }),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });
      await expect(
        guard.assertCanStartOrdinaryChat({ tabId: 'legacy-unmarked' }),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
      await expect(
        guard.assertCanStartOrdinaryChat({ tabId: 'meta-throws' }),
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

  describe('U4: allowStartingOrdinaryTab mode (chat:abort only)', () => {
    const TAB_A = '11111111-1111-4111-8111-111111111111';
    const TAB_B = '22222222-2222-4222-8222-222222222222';
    const REAL_OTHER = '33333333-3333-4333-8333-333333333333';

    it('allows abort with (sessionId=A, tabId=A) for a single live ordinary starting record during bot-store outage, while keeping strict mode refused', async () => {
      const throwingRunRepo = {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
      const throwingAssoc = {
        get: jest.fn(() => {
          throw new Error('SQLITE_BUSY');
        }),
      } satisfies Pick<IBotSessionAssociation, 'get'>;
      const metadataStore = {
        get: jest.fn(async () => null),
      } as unknown as Pick<SessionMetadataStore, 'get'>;
      const sessionLifecycle = {
        findMatches: jest.fn((id: string) =>
          id === TAB_A
            ? [makeLiveRecord({ tabId: TAB_A, realSessionId: null }) as never]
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

      await expect(
        guard.assertNotBotOwned(
          { sessionId: TAB_A, tabId: TAB_A },
          { allowStartingOrdinaryTab: true },
        ),
      ).resolves.toBeUndefined();

      // Without allowStartingOrdinaryTab (e.g. resume/continue), the exact same pair stays refused.
      await expect(
        guard.assertNotBotOwned({ sessionId: TAB_A, tabId: TAB_A }),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

      // Mismatched ids (sessionId !== tabId) are never allowed by allowStartingOrdinaryTab.
      await expect(
        guard.assertNotBotOwned(
          { sessionId: TAB_B, tabId: TAB_A },
          { allowStartingOrdinaryTab: true },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    });

    it('still refuses starting-tab abort when live record is a bot, bot metadata exists, or a link/association matches', async () => {
      const throwingAssoc = {
        get: jest.fn(() => {
          throw new Error('SQLITE_BUSY');
        }),
      } satisfies Pick<IBotSessionAssociation, 'get'>;
      const throwingRunRepo = {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
      const ordinaryLifecycle = {
        findMatches: jest.fn((id: string) =>
          id === TAB_A
            ? [makeLiveRecord({ tabId: TAB_A, realSessionId: null }) as never]
            : [],
        ),
      } satisfies Pick<SessionLifecycleManager, 'findMatches'>;

      // Live bot record vetoes
      const botRecordGuard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        throwingAssoc,
        { get: jest.fn(async () => null) } as unknown as Pick<
          SessionMetadataStore,
          'get'
        >,
        null,
        {
          findMatches: jest.fn(() => [
            makeLiveRecord({
              tabId: TAB_A,
              realSessionId: null,
              botId: BOT_UUID,
            }) as never,
          ]),
        } satisfies Pick<SessionLifecycleManager, 'findMatches'>,
      );
      await expect(
        botRecordGuard.assertNotBotOwned(
          { sessionId: TAB_A, tabId: TAB_A },
          { allowStartingOrdinaryTab: true },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

      // Bot metadata vetoes
      const botMetaGuard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        throwingAssoc,
        {
          get: jest.fn(async () => ({
            sessionId: TAB_A,
            botId: BOT_UUID,
            sessionKind: 'bot',
          })),
        } as unknown as Pick<SessionMetadataStore, 'get'>,
        null,
        ordinaryLifecycle,
      );
      await expect(
        botMetaGuard.assertNotBotOwned(
          { sessionId: TAB_A, tabId: TAB_A },
          { allowStartingOrdinaryTab: true },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

      // Matching run link vetoes even when association throws
      const linkMatchGuard = new BotSessionOwnershipGuard(
        { findLinkBySession: jest.fn(() => makeLink({ tabId: TAB_A })) },
        throwingAssoc,
        { get: jest.fn(async () => null) } as unknown as Pick<
          SessionMetadataStore,
          'get'
        >,
        null,
        ordinaryLifecycle,
      );
      await expect(
        linkMatchGuard.assertNotBotOwned(
          { sessionId: TAB_A, tabId: TAB_A },
          { allowStartingOrdinaryTab: true },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_SESSION_OWNED' });

      // Unmarked legacy metadata is not positive ordinary evidence -> BOT_POLICY_UNAVAILABLE
      const legacyMetaGuard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        throwingAssoc,
        {
          get: jest.fn(async () => ({
            sessionId: TAB_A,
            name: 'Legacy',
            workspaceId: '/ws',
            createdAt: 1,
            lastActiveAt: 2,
            totalCost: 0,
            totalTokens: { input: 0, output: 0 },
          })),
        } as unknown as Pick<SessionMetadataStore, 'get'>,
        null,
        ordinaryLifecycle,
      );
      await expect(
        legacyMetaGuard.assertNotBotOwned(
          { sessionId: TAB_A, tabId: TAB_A },
          { allowStartingOrdinaryTab: true },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    });

    it('refuses with BOT_POLICY_UNAVAILABLE when no live record exists or a second/replaced live record exists for A', async () => {
      const throwingRunRepo = {
        findLinkBySession: jest.fn(() => {
          throw new Error('SQLITE_CORRUPT');
        }),
      } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
      const throwingAssoc = {
        get: jest.fn(() => {
          throw new Error('SQLITE_BUSY');
        }),
      } satisfies Pick<IBotSessionAssociation, 'get'>;
      const metadataStore = {
        get: jest.fn(async () => null),
      } as unknown as Pick<SessionMetadataStore, 'get'>;

      // No live record
      const emptyGuard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        throwingAssoc,
        metadataStore,
        null,
        { findMatches: jest.fn(() => []) },
      );
      await expect(
        emptyGuard.assertNotBotOwned(
          { sessionId: TAB_A, tabId: TAB_A },
          { allowStartingOrdinaryTab: true },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

      // Second live record mapping A as a realSessionId
      const duplicateGuard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        throwingAssoc,
        metadataStore,
        null,
        {
          findMatches: jest.fn(() => [
            makeLiveRecord({ tabId: TAB_A, realSessionId: null }) as never,
            makeLiveRecord({ tabId: TAB_B, realSessionId: TAB_A }) as never,
          ]),
        },
      );
      await expect(
        duplicateGuard.assertNotBotOwned(
          { sessionId: TAB_A, tabId: TAB_A },
          { allowStartingOrdinaryTab: true },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

      // Replaced live record on tab A with resolved different realSessionId
      const replacedGuard = new BotSessionOwnershipGuard(
        throwingRunRepo,
        throwingAssoc,
        metadataStore,
        null,
        {
          findMatches: jest.fn(() => [
            makeLiveRecord({
              tabId: TAB_A,
              realSessionId: REAL_OTHER,
            }) as never,
          ]),
        },
      );
      await expect(
        replacedGuard.assertNotBotOwned(
          { sessionId: TAB_A, tabId: TAB_A },
          { allowStartingOrdinaryTab: true },
        ),
      ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });
    });
  });
});
