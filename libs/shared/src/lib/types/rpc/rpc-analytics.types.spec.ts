import {
  UsageFactSchema,
  UsageRepositoryTotalsSchema,
  UsageSourceStatusSchema,
  UsageSummaryParamsSchema,
  UsageSummarySchema,
  UsageTopSessionSchema,
  UsageWorktreeTotalsSchema,
} from './rpc-analytics.types';

const OLD_STATUS = { sourceId: 'claude-ledger', status: 'partial', reason: 'Scan stopped', scannedFiles: 3 };
const OLD_REPOSITORY = {
  repositoryId: 'C:/repo', worktreePaths: ['C:/repo', 'C:/repo-wt'],
  inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: null,
  knownCostMicroUsd: 1200, hasUnknownTokens: true,
};
const WORKTREE = {
  path: 'C:/repo-wt', inputTokens: 4, outputTokens: 2, cacheReadTokens: 0,
  cacheWriteTokens: 1, knownCostMicroUsd: null, hasUnknownTokens: false,
};
const SUMMARY_BASE = {
  version: 1, generatedAt: '2026-10-26T12:00:00.000Z', timeZone: 'UTC',
  fromDay: '2026-10-20', untilDayExclusive: '2026-10-27', facts: [],
  pricing: { source: 'bundled', asOf: null },
};

describe('usage analytics source status and worktree totals', () => {
  it.each([
    ['old shape', OLD_STATUS, true],
    ['severity and reason code', { ...OLD_STATUS, severity: 'actionable', reasonCode: 'time-budget' }, true],
    ['info caveat', { ...OLD_STATUS, status: 'complete', severity: 'info', reasonCode: 'permanent-caveat' }, true],
    ['unknown reason code', { ...OLD_STATUS, reasonCode: 'disk-full' }, false],
    ['unknown severity', { ...OLD_STATUS, severity: 'warning' }, false],
    ['unknown extra field', { ...OLD_STATUS, detail: 'x' }, false],
  ])('source status: %s', (_label, value, expected) => {
    expect(UsageSourceStatusSchema.safeParse(value).success).toBe(expected);
  });

  it.each([
    ['old shape', OLD_REPOSITORY, true],
    ['worktree totals', { ...OLD_REPOSITORY, worktrees: [WORKTREE], worktreeCount: 2 }, true],
    ['unavailable worktree totals', { ...OLD_REPOSITORY, worktreeCount: 2, worktreeTotalsUnavailableReason: 'Query failed' }, true],
    ['1000 worktrees', { ...OLD_REPOSITORY, worktrees: Array.from({ length: 1000 }, () => WORKTREE) }, true],
    ['1001 worktrees', { ...OLD_REPOSITORY, worktrees: Array.from({ length: 1001 }, () => WORKTREE) }, false],
    ['negative worktree count', { ...OLD_REPOSITORY, worktreeCount: -1 }, false],
    ['over-long unavailable reason', { ...OLD_REPOSITORY, worktreeTotalsUnavailableReason: 'x'.repeat(501) }, false],
    ['unknown extra field', { ...OLD_REPOSITORY, worktreeLabel: 'x' }, false],
  ])('repository totals: %s', (_label, value, expected) => {
    expect(UsageRepositoryTotalsSchema.safeParse(value).success).toBe(expected);
  });

  it.each([
    ['valid row', WORKTREE, true],
    ['null token count', { ...WORKTREE, inputTokens: null }, false],
    ['empty path', { ...WORKTREE, path: '' }, false],
    ['missing unknown-token flag', { ...WORKTREE, hasUnknownTokens: undefined }, false],
    ['unknown extra field', { ...WORKTREE, label: 'x' }, false],
  ])('worktree totals: %s', (_label, value, expected) => {
    expect(UsageWorktreeTotalsSchema.safeParse(value).success).toBe(expected);
  });

  it('parses old and new summaries', () => {
    expect(UsageSummarySchema.safeParse({ ...SUMMARY_BASE, sources: [OLD_STATUS], repositories: [OLD_REPOSITORY] }).success).toBe(true);
    expect(UsageSummarySchema.safeParse({
      ...SUMMARY_BASE,
      sources: [{ ...OLD_STATUS, severity: 'info', reasonCode: 'no-local-history' }],
      repositories: [{ ...OLD_REPOSITORY, worktrees: [WORKTREE], worktreeCount: 1 }],
    }).success).toBe(true);
  });
});

describe('usage analytics contract', () => {
  it.each(['claude-opus-5[1m]', 'claude-opus-4@1m', 'Gemini 3.1 Pro (High)'])('accepts provider model %s only in model fields', (modelId) => {
    expect(UsageFactSchema.shape.modelId.parse(modelId)).toBe(modelId);
    expect(UsageTopSessionSchema.shape.modelId.parse(modelId)).toBe(modelId);
    expect(UsageFactSchema.shape.providerId.safeParse(modelId).success).toBe(false);
    expect(UsageFactSchema.shape.sourceId.safeParse(modelId).success).toBe(false);
    expect(UsageTopSessionSchema.shape.sessionId.safeParse(modelId).success).toBe(false);
  });

  it.each(['<script>', '<synthetic>', '', ' ', 'x'.repeat(161)])('rejects invalid model %s', (modelId) => {
    expect(UsageFactSchema.shape.modelId.safeParse(modelId).success).toBe(false);
    expect(UsageTopSessionSchema.shape.modelId.safeParse(modelId).success).toBe(false);
  });

  it('validates bounded session rows and nullable unpriced cost', () => {
    const row = { sessionId: 'abc', title: 'Session', providerId: 'anthropic', modelId: 'm', costUsd: null, unpriced: true, tokens: 20, messageCount: 1, subagentCount: 0, lastActive: '2026-10-20T00:00:00.000Z' };
    expect(UsageTopSessionSchema.safeParse(row).success).toBe(true);
    expect(UsageTopSessionSchema.safeParse({ ...row, title: '' }).success).toBe(false);
    expect(UsageTopSessionSchema.safeParse({ ...row, tokens: -1 }).success).toBe(false);
  });
  it('accepts only dashboard ranges', () => {
    expect(UsageSummaryParamsSchema.safeParse({ range: 90 }).success).toBe(true);
    expect(UsageSummaryParamsSchema.safeParse({ range: 200 }).success).toBe(false);
  });

  it('rejects inconsistent unknown costs and unsafe counters', () => {
    const fact = {
      day: '2026-10-20', providerId: 'anthropic', modelId: 'claude',
      inputUncachedTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0,
      outputTokens: 1, costUsd: null, cacheSavingsUsd: null, costSource: 'unpriced', sourceId: 'claude-ledger',
    };
    expect(UsageFactSchema.safeParse(fact).success).toBe(true);
    expect(UsageFactSchema.safeParse({ ...fact, costUsd: 0 }).success).toBe(false);
    expect(UsageFactSchema.safeParse({ ...fact, cacheSavingsUsd: -1 }).success).toBe(false);
    expect(UsageFactSchema.safeParse({ ...fact, cacheSavingsUsd: Number.NaN }).success).toBe(false);
    expect(UsageFactSchema.safeParse({ ...fact, cacheSavingsUsd: 0.02 }).success).toBe(true);
    expect(UsageFactSchema.safeParse({ ...fact, inputUncachedTokens: Number.MAX_SAFE_INTEGER + 1 }).success).toBe(false);
    expect(UsageFactSchema.safeParse({ ...fact, day: '2026-02-30' }).success).toBe(false);
  });
});
