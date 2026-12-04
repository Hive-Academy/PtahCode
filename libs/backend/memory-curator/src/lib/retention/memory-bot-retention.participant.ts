/**
 * Bot-private memory retention on bot delete (bots phase 2a, plan 3 Purge/keep).
 *
 * The single memory-owning `BotRetentionParticipant`. `applyInTransaction`
 * runs synchronously inside the bots tombstone transaction on the shared
 * connection, so a throw here rolls back the tombstone and every purge
 * statement together. `owner_bot_id` is the only purge selector, for memories
 * and queue rows alike: unowned rows, including queue rows a deleted bot only
 * acted on, are never removed.
 *
 * Dependent rows go with their memory: chunks through the FK cascade, owned FTS
 * through `memory_chunks_ad` (0088), concepts through `memories_concepts_ad`
 * (0017) and vec rows through `memory_chunks_vec_ad` (0019). When vec is not
 * loaded but that trigger is installed, a chunk delete fails inside the
 * trigger, so the purge refuses first through `MemoryLifecycleStore.canDelete`.
 */

import { inject, injectable } from 'tsyringe';
import type {
  BotRetentionApplied,
  BotRetentionParticipant,
} from '@ptah-extension/bots';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
} from '@ptah-extension/memory-contracts';
import {
  PERSISTENCE_TOKENS,
  type SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import type { BotRecord, BotRetention } from '@ptah-extension/shared';
import { MEMORY_TOKENS } from '../di/tokens';
import type { MemoryOwnerLiveness } from '../memory-owner-liveness';
import type { PartitionChange } from '../memory-partition';
import type { MemoryStore } from '../memory.store';
import type { MemoryLifecycleStore } from './memory-lifecycle.store';

export const MEMORY_BOT_RETENTION_SQL = {
  COUNT_OWNED: 'SELECT COUNT(*) AS n FROM memories WHERE owner_bot_id = ?',
  OWNED_ROOTS:
    'SELECT DISTINCT workspace_root FROM memories WHERE owner_bot_id = ?',
  DELETE_OWNED_MEMORIES: 'DELETE FROM memories WHERE owner_bot_id = ?',
  DELETE_OWNED_QUEUE: 'DELETE FROM observation_queue WHERE owner_bot_id = ?',
} as const;

export type MemoryRetentionLiveness = Pick<
  MemoryOwnerLiveness,
  'assertAvailable'
>;
export type MemoryRetentionConnection = Pick<SqliteConnectionService, 'db'>;
export type MemoryRetentionDeleteGuard = Pick<
  MemoryLifecycleStore,
  'canDelete'
>;
export type MemoryRetentionCounters = Pick<
  MemoryStore,
  'markPartitionsChanged'
>;

@injectable()
export class MemoryBotRetentionParticipant implements BotRetentionParticipant {
  readonly ownsMemory = true as const;

  constructor(
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS)
    private readonly liveness: MemoryRetentionLiveness,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: MemoryRetentionConnection,
    @inject(MEMORY_TOKENS.MEMORY_LIFECYCLE_STORE)
    private readonly deleteGuard: MemoryRetentionDeleteGuard,
    @inject(MEMORY_TOKENS.MEMORY_STORE)
    private readonly counters: MemoryRetentionCounters,
  ) {}

  /**
   * Owned memory count of the bot. Bot history and active work do not exist
   * on the memory side in phase 2a. `supported` is false while the
   * availability gate refuses (registration incomplete or database closed),
   * so delete refuses instead of tombstoning without a purge path.
   */
  inspect(bot: BotRecord): {
    memory: number;
    history: number;
    activeWork: boolean;
    supported: boolean;
  } {
    const botId = requireBotId(bot.id);
    try {
      this.liveness.assertAvailable();
    } catch (error: unknown) {
      // Fail closed: an unavailable gate is reported as `supported: false`,
      // which makes delete refuse BOT_RETENTION_UNAVAILABLE. Other errors rethrow.
      if (isUnavailable(error)) {
        return { memory: 0, history: 0, activeWork: false, supported: false };
      }
      throw error;
    }
    const row = this.connection.db
      .prepare(MEMORY_BOT_RETENTION_SQL.COUNT_OWNED)
      .get(botId) as { n: number | bigint } | undefined;
    return {
      memory: Number(row?.n ?? 0),
      history: 0,
      activeWork: false,
      supported: true,
    };
  }

  /**
   * Keep removes nothing. Purge deletes the bot's memories (with every
   * dependent row) and its owned queue rows inside the caller's transaction,
   * and returns a post-commit step that bumps only the purged `[botId, root]`
   * partition counters. Every refusal throws before the first statement.
   */
  applyInTransaction(
    botId: string,
    retention: BotRetention,
  ): BotRetentionApplied {
    const owner = requireBotId(botId);
    this.liveness.assertAvailable();
    if (retention.memory !== 'purge') return { memoryRemoved: 0 };

    const db = this.connection.db;
    if (!db.inTransaction) {
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory purge must run inside the bot delete transaction',
      );
    }
    const roots = (
      db.prepare(MEMORY_BOT_RETENTION_SQL.OWNED_ROOTS).all(owner) as Array<{
        workspace_root: string | null;
      }>
    ).map((row) => row.workspace_root);
    if (roots.length > 0 && !this.deleteGuard.canDelete().allowed) {
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory cannot be purged while the vector extension is unavailable',
      );
    }
    // A bot owning no memory skips the memories DELETE: with vec unloaded,
    // preparing it fails on the vec cleanup trigger even for zero rows.
    const memoryRemoved =
      roots.length === 0
        ? 0
        : Number(
            db
              .prepare(MEMORY_BOT_RETENTION_SQL.DELETE_OWNED_MEMORIES)
              .run(owner).changes,
          );
    db.prepare(MEMORY_BOT_RETENTION_SQL.DELETE_OWNED_QUEUE).run(owner);
    if (memoryRemoved === 0) return { memoryRemoved };

    const changes: PartitionChange[] = roots.map((root) => ({
      ownerBotId: owner,
      root,
    }));
    return {
      memoryRemoved,
      afterCommit: () => this.counters.markPartitionsChanged(changes),
    };
  }
}

function requireBotId(botId: unknown): string {
  if (typeof botId !== 'string' || botId.trim() === '') {
    throw new MemoryOwnershipError(
      'OWNER_CONTEXT_MISSING',
      'Bot memory retention needs a bot id',
    );
  }
  return botId;
}

function isUnavailable(error: unknown): boolean {
  return (
    error instanceof MemoryOwnershipError && error.code === 'MEMORY_UNAVAILABLE'
  );
}
