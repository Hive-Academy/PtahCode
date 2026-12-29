import {
  BotRunRepositoryError,
  type BotRunRepository,
} from '@ptah-extension/persistence-sqlite';
import type { BotRecord, BotRetention } from '@ptah-extension/shared';
import type {
  BotRetentionApplied,
  BotRetentionParticipant,
} from './bot-application.service';
import { BotDomainError } from './bot-schema-upgrades';

export type BotRunRetentionStore = Pick<
  BotRunRepository,
  'countRuns' | 'purgeInTransaction'
>;

/**
 * Transactional history-retention participant for bot conversations, session
 * links, and runs (`ownsHistory: true`).
 *
 * `inspect` reports total runs and active work (in-flight runs or rollovers).
 * `applyInTransaction` rechecks active work inside the SQLite `BEGIN IMMEDIATE`
 * tombstone transaction so a run claimed after `inspect` still blocks delete,
 * then purges runs, links, and conversations before revisions are removed.
 */
export class BotRunRetentionParticipant implements BotRetentionParticipant {
  readonly ownsHistory = true as const;

  constructor(private readonly runRepository: BotRunRetentionStore) {}

  inspect(bot: BotRecord): {
    memory: number;
    history: number;
    activeWork: boolean;
    supported: boolean;
  } {
    try {
      const counts = this.runRepository.countRuns(bot.id);
      return {
        memory: 0,
        history: counts.total,
        activeWork: counts.active > 0 || counts.rollingOver > 0,
        supported: true,
      };
    } catch {
      return {
        memory: 0,
        history: 0,
        activeWork: false,
        supported: false,
      };
    }
  }

  applyInTransaction(
    botId: string,
    retention: BotRetention,
  ): BotRetentionApplied {
    try {
      const purged = this.runRepository.purgeInTransaction(botId, retention);
      return {
        memoryRemoved: 0,
        historyRemoved: purged.runsRemoved,
      };
    } catch (error: unknown) {
      if (
        error instanceof BotRunRepositoryError &&
        error.code === 'active-work'
      ) {
        throw new BotDomainError('BOT_ACTIVE_WORK', 'Bot has active work.');
      }
      throw new BotDomainError(
        'BOT_RETENTION_UNAVAILABLE',
        'Bot history retention is unavailable.',
      );
    }
  }
}

export type BoundRetentionApplier = Required<
  Pick<BotRetentionParticipant, 'applyInTransaction'>
>;

/**
 * Resolves the required memory owner and optional history owner across
 * registered retention participants, failing closed on any ambiguity,
 * unsupported state, or active work.
 */
export function resolveBotRetentionOwners(
  current: BotRecord,
  participants: readonly BotRetentionParticipant[],
  logger?: { debug(message: string): void },
): {
  memoryOwner: BoundRetentionApplier;
  historyOwner?: BoundRetentionApplier;
} {
  let memoryOwner: BotRetentionParticipant | undefined;
  let historyOwner: BotRetentionParticipant | undefined;
  let memoryOwners = 0;
  let historyOwners = 0;
  for (const participant of participants) {
    let ownership;
    try {
      ownership = participant.inspect(current);
    } catch (error: unknown) {
      logger?.debug(
        error instanceof Error
          ? 'Bot retention inspection failed.'
          : 'Bot retention inspection returned an unknown failure.',
      );
      throw new BotDomainError(
        'BOT_RETENTION_UNAVAILABLE',
        'Bot retention ownership could not be inspected.',
      );
    }
    if (ownership.activeWork) {
      throw new BotDomainError('BOT_ACTIVE_WORK', 'Bot has active work.');
    }
    if (!ownership.supported) {
      throw new BotDomainError(
        'BOT_RETENTION_UNAVAILABLE',
        'Bot retention ownership cannot be applied transactionally.',
      );
    }
    if (participant.ownsMemory === true) {
      memoryOwners++;
      memoryOwner = participant;
    } else if (ownership.memory !== 0) {
      throw new BotDomainError(
        'BOT_RETENTION_UNAVAILABLE',
        'External bot memory cannot be deleted transactionally.',
      );
    }
    if (participant.ownsHistory === true) {
      historyOwners++;
      historyOwner = participant;
    } else if (ownership.history !== 0) {
      throw new BotDomainError(
        'BOT_RETENTION_UNAVAILABLE',
        'Bot retention ownership cannot be applied transactionally.',
      );
    }
  }
  const applyMemory = memoryOwner?.applyInTransaction;
  if (memoryOwners !== 1 || !memoryOwner || typeof applyMemory !== 'function') {
    throw new BotDomainError(
      'BOT_RETENTION_UNAVAILABLE',
      'Bot memory retention is unavailable.',
    );
  }
  if (historyOwners > 1) {
    throw new BotDomainError(
      'BOT_RETENTION_UNAVAILABLE',
      'Bot history retention is unavailable.',
    );
  }
  if (historyOwners === 1) {
    const applyHistory = historyOwner?.applyInTransaction;
    if (!historyOwner || typeof applyHistory !== 'function') {
      throw new BotDomainError(
        'BOT_RETENTION_UNAVAILABLE',
        'Bot history retention is unavailable.',
      );
    }
    return {
      memoryOwner: { applyInTransaction: applyMemory.bind(memoryOwner) },
      historyOwner: { applyInTransaction: applyHistory.bind(historyOwner) },
    };
  }
  return {
    memoryOwner: { applyInTransaction: applyMemory.bind(memoryOwner) },
  };
}

/** Runs one retention participant synchronously inside the delete transaction. */
export function applyBotRetention(
  owner: BoundRetentionApplier,
  botId: string,
  retention: BotRetention,
  kind: 'memory' | 'history',
  logger?: { debug(message: string): void },
): BotRetentionApplied {
  let applied: BotRetentionApplied;
  try {
    applied = owner.applyInTransaction(botId, retention);
  } catch (error: unknown) {
    if (error instanceof BotDomainError) throw error;
    logger?.debug(
      error instanceof Error
        ? `Bot ${kind} retention failed: ${error.name}.`
        : `Bot ${kind} retention returned an unknown failure.`,
    );
    throw new BotDomainError(
      'BOT_RETENTION_UNAVAILABLE',
      `Bot ${kind} retention is unavailable.`,
    );
  }
  const count =
    kind === 'memory' ? applied.memoryRemoved : (applied.historyRemoved ?? 0);
  if (count === undefined || !Number.isSafeInteger(count) || count < 0) {
    throw new BotDomainError(
      'BOT_RETENTION_UNAVAILABLE',
      `Bot ${kind} retention is unavailable.`,
    );
  }
  return applied;
}
