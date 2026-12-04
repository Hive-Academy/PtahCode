/**
 * Admission of bot memory calls (bots phase 2a, plan 3.1 Entry paths).
 *
 * `admit` is the only producer of `AdmittedBotAccess` on this host. It reads
 * the stored bot itself, so the definition scope and the memory scope always
 * come from storage and never from the caller, then applies the root rule and
 * `resolveMemoryPartition`. Order:
 *
 * 1. Availability gate (`MEMORY_UNAVAILABLE`) before any I/O.
 * 2. Request shape: an empty bot id is `OWNER_CONTEXT_MISSING`, an empty run
 *    root is `ROOT_RULE_VIOLATION`.
 * 3. Stored bot through `findLiveById`: missing or tombstoned is
 *    `OWNER_NOT_LIVE` (archived bots stay live, P8); a null definition is
 *    `OWNER_CONTEXT_MISSING`.
 * 4. Definition scope: a workspace definition admits only its own root.
 * 5. Requested flags: `global: true`, an omitted or `null` root, or a root
 *    other than the run root is `ROOT_RULE_VIOLATION`.
 * 6. `resolveMemoryPartition` with the stored memory scope.
 *
 * Admission does not touch session provenance: the request carries no session,
 * and the capture resolver registers and checks provenance before it calls
 * `admit` with the provenance root as `runRoot`.
 */

import { inject, injectable } from 'tsyringe';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  createAdmittedBotAccess,
  resolveMemoryPartition,
  type AdmittedBotAccess,
  type BotMemoryAdmissionRequest,
  type IBotMemoryAdmission,
} from '@ptah-extension/memory-contracts';
import {
  BotRepositoryError,
  PERSISTENCE_TOKENS,
  type BotLivenessReader,
  type StoredBot,
} from '@ptah-extension/persistence-sqlite';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type { MemoryOwnerLiveness } from './memory-owner-liveness';

/** The availability gate of `MemoryOwnerLiveness` that admission runs first. */
export type MemoryAvailabilityGate = Pick<
  MemoryOwnerLiveness,
  'assertAvailable'
>;

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === '';
}

@injectable()
export class BotMemoryAdmission implements IBotMemoryAdmission {
  constructor(
    @inject(PERSISTENCE_TOKENS.BOT_REPOSITORY)
    private readonly bots: BotLivenessReader,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS)
    private readonly availability: MemoryAvailabilityGate,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
  ) {}

  admit(request: BotMemoryAdmissionRequest): AdmittedBotAccess {
    this.availability.assertAvailable();

    if (
      typeof request !== 'object' ||
      request === null ||
      isBlank(request.botId)
    ) {
      throw new MemoryOwnershipError(
        'OWNER_CONTEXT_MISSING',
        'Bot memory admission requires a bot id',
      );
    }
    const { botId, runRoot } = request;
    if (isBlank(runRoot)) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'Bot memory admission requires the run root',
      );
    }

    const definition = this.loadDefinition(botId);

    if (
      definition.scope.kind === 'workspace' &&
      definition.scope.workspaceRoot !== runRoot
    ) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'The run root is outside the bot definition scope',
      );
    }

    const requested = request.requested;
    if (typeof requested !== 'object' || requested === null) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'Bot memory admission requires a requested root',
      );
    }
    if (requested.global === true) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'Bot memory access cannot be global',
      );
    }
    if (requested.root === undefined || requested.root === null) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'Bot memory access requires a named root',
      );
    }
    if (requested.root !== runRoot) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'The requested root does not match the run root',
      );
    }

    const partition = resolveMemoryPartition(
      { botId, memoryScope: definition.memoryScope, workspaceRoot: runRoot },
      requested.root,
    );
    return createAdmittedBotAccess({
      principalBotId: botId,
      partition,
      runRoot,
    });
  }

  /**
   * Reads the live bot. The repository rejects an id that cannot name a bot
   * with `BotRepositoryError('invalid')`, which is a not-live owner; any other
   * failure means the store cannot answer and is `MEMORY_UNAVAILABLE`, logged
   * with its cause because the typed refusal carries none.
   */
  private loadDefinition(botId: string): NonNullable<StoredBot['definition']> {
    let stored: StoredBot | null;
    try {
      stored = this.bots.findLiveById(botId);
    } catch (error: unknown) {
      if (error instanceof BotRepositoryError && error.code === 'invalid') {
        throw new MemoryOwnershipError(
          'OWNER_NOT_LIVE',
          'The bot does not exist or was deleted',
        );
      }
      this.logger.error(
        '[BotMemoryAdmission] bot lookup failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory is unavailable: the bot lookup failed',
      );
    }
    if (stored === null) {
      throw new MemoryOwnershipError(
        'OWNER_NOT_LIVE',
        'The bot does not exist or was deleted',
      );
    }
    const definition = stored.definition;
    if (definition === null || definition.id !== botId) {
      throw new MemoryOwnershipError(
        'OWNER_CONTEXT_MISSING',
        'The stored bot has no readable definition',
      );
    }
    return definition;
  }
}
