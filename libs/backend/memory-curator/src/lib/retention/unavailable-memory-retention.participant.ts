/**
 * Memory retention owner for hosts without a complete memory ownership gate
 * (bots phase 2a, P7). It claims memory ownership but always reports
 * `supported: false`, so `BotApplicationService.delete` refuses with
 * `BOT_RETENTION_UNAVAILABLE` instead of tombstoning a bot whose private
 * memory could not be purged or kept under the chosen retention.
 */

import { injectable } from 'tsyringe';
import type {
  BotRetentionApplied,
  BotRetentionParticipant,
} from '@ptah-extension/bots';
import { MemoryOwnershipError } from '@ptah-extension/memory-contracts';
import type { BotRecord } from '@ptah-extension/shared';

@injectable()
export class UnavailableMemoryRetentionParticipant implements BotRetentionParticipant {
  readonly ownsMemory = true as const;

  inspect(_bot: BotRecord): {
    memory: number;
    history: number;
    activeWork: boolean;
    supported: boolean;
  } {
    return { memory: 0, history: 0, activeWork: false, supported: false };
  }

  /** Never reached through delete (unsupported refuses first); refuses if called. */
  applyInTransaction(): BotRetentionApplied {
    throw new MemoryOwnershipError(
      'MEMORY_UNAVAILABLE',
      'Bot memory retention is unavailable on this host',
    );
  }
}
