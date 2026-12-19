import { z } from 'zod';

const id = z.string().min(1).max(160).regex(/^[\w.\-:/]+$/);
const modelIdSchema = z.string().min(1).max(160).regex(/^[\w.\-:/@[\]()]+(?: [\w.\-:/@[\]()]+)*$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) =>
  !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) &&
  new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(value),
);
const instant = z.string().datetime({ offset: false });
const count = z.number().int().nonnegative().safe();
const usd = z.number().finite().nonnegative();

export const UsageSummaryParamsSchema = z.object({
  range: z.union([z.literal(7), z.literal(30), z.literal(90)]),
  workspace: z.string().min(1).max(4096).optional(),
}).strict();
export type UsageRangeDays = 7 | 30 | 90;
export type UsageSummaryParams = z.infer<typeof UsageSummaryParamsSchema>;

export const SessionCostBasisSchema = z.enum(['reported', 'estimated', 'covered-by-subscription', 'unknown']);

export const UsageFactSchema = z.object({
  day, providerId: id, modelId: modelIdSchema,
  inputUncachedTokens: count, cacheReadTokens: count,
  cacheWriteTokens: count, outputTokens: count,
  costUsd: usd.nullable(), knownCostUsd: usd.optional(), cacheSavingsUsd: usd.nullable(),
  costSource: z.enum(['provider-reported', 'model-priced', 'unpriced']),
  costBasis: SessionCostBasisSchema.optional(),
  requestCount: count.optional(), sourceId: id,
}).strict().refine((value) =>
  (value.costUsd === null) === (value.costSource === 'unpriced'),
);
export type CostSource = 'provider-reported' | 'model-priced' | 'unpriced';
export type UsageFact = z.infer<typeof UsageFactSchema>;

export const UsageTopSessionSchema = z.object({
  sessionId: id, title: z.string().min(1).max(500), providerId: id, modelId: modelIdSchema,
  costUsd: usd.nullable(), unpriced: z.boolean(), tokens: count,
  messageCount: count, subagentCount: count, lastActive: instant,
}).strict();
export type UsageTopSession = z.infer<typeof UsageTopSessionSchema>;

/** Whether a non-complete source needs user action or is an informational caveat. */
export const UsageSourceSeveritySchema = z.enum(['actionable', 'info']);
export type UsageSourceSeverity = z.infer<typeof UsageSourceSeveritySchema>;

/** Machine-readable cause of a partial or unavailable source status. */
export const UsageSourceReasonCodeSchema = z.enum([
  'time-budget', 'fact-limit', 'importing', 'malformed-records',
  'source-unreadable', 'no-local-history', 'no-dated-source',
  'permanent-caveat', 'valuation-partial', 'source-failed',
]);
export type UsageSourceReasonCode = z.infer<typeof UsageSourceReasonCodeSchema>;

export const UsageSourceStatusSchema = z.object({
  sourceId: id,
  status: z.enum(['complete', 'partial', 'unavailable']),
  reason: z.string().max(500).optional(),
  scannedFiles: count.optional(), malformedRecords: count.optional(),
  coverageStart: day.optional(),
  severity: UsageSourceSeveritySchema.optional(),
  reasonCode: UsageSourceReasonCodeSchema.optional(),
}).strict();
export type UsageSourceStatus = z.infer<typeof UsageSourceStatusSchema>;

export const UsageWorktreeTotalsSchema = z.object({
  path: z.string().min(1).max(4096),
  inputTokens: count, outputTokens: count,
  cacheReadTokens: count, cacheWriteTokens: count,
  knownCostMicroUsd: count.nullable(),
  hasUnknownTokens: z.boolean(),
}).strict();
export type UsageWorktreeTotals = z.infer<typeof UsageWorktreeTotalsSchema>;

export const UsageRepositoryTotalsSchema = z.object({
  repositoryId: z.string().min(1).max(4096),
  worktreePaths: z.array(z.string().min(1).max(4096)).max(1000),
  inputTokens: count.nullable(), outputTokens: count.nullable(),
  cacheReadTokens: count.nullable(), cacheWriteTokens: count.nullable(),
  knownCostMicroUsd: count.nullable(),
  hasUnknownTokens: z.boolean(),
  valuationPartialReason: z.string().max(500).optional(),
  // Valid combinations: `worktrees` and `worktreeCount` together (the count is
  // the full total, `worktrees` may be a capped subset) with no reason; or only
  // `worktreeTotalsUnavailableReason`; or none of the three.
  worktrees: z.array(UsageWorktreeTotalsSchema).max(1000).optional(),
  worktreeCount: count.optional(),
  /**
   * Why per-worktree totals are missing, as a plain clause without a leading
   * "worktree totals" (for example "stopped after the 2 s time budget"). The
   * dashboard shows it after its own "Worktree totals unavailable:" prefix.
   */
  worktreeTotalsUnavailableReason: z.string().max(500).optional(),
}).strict();
export type UsageRepositoryTotals = z.infer<typeof UsageRepositoryTotalsSchema>;

export const UsageSummarySchema = z.object({
  version: z.literal(1), generatedAt: instant, timeZone: z.literal('UTC'),
  fromDay: day, untilDayExclusive: day,
  facts: z.array(UsageFactSchema).max(100000),
  topSessions: z.array(UsageTopSessionSchema).max(5).optional(),
  sessionCount: count.optional(), messageCount: count.optional(),
  subagentCount: count.optional(),
  sources: z.array(UsageSourceStatusSchema).max(100),
  repositories: z.array(UsageRepositoryTotalsSchema).max(100).optional(),
  pricing: z.object({
    source: z.enum(['openrouter', 'bundled', 'unavailable']),
    asOf: instant.nullable(),
  }).strict(),
}).strict();
export type UsageSummary = z.infer<typeof UsageSummarySchema>;
