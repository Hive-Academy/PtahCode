import { inject, injectable } from 'tsyringe';
import type {
  BotRunPolicyLookup,
  BotRunPolicyLookupIds,
  BotRunPolicyProvider,
} from '@ptah-extension/agent-sdk';
import {
  PERSISTENCE_TOKENS,
  type BotLivenessReader,
  type BotRepository,
  type BotRunRepository,
  type StoredBotRun,
  type StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import { BotRunPolicySnapshotSchema } from '@ptah-extension/shared';

function normalizeId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Live SQLite-backed {@link BotRunPolicyProvider}.
 *
 * Looks up bot session policy by session identity (`sessionId` / `routingId`)
 * on every call and fails closed when the repository is absent, throws, or
 * holds a superseded/failed link, non-active run, dead bot, or malformed policy
 * snapshot.
 */
@injectable()
export class SqliteBotRunPolicyProvider implements BotRunPolicyProvider {
  constructor(
    @inject(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY, { isOptional: true })
    private readonly runRepository: BotRunRepository | null = null,
    @inject(PERSISTENCE_TOKENS.BOT_REPOSITORY, { isOptional: true })
    private readonly botRepository:
      (BotRepository & Partial<BotLivenessReader>) | null = null,
  ) {}

  lookup(ids: BotRunPolicyLookupIds): BotRunPolicyLookup {
    if (!this.runRepository) {
      return {
        kind: 'unavailable',
        reason: 'Bot run repository is unavailable.',
      };
    }

    const sessionId = normalizeId(ids.sessionId);
    const routingId = normalizeId(ids.routingId);
    if (!sessionId && !routingId) {
      return { kind: 'none' };
    }

    try {
      const link = this.resolveLink(sessionId, routingId);
      if ('kind' in link) {
        return link;
      }
      if (!link.found) {
        return { kind: 'none' };
      }

      const sessionLink = link.found;
      if (sessionLink.state === 'superseded') {
        return {
          kind: 'refused',
          reason: 'Bot session link has been superseded.',
        };
      }
      if (sessionLink.state === 'failed') {
        return {
          kind: 'refused',
          reason: sessionLink.failure ?? 'Bot session link has failed.',
        };
      }
      if (sessionLink.state !== 'active' && sessionLink.state !== 'candidate') {
        return {
          kind: 'refused',
          reason: 'Bot session link is not active.',
        };
      }

      const run = this.resolvePolicyRun(sessionLink);
      if (!run) {
        return {
          kind: 'refused',
          reason: 'Bot session link has no recorded run.',
        };
      }
      if (run.state !== 'starting' && run.state !== 'running') {
        return {
          kind: 'refused',
          reason:
            run.state === 'queued'
              ? 'Bot run has not been claimed.'
              : `Bot run is ${run.state}.`,
        };
      }

      if (
        this.botRepository &&
        typeof this.botRepository.findLiveById === 'function'
      ) {
        const storedBot = this.botRepository.findLiveById(run.botId);
        if (!storedBot) {
          return {
            kind: 'refused',
            reason: 'Bot no longer exists.',
          };
        }
        if (!storedBot.definition) {
          return {
            kind: 'refused',
            reason: 'Bot definition is invalid or unsupported.',
          };
        }
        if (storedBot.definition.archivedAt !== null) {
          return {
            kind: 'refused',
            reason: 'Bot is archived.',
          };
        }
      }

      if (!run.config) {
        return {
          kind: 'refused',
          reason: 'Bot run configuration snapshot is missing.',
        };
      }

      const parsedPolicy = BotRunPolicySnapshotSchema.safeParse(
        run.config.policy,
      );
      if (!parsedPolicy.success) {
        return {
          kind: 'refused',
          reason: 'Bot run policy snapshot is invalid.',
        };
      }

      return {
        kind: 'active',
        botId: run.botId,
        runId: run.id,
        policy: parsedPolicy.data,
      };
    } catch (error: unknown) {
      const reason =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : 'Bot run policy store lookup failed.';
      return {
        kind: 'unavailable',
        reason,
      };
    }
  }

  private resolveLink(
    sessionId: string | undefined,
    routingId: string | undefined,
  ):
    | { readonly found: StoredBotSessionLink | null }
    | Extract<BotRunPolicyLookup, { kind: 'refused' }> {
    if (!this.runRepository) {
      return { found: null };
    }
    if (sessionId && routingId && sessionId !== routingId) {
      const bySession = this.runRepository.findLinkBySession(sessionId);
      const byRouting = this.runRepository.findLinkBySession(routingId);
      if (bySession && byRouting && bySession.id !== byRouting.id) {
        return {
          kind: 'refused',
          reason: 'Session identity conflicts with routing identity.',
        };
      }
      return { found: bySession ?? byRouting };
    }
    const id = sessionId ?? routingId;
    return { found: id ? this.runRepository.findLinkBySession(id) : null };
  }

  private resolvePolicyRun(link: StoredBotSessionLink): StoredBotRun | null {
    if (!this.runRepository) return null;
    return this.runRepository.activeOrLatestRun(link.id);
  }
}
