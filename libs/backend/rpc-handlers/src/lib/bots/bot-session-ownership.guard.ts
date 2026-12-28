import { inject, injectable } from 'tsyringe';
import {
  SDK_TOKENS,
  type SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import {
  MEMORY_CONTRACT_TOKENS,
  type IBotSessionAssociation,
} from '@ptah-extension/memory-contracts';
import {
  PERSISTENCE_TOKENS,
  type BotRunRepository,
} from '@ptah-extension/persistence-sqlite';
import { RpcUserError } from '@ptah-extension/vscode-core';

export const BOT_SESSION_OWNERSHIP_GUARD_TOKEN = Symbol.for(
  'PtahBotSessionOwnershipGuard',
);

export const BOT_SESSION_OWNED_MESSAGE =
  'This session belongs to a bot conversation and cannot be modified from ordinary chat.';

export interface BotOwnershipCheckIds {
  readonly sessionId?: string | null;
  readonly tabId?: string | null;
}

function uniqueNonBlankIds(ids: BotOwnershipCheckIds): string[] {
  const result: string[] = [];
  for (const candidate of [ids.sessionId, ids.tabId]) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (trimmed.length > 0 && !result.includes(trimmed)) {
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Ownership guard for ordinary chat and session RPC handlers.
 *
 * Refuses normal chat/session mutations (`chat:start`, `chat:continue`,
 * `chat:resume`, `chat:abort`, `chat:queued-*`, `chat:carry-over*`,
 * `session:forkSession`, `session:rewindFiles`, `session:delete`) when the
 * target `sessionId` or `tabId` belongs to a bot conversation, raising
 * `RpcUserError('...', 'BOT_SESSION_OWNED')`. Fails closed with
 * `BOT_POLICY_UNAVAILABLE` if an ownership store errors.
 */
@injectable()
export class BotSessionOwnershipGuard {
  constructor(
    @inject(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY, { isOptional: true })
    private readonly runRepository: Pick<
      BotRunRepository,
      'findLinkBySession'
    > | null = null,
    @inject(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION, {
      isOptional: true,
    })
    private readonly association: Pick<
      IBotSessionAssociation,
      'get'
    > | null = null,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { isOptional: true })
    private readonly metadataStore: Pick<
      SessionMetadataStore,
      'get'
    > | null = null,
  ) {}

  async assertNotBotOwned(ids: BotOwnershipCheckIds): Promise<void> {
    const candidates = uniqueNonBlankIds(ids);
    if (candidates.length === 0) return;

    for (const id of candidates) {
      if (this.runRepository) {
        let link: ReturnType<BotRunRepository['findLinkBySession']>;
        try {
          link = this.runRepository.findLinkBySession(id);
        } catch {
          throw new RpcUserError(
            'Bot session ownership could not be verified.',
            'BOT_POLICY_UNAVAILABLE',
          );
        }
        if (link !== null) {
          throw new RpcUserError(
            BOT_SESSION_OWNED_MESSAGE,
            'BOT_SESSION_OWNED',
          );
        }
      }

      if (this.association) {
        let provenance: ReturnType<IBotSessionAssociation['get']>;
        try {
          provenance = this.association.get(id);
        } catch {
          throw new RpcUserError(
            'Bot session ownership could not be verified.',
            'BOT_POLICY_UNAVAILABLE',
          );
        }
        if (provenance !== null) {
          throw new RpcUserError(
            BOT_SESSION_OWNED_MESSAGE,
            'BOT_SESSION_OWNED',
          );
        }
      }

      if (this.metadataStore) {
        let metadata: Awaited<ReturnType<SessionMetadataStore['get']>>;
        try {
          metadata = await this.metadataStore.get(id);
        } catch {
          throw new RpcUserError(
            'Bot session ownership could not be verified.',
            'BOT_POLICY_UNAVAILABLE',
          );
        }
        if (
          typeof metadata?.botId === 'string' &&
          metadata.botId.trim().length > 0
        ) {
          throw new RpcUserError(
            BOT_SESSION_OWNED_MESSAGE,
            'BOT_SESSION_OWNED',
          );
        }
      }
    }
  }
}
