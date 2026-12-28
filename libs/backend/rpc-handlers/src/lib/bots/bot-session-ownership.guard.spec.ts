import 'reflect-metadata';
import type { SessionMetadataStore } from '@ptah-extension/agent-sdk';
import type { IBotSessionAssociation } from '@ptah-extension/memory-contracts';
import type {
  BotRunRepository,
  StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import { RpcUserError } from '@ptah-extension/vscode-core';
import {
  BOT_SESSION_OWNED_MESSAGE,
  BotSessionOwnershipGuard,
} from './bot-session-ownership.guard';

function makeLink(): StoredBotSessionLink {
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
      get: jest.fn(async () => undefined),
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
              botId: 'bot-1',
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
        id === 'sdk-meta' ? ({ botId: 'bot-1' } as never) : undefined,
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

  it('fails closed with BOT_POLICY_UNAVAILABLE when an ownership lookup throws', async () => {
    const runRepo = {
      findLinkBySession: jest.fn(() => {
        throw new Error('SQLITE_CORRUPT');
      }),
    } satisfies Pick<BotRunRepository, 'findLinkBySession'>;
    const guard = new BotSessionOwnershipGuard(runRepo, null, null);

    await expect(
      guard.assertNotBotOwned({ sessionId: 's-1' }),
    ).rejects.toMatchObject({
      errorCode: 'BOT_POLICY_UNAVAILABLE',
    });
  });
});
