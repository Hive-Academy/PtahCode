/**
 * Capture-time owner resolution (bots phase 2a, plan 3.1 Entry paths, F9).
 *
 * Decides who owns the memory captured from a session before the trigger
 * drains its queue or reads its transcript. It has no queue or transcript
 * dependency: it only reads provenance, checks liveness and admits. Order:
 *
 * 1. Availability gate. An incomplete gate defers every session, ordinary ones
 *    included, because without the gate an unknown session cannot be told
 *    apart from a bot session (F9: never `none` on an incomplete gate).
 * 2. Provenance lookup. A lookup failure is `MEMORY_UNAVAILABLE`, never `none`.
 * 3. No row: `none` (an ordinary session, today's behaviour).
 * 4. A refused row: `DELEGATE_ADMISSION_REFUSED` (child) or
 *    `PROVENANCE_UNRESOLVED` (root).
 * 5. A child: every parent up to the root must be active, of the same bot, at
 *    the same canonical root, with a live bot.
 * 6. A non-null `cwd` must canonicalise to the provenance root.
 * 7. `admit` with the provenance root as run root and requested root.
 */

import { inject, injectable } from 'tsyringe';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  type AdmittedBotAccess,
  type BotSessionProvenance,
  type CaptureOwnerResolution,
  type IBotMemoryAdmission,
  type IBotSessionAssociation,
  type IMemoryOwnerResolver,
} from '@ptah-extension/memory-contracts';
import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type { MemoryOwnerLiveness } from './memory-owner-liveness';
import {
  ORDINARY_QUEUE_SCOPE,
  queueScopeFromAccess,
  type QueueScope,
} from './memory-partition';

/** The liveness checks the resolver runs. */
export type MemoryOwnerResolverLiveness = Pick<
  MemoryOwnerLiveness,
  'isLive' | 'assertAvailable'
>;

/** The provenance reads the resolver runs; it never writes provenance. */
export type MemoryOwnerProvenanceReader = Pick<IBotSessionAssociation, 'get'>;

/** Bound on the parent chain of a delegate session; a longer chain is refused. */
export const MAX_DELEGATE_CHAIN_DEPTH = 16;

type ActiveProvenance = Extract<BotSessionProvenance, { state: 'active' }>;

/** The queue scope of a resolved session: `ordinary` for `none`. */
export function captureQueueScope(
  resolution: CaptureOwnerResolution,
): QueueScope {
  return resolution.kind === 'none'
    ? ORDINARY_QUEUE_SCOPE
    : queueScopeFromAccess(resolution.access);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

@injectable()
export class MemoryOwnerResolver implements IMemoryOwnerResolver {
  constructor(
    @inject(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION)
    private readonly provenance: MemoryOwnerProvenanceReader,
    @inject(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION)
    private readonly admission: IBotMemoryAdmission,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS)
    private readonly liveness: MemoryOwnerResolverLiveness,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
  ) {}

  resolveForSession(
    sessionId: string,
    cwd: string | null,
  ): CaptureOwnerResolution {
    this.assertAvailable();

    const own = this.lookup(sessionId);
    if (own === null) return { kind: 'none' };

    if (own.state === 'refused') {
      throw own.role === 'child'
        ? new MemoryOwnershipError(
            'DELEGATE_ADMISSION_REFUSED',
            `The delegate session provenance is refused (${own.refusalReason})`,
          )
        : new MemoryOwnershipError(
            'PROVENANCE_UNRESOLVED',
            `The bot session provenance is refused (${own.refusalReason})`,
          );
    }

    const root = own.workspaceRoot;
    const canonicalRoot = normalizeWorkspaceRoot(root);
    if (own.role === 'child') this.assertParentChain(own, canonicalRoot);

    if (cwd !== null) {
      if (
        typeof cwd !== 'string' ||
        cwd.trim() === '' ||
        normalizeWorkspaceRoot(cwd) !== canonicalRoot
      ) {
        throw new MemoryOwnershipError(
          'ROOT_RULE_VIOLATION',
          'The session working directory is not the bot run root',
        );
      }
    }

    return { kind: 'bot', access: this.admit(own.botId, root) };
  }

  /** Runs the gate; a failure that is not a typed refusal is unavailability. */
  private assertAvailable(): void {
    try {
      this.liveness.assertAvailable();
    } catch (error: unknown) {
      if (error instanceof MemoryOwnershipError) throw error;
      this.logger.error(
        '[MemoryOwnerResolver] availability check failed',
        toError(error),
      );
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory is unavailable: the availability check failed',
      );
    }
  }

  /**
   * Reads provenance. A failed read cannot tell an ordinary session from a bot
   * session, so it is `MEMORY_UNAVAILABLE` (logged with its cause), never `none`.
   */
  private lookup(sessionId: string): BotSessionProvenance | null {
    try {
      return this.provenance.get(sessionId);
    } catch (error: unknown) {
      this.logger.error(
        '[MemoryOwnerResolver] provenance lookup failed',
        toError(error),
      );
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory is unavailable: the provenance lookup failed',
      );
    }
  }

  /**
   * Walks from the child to its root session. Each parent must be active, of
   * the child's bot, at the child's canonical root and with a live bot. A
   * missing parent, a cycle or a chain deeper than the bound is refused.
   */
  private assertParentChain(
    child: ActiveProvenance,
    canonicalRoot: string,
  ): void {
    const visited = new Set<string>([child.sessionId]);
    let current: ActiveProvenance = child;
    for (let depth = 0; depth < MAX_DELEGATE_CHAIN_DEPTH; depth++) {
      const parentId = current.parentSessionId;
      if (parentId === null || parentId.trim() === '') {
        throw this.delegateRefused('the delegate session has no parent');
      }
      const parent = this.lookup(parentId);
      if (parent === null || parent.state !== 'active') {
        throw this.delegateRefused('a parent session is unknown or refused');
      }
      if (visited.has(parent.sessionId)) {
        throw this.delegateRefused('the parent chain has a cycle');
      }
      visited.add(parent.sessionId);
      if (parent.botId !== child.botId) {
        throw this.delegateRefused('a parent session belongs to another bot');
      }
      if (normalizeWorkspaceRoot(parent.workspaceRoot) !== canonicalRoot) {
        throw this.delegateRefused('a parent session runs at another root');
      }
      if (!this.isLive(parent.botId)) {
        throw this.delegateRefused('the parent bot is no longer live');
      }
      if (parent.role === 'root') return;
      current = parent;
    }
    throw this.delegateRefused('the parent chain is too deep');
  }

  /** A liveness read that throws means the store cannot answer. */
  private isLive(botId: string): boolean {
    try {
      return this.liveness.isLive(botId);
    } catch (error: unknown) {
      this.logger.error(
        '[MemoryOwnerResolver] parent liveness check failed',
        toError(error),
      );
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory is unavailable: the liveness check failed',
      );
    }
  }

  private admit(botId: string, root: string): AdmittedBotAccess {
    try {
      return this.admission.admit({
        botId,
        runRoot: root,
        requested: { root },
      });
    } catch (error: unknown) {
      if (error instanceof MemoryOwnershipError) throw error;
      this.logger.error(
        '[MemoryOwnerResolver] admission failed',
        toError(error),
      );
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory is unavailable: admission failed',
      );
    }
  }

  private delegateRefused(reason: string): MemoryOwnershipError {
    return new MemoryOwnershipError(
      'DELEGATE_ADMISSION_REFUSED',
      `Delegate memory admission refused: ${reason}`,
    );
  }
}
