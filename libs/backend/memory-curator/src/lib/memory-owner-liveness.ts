/**
 * Bot liveness for memory ownership (plan 3.1 Liveness, section 4 F9).
 *
 * `isLive` reads the `bots` row through the bot repository, which shares the
 * memory store's connection, so a check inside a store transaction sees a
 * tombstone committed by any other connection before that transaction began.
 * `assertAvailable` is the availability gate every owner service runs before
 * any I/O: a host whose registration stopped part-way, or whose database is
 * closed or failed to open, refuses bot memory instead of degrading it.
 */

import { inject, injectable } from 'tsyringe';
import {
  MemoryOwnershipError,
  type IMemoryOwnerLiveness,
} from '@ptah-extension/memory-contracts';
import {
  PERSISTENCE_TOKENS,
  type BotLivenessReader,
  type SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import { MEMORY_TOKENS } from './di/tokens';

/**
 * Mutable registration gate bound at `MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE`.
 * Incomplete until `registerMemoryCuratorServices` reaches its last statement.
 */
export interface MemoryOwnershipGate {
  registrationComplete: boolean;
}

/** The connection state the gate reads. */
export type MemoryOwnershipConnection = Pick<
  SqliteConnectionService,
  'isOpen' | 'unavailable'
>;

@injectable()
export class MemoryOwnerLiveness implements IMemoryOwnerLiveness {
  constructor(
    @inject(PERSISTENCE_TOKENS.BOT_REPOSITORY)
    private readonly bots: BotLivenessReader,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: MemoryOwnershipConnection,
    @inject(MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE)
    private readonly gate: MemoryOwnershipGate,
  ) {}

  /**
   * True when the bot exists and is not tombstoned (archived bots stay live,
   * P8). A blank id is never live. A malformed id or a closed connection
   * throws from the repository, which every caller treats as a refusal.
   *
   * An incomplete registration gate answers false without a read: a binding a
   * partial registrar left behind must not vouch for a bot (review fix 3).
   * False, not a throw, because every caller already treats false as a
   * refusal, and the queue flush then drops only the bot rows of its batch
   * instead of failing (and endlessly retrying) the ordinary rows with them.
   */
  isLive(botId: string): boolean {
    if (!this.gate.registrationComplete) return false;
    if (typeof botId !== 'string' || botId.trim() === '') return false;
    return this.bots.findLiveById(botId) !== null;
  }

  /**
   * Throws `MemoryOwnershipError('MEMORY_UNAVAILABLE')` unless registration
   * completed, the connection is open and it reports no unavailability.
   */
  assertAvailable(): void {
    if (!this.gate.registrationComplete) {
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory is unavailable: memory ownership registration is incomplete',
      );
    }
    if (!this.connection.isOpen || this.connection.unavailable !== null) {
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory is unavailable: the memory database is not open',
      );
    }
  }
}
