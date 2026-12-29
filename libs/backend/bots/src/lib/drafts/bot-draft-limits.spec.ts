import { BOT_DRAFT_LIMITS } from '@ptah-extension/shared';
import { BotDraftError } from './bot-draft-errors';
import { BotDraftLimits } from './bot-draft-limits';
import type { BotDraftRepositoryPort, BotDraftRow } from './bot-draft-ports';

function makeRepoStub(counts: {
  byRoot?: Record<string, number>;
  total?: number;
}): BotDraftRepositoryPort {
  return {
    insert: () => undefined,
    get: () => null,
    findByClientKey: () => null,
    findPendingCreateByName: () => [],
    countPending: (filter: { rootSessionId?: string }) => {
      if (filter.rootSessionId !== undefined) {
        return counts.byRoot?.[filter.rootSessionId] ?? 0;
      }
      return counts.total ?? 0;
    },
    replaceRevision: () => false,
    setStatus: () => false,
    claimAccept: () => false,
    completeAccept: () => false,
    releaseAccept: () => false,
    listStaleAccepting: (): BotDraftRow[] => [],
    expireDue: () => [],
    expireSession: () => [],
  };
}

describe('BotDraftLimits', () => {
  it('enforces the 64 KB canonical JSON payload size limit', () => {
    const limits = new BotDraftLimits();
    expect(() =>
      limits.assertPayloadWithinSizeLimit({ ok: true }),
    ).not.toThrow();

    const oversized = {
      text: 'a'.repeat(BOT_DRAFT_LIMITS.draftJsonMaxBytes + 1),
    };
    expect(() => limits.assertPayloadWithinSizeLimit(oversized)).toThrow(
      BotDraftError,
    );
  });

  it('enforces 10 proposal calls per 10-minute rolling window per rootSessionId', () => {
    const limits = new BotDraftLimits();
    const start = 1_000_000;
    for (let i = 0; i < BOT_DRAFT_LIMITS.proposalCallsPerWindow; i++) {
      limits.enforceProposalRateLimit('root-1', start + i * 100);
    }
    expect(() =>
      limits.enforceProposalRateLimit('root-1', start + 2_000),
    ).toThrow(new BotDraftError('DRAFT_LIMIT'));

    // Separate rootSessionId has its own quota
    expect(() =>
      limits.enforceProposalRateLimit('root-2', start + 2_000),
    ).not.toThrow();

    // Rolling window expires after 10 minutes
    expect(() =>
      limits.enforceProposalRateLimit(
        'root-1',
        start + BOT_DRAFT_LIMITS.proposalCallWindowMs + 1,
      ),
    ).not.toThrow();
  });

  it('enforces 5 pending per rootSessionId and 20 per store minus superseded drafts', () => {
    const limits = new BotDraftLimits();

    expect(() =>
      limits.enforcePendingLimits(
        makeRepoStub({ byRoot: { 'root-1': 5 }, total: 5 }),
        'root-1',
        0,
      ),
    ).toThrow(new BotDraftError('DRAFT_LIMIT'));

    // Superseding 1 draft makes room for the replacement
    expect(() =>
      limits.enforcePendingLimits(
        makeRepoStub({ byRoot: { 'root-1': 5 }, total: 5 }),
        'root-1',
        1,
      ),
    ).not.toThrow();

    expect(() =>
      limits.enforcePendingLimits(
        makeRepoStub({ byRoot: { 'root-1': 1 }, total: 20 }),
        'root-1',
        0,
      ),
    ).toThrow(new BotDraftError('DRAFT_LIMIT'));
  });
});
