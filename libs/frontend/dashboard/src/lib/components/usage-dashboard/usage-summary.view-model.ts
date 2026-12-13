/** Dashboard view-model shapes and top-level summary builder. */
import type {
  UsageRangeDays, UsageRepositoryTotals, UsageSourceSeverity, UsageSourceStatus, UsageSummary,
  UsageTopSession, UsageWorktreeTotals,
} from '@ptah-extension/shared';
import { canonicalUsageProviderId } from '@ptah-extension/shared';
import { providerAccent } from '../provider-account-card/provider-accent';
import {
  daySpanLabel, enumerateDays, formatCount, formatDayShort, formatTableUsd, providerDisplayName, usageFamilyDisplayName,
  nameDisambiguators, pathSegments, repositoryDisplayName, usageModelDisplayName, worktreeLabel,
  worktreePathKey,
} from './usage-formatting';
import {
  KEY_SEPARATOR, buildDayRows, finalizeCost, finalizeSavings,
  foldUsageSummary, shareOf,
} from './usage-summary-fold';

// ---------------------------------------------------------------------------
// View-model shapes
// ---------------------------------------------------------------------------

/** One provider line under the raw token cost (requirement 2). */
export interface ProviderUsageRow {
  readonly providerId: string;
  readonly displayName: string;
  /** Sum of the provider's priced facts; `null` when none is priced. */
  readonly costUsd: number | null;
  /** `cost / totalCost`; `null` when the total is unknown or zero. */
  readonly shareOfCost: number | null;
  /** All four token classes summed over every fact of the provider. */
  readonly tokens: number;
  readonly accent: string;
  /** True when at least one of the provider's facts is unpriced. */
  readonly hasUnpricedFacts: boolean;
  /** Facts of the provider without a price — makes a known sum a lower bound. */
  readonly unpricedFactCount: number;
  /** Tokens of those unpriced facts, for the lower-bound tooltip. */
  readonly unpricedTokens: number;
  /** Sum of the provider's facts with known savings; `null` when none does. */
  readonly cacheSavingsUsd: number | null;
  /** Facts without savings data — makes any known sum a lower bound. */
  readonly savingsUnknownFactCount: number;
}

/** KPI strip inputs (requirement 4). `null` means unknown, never zero. */
export interface UsageKpis {
  readonly includesSubscriptionCost?: boolean;
  readonly includesApiRateEstimate?: boolean;
  readonly sessionCount: number;
  readonly messageCount: number;
  readonly subagentCount: number;
  readonly processedTokens: number;
  readonly processedPerActiveDay: number | null;
  readonly activeDayCount: number;
  readonly cachedInputTokens: number;
  /** Cached share of observed input (cached + uncached); `null` without input. */
  readonly cachedShareOfInput: number | null;
  readonly uncachedInputTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  /**
   * What cached reads would have cost at the full input rate minus what they
   * cost, summed over the facts that report it. `null` when no in-window fact
   * reports savings — never zero, never guessed.
   */
  readonly cacheSavingsUsd: number | null;
  /** In-window facts whose `cacheSavingsUsd` is null. */
  readonly cacheSavingsUnknownFactCount: number;
  /**
   * `(rawCost + savings) / rawCost`. `null` unless savings is fully known
   * and the raw cost is known and positive — a lower bound gets no multiple.
   */
  readonly savingsMultiple: number | null;
}

/** Cost-quality panel inputs (requirement 6), as token shares by source. */
export interface UsageCostQuality {
  readonly providerReportedTokenShare: number | null;
  readonly modelPricedTokenShare: number | null;
  readonly unpricedTokenShare: number | null;
  readonly cacheSavingsUsd: number | null;
  readonly cacheSavingsUnknownFactCount: number;
}

/** Per-provider daily series for the stacked bar chart. */
export interface ProviderDailySeries {
  readonly providerId: string;
  readonly displayName: string;
  readonly accent: string;
  /** One entry per day, oldest first; unpriced facts contribute 0 to cost. */
  readonly costValues: readonly number[];
  /** Per day: true when the provider had an unpriced fact that day. */
  readonly costUnknownByDay: readonly boolean[];
  readonly tokenValues: readonly number[];
}

/** One row of the Model breakdown (requirement 5). */
export interface ModelBreakdownRow {
  readonly subscriptionCostUsd?: number;
  readonly providerId: string;
  readonly modelId: string;
  readonly modelDisplayName: string;
  readonly costUsd: number | null;
  readonly shareOfCost: number | null;
  readonly tokens: number;
  readonly unpriced: boolean;
  readonly cacheSavingsUsd: number | null;
  readonly savingsUnknownFactCount: number;
}

/** One row of the Day breakdown (requirement 5). */
export interface DayBreakdownRow {
  readonly day: string;
  readonly costUsd: number | null;
  readonly shareOfCost: number | null;
  readonly tokens: number;
  /** Facts of the day without a price — makes a known sum a lower bound. */
  readonly unpricedFactCount: number;
  /** Highest-cost model of the day; falls back to highest tokens; else `null`. */
  readonly topModelId: string | null;
  readonly topModelDisplayName: string | null;
  readonly cacheSavingsUsd: number | null;
  readonly savingsUnknownFactCount: number;
}

export interface UsageSessionRow extends UsageTopSession {
  readonly modelDisplayName: string;
}

/** One worktree of a repository card, keyed by {@link worktreePathKey}. */
export interface WorktreeRow {
  readonly key: string;
  /** Full stored path, for the row's title. */
  readonly path: string;
  /** Worktree folder name. */
  readonly label: string;
  /**
   * Shortest run of parent folders that tells this row apart from rows with
   * the same folder name ("projects/app"); `null` when the name is unique.
   */
  readonly detail: string | null;
  /** All four token classes; `null` when the summary carries no per-worktree totals. */
  readonly tokens: number | null;
  /** Known priced cost; `null` when nothing is priced or totals are absent. */
  readonly knownCostUsd: number | null;
  /** True when some of the worktree's tokens are unpriced. */
  readonly hasUnknownTokens: boolean;
}

export interface UsageRepositoryRow extends UsageRepositoryTotals {
  /** Folder name of the repository; `repositoryId` stays the identity. */
  readonly displayName: string;
  /**
   * Parent folders that tell this repository apart from another with the same
   * display name; `null` when the name is unique.
   */
  readonly displayDetail: string | null;
  readonly recordedTokens: number;
  /** Known priced cost of the repository; `null` when nothing is priced. */
  readonly knownCostUsd: number | null;
  readonly knownCostLabel: string;
  /** True count of distinct worktrees, also when the row list is capped. */
  readonly worktreeCount: number;
  /**
   * Per-worktree totals sorted by known cost (unpriced last), tokens, path;
   * without totals, the de-duplicated paths sorted by path.
   */
  readonly worktreeRows: readonly WorktreeRow[];
  /** True when the count exceeds the rows the summary carries. */
  readonly worktreeCapped: boolean;
  readonly worktreeUnavailableReason: string | undefined;
}

/** One source line of the status area: provider name and a plain reason. */
export interface UsageSourceNote {
  readonly sourceId: string;
  readonly displayName: string;
  readonly text: string;
}

/** Per chart day: whether no, some or every recording source had started. */
export type NotRecordedMarker = 'none' | 'partial' | 'full';

export interface UsageViewModel {
  readonly repositories: readonly UsageRepositoryRow[];
  readonly topSessions: readonly UsageSessionRow[];
  readonly range: UsageRangeDays | null;
  readonly days: readonly string[];
  readonly dateSpanLabel: string;
  /** Sum of every priced fact; `null` when no fact in range has a price. */
  readonly totalCostUsd: number | null;
  /**
   * In-window facts without a price. Any value above zero makes
   * `totalCostUsd` a lower bound ("≥") and every cost share a share of
   * *known priced cost*, never of the full cost.
   */
  readonly totalCostUnpricedFactCount: number;
  /** Tokens of those unpriced facts, for the lower-bound tooltip. */
  readonly totalCostUnpricedTokens: number;
  /** Per day: true when the day has at least one unpriced fact. */
  readonly dayCostUnknown: readonly boolean[];
  /** True when any source has an actionable degradation; a coverage gap alone never is one. */
  readonly isPartial: boolean;
  readonly emptyPartialMessage: string;
  readonly sources: readonly UsageSourceStatus[];
  /** Sources that need attention, with a readable reason (visible list). */
  readonly actionableSources: readonly UsageSourceNote[];
  /**
   * Informational caveats and coverage gaps of otherwise healthy sources
   * (collapsed "Notes" area); never a warning.
   */
  readonly infoSources: readonly UsageSourceNote[];
  /** Per chart day: how many recording sources had not started yet. */
  readonly notRecordedDays: readonly NotRecordedMarker[];
  /** Per chart day: display names of the sources not yet recording. */
  readonly notRecordedProviders: readonly (readonly string[])[];
  readonly providers: readonly ProviderUsageRow[];
  readonly kpis: UsageKpis;
  readonly quality: UsageCostQuality;
  readonly providerSeries: readonly ProviderDailySeries[];
  readonly modelRows: readonly ModelBreakdownRow[];
  readonly dayRows: readonly DayBreakdownRow[];
  /** True when at least one in-window fact carries usage. */
  readonly hasUsage: boolean;
  readonly outOfWindowFactCount: number;
}

/**
 * Fold a usage summary into the dashboard view model. `summary === null`
 * yields `null` (nothing loaded yet). `availableModels` resolves model
 * display names through the shared resolver.
 */
export function buildUsageViewModel(
  summary: UsageSummary | null,
  availableModels?: ReadonlyArray<{ id: string; name: string }>,
): UsageViewModel | null {
  if (!summary) return null;
  const days = enumerateDays(summary.fromDay, summary.untilDayExclusive);
  const {
    providers, models, dayModels, sourceTokens, dayUnpricedCount,
    totalCost, totalCostKnown, totalUnpricedFactCount, totalUnpricedTokens,
    includesSubscriptionCost, includesApiRateEstimate,
    totalSavings, savingsKnown, savingsUnknownFactCount, processed,
    cachedInput, uncachedInput, cacheWrites, output,
    outOfWindowFactCount, hasUsage,
  } = foldUsageSummary(summary, days);

  const totalCostUsd = totalCostKnown ? totalCost : null;
  const totalTokens = processed;

  const providerRows: ProviderUsageRow[] = Array.from(
    providers.entries(),
  ).map(([providerId, acc]) => ({
    providerId,
    displayName: usageFamilyDisplayName(providerId),
    costUsd: finalizeCost(acc),
    shareOfCost: shareOf(finalizeCost(acc), totalCostUsd),
    tokens: acc.tokens,
    accent: providerAccent(providerId),
    hasUnpricedFacts: acc.hasUnpriced,
    unpricedFactCount: acc.unpricedCount,
    unpricedTokens: acc.unpricedTokens,
    cacheSavingsUsd: finalizeSavings(acc),
    savingsUnknownFactCount: acc.savingsUnknown,
  }));
  providerRows.sort(
    (a, b) =>
      (b.costUsd ?? -1) - (a.costUsd ?? -1) ||
      b.tokens - a.tokens ||
      a.providerId.localeCompare(b.providerId),
  );

  const modelRows: ModelBreakdownRow[] = Array.from(models.values()).map(
    (acc) => ({
      providerId: acc.providerId,
      modelId: acc.modelId,
      modelDisplayName: acc.modelId
        ? usageModelDisplayName(acc.modelId, availableModels)
        : 'Model not recorded',
      costUsd: finalizeCost(acc),
      shareOfCost: shareOf(finalizeCost(acc), totalCostUsd),
      tokens: acc.tokens,
      unpriced: acc.unpriced,
      ...(acc.subscriptionCost === null ? {} : { subscriptionCostUsd: acc.subscriptionCost }),
      cacheSavingsUsd: finalizeSavings(acc),
      savingsUnknownFactCount: acc.savingsUnknown,
    }),
  );
  modelRows.sort(
    (a, b) =>
      (b.costUsd ?? -1) - (a.costUsd ?? -1) ||
      b.tokens - a.tokens ||
      `${a.providerId}${KEY_SEPARATOR}${a.modelId}`.localeCompare(
        `${b.providerId}${KEY_SEPARATOR}${b.modelId}`,
      ),
  );

  const activeDayCount = dayModels.size;
  const observedInput = cachedInput + uncachedInput;
  const kpis: UsageKpis = {
    includesSubscriptionCost,
    includesApiRateEstimate,
    sessionCount: summary.sessionCount ?? 0,
    messageCount: summary.messageCount ?? 0,
    subagentCount: summary.subagentCount ?? 0,
    processedTokens: processed,
    processedPerActiveDay:
      activeDayCount > 0 ? processed / activeDayCount : null,
    activeDayCount,
    cachedInputTokens: cachedInput,
    cachedShareOfInput:
      observedInput > 0 ? cachedInput / observedInput : null,
    uncachedInputTokens: uncachedInput,
    cacheWriteTokens: cacheWrites,
    outputTokens: output,
    cacheSavingsUsd: savingsKnown ? totalSavings : null,
    cacheSavingsUnknownFactCount: savingsUnknownFactCount,
    // The multiple is honest only when savings AND raw cost are fully known
    // and the cost is positive: one unpriced fact makes the denominator a
    // lower bound, so no multiple is shown at all.
    savingsMultiple:
      savingsKnown &&
      savingsUnknownFactCount === 0 &&
      totalUnpricedFactCount === 0 &&
      totalCostUsd !== null &&
      totalCostUsd > 0
        ? (totalCostUsd + totalSavings) / totalCostUsd
        : null,
  };

  const quality: UsageCostQuality = {
    providerReportedTokenShare: shareOf(
      sourceTokens.get('provider-reported') ?? 0,
      totalTokens,
    ),
    modelPricedTokenShare: shareOf(
      sourceTokens.get('model-priced') ?? 0,
      totalTokens,
    ),
    unpricedTokenShare: shareOf(sourceTokens.get('unpriced') ?? 0, totalTokens),
    cacheSavingsUsd: kpis.cacheSavingsUsd,
    cacheSavingsUnknownFactCount: savingsUnknownFactCount,
  };

  const providerSeries: ProviderDailySeries[] = providerRows.map((row) => {
    const acc = providers.get(row.providerId)!;
    return {
      providerId: row.providerId,
      displayName: row.displayName,
      accent: row.accent,
      costValues: acc.costByDay,
      costUnknownByDay: acc.costUnknownByDay,
      tokenValues: acc.tokensByDay,
    };
  });
  const dayRows: DayBreakdownRow[] = buildDayRows(
    days, dayModels, dayUnpricedCount, models, totalCostUsd, availableModels,
  );

  const sourceNotes = classifySources(summary.sources, summary.fromDay);
  const notRecorded = notRecordedByDay(summary.sources, days);

  return {
    repositories: buildRepositoryRows(summary.repositories ?? []),
    topSessions: (summary.topSessions ?? []).map((session) => ({
      ...session,
      providerId: canonicalUsageProviderId(session.providerId, session.modelId),
      modelDisplayName: session.modelId
        ? usageModelDisplayName(session.modelId, availableModels)
        : 'Model not recorded',
    })),
    range: days.length === 7 || days.length === 30 || days.length === 90
      ? (days.length as UsageRangeDays)
      : null,
    days,
    dateSpanLabel: daySpanLabel(days),
    totalCostUsd,
    totalCostUnpricedFactCount: totalUnpricedFactCount,
    totalCostUnpricedTokens: totalUnpricedTokens,
    dayCostUnknown: days.map((day) => (dayUnpricedCount.get(day) ?? 0) > 0),
    isPartial: summary.sources.some((source) => sourceSeverity(source) === 'actionable'),
    emptyPartialMessage: emptyPartialMessage(summary.sources, summary.fromDay),
    sources: summary.sources,
    actionableSources: sourceNotes.actionable,
    infoSources: sourceNotes.info,
    notRecordedDays: notRecorded.markers,
    notRecordedProviders: notRecorded.providers,
    providers: providerRows,
    kpis,
    quality,
    providerSeries,
    modelRows,
    dayRows,
    hasUsage,
    outOfWindowFactCount,
  };
}

// ---------------------------------------------------------------------------
// Repository worktrees
// ---------------------------------------------------------------------------

function buildRepositoryRows(repositories: readonly UsageRepositoryTotals[]): UsageRepositoryRow[] {
  const details = nameDisambiguators(repositories.map((repository) => {
    const segments = pathSegments(repository.repositoryId);
    // A git common dir ("…/PtahCode/.git") is named by its parent folder.
    if (segments.at(-1)?.toLowerCase() === '.git') segments.pop();
    return { name: repositoryDisplayName(repository.repositoryId), parents: segments.slice(0, -1) };
  }));
  return repositories.map((repository, index) => buildRepositoryRow(repository, details[index] ?? null));
}

function buildRepositoryRow(repository: UsageRepositoryTotals, displayDetail: string | null): UsageRepositoryRow {
  const knownCostUsd = repository.knownCostMicroUsd === null
    ? null
    : repository.knownCostMicroUsd / 1_000_000;
  const pathRows = dedupeWorktreePaths(repository.worktreePaths);
  const worktreeRows = withWorktreeDetails(repository.worktrees === undefined
    ? pathRows
    : mergeWorktreeTotals(repository.worktrees));
  // Rows are re-merged by key, so a smaller backend count never undercounts them.
  const worktreeCount = Math.max(repository.worktreeCount ?? pathRows.length, worktreeRows.length);
  return {
    ...repository,
    displayName: repositoryDisplayName(repository.repositoryId),
    displayDetail,
    recordedTokens: (repository.inputTokens ?? 0) + (repository.outputTokens ?? 0) +
      (repository.cacheReadTokens ?? 0) + (repository.cacheWriteTokens ?? 0),
    knownCostUsd,
    knownCostLabel: knownCostUsd === null ? 'No priced cost recorded' : formatTableUsd(knownCostUsd),
    worktreeCount,
    worktreeRows,
    worktreeCapped: worktreeCount > worktreeRows.length,
    worktreeUnavailableReason: repository.worktreeTotalsUnavailableReason,
  };
}

/** Smaller of two paths in code-unit order, as the store's `MIN(worktree_path)`. */
function minPath(a: string, b: string): string {
  return b < a ? b : a;
}

/** Rows with a parent-folder detail on each row whose folder name another row shares. */
function withWorktreeDetails(rows: readonly WorktreeRow[]): WorktreeRow[] {
  const details = nameDisambiguators(rows.map((row) => ({
    name: row.label,
    parents: pathSegments(row.path).slice(0, -1),
  })));
  return rows.map((row, index) => ({ ...row, detail: details[index] ?? null }));
}

/** Paths without totals: one row per key, sorted by path. */
function dedupeWorktreePaths(paths: readonly string[]): WorktreeRow[] {
  const byKey = new Map<string, string>();
  for (const path of paths) {
    const key = worktreePathKey(path);
    const seen = byKey.get(key);
    byKey.set(key, seen === undefined ? path : minPath(seen, path));
  }
  return Array.from(byKey, ([key, path]) => ({
    key,
    path,
    label: worktreeLabel(path),
    detail: null,
    tokens: null,
    knownCostUsd: null,
    hasUnknownTokens: false,
  })).sort((a, b) => a.path.localeCompare(b.path) || compareKeys(a.key, b.key));
}

interface WorktreeAccumulator {
  path: string;
  tokens: number;
  knownCostMicroUsd: number | null;
  hasUnknownTokens: boolean;
}

/**
 * Per-worktree totals merged by key (the store already groups; an older or
 * mixed store may not), sorted by known cost with unpriced rows last, then
 * tokens, then key.
 */
function mergeWorktreeTotals(worktrees: readonly UsageWorktreeTotals[]): WorktreeRow[] {
  const byKey = new Map<string, WorktreeAccumulator>();
  for (const worktree of worktrees) {
    const key = worktreePathKey(worktree.path);
    const tokens = worktree.inputTokens + worktree.outputTokens +
      worktree.cacheReadTokens + worktree.cacheWriteTokens;
    const seen = byKey.get(key);
    if (seen === undefined) {
      byKey.set(key, {
        path: worktree.path,
        tokens,
        knownCostMicroUsd: worktree.knownCostMicroUsd,
        hasUnknownTokens: worktree.hasUnknownTokens,
      });
      continue;
    }
    seen.path = minPath(seen.path, worktree.path);
    seen.tokens += tokens;
    seen.knownCostMicroUsd = seen.knownCostMicroUsd === null && worktree.knownCostMicroUsd === null
      ? null
      : (seen.knownCostMicroUsd ?? 0) + (worktree.knownCostMicroUsd ?? 0);
    seen.hasUnknownTokens ||= worktree.hasUnknownTokens;
  }
  return Array.from(byKey, ([key, acc]) => ({
    key,
    path: acc.path,
    label: worktreeLabel(acc.path),
    detail: null,
    tokens: acc.tokens,
    knownCostUsd: acc.knownCostMicroUsd === null ? null : acc.knownCostMicroUsd / 1_000_000,
    hasUnknownTokens: acc.hasUnknownTokens,
  })).sort((a, b) =>
    Number(a.knownCostUsd === null) - Number(b.knownCostUsd === null) ||
    (b.knownCostUsd ?? 0) - (a.knownCostUsd ?? 0) ||
    b.tokens - a.tokens ||
    compareKeys(a.key, b.key),
  );
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Source status and coverage
// ---------------------------------------------------------------------------

/** Reasons of `claude-ledger` that are permanent caveats, not a degradation. */
const LEDGER_CAVEAT_PREFIXES = [
  'Historical sessions were not backfilled',
  'Historical replay included',
] as const;

/**
 * How a source's status reads: `null` when it needs no note. Uses the
 * backend's `severity`; an older summary without it is classified from its
 * status, source id and reason text.
 */
export function sourceSeverity(source: UsageSourceStatus): UsageSourceSeverity | null {
  if (source.severity !== undefined) return source.severity;
  if (source.status === 'complete') return null;
  const reason = source.reason ?? '';
  if (legacyReasonCode(reason) !== undefined) return 'actionable';
  if (source.sourceId === 'ollama-cloud') return 'info';
  if (/missing/i.test(reason) || reason.includes('No dated local')) return 'info';
  if (source.sourceId === 'claude-ledger' &&
    LEDGER_CAVEAT_PREFIXES.some((prefix) => reason.startsWith(prefix))) {
    return 'info';
  }
  return 'actionable';
}

/** Raw reason strings an older backend sends in place of a reason code. */
function legacyReasonCode(reason: string | undefined): 'time-budget' | 'fact-limit' | undefined {
  return reason === 'time-budget' || reason === 'fact-limit' ? reason : undefined;
}

/** Plain-language reason of a source status, never a raw machine code. */
export function reasonText(source: UsageSourceStatus): string {
  const code = source.reasonCode ?? legacyReasonCode(source.reason);
  switch (code) {
    case 'time-budget':
      return 'stopped after its 10 s time budget; totals may be low';
    case 'fact-limit':
      return 'reached the usage row limit; totals may be low';
    case 'importing':
      return 'still importing history; earlier days may be incomplete';
    case 'malformed-records': {
      const skipped = source.malformedRecords;
      return skipped !== undefined && skipped > 0
        ? `skipped ${formatCount(skipped)} unreadable ${skipped === 1 ? 'record' : 'records'}; totals may be low`
        : 'skipped unreadable records; totals may be low';
    }
    case 'source-unreadable':
      return 'its local usage data could not be read; totals may be incomplete';
    case 'no-local-history':
      return 'no local history found';
    case 'no-dated-source':
      return 'no dated local usage history is available';
    case 'source-failed':
      return 'could not be loaded; totals may be incomplete';
    case 'valuation-partial':
      return source.reason ?? 'some stored usage could not be valued; costs may be low';
    case 'permanent-caveat':
      return source.reason ?? 'some usage details are not recorded';
    default:
      return source.reason ?? (source.status === 'unavailable' ? 'unavailable' : 'partially available');
  }
}

/**
 * First recorded day of a source whose coverage starts inside the range;
 * `null` when it covers the whole range, carries no coverage start, or is
 * unavailable.
 */
function coverageGapStart(source: UsageSourceStatus, fromDay: string): string | null {
  if (source.status === 'unavailable' || source.coverageStart === undefined) return null;
  return source.coverageStart > fromDay ? source.coverageStart : null;
}

/**
 * Splits source notes by severity. A coverage gap ("recorded since …") joins
 * the source's own note: it is actionable only when the source is, so a
 * young but healthy source is an info note, never a warning.
 */
function classifySources(
  sources: readonly UsageSourceStatus[],
  fromDay: string,
): { actionable: UsageSourceNote[]; info: UsageSourceNote[] } {
  const actionable: UsageSourceNote[] = [];
  const info: UsageSourceNote[] = [];
  for (const source of sources) {
    const severity = sourceSeverity(source);
    const gapStart = coverageGapStart(source, fromDay);
    const parts: string[] = [];
    if (severity !== null) parts.push(reasonText(source));
    if (gapStart !== null) parts.push(`recorded since ${formatDayShort(gapStart)}`);
    if (parts.length === 0) continue;
    const note = {
      sourceId: source.sourceId,
      displayName: providerDisplayName(source.sourceId),
      text: parts.join('; '),
    };
    (severity === 'actionable' ? actionable : info).push(note);
  }
  return { actionable, info };
}

/**
 * Empty-state explanation: the ledger's capture start, then a general note
 * when any other source is degraded or starts inside the range. Empty when
 * nothing is.
 */
function emptyPartialMessage(sources: readonly UsageSourceStatus[], fromDay: string): string {
  const parts = sources
    .filter((source) => source.sourceId === 'claude-ledger' &&
      source.coverageStart !== undefined && source.coverageStart > fromDay)
    .map((source) => `Usage before ${source.coverageStart} was not captured`);
  const othersDegraded = sources.some((source) =>
    sourceSeverity(source) === 'actionable' ||
    (source.sourceId !== 'claude-ledger' && coverageGapStart(source, fromDay) !== null));
  if (othersDegraded) {
    parts.push('Some usage sources are unavailable for this range, so totals may be incomplete');
  }
  return parts.length > 0 ? `${parts.join('. ')}.` : '';
}

/**
 * Whether a source recorded anything: not unavailable, and not an info-only
 * source without a coverage start (for example `ollama-cloud` with no dated
 * history), which has recorded nothing.
 */
function isRecordingSource(source: UsageSourceStatus): boolean {
  if (source.status === 'unavailable') return false;
  return source.coverageStart !== undefined || sourceSeverity(source) !== 'info';
}

/**
 * Chart markers per day. Every source that recorded anything counts; one
 * without a coverage start covers every day. A day is `full` when no such
 * source had started, `partial` when some had not.
 */
function notRecordedByDay(
  sources: readonly UsageSourceStatus[],
  days: readonly string[],
): { markers: NotRecordedMarker[]; providers: string[][] } {
  const recording = sources.filter(isRecordingSource);
  const markers: NotRecordedMarker[] = [];
  const providers: string[][] = [];
  for (const day of days) {
    const notStarted = recording.filter((source) =>
      source.coverageStart !== undefined && source.coverageStart > day);
    markers.push(notStarted.length === 0
      ? 'none'
      : notStarted.length === recording.length ? 'full' : 'partial');
    providers.push([...new Set(notStarted.map((source) => providerDisplayName(source.sourceId)))]);
  }
  return { markers, providers };
}
