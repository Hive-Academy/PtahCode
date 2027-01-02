import { codexModelKey } from './sources/codex.source';
import {
  costMicroUsdFromRate,
  isUsageSentinelModelId,
  UNATTRIBUTED_MODEL_ID,
  UsageTopSessionSchema,
} from '@ptah-extension/shared';
import type {
  AppliedModelRate,
  UsageSourceStatus,
  UsageSummary,
} from '@ptah-extension/shared';
import {
  ANALYTICS_VALUATION_LIMIT,
  type AnalyticsUsageOverride,
  type SessionStatsRepository,
  type UsageImportStatus,
  type WorkspaceGrokTurnMatch,
} from '@ptah-extension/persistence-sqlite';
import { setImmediate as yieldImmediate } from 'node:timers/promises';
import type { ImportProviderId } from './collectors';
import type { RootListedSourceId } from './collectors/import-collector-ids';
import type { CodexImportCoverage } from './usage-reconciliation.types';
import { ABORTED, untilAborted } from './usage-deadline';
import type { UsagePricingService } from './usage-pricing.service';
import type { UsageContribution } from './usage-source.types';
import {
  importStatusesByProvider,
  type ImportStatusRead,
  type ProviderReadPlans,
} from './usage-source-gating';

/**
 * Status mapping and ledger valuation helpers of the usage summary. Statuses
 * are path-free; notes are derived at read time and never written.
 */

/** Every summary source id, in the long-standing order statuses are listed in. */
export const FALLBACK_SOURCE_IDS = [
  'claude-ledger',
  'codex',
  'opencode',
  'grok',
  'kimi-cli',
  'antigravity',
  'ollama-cloud',
] as const;
/** Imported providers, in the order their statuses have always been listed. */
export const IMPORTED_PROVIDER_IDS: readonly ImportProviderId[] = [
  'opencode',
  'grok',
  'kimi-cli',
  'antigravity',
];
export const USAGE_SOURCE_FAILED = 'Usage source failed';
const MAX_REASON = 500;

export type PriceSource = UsageSummary['pricing']['source'];
export type ValuationRows = Awaited<
  ReturnType<SessionStatsRepository['getAnalyticsValuationRows']>
>;

/** Token buckets of the replay rows a live Grok turn owns; input is uncached input. */
export interface GrokDiskTokens {
  uncached: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Statuses of the imported providers, keyed by provider id. A live-mode provider reports
 * its live reader's status with the live-mode note. A ledger-mode provider
 * reports its `usage_import_status` row with the import notes, and turns partial
 * when its live tail could not be read in full. Skipped records (for example
 * steps without token usage) are expected and never make a provider actionable.
 *
 * `liveStatuses` holds the status of each gated provider's live reader (live
 * mode or tail), keyed by provider id.
 */
export function importedProviderStatuses(
  read: ImportStatusRead,
  plans: ProviderReadPlans,
  ledgerProviders: ReadonlySet<string>,
  liveStatuses: ReadonlyMap<string, UsageSourceStatus>,
): UsageSourceStatus[] {
  if (read === 'aborted') {
    return IMPORTED_PROVIDER_IDS.map((sourceId) => ({
      sourceId,
      status: 'partial',
      reason: 'time-budget',
      reasonCode: 'time-budget',
      severity: 'actionable',
    }));
  }
  const rows = read === 'failed' ? null : importStatusesByProvider(read);
  return IMPORTED_PROVIDER_IDS.map((sourceId): UsageSourceStatus => {
    const plan = plans.providers[sourceId];
    const live = liveStatuses.get(sourceId);
    if (plan.mode === 'live') return liveModeStatus(sourceId, live, plan.notes);
    if (!rows) {
      return {
        sourceId,
        status: 'partial',
        reason: 'Import status could not be read',
        reasonCode: 'source-failed',
        severity: 'actionable',
      };
    }
    const base = withNotes(
      importedProviderStatus(
        sourceId,
        rows.get(sourceId),
        ledgerProviders.has(sourceId),
      ),
      plan.notes,
    );
    return plan.tail ? withTail(base, live) : base;
  });
}

/** Reason of a provider whose last cycle did not cover every root; see `importStatusRowStatus`. */
export const PARTIAL_COVERAGE_REASON =
  'Some local histories were not scanned in the last import cycle; totals may be incomplete';

function importedProviderStatus(
  sourceId: ImportProviderId,
  row: UsageImportStatus | undefined,
  hasRows: boolean,
): UsageSourceStatus {
  return importStatusRowStatus(sourceId, row, hasRows, 'complete');
}

/**
 * Status of a root-listed provider (Claude or Codex) from its `usage_import_status`
 * row and the coverage of its import cycle. Pass the coverage of the last cycle,
 * not of the live listing: a recovered listing does not cover the cycle that
 * already ran without some roots.
 */
export function rootListedProviderStatus(
  sourceId: RootListedSourceId,
  row: UsageImportStatus | undefined,
  hasRows: boolean,
  coverage: CodexImportCoverage,
): UsageSourceStatus {
  return importStatusRowStatus(sourceId, row, hasRows, coverage);
}

/**
 * - No row, or a first cycle still running: partial, importing.
 * - Partial coverage outranks a stale complete result: a caught-up timestamp from
 *   an earlier cycle and zero malformed records do not make it complete, and a
 *   partial cycle is never reported missing. A durable `error` keeps its reason.
 *   `partial` is a summary value only; the stored states do not change.
 * - Otherwise caught-up (or a later importing cycle) is complete unless records
 *   were malformed.
 */
function importStatusRowStatus(
  sourceId: string,
  row: UsageImportStatus | undefined,
  hasRows: boolean,
  coverage: CodexImportCoverage,
): UsageSourceStatus {
  const coverageStart =
    row?.windowStartMs != null
      ? { coverageStart: dayOf(row.windowStartMs) }
      : {};
  // A later cycle of a provider that already caught up keeps its imported totals.
  if (!row || (row.state === 'importing' && row.caughtUpAtMs === null)) {
    return {
      sourceId,
      status: 'partial',
      ...coverageStart,
      reason: 'Importing local history; totals may be incomplete',
      reasonCode: 'importing',
      severity: 'actionable',
    };
  }
  if (coverage === 'partial' && row.state !== 'error') {
    const malformed =
      row.malformedRecords > 0
        ? { malformedRecords: row.malformedRecords }
        : {};
    return {
      sourceId,
      status: 'partial',
      ...coverageStart,
      ...malformed,
      reason: PARTIAL_COVERAGE_REASON,
      reasonCode: 'importing',
      severity: 'actionable',
    };
  }
  if (row.state === 'caught-up' || row.state === 'importing') {
    if (row.malformedRecords === 0)
      return { sourceId, status: 'complete', ...coverageStart };
    return {
      sourceId,
      status: 'partial',
      ...coverageStart,
      malformedRecords: row.malformedRecords,
      reason: `${row.malformedRecords} malformed ${row.malformedRecords === 1 ? 'record was' : 'records were'} skipped`,
      reasonCode: 'malformed-records',
      severity: 'actionable',
    };
  }
  if (row.state === 'missing') {
    return {
      sourceId,
      status: 'unavailable',
      reason: 'No local history found',
      reasonCode: 'no-local-history',
      severity: 'info',
    };
  }
  return {
    sourceId,
    status: hasRows ? 'partial' : 'unavailable',
    ...coverageStart,
    reason: (row.lastError?.trim() || 'Local history could not be read').slice(
      0,
      MAX_REASON,
    ),
    reasonCode: 'source-unreadable',
    severity: 'actionable',
  };
}

function joinReason(...parts: readonly (string | undefined)[]): string {
  return parts
    .filter((part): part is string => Boolean(part))
    .join('; ')
    .slice(0, MAX_REASON);
}

/** A live-mode provider: totals come from its live reader, so its status does too. */
function liveModeStatus(
  sourceId: ImportProviderId,
  live: UsageSourceStatus | undefined,
  notes: readonly string[],
): UsageSourceStatus {
  if (!live)
    return {
      sourceId,
      status: 'partial',
      reason: 'time-budget',
      reasonCode: 'time-budget',
      severity: 'actionable',
    };
  const classified = classifyStatus({ ...live, sourceId });
  if (classified.status === 'complete') {
    return {
      ...classified,
      reason: joinReason(...notes),
      reasonCode: 'importing',
      severity: 'info',
    };
  }
  return { ...classified, reason: joinReason(classified.reason, ...notes) };
}

function withNotes(
  status: UsageSourceStatus,
  notes: readonly string[],
): UsageSourceStatus {
  if (!notes.length) return status;
  return {
    ...status,
    reason: joinReason(status.reason, ...notes),
    ...(status.status === 'complete' ? { severity: 'info' as const } : {}),
  };
}

/** A tail cut short or failed leaves newer usage out, so the provider is partial. */
function withTail(
  status: UsageSourceStatus,
  tail: UsageSourceStatus | undefined,
): UsageSourceStatus {
  const cause = tail === undefined ? 'time-budget' : tail.reason;
  if (
    cause !== 'time-budget' &&
    cause !== 'fact-limit' &&
    cause !== USAGE_SOURCE_FAILED
  )
    return status;
  return {
    ...status,
    status: 'partial',
    reason: joinReason(
      status.reason,
      `Newer usage could not be read live (${cause})`,
    ),
    reasonCode: cause === USAGE_SOURCE_FAILED ? 'source-failed' : cause,
    severity: 'actionable',
  };
}

/**
 * Tags a live-source status that has no classification yet: a budget or cap
 * needs attention, a missing local store is informational.
 */
export function classifyStatus(status: UsageSourceStatus): UsageSourceStatus {
  if (status.status === 'complete') return status;
  // A budget or cap overrides whatever the source classified before it was cut short.
  if (status.reason === 'time-budget' || status.reason === 'fact-limit') {
    return { ...status, reasonCode: status.reason, severity: 'actionable' };
  }
  if (status.severity !== undefined) return status;
  if (status.reason === USAGE_SOURCE_FAILED)
    return { ...status, reasonCode: 'source-failed', severity: 'actionable' };
  if (
    status.status === 'unavailable' &&
    status.reason !== undefined &&
    /\bmissing$/i.test(status.reason)
  ) {
    return { ...status, reasonCode: 'no-local-history', severity: 'info' };
  }
  return { ...status, severity: 'actionable' };
}

/** Lists statuses in the long-standing source order whichever way they were produced. */
export function orderStatuses(
  statuses: readonly UsageSourceStatus[],
): UsageSourceStatus[] {
  const rank = (sourceId: string): number => {
    const index = (FALLBACK_SOURCE_IDS as readonly string[]).indexOf(sourceId);
    return index === -1 ? FALLBACK_SOURCE_IDS.length : index;
  };
  return [...statuses].sort((a, b) => rank(a.sourceId) - rank(b.sourceId));
}

/** Statuses for the sources after `lastIndex` that did not run. */
export function skippedSources(
  sourceIds: readonly string[],
  lastIndex: number,
  reason: 'time-budget' | 'fact-limit',
): UsageSourceStatus[] {
  return sourceIds
    .slice(lastIndex + 1)
    .map((sourceId) => ({ sourceId, status: 'unavailable', reason }));
}

/**
 * Whether the disk prompts matched to a Grok ledger row account for all of
 * that row's usage. Timestamps alone only show the prompts fall inside the
 * row's coverage window, not that no other completion contributed to it, so
 * a reported-cost override needs the token buckets to agree. The row's input
 * is accepted as either the uncached input (current ACP producer) or the gross
 * input Grok reports (older rows).
 */
export function coversGrokTurn(
  match: WorkspaceGrokTurnMatch,
  disk: GrokDiskTokens,
): boolean {
  if (match.inputTokens === null || match.outputTokens === null) return false;
  const cacheRead = match.cacheReadTokens ?? 0;
  const cacheWrite = match.cacheWriteTokens ?? 0;
  if (
    match.outputTokens !== disk.output ||
    cacheRead !== disk.cacheRead ||
    cacheWrite !== disk.cacheWrite
  )
    return false;
  return (
    match.inputTokens === disk.uncached ||
    match.inputTokens === disk.uncached + disk.cacheRead + disk.cacheWrite
  );
}

/**
 * Sum two optional known costs across ledger slices. When neither slice had a
 * known cost the field stays absent, so the UI shows "no data" and not $0.00.
 */
export function mergeKnownCost(
  prior: number | undefined,
  next: number | undefined,
): { knownCostUsd?: number } {
  if (prior === undefined && next === undefined) return {};
  return { knownCostUsd: (prior ?? 0) + (next ?? 0) };
}

export function usableModel(model: string): boolean {
  return (
    model !== 'unknown' &&
    !isUsageSentinelModelId(model) &&
    UsageTopSessionSchema.shape.modelId.safeParse(model).success
  );
}

export function validContribution(
  row: UsageContribution,
  since: number,
  until: number,
): boolean {
  return (
    Number.isFinite(row.timestampMs) &&
    row.timestampMs >= since &&
    row.timestampMs < until &&
    [
      row.inputUncachedTokens,
      row.cacheReadTokens,
      row.cacheWriteTokens,
      row.outputTokens,
    ].every((n) => Number.isSafeInteger(n) && n >= 0)
  );
}

/**
 * The rollout collector stores a cache-write count. It leaves out the model when a record withdrew
 * it, or when no record within its search bound decides it. The stored row does not tell these
 * apart. In both cases an unseen switch is possible, so the model at the head of the file is not
 * evidence for such a row, and the row stays unattributed.
 */
export function hasWithdrawnModel(
  row: Pick<ValuationRows[number], 'producer' | 'cacheWriteTokens'>,
): boolean {
  return row.producer === 'transcript-replay' && row.cacheWriteTokens !== null;
}

export async function valueLedgerRows(
  rows: ValuationRows,
  models: ReadonlyMap<string, string | null>,
  pricing: Pick<UsagePricingService, 'price'>,
  signal: AbortSignal,
  catalogBudget: AbortController,
) {
  const overrides: (AnalyticsUsageOverride & { timestampMs: number })[] = [];
  let priceSource: PriceSource = 'unavailable';
  let lastYield = performance.now();
  let timedOut = false;
  for (const row of rows.slice(0, ANALYTICS_VALUATION_LIMIT)) {
    if (performance.now() - lastYield >= 20) {
      await yieldImmediate();
      lastYield = performance.now();
    }
    if (signal.aborted) {
      timedOut = true;
      break;
    }
    const modelWithdrawn = hasWithdrawnModel(row);
    const observedModel =
      row.providerId === 'openai-codex' &&
      row.modelId === UNATTRIBUTED_MODEL_ID &&
      row.nativeSessionId &&
      !modelWithdrawn
        ? models.get(codexModelKey(row.accountRef, row.nativeSessionId))
        : undefined;
    const resolvedModel =
      observedModel && usableModel(observedModel) ? observedModel : undefined;
    const modelId = resolvedModel ?? row.modelId;
    const {
      rowId,
      revision,
      timestampMs,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
    } = row;
    let costMicroUsd: number | undefined;
    let costBasis: AnalyticsUsageOverride['costBasis'];
    // A row that kept its own rate is valued with it, never with the current
    // rate card: a later price change cannot rewrite what the turn cost. Rows
    // without a complete rate fall back to the catalog exactly as before.
    const storedRate = storedModelRate(row);
    const storedCost =
      storedRate !== null &&
      inputTokens !== null &&
      outputTokens !== null &&
      cacheReadTokens !== null &&
      cacheWriteTokens !== null
        ? costMicroUsdFromRate(storedRate, {
            input: inputTokens,
            output: outputTokens,
            cacheHit: cacheReadTokens,
            cacheCreation: cacheWriteTokens,
          })
        : null;
    if (storedRate !== null && storedCost !== null) {
      costMicroUsd = storedCost;
      costBasis =
        row.costBasis !== null && row.costBasis !== 'unknown'
          ? row.costBasis
          : 'estimated';
      if (storedRate.source === 'openrouter' || priceSource === 'unavailable')
        priceSource = storedRate.source;
    } else if (
      row.needsPrice &&
      usableModel(modelId) &&
      inputTokens !== null &&
      outputTokens !== null &&
      cacheReadTokens !== null &&
      cacheWriteTokens !== null
    ) {
      const priced = await untilAborted(
        pricing.price(
          {
            key: String(rowId),
            timestampMs,
            providerId: row.providerId,
            modelId,
            sourceId: 'claude-ledger',
            // The repository normalizes gross Codex lane input to disjoint buckets.
            inputUncachedTokens: inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
          },
          catalogBudget,
        ),
        signal,
      );
      if (priced === ABORTED) {
        timedOut = true;
        break;
      }
      if (priced.costSource === 'model-priced' && priced.costUsd !== null) {
        const microUsd = Math.round(priced.costUsd * 1_000_000);
        if (Number.isSafeInteger(microUsd) && microUsd >= 0) {
          costMicroUsd = microUsd;
          costBasis = priced.costBasis;
          if (
            priced.priceSource === 'openrouter' ||
            priceSource === 'unavailable'
          )
            priceSource = priced.priceSource;
        }
      }
    }
    if (resolvedModel !== undefined || costMicroUsd !== undefined) {
      overrides.push({
        rowId,
        revision,
        timestampMs,
        modelId: resolvedModel,
        costMicroUsd,
        costBasis,
      });
    }
  }
  return {
    overrides,
    priceSource,
    timedOut,
    capped: rows.length > ANALYTICS_VALUATION_LIMIT,
  };
}

/** The rate stored with a ledger row, or null when the row predates rate storage. */
function storedModelRate(row: ValuationRows[number]): AppliedModelRate | null {
  const source = row.pricingSource;
  if (
    source !== 'openrouter' &&
    source !== 'bundled' &&
    source !== 'unavailable'
  )
    return null;
  return {
    inputMicroUsdPerMtok: row.inputRateMicroUsdPerMtok,
    outputMicroUsdPerMtok: row.outputRateMicroUsdPerMtok,
    cacheReadMicroUsdPerMtok: row.cacheReadRateMicroUsdPerMtok,
    cacheCreationMicroUsdPerMtok: row.cacheCreationRateMicroUsdPerMtok,
    source,
    version: null,
  };
}
