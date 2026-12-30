import {
  BOT_DRAFT_LIMITS,
  canonicalBotDraftJson,
} from '@ptah-extension/shared';
import { BotDraftError } from './bot-draft-errors';
import { runDraftRepo } from './bot-draft-mapping';
import type { BotDraftRepositoryPort } from './bot-draft-ports';

/** Enforces payload size, per-root-session rate, and pending draft store quotas. */
export class BotDraftLimits {
  private readonly proposalCallTimes = new Map<string, number[]>();

  /** Rejects canonical draft payloads larger than 64 KB. */
  assertPayloadWithinSizeLimit(payload: unknown): void {
    const bytes = Buffer.byteLength(canonicalBotDraftJson(payload), 'utf8');
    if (bytes > BOT_DRAFT_LIMITS.draftJsonMaxBytes) {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'Draft payload exceeds the 64 KB size limit.',
      );
    }
  }

  /** Enforces 10 proposal calls per 10-minute rolling window per root session. */
  enforceProposalRateLimit(rootSessionId: string, now: number): void {
    const windowStart = now - BOT_DRAFT_LIMITS.proposalCallWindowMs;
    const active = (this.proposalCallTimes.get(rootSessionId) ?? []).filter(
      (ts) => ts > windowStart,
    );
    if (active.length >= BOT_DRAFT_LIMITS.proposalCallsPerWindow) {
      this.proposalCallTimes.set(rootSessionId, active);
      throw new BotDraftError('DRAFT_LIMIT');
    }
    active.push(now);
    this.proposalCallTimes.set(rootSessionId, active);
  }

  /** Enforces 5 pending drafts per root session and 20 pending drafts across the store. */
  enforcePendingLimits(
    repository: BotDraftRepositoryPort,
    rootSessionId: string,
    supersededCount: number,
  ): void {
    const rootPending = runDraftRepo(() =>
      repository.countPending({ rootSessionId }),
    );
    if (rootPending - supersededCount >= BOT_DRAFT_LIMITS.pendingPerSession) {
      throw new BotDraftError('DRAFT_LIMIT');
    }
    const storePending = runDraftRepo(() => repository.countPending({}));
    if (storePending - supersededCount >= BOT_DRAFT_LIMITS.pendingPerStore) {
      throw new BotDraftError('DRAFT_LIMIT');
    }
  }
}
