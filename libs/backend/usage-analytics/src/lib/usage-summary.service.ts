import { inject, injectable } from 'tsyringe';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import {
  canonicalUsageModelId,
  canonicalUsageProviderId,
  UNATTRIBUTED_MODEL_ID,
  UNKNOWN_USAGE_PROVIDER_ID,
  UsageFactSchema,
  UsageSummaryParamsSchema,
  UsageSummarySchema,
  UsageTopSessionSchema,
} from '@ptah-extension/shared';
import {
  ANALYTICS_VALUATION_LIMIT,
  SessionStatsRepository,
  type AnalyticsUsageOverride,
} from '@ptah-extension/persistence-sqlite';
import type {
  UsageFact,
  UsageRepositoryTotals,
  UsageSummary,
  UsageSummaryParams,
  UsageSourceStatus,
  UsageTopSession,
} from '@ptah-extension/shared';
import { ClaudeLedgerSource } from './sources/claude-ledger.source';
import { ROOT_LISTED_PROVIDER_SOURCE_IDS } from './collectors/import-collector-ids';
import { CliSessionSource } from './cli-session.source';
import { CodexSource } from './sources/codex.source';
import { OpenCodeSource } from './sources/opencode.source';
import { GrokSource } from './sources/grok.source';
import { KimiSource } from './sources/kimi.source';
import { UsagePricingService } from './usage-pricing.service';
import { ABORTED, untilAborted } from './usage-deadline';
import {
  USAGE_RECONCILIATION_TOKENS,
  type UsageImportHealth,
  type UsageReconciliationRefresh,
} from './usage-reconciliation.service';
import type {
  ReconciliationSources,
  UsageLedgerChangedSink,
} from './usage-reconciliation.types';
import { USAGE_ANALYTICS_TOKENS } from './di/tokens';
import { CodexWarmRetry } from './codex-warm-retry';
import type {
  UsageContribution,
  UsageSource,
  UsageSourceResult,
} from './usage-source.types';
import {
  GATED_PROVIDER_IDS,
  isGatedProvider,
  planProviderReads,
  type GatedProviderId,
  type ImportStatusRead,
  type ProviderReadPlans,
} from './usage-source-gating';
import {
  classifyStatus,
  coversGrokTurn,
  dayOf,
  FALLBACK_SOURCE_IDS,
  importedProviderStatuses,
  mergeKnownCost,
  hasWithdrawnModel,
  orderStatuses,
  rootListedProviderStatus,
  skippedSources,
  usableModel,
  USAGE_SOURCE_FAILED,
  validContribution,
  valueLedgerRows,
  type GrokDiskTokens,
  type PriceSource,
  type ValuationRows,
} from './usage-summary-status';
import { setImmediate as yieldImmediate } from 'node:timers/promises';

const ROOT_IMPORTS = [
  {
    collector: 'claude-jsonl',
    sourceId: ROOT_LISTED_PROVIDER_SOURCE_IDS.claude,
    provider: 'anthropic',
  },
  {
    collector: 'codex-rollout',
    sourceId: ROOT_LISTED_PROVIDER_SOURCE_IDS.codex,
    provider: 'openai-codex',
  },
] as const;

/** Merge into the existing source entry, preserving live failures and budget limits. */
function withRootImportStatus(
  status: UsageSourceStatus,
  read: ImportStatusRead,
  ledgerProviders: ReadonlySet<string>,
): UsageSourceStatus {
  if (typeof read === 'string' || status.severity === 'actionable')
    return status;
  const root = ROOT_IMPORTS.find((entry) => entry.sourceId === status.sourceId);
  if (!root) return status;
  const row = read.find((entry) => entry.sourceId === root.collector);
  if (!row) return status;
  const imported = rootListedProviderStatus(
    root.sourceId,
    row,
    ledgerProviders.has(root.provider),
    row.cycleIncomplete ? 'partial' : 'complete',
  );
  // A healthy import cannot resolve a live caveat, and an empty listing does not invalidate live usage.
  return imported.severity === 'actionable'
    ? { ...status, ...imported }
    : status;
}

const DAY_MS = 86_400_000;
const SOURCE_BUDGET_MS = 10_000;
// Reserve room for source reads and ledger aggregation within Electron's 24 s RPC.
const CODEX_MODEL_BUDGET_MS = 5_000;
/** Per-repository bound on the worktree totals query, so one large repository cannot stall the summary. */
const WORKTREE_TOTALS_BUDGET_MS = 2_000;
const SOURCE_ABORT_GRACE_MS = 1_000;
const MAX_FACTS = 100_000;
const MAX_CACHED_SUMMARIES = 16;
const SUMMARY_CACHE_TTL_MS = 60_000;

function isSnapshotContentionError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === 'USAGE_SNAPSHOT_CONTENTION'
  );
}

interface CachedSummary {
  readonly utcDay: number;
  readonly ledgerToken: string;
  readonly importHealth: string;
  readonly codexWarmVersion: number;
  readonly storedAtMs: number;
  readonly summary: UsageSummary;
}

interface InFlightSummary {
  readonly controller: AbortController;
  readonly promise: Promise<UsageSummary>;
  activeCallers: number;
}
type WorktreeFields = Pick<
  UsageRepositoryTotals,
  'worktrees' | 'worktreeCount' | 'worktreeTotalsUnavailableReason'
>;
type UsageReadFilter = Parameters<
  SessionStatsRepository['getWorkspaceUsageGroups']
>[4];
/** Codex ownership evidence read in the same transaction as the ledger totals. */
type CodexOwnership = Awaited<
  ReturnType<SessionStatsRepository['readWorkspaceUsageSnapshot']>
>['codexThreads'];
type LaneWindows = Map<
  string,
  ReadonlyArray<{ startMs: number | null; endMs: number | null }>
>;

/**
 * One live reader for this call. `all` keeps every row (no session store, or
 * a provider the ledger never imports); `live` is a gated provider that never
 * caught up; `tail` reads only after the provider's import watermark, which
 * the ledger does not cover yet.
 */
interface PlannedSource {
  readonly id: string;
  readonly source: UsageSource;
  readonly since: number;
  readonly mode: 'all' | 'live' | 'tail';
}

@injectable()
export class UsageAnalyticsService {
  private readonly codex: CodexSource;
  private readonly ollama = new CliSessionSource('ollama-cloud');
  private readonly gatedReaders: Readonly<
    Record<GatedProviderId, UsageSource>
  > = {
    opencode: new OpenCodeSource(),
    grok: new GrokSource(),
    'kimi-cli': new KimiSource(),
  };
  /** Every live reader in `FALLBACK_SOURCE_IDS` order, used without the session store. */
  private readonly fallbackSources: readonly UsageSource[];
  /** Re-reads Codex off the request path after its read hit the time budget. */
  private readonly codexWarm: CodexWarmRetry | null;
  /** Bumped after a background Codex warm read finishes so cached summaries refresh. */
  private codexWarmVersion = 0;
  /** Unchanged-ledger summary cache (LRU capped at MAX_CACHED_SUMMARIES). */
  private readonly summaryCache = new Map<string, CachedSummary>();
  /** Last complete summary per `(range, workspacePath)` for contention fallback. */
  private readonly lastCompleteSummaries = new Map<string, UsageSummary>();
  /** Shared in-flight summary computations keyed by `[range, workspace, utcDay]`. */
  private readonly inFlight = new Map<string, InFlightSummary>();

  constructor(
    @inject(ClaudeLedgerSource) claude: UsageSource,
    @inject(UsagePricingService)
    private readonly pricing: Pick<UsagePricingService, 'price'>,
    @inject(TOKENS.LOGGER) private readonly logger: Pick<Logger, 'warn'>,
    @inject(SessionStatsRepository, { isOptional: true })
    private readonly statsRepository?: SessionStatsRepository,
    @inject(USAGE_RECONCILIATION_TOKENS.REFRESH, { isOptional: true })
    private readonly refresh?: UsageReconciliationRefresh,
    @inject(USAGE_RECONCILIATION_TOKENS.IMPORT_HEALTH, { isOptional: true })
    private readonly importHealth?: UsageImportHealth,
    @inject(USAGE_ANALYTICS_TOKENS.LEDGER_CHANGED_SINK, { isOptional: true })
    ledgerChanged?: UsageLedgerChangedSink,
    @inject(USAGE_RECONCILIATION_TOKENS.SOURCES, { isOptional: true })
    sources?: Pick<ReconciliationSources, 'listCodexRoots'>,
  ) {
    this.codex = new CodexSource(sources);
    this.fallbackSources = [
      claude,
      this.codex,
      this.gatedReaders.opencode,
      this.gatedReaders.grok,
      this.gatedReaders['kimi-cli'],
      new CliSessionSource('antigravity'),
      this.ollama,
    ];
    // Only a host that can tell its views warms Codex in the background.
    this.codexWarm = ledgerChanged
      ? new CodexWarmRetry(
          (workspace, from, to, budget) =>
            this.codex.read(workspace, from, to, budget),
          {
            notifyLedgerChanged: (reason) => {
              this.codexWarmVersion++;
              this.summaryCache.clear();
              ledgerChanged.notifyLedgerChanged(reason);
            },
          },
          logger,
        )
      : null;
  }

  /** workspace is an already authorized absolute workspace path from the RPC boundary. */
  async summarize(
    params: UsageSummaryParams,
    workspacePath: string,
    signal?: AbortSignal,
  ): Promise<UsageSummary> {
    const validated = UsageSummaryParamsSchema.parse(params);
    this.requestRefresh();
    const now = Date.now();
    const utcDay = Math.floor(now / DAY_MS);
    if (signal?.aborted) {
      return this.computeSummary(
        validated,
        workspacePath,
        now,
        utcDay,
        null,
        signal,
      );
    }

    const cacheKey = JSON.stringify([validated.range, workspacePath]);
    const health = this.importHealth?.getImportHealth() ?? 'stopped';
    const ledgerTokenBefore = await this.readLedgerChangeToken();
    if (ledgerTokenBefore !== null) {
      const cached = this.summaryCache.get(cacheKey);
      if (cached !== undefined) {
        if (
          now - cached.storedAtMs < SUMMARY_CACHE_TTL_MS &&
          cached.utcDay === utcDay &&
          cached.ledgerToken === ledgerTokenBefore &&
          cached.importHealth === health &&
          cached.codexWarmVersion === this.codexWarmVersion
        ) {
          // Refresh LRU order.
          this.summaryCache.delete(cacheKey);
          this.summaryCache.set(cacheKey, cached);
          return cached.summary;
        }
        this.summaryCache.delete(cacheKey);
      }
    }

    // An abort during the token read fires before this caller joins the shared
    // work, so its listener below would never release that work.
    if (signal?.aborted) {
      return this.computeSummary(
        validated,
        workspacePath,
        now,
        utcDay,
        null,
        signal,
      );
    }

    const flightKey = JSON.stringify([validated.range, workspacePath, utcDay]);
    let entry = this.inFlight.get(flightKey);
    if (!entry) {
      const controller = new AbortController();
      const promise = this.computeSummary(
        validated,
        workspacePath,
        now,
        utcDay,
        ledgerTokenBefore,
        controller.signal,
      ).finally(() => {
        if (this.inFlight.get(flightKey)?.promise === promise) {
          this.inFlight.delete(flightKey);
        }
      });
      entry = { controller, promise, activeCallers: 0 };
      this.inFlight.set(flightKey, entry);
    }

    entry.activeCallers++;
    let released = false;
    let abortedShared = false;
    const releaseCaller = (aborted: boolean): void => {
      if (released) return;
      released = true;
      entry.activeCallers--;
      if (aborted && entry.activeCallers === 0) {
        abortedShared = true;
        if (this.inFlight.get(flightKey) === entry) {
          this.inFlight.delete(flightKey);
        }
        entry.controller.abort();
      }
    };
    const onAbort = (): void => releaseCaller(true);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await untilAborted(entry.promise, signal);
      if (result === ABORTED) {
        // When this caller was the last active caller, `entry.controller` was
        // aborted too, so `entry.promise` settles promptly with the partial
        // summary of everything that already completed before the abort.
        if (abortedShared) return await entry.promise;
        return this.computeSummary(
          validated,
          workspacePath,
          Date.now(),
          utcDay,
          null,
          signal,
        );
      }
      return result;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      releaseCaller(false);
    }
  }

  private async readLedgerChangeToken(): Promise<string | null> {
    if (
      !this.statsRepository ||
      typeof this.statsRepository.getLedgerChangeToken !== 'function'
    ) {
      return null;
    }
    try {
      return await this.statsRepository.getLedgerChangeToken();
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; the summary is still
      // computed, but it is not cached.
      this.logger.warn('[UsageAnalytics] Ledger change token unavailable', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return null;
    }
  }

  private storeCachedSummary(
    cacheKey: string,
    utcDay: number,
    ledgerToken: string,
    importHealth: string,
    codexWarmVersion: number,
    storedAtMs: number,
    summary: UsageSummary,
  ): void {
    this.summaryCache.delete(cacheKey);
    this.summaryCache.set(cacheKey, {
      utcDay,
      ledgerToken,
      importHealth,
      codexWarmVersion,
      storedAtMs,
      summary,
    });
    while (this.summaryCache.size > MAX_CACHED_SUMMARIES) {
      const oldest = this.summaryCache.keys().next().value;
      if (oldest === undefined) break;
      this.summaryCache.delete(oldest);
    }
  }

  private storeLastCompleteSummary(
    cacheKey: string,
    summary: UsageSummary,
  ): void {
    this.lastCompleteSummaries.delete(cacheKey);
    this.lastCompleteSummaries.set(cacheKey, summary);
    while (this.lastCompleteSummaries.size > MAX_CACHED_SUMMARIES) {
      const oldest = this.lastCompleteSummaries.keys().next().value;
      if (oldest === undefined) break;
      this.lastCompleteSummaries.delete(oldest);
    }
  }

  private async computeSummary(
    validated: UsageSummaryParams,
    workspacePath: string,
    now: number,
    utcDay: number,
    ledgerTokenBefore: string | null,
    signal?: AbortSignal,
  ): Promise<UsageSummary> {
    const today = utcDay * DAY_MS;
    const healthAtStart = this.importHealth?.getImportHealth() ?? 'stopped';
    const codexWarmVersionAtStart = this.codexWarmVersion;
    const since = today - (validated.range - 1) * DAY_MS;
    const until = today + DAY_MS;
    const statuses: UsageSourceStatus[] = [];
    const seen = new Set<string>();
    const groups = new Map<string, UsageFact>();
    const sessions = new Map<string, UsageTopSession>();
    const ledgerTopSessions: UsageTopSession[] = [];
    let ledgerSessionCount = 0;
    const sessionModels = new Map<
      string,
      Map<
        string,
        {
          providerId: string;
          modelId: string;
          costUsd: number | null;
          tokens: number;
        }
      >
    >();
    const subagents = new Set<string>();
    let warnedInvalidId = false;
    const outputId = (
      field: 'providerId' | 'modelId' | 'sourceId',
      value: string,
      fallback: string,
    ): string => {
      if (UsageFactSchema.shape[field].safeParse(value).success) return value;
      if (!warnedInvalidId) {
        warnedInvalidId = true;
        this.logger.warn('[UsageAnalytics] Invalid usage id replaced', {
          field,
        });
      }
      return fallback;
    };
    const validSession = (sessionId: string, sourceId: string): boolean => {
      if (UsageTopSessionSchema.shape.sessionId.safeParse(sessionId).success)
        return true;
      if (!warnedInvalidId) {
        warnedInvalidId = true;
        this.logger.warn('[UsageAnalytics] Invalid session id omitted', {
          sourceId,
        });
      }
      return false;
    };
    /** Canonical providers with ledger rows in this window. */
    const ledgerProviders = new Set<string>();
    let importStatuses: ImportStatusRead = 'failed';
    let workspaceKey: string | undefined;
    let messageCount = 0;
    let priceSource: PriceSource = 'unavailable';
    let repositories: UsageRepositoryTotals[] | undefined;
    let repositoryIds: string[] = [];
    const overrides: AnalyticsUsageOverride[] = [];
    const catalogBudget = new AbortController();
    const takeBudget = (ms: number): AbortSignal => {
      const deadline = AbortSignal.timeout(ms);
      return signal ? AbortSignal.any([signal, deadline]) : deadline;
    };
    // One indexed read decides each imported provider's sources before any reader starts.
    let plans: ProviderReadPlans | null = null;
    if (this.statsRepository) {
      importStatuses = await this.readImportStatuses(
        this.statsRepository,
        signal,
      );
      plans = planProviderReads(
        importStatuses,
        this.importHealth?.getImportHealth() ?? 'stopped',
        since,
        until,
        now,
      );
    }
    const readFilter: UsageReadFilter = plans?.excludeReplayProviders.length
      ? { excludeReplayProviders: plans.excludeReplayProviders }
      : undefined;
    const planned = this.plannedSources(since, plans);
    const sourceIds = planned.map(({ id }) => id);
    /** Live reader statuses of gated providers; they merge into the import statuses. */
    const liveStatuses = new Map<string, UsageSourceStatus>();
    const report = (status: UsageSourceStatus, id = status.sourceId): void => {
      if (plans && isGatedProvider(id))
        liveStatuses.set(id, { ...status, sourceId: id });
      else statuses.push(status);
    };
    const turnChecks = new Map<string, boolean>();
    const replays = new Map<string, Map<number, number>>();
    const laneWindows: LaneWindows = new Map();
    // Read in the same transaction as the ledger totals, so every Codex suppression
    // input observes the database state those totals were computed from.
    const codexOwnership: { value: CodexOwnership | undefined } = {
      value: undefined,
    };
    // Start independent disk/SQLite readers together. Consume in source order so
    // deduplication, partial statuses, and fact-limit behavior remain stable.
    const sourceBudgets: AbortController[] = [];
    const sourceReads = signal?.aborted
      ? []
      : planned.map(({ source, since: from }, sourceIndex) => {
          const budget = new AbortController();
          sourceBudgets.push(budget);
          let rejectParent: ((error: Error) => void) | undefined;
          const parentAbort = new Promise<never>((_resolve, reject) => {
            rejectParent = reject;
          });
          const onAbort = () => {
            budget.abort();
            rejectParent?.(new Error('Usage summary aborted'));
          };
          if (signal?.aborted) budget.abort();
          else signal?.addEventListener('abort', onAbort, { once: true });
          let timer: ReturnType<typeof setTimeout>;
          let graceTimer: ReturnType<typeof setTimeout> | undefined;
          const deadline = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              budget.abort();
              graceTimer = setTimeout(
                () => reject(new Error('Usage source deadline')),
                SOURCE_ABORT_GRACE_MS,
              );
              graceTimer.unref?.();
            }, SOURCE_BUDGET_MS);
            timer.unref?.();
          });
          const read = Promise.resolve().then(
            async (): Promise<UsageSourceResult> => {
              // Give a completed first source one turn to settle before later sources
              // can abort the shared RPC budget. Slow readers still overlap.
              if (sourceIndex > 0)
                await new Promise<void>((resolve) => setImmediate(resolve));
              if (budget.signal.aborted)
                return {
                  contributions: [],
                  status: {
                    sourceId: sourceIds[sourceIndex],
                    status: 'partial',
                    reason: 'time-budget',
                  },
                };
              return source.read(workspacePath, from, until, budget.signal);
            },
          );
          return Promise.race([read, deadline, parentAbort])
            .then(
              (result) => ({
                ok: true as const,
                result,
                timedOut: budget.signal.aborted && !signal?.aborted,
                abortedAtRead: signal?.aborted === true,
              }),
              (error: unknown) => ({
                ok: false as const,
                error,
                timedOut: budget.signal.aborted && !signal?.aborted,
                abortedAtRead: signal?.aborted === true,
              }),
            )
            .finally(() => {
              clearTimeout(timer);
              clearTimeout(graceTimer);
              signal?.removeEventListener('abort', onAbort);
            });
        });
    if (this.statsRepository) {
      try {
        // The repository derives the ledger key; folding here would lose POSIX case.
        workspaceKey = workspacePath;
        if (signal?.aborted) throw new Error('time-budget');
        const coverage =
          await this.statsRepository.getWorkspaceCoverage(workspaceKey);
        // One override per row and revision: a second one would join the row twice.
        const overrideAt = new Map<string, number>();
        const addOverride = (override: AnalyticsUsageOverride): void => {
          const rowKey = `${override.rowId}:${override.revision}`;
          const existing = overrideAt.get(rowKey);
          if (existing !== undefined) {
            const prior = overrides[existing];
            if (
              override.costAuthority !== 'provider-reported' ||
              prior.costAuthority === 'provider-reported'
            )
              return;
            // A complete provider-reported cost replaces the API-rate estimate in
            // every view that joins this row (the ledger snapshot and top sessions).
            overrides[existing] = {
              ...prior,
              costMicroUsd: override.costMicroUsd,
              costBasis: override.costBasis,
              costAuthority: override.costAuthority,
            };
            return;
          }
          overrideAt.set(rowKey, overrides.length);
          overrides.push(override);
        };
        const valuationReasons = new Set<string>();
        try {
          if (!signal?.aborted) {
            repositoryIds =
              await this.statsRepository.getWorkspaceRepositoryIds(
                workspaceKey,
                since,
                until,
              );
            await yieldImmediate();
          }
        } catch (error: unknown) {
          this.logger.warn(
            '[UsageAnalytics] Repository identities unavailable',
            { reason: error instanceof Error ? error.name : 'unknown' },
          );
        }
        let valuationStep = 'candidate read';
        try {
          if (!signal?.aborted) {
            const candidates =
              await this.statsRepository.getAnalyticsValuationRows(
                workspaceKey,
                since,
                until,
                readFilter,
              );
            if (candidates.length > ANALYTICS_VALUATION_LIMIT)
              valuationReasons.add('row limit');
            const known: ValuationRows = [];
            const legacy: ValuationRows = [];
            const threadIds = new Map<string, Set<string>>();
            for (const row of candidates.slice(0, ANALYTICS_VALUATION_LIMIT)) {
              // The valuation ignores a looked-up model for these rows, so they need no lookup.
              if (
                !hasWithdrawnModel(row) &&
                row.providerId === 'openai-codex' &&
                row.modelId === UNATTRIBUTED_MODEL_ID
              ) {
                if (row.nativeSessionId) {
                  legacy.push(row);
                  const account = row.accountRef ?? 'ambient';
                  const ids = threadIds.get(account) ?? new Set<string>();
                  ids.add(row.nativeSessionId);
                  threadIds.set(account, ids);
                }
              } else {
                known.push(row);
              }
            }
            const value = async (
              rows: ValuationRows,
              models: ReadonlyMap<string, string | null>,
              step: string,
            ) => {
              if (!rows.length) return;
              const valued = await valueLedgerRows(
                rows,
                models,
                this.pricing,
                takeBudget(SOURCE_BUDGET_MS),
                catalogBudget,
              );
              if (valued.timedOut) valuationReasons.add(`${step} time budget`);
              if (
                valued.priceSource === 'openrouter' ||
                priceSource === 'unavailable'
              )
                priceSource = valued.priceSource;
              for (const {
                timestampMs: _timestampMs,
                ...override
              } of valued.overrides)
                addOverride(override);
            };
            valuationStep = 'known-model pricing';
            await value(known, new Map(), valuationStep);
            if (threadIds.size && !signal?.aborted) {
              valuationStep = 'Codex model lookup';
              const modelSignal = takeBudget(CODEX_MODEL_BUDGET_MS);
              const models = await untilAborted(
                this.codex.readAccountModels(
                  threadIds,
                  modelSignal,
                  (accountRef) => {
                    valuationReasons.add('Codex model lookup error');
                    this.logger.warn(
                      '[UsageAnalytics] Codex model evidence unavailable',
                      { accountRef },
                    );
                  },
                ),
                modelSignal,
              );
              if (models === ABORTED || modelSignal.aborted) {
                valuationReasons.add('Codex model lookup time budget');
              } else {
                valuationStep = 'Codex pricing';
                await value(legacy, models, valuationStep);
              }
            }
          }
        } catch (error: unknown) {
          valuationReasons.add(`${valuationStep} error`);
          this.logger.warn('[UsageAnalytics] Ledger valuation unavailable', {
            reason: error instanceof Error ? error.name : 'unknown',
          });
        }
        try {
          await yieldImmediate();
          await this.priceLedgerGrokTurns(
            this.statsRepository,
            workspaceKey,
            since,
            until,
            addOverride,
            signal,
          );
        } catch (error: unknown) {
          valuationReasons.add('Grok reported-cost lookup error');
          this.logger.warn('[UsageAnalytics] Grok ledger pricing unavailable', {
            reason: error instanceof Error ? error.name : 'unknown',
          });
        }
        let factLimitReached = false;
        let hasReplay = false;
        if (!signal?.aborted) {
          await yieldImmediate();
          // One snapshot for the whole range: the totals and the Codex suppression inputs come
          // from one consistent ledger state.
          const snapshot =
            await this.statsRepository.readWorkspaceUsageSnapshot(
              workspaceKey,
              since,
              until,
              overrides,
              readFilter,
              signal,
            );
          codexOwnership.value = snapshot.codexThreads;
          let lastLedgerYield = performance.now();
          for (const row of snapshot.groups) {
            if (signal?.aborted) break;
            // The groups hold billable rows only, so a replay row deduplicated
            // against live usage never reaches here and adds no replay caveat.
            if (row.source === 'replay') hasReplay = true;
            const costSource =
              row.has_unpriced === 0 &&
              (row.cost_authority === 'provider-reported' ||
                row.cost_authority === 'model-priced')
                ? row.cost_authority
                : 'unpriced';
            const fact: UsageFact = {
              day: row.day,
              providerId: outputId(
                'providerId',
                canonicalUsageProviderId(row.provider_id, row.model_id),
                UNKNOWN_USAGE_PROVIDER_ID,
              ),
              modelId: outputId(
                'modelId',
                canonicalUsageModelId(row.provider_id, row.model_id),
                UNATTRIBUTED_MODEL_ID,
              ),
              sourceId: 'claude-ledger',
              costSource,
              ...(row.cost_basis === undefined
                ? {}
                : { costBasis: row.cost_basis }),
              inputUncachedTokens: row.input_tokens,
              outputTokens: row.output_tokens,
              cacheReadTokens: row.cache_read_tokens,
              cacheWriteTokens: row.cache_write_tokens,
              costUsd:
                costSource === 'unpriced'
                  ? null
                  : (row.known_cost_micro_usd ?? 0) / 1_000_000,
              ...(row.known_cost_micro_usd !== null
                ? { knownCostUsd: row.known_cost_micro_usd / 1_000_000 }
                : {}),
              cacheSavingsUsd: null,
            };
            ledgerProviders.add(fact.providerId);
            const key = JSON.stringify([
              fact.day,
              fact.providerId,
              fact.modelId,
              fact.sourceId,
              fact.costSource,
              fact.costBasis,
              row.source,
            ]);
            const prior = groups.get(key);
            if (!prior && groups.size >= MAX_FACTS) {
              factLimitReached = true;
              continue;
            }
            groups.set(
              key,
              prior
                ? {
                    ...fact,
                    inputUncachedTokens:
                      prior.inputUncachedTokens + fact.inputUncachedTokens,
                    outputTokens: prior.outputTokens + fact.outputTokens,
                    cacheReadTokens:
                      prior.cacheReadTokens + fact.cacheReadTokens,
                    cacheWriteTokens:
                      prior.cacheWriteTokens + fact.cacheWriteTokens,
                    costUsd:
                      prior.costUsd === null || fact.costUsd === null
                        ? null
                        : prior.costUsd + fact.costUsd,
                    ...mergeKnownCost(prior.knownCostUsd, fact.knownCostUsd),
                  }
                : fact,
            );
            if (performance.now() - lastLedgerYield >= 20) {
              await yieldImmediate();
              lastLedgerYield = performance.now();
            }
          }
          await yieldImmediate();
        }
        if (!signal?.aborted) {
          ledgerSessionCount =
            await this.statsRepository.getWorkspaceSessionCount(
              workspaceKey,
              since,
              until,
              readFilter,
            );
          await yieldImmediate();
          if (signal?.aborted) throw new Error('time-budget');
          messageCount += await this.statsRepository.getWorkspaceMessageCount(
            workspaceKey,
            since,
            until,
            readFilter,
          );
          await yieldImmediate();
          if (signal?.aborted) throw new Error('time-budget');
          const topRows = await this.statsRepository.getWorkspaceTopSessions(
            workspaceKey,
            since,
            until,
            overrides,
            readFilter,
          );
          await yieldImmediate();
          for (const row of topRows) {
            if (!validSession(row.session_id, 'claude-ledger')) continue;
            ledgerTopSessions.push(
              UsageTopSessionSchema.parse({
                sessionId: row.session_id,
                title: (
                  row.title.trim() || `Session ${row.session_id.slice(0, 8)}`
                ).slice(0, 500),
                providerId: outputId(
                  'providerId',
                  canonicalUsageProviderId(row.provider_id, row.model_id),
                  UNKNOWN_USAGE_PROVIDER_ID,
                ),
                modelId: outputId(
                  'modelId',
                  canonicalUsageModelId(row.provider_id, row.model_id),
                  UNATTRIBUTED_MODEL_ID,
                ),
                costUsd:
                  row.known_cost_micro_usd === null
                    ? null
                    : row.known_cost_micro_usd / 1_000_000,
                unpriced: row.has_unpriced === 1,
                tokens:
                  row.input_tokens +
                  row.output_tokens +
                  row.cache_read_tokens +
                  row.cache_write_tokens,
                messageCount: row.message_count,
                subagentCount: 0,
                lastActive: new Date(row.last_active_ms).toISOString(),
              }),
            );
          }
        }
        const coverageStart = coverage
          ? { coverageStart: dayOf(coverage.first_captured_at_ms) }
          : {};
        if (signal?.aborted || factLimitReached || valuationReasons.size) {
          const reasonCode = signal?.aborted
            ? 'time-budget'
            : factLimitReached
              ? 'fact-limit'
              : 'valuation-partial';
          statuses.push({
            sourceId: 'claude-ledger',
            status: 'partial',
            ...coverageStart,
            severity: 'actionable',
            reasonCode,
            reason:
              reasonCode === 'valuation-partial'
                ? `Stored usage valuation is partial (${[...valuationReasons].join(', ')})`
                : reasonCode,
          });
        } else {
          // Only permanent caveats remain, so the ledger is as complete as it can be (D9).
          statuses.push({
            sourceId: 'claude-ledger',
            status: 'complete',
            ...coverageStart,
            severity: 'info',
            reasonCode: 'permanent-caveat',
            reason: coverage
              ? hasReplay
                ? 'Historical replay included; coverage may remain incomplete; subagent counts unavailable'
                : `Historical sessions were not backfilled; data starts ${new Date(coverage.first_captured_at_ms).toISOString()}; subagent counts unavailable`
              : 'Historical sessions were not backfilled; no live usage captured yet',
          });
        }
      } catch (error: unknown) {
        if (signal?.aborted) {
          statuses.push({
            sourceId: 'claude-ledger',
            status: 'partial',
            reason: 'time-budget',
          });
        } else if (isSnapshotContentionError(error)) {
          const previous = this.lastCompleteSummaries.get(
            JSON.stringify([validated.range, workspacePath]),
          );
          if (
            previous !== undefined &&
            previous.fromDay === new Date(since).toISOString().slice(0, 10) &&
            previous.untilDayExclusive ===
              new Date(until).toISOString().slice(0, 10)
          ) {
            sourceBudgets.forEach((budget) => budget.abort());
            return UsageSummarySchema.parse({
              ...previous,
              generatedAt: new Date(now).toISOString(),
              sources: previous.sources.map((s) =>
                s.sourceId === 'claude-ledger'
                  ? {
                      ...s,
                      status: 'partial' as const,
                      severity: 'actionable' as const,
                      reasonCode: 'importing' as const,
                      reason:
                        'Ledger updated concurrently during summary read; showing previous complete snapshot',
                    }
                  : s,
              ),
            });
          }
          this.logger.warn(
            '[UsageAnalytics] Session ledger contended across retries',
            { reason: error instanceof Error ? error.name : 'unknown' },
          );
          statuses.push({
            sourceId: 'claude-ledger',
            status: 'unavailable',
            reason: 'Session ledger unavailable',
            reasonCode: 'source-failed',
            severity: 'actionable',
          });
        } else {
          this.logger.warn('[UsageAnalytics] Session ledger unavailable', {
            reason: error instanceof Error ? error.name : 'unknown',
          });
          statuses.push({
            sourceId: 'claude-ledger',
            status: 'unavailable',
            reason: 'Session ledger unavailable',
            reasonCode: 'source-failed',
            severity: 'actionable',
          });
        }
      }
    }
    if (this.statsRepository && workspaceKey && !signal?.aborted) {
      try {
        repositories = [];
        let lastRepositoryYield = performance.now();
        for (const id of repositoryIds) {
          if (signal?.aborted) break;
          const foreignRows =
            await this.statsRepository.getOtherWorktreeValuationRows(
              workspaceKey,
              id,
              since,
              until,
            );
          const foreign = await valueLedgerRows(
            foreignRows,
            new Map(),
            this.pricing,
            takeBudget(SOURCE_BUDGET_MS),
            catalogBudget,
          );
          const repositoryOverrides = [...overrides, ...foreign.overrides];
          const totals = await this.statsRepository.getRepositoryUsageTotals(
            id,
            since,
            until,
            repositoryOverrides,
            readFilter,
          );
          await yieldImmediate();
          const reasons = [
            foreign.capped ? 'row limit' : null,
            foreign.timedOut ? 'time budget' : null,
          ].filter(Boolean);
          const worktreeFields = await this.readWorktreeTotals(
            this.statsRepository,
            id,
            since,
            until,
            repositoryOverrides,
            takeBudget(WORKTREE_TOTALS_BUDGET_MS),
            signal,
            readFilter,
          );
          repositories.push({
            ...totals,
            worktreePaths: totals.worktreePaths.slice(0, 1000),
            ...(reasons.length
              ? {
                  valuationPartialReason: `Other worktree valuation reached its ${reasons.join(' and ')}`,
                }
              : {}),
            ...worktreeFields,
          });
          if (performance.now() - lastRepositoryYield >= 20) {
            await yieldImmediate();
            if (signal?.aborted) break;
            lastRepositoryYield = performance.now();
          }
        }
      } catch (error: unknown) {
        this.logger.warn('[UsageAnalytics] Repository totals unavailable', {
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    }
    for (const [sourceIndex, plannedSource] of planned.entries()) {
      const sourceId = plannedSource.id;
      if (signal?.aborted) {
        report({ sourceId, status: 'partial', reason: 'time-budget' });
        skippedSources(sourceIds, sourceIndex, 'time-budget').forEach(
          (status) => report(status),
        );
        break;
      }
      let sourceTimedOut = false;
      try {
        const read = await sourceReads[sourceIndex];
        sourceTimedOut = read.timedOut;
        const sourceAborted = read.abortedAtRead;
        if (!read.ok) throw read.error;
        const result = read.result;
        let overflow = false;
        let interrupted = false;
        let lastYield = performance.now();
        for (const raw of result.contributions) {
          const contribution =
            sourceId === 'codex' && !usableModel(raw.modelId)
              ? { ...raw, modelId: UNATTRIBUTED_MODEL_ID }
              : raw;
          if (performance.now() - lastYield >= 20) {
            await yieldImmediate();
            lastYield = performance.now();
          }
          if (signal?.aborted) {
            interrupted = true;
            break;
          }
          if (!validContribution(contribution, plannedSource.since, until))
            continue;
          // A tail row timed by file mtime cannot be matched to its imported row; the next import counts it
          // (while the import is not running it is missing, which the not-running note states).
          if (plannedSource.mode === 'tail' && contribution.timestampFromFile)
            continue;
          const dedupKey = JSON.stringify([
            contribution.sourceId,
            contribution.accountRef ?? 'ambient',
            contribution.key,
          ]);
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          if (
            await this.ledgerHoldsTurn(
              plannedSource,
              contribution,
              workspaceKey,
              since,
              until,
              turnChecks,
              replays,
              codexOwnership.value,
              laneWindows,
            )
          )
            continue;
          const priced = await untilAborted(
            this.pricing.price(contribution, catalogBudget),
            signal,
          );
          if (priced === ABORTED) {
            interrupted = true;
            break;
          }
          const day = new Date(contribution.timestampMs)
            .toISOString()
            .slice(0, 10);
          // Price and deduplicate using the original provider identifiers.
          const providerId = outputId(
            'providerId',
            contribution.providerId,
            UNKNOWN_USAGE_PROVIDER_ID,
          );
          const modelId = outputId(
            'modelId',
            contribution.modelId,
            UNATTRIBUTED_MODEL_ID,
          );
          const factSourceId = outputId(
            'sourceId',
            contribution.sourceId,
            sourceId,
          );
          const key = JSON.stringify([
            day,
            providerId,
            modelId,
            factSourceId,
            priced.costSource,
            priced.costBasis,
          ]);
          const previous = groups.get(key);
          if (!previous && groups.size >= MAX_FACTS) {
            overflow = true;
            break;
          }
          if (
            contribution.sessionId &&
            validSession(contribution.sessionId, factSourceId)
          ) {
            const sessionKey = JSON.stringify([
              contribution.sourceId,
              contribution.accountRef ?? 'ambient',
              contribution.sessionId,
            ]);
            const previousSession = sessions.get(sessionKey);
            const tokens =
              contribution.inputUncachedTokens +
              contribution.cacheReadTokens +
              contribution.cacheWriteTokens +
              contribution.outputTokens;
            let models = sessionModels.get(sessionKey);
            if (!models) {
              models = new Map();
              sessionModels.set(sessionKey, models);
            }
            const modelKey = JSON.stringify([providerId, modelId]);
            const previousModel = models.get(modelKey);
            models.set(modelKey, {
              providerId,
              modelId,
              costUsd:
                priced.costUsd === null
                  ? (previousModel?.costUsd ?? null)
                  : (previousModel?.costUsd ?? 0) + priced.costUsd,
              tokens: (previousModel?.tokens ?? 0) + tokens,
            });
            const dominantModel = [...models.values()].sort(
              (a, b) =>
                (a.costUsd === null ? 1 : 0) - (b.costUsd === null ? 1 : 0) ||
                (b.costUsd ?? 0) - (a.costUsd ?? 0) ||
                b.tokens - a.tokens ||
                a.modelId.localeCompare(b.modelId, 'en'),
            )[0];
            const agentKey = contribution.subagentId
              ? `${sessionKey}:${contribution.subagentId}`
              : null;
            const newAgent = agentKey !== null && !subagents.has(agentKey);
            if (agentKey) subagents.add(agentKey);
            sessions.set(sessionKey, {
              sessionId: contribution.sessionId,
              title: (
                contribution.sessionTitle?.trim() ||
                `Session ${contribution.sessionId.slice(0, 8)}`
              ).slice(0, 500),
              providerId: dominantModel.providerId,
              modelId: dominantModel.modelId,
              costUsd:
                priced.costUsd === null
                  ? (previousSession?.costUsd ?? null)
                  : (previousSession?.costUsd ?? 0) + priced.costUsd,
              unpriced:
                (previousSession?.unpriced ?? false) || priced.costUsd === null,
              tokens: (previousSession?.tokens ?? 0) + tokens,
              messageCount:
                (previousSession?.messageCount ?? 0) +
                (contribution.requestCount ?? 1),
              subagentCount:
                (previousSession?.subagentCount ?? 0) + Number(newAgent),
              lastActive: new Date(
                Math.max(
                  contribution.timestampMs,
                  previousSession ? Date.parse(previousSession.lastActive) : 0,
                ),
              ).toISOString(),
            });
            messageCount += contribution.requestCount ?? 1;
          }
          if (
            priced.priceSource === 'openrouter' ||
            (priced.priceSource === 'bundled' && priceSource === 'unavailable')
          )
            priceSource = priced.priceSource;
          const row: UsageFact = {
            day,
            providerId,
            modelId,
            sourceId: factSourceId,
            costSource: priced.costSource,
            ...(priced.costBasis === undefined
              ? {}
              : { costBasis: priced.costBasis }),
            inputUncachedTokens:
              (previous?.inputUncachedTokens ?? 0) +
              contribution.inputUncachedTokens,
            cacheReadTokens:
              (previous?.cacheReadTokens ?? 0) + contribution.cacheReadTokens,
            cacheWriteTokens:
              (previous?.cacheWriteTokens ?? 0) + contribution.cacheWriteTokens,
            outputTokens:
              (previous?.outputTokens ?? 0) + contribution.outputTokens,
            costUsd:
              priced.costUsd === null
                ? null
                : (previous?.costUsd ?? 0) + priced.costUsd,
            cacheSavingsUsd:
              priced.cacheSavingsUsd === null
                ? null
                : (previous?.cacheSavingsUsd ?? 0) + priced.cacheSavingsUsd,
            ...(contribution.requestCount !== undefined
              ? {
                  requestCount:
                    (previous?.requestCount ?? 0) + contribution.requestCount,
                }
              : {}),
          };
          groups.set(key, row);
        }
        report(
          sourceAborted || interrupted || sourceTimedOut
            ? { ...result.status, status: 'partial', reason: 'time-budget' }
            : overflow
              ? { ...result.status, status: 'partial', reason: 'fact-limit' }
              : result.status,
          sourceId,
        );
        if (signal?.aborted || overflow) {
          if (overflow)
            sourceBudgets
              .slice(sourceIndex + 1)
              .forEach((budget) => budget.abort());
          skippedSources(
            sourceIds,
            sourceIndex,
            signal?.aborted ? 'time-budget' : 'fact-limit',
          ).forEach((status) => report(status));
          break;
        }
      } catch (error: unknown) {
        if (sourceTimedOut && !signal?.aborted) {
          report({ sourceId, status: 'partial', reason: 'time-budget' });
          continue;
        }
        if (signal?.aborted) {
          report({ sourceId, status: 'partial', reason: 'time-budget' });
          skippedSources(sourceIds, sourceIndex, 'time-budget').forEach(
            (status) => report(status),
          );
          break;
        }
        this.logger.warn('[UsageAnalytics] Source failed', {
          reason: error instanceof Error ? error.name : 'unknown',
        });
        report({
          sourceId,
          status: 'unavailable',
          reason: USAGE_SOURCE_FAILED,
        });
      }
    }
    if (plans)
      statuses.push(
        ...importedProviderStatuses(
          importStatuses,
          plans,
          ledgerProviders,
          liveStatuses,
        ),
      );
    if (
      !signal?.aborted &&
      statuses.some(
        (status) =>
          status.sourceId === 'codex' && status.reason === 'time-budget',
      )
    ) {
      this.codexWarm?.schedule(workspacePath, since, until);
    }
    const summary: UsageSummary = {
      version: 1,
      generatedAt: new Date(now).toISOString(),
      timeZone: 'UTC',
      fromDay: new Date(since).toISOString().slice(0, 10),
      untilDayExclusive: new Date(until).toISOString().slice(0, 10),
      facts: [...groups.values()].sort((a, b) =>
        JSON.stringify([a.day, a.providerId, a.modelId]).localeCompare(
          JSON.stringify([b.day, b.providerId, b.modelId]),
          'en',
        ),
      ),
      topSessions: [...ledgerTopSessions, ...sessions.values()]
        .sort(
          (a, b) =>
            (a.costUsd === null ? 1 : 0) - (b.costUsd === null ? 1 : 0) ||
            (b.costUsd ?? 0) - (a.costUsd ?? 0) ||
            b.tokens - a.tokens ||
            a.sessionId.localeCompare(b.sessionId, 'en'),
        )
        .slice(0, 5),
      sessionCount: ledgerSessionCount + sessions.size,
      messageCount,
      subagentCount: subagents.size,
      sources: orderStatuses(
        statuses.map((status) =>
          withRootImportStatus(
            classifyStatus(status),
            importStatuses,
            ledgerProviders,
          ),
        ),
      ),
      ...(repositories ? { repositories } : {}),
      pricing: {
        source: priceSource,
        asOf:
          priceSource === 'unavailable' ? null : new Date(now).toISOString(),
      },
    };
    await yieldImmediate();
    const checked = UsageSummarySchema.parse(summary);
    const cacheKey = JSON.stringify([validated.range, workspacePath]);
    const hasPartialOrFailedSource =
      checked.sources.some(
        (s) =>
          s.reason === 'time-budget' ||
          s.reasonCode === 'time-budget' ||
          s.reasonCode === 'source-failed' ||
          s.reasonCode === 'valuation-partial',
      ) ||
      (checked.repositories?.some(
        (r) =>
          r.valuationPartialReason !== undefined ||
          r.worktreeTotalsUnavailableReason !== undefined,
      ) ??
        false);
    if (!signal?.aborted && !hasPartialOrFailedSource) {
      this.storeLastCompleteSummary(cacheKey, checked);
      if (
        checked.pricing.source !== 'unavailable' &&
        ledgerTokenBefore !== null
      ) {
        const ledgerTokenAfter = await this.readLedgerChangeToken();
        if (
          ledgerTokenAfter === ledgerTokenBefore &&
          this.codexWarmVersion === codexWarmVersionAtStart &&
          (this.importHealth?.getImportHealth() ?? 'stopped') === healthAtStart
        ) {
          this.storeCachedSummary(
            cacheKey,
            utcDay,
            ledgerTokenAfter,
            healthAtStart,
            codexWarmVersionAtStart,
            now,
            checked,
          );
        }
      }
    }
    return checked;
  }

  /** The live readers of this call, in `FALLBACK_SOURCE_IDS` order. */
  private plannedSources(
    since: number,
    plans: ProviderReadPlans | null,
  ): PlannedSource[] {
    if (!plans)
      return this.fallbackSources.map((source, index) => ({
        id: FALLBACK_SOURCE_IDS[index],
        source,
        since,
        mode: 'all',
      }));
    const planned: PlannedSource[] = [
      { id: 'codex', source: this.codex, since, mode: 'all' },
    ];
    for (const id of GATED_PROVIDER_IDS) {
      const plan = plans.providers[id];
      if (plan.mode === 'live')
        planned.push({
          id,
          source: this.gatedReaders[id],
          since: plan.since,
          mode: 'live',
        });
      else if (plan.tail)
        planned.push({
          id,
          source: this.gatedReaders[id],
          since: plan.tail.since,
          mode: 'tail',
        });
    }
    planned.push({
      id: 'ollama-cloud',
      source: this.ollama,
      since,
      mode: 'all',
    });
    return planned;
  }

  /**
   * Whether the ledger already counts a live reader row. Codex runs match per
   * account and session. A live-mode Grok or Kimi row matches live ledger rows only (its
   * replay rows are left out of the ledger read); live-mode OpenCode has no
   * live producer to match. A tail row matches every billable ledger row of
   * its provider, live or imported, on native session id and turn time, so a
   * turn already in the ledger is not counted twice.
   *
   * A Codex row is matched against `codexOwnership`, the evidence read in the
   * same transaction as the ledger totals, so a row counts as held only when
   * its owner is in those totals. Without that evidence (the ledger read did
   * not run or failed) the per-thread reads run as before.
   */
  private async ledgerHoldsTurn(
    planned: PlannedSource,
    contribution: UsageContribution,
    workspaceKey: string | undefined,
    since: number,
    until: number,
    cache: Map<string, boolean>,
    replays: Map<string, Map<number, number>>,
    codexOwnership: CodexOwnership | undefined,
    laneWindows: LaneWindows,
  ): Promise<boolean> {
    const repository = this.statsRepository;
    const sessionId = contribution.sessionId;
    if (!repository || workspaceKey === undefined || !sessionId) return false;
    const perSession = planned.id === 'codex';
    if (!perSession && planned.mode === 'all') return false;
    const accountRef = contribution.accountRef ?? 'ambient';
    const key = JSON.stringify([
      planned.id,
      planned.mode,
      accountRef,
      sessionId,
      perSession ? null : contribution.timestampMs,
    ]);
    const cached = cache.get(key);
    if (perSession) {
      // A checkpoint covers the whole thread; a CLI lane row owns only its own turn span.
      const evidence = codexOwnership?.get(accountRef)?.get(sessionId);
      const live =
        cached ??
        (codexOwnership
          ? evidence?.checkpoint === true
          : await repository.hasWorkspaceCodexRun(
              workspaceKey,
              sessionId,
              accountRef,
              since,
              until,
              false,
            ));
      cache.set(key, live);
      if (live) return true;
      const windows =
        laneWindows.get(key) ??
        (codexOwnership
          ? (evidence?.laneWindows ?? [])
          : await repository.codexLaneWindows(
              workspaceKey,
              sessionId,
              accountRef,
              since,
              until,
            ));
      laneWindows.set(key, windows);
      const at = contribution.timestampMs;
      if (
        windows.some(
          ({ startMs, endMs }) =>
            (startMs === null || at >= startMs) &&
            (endMs === null || at <= endMs),
        )
      )
        return true;
      // A private copy: each matched event consumes one stored replay row.
      const counts =
        replays.get(key) ??
        (codexOwnership
          ? new Map(evidence?.replayCounts ?? [])
          : await repository.codexReplayCounts(
              workspaceKey,
              sessionId,
              accountRef,
              since,
              until,
            ));
      replays.set(key, counts);
      const remaining = counts.get(contribution.timestampMs) ?? 0;
      if (remaining) counts.set(contribution.timestampMs, remaining - 1);
      return remaining > 0;
    }
    if (cached !== undefined) return cached;
    const match =
      planned.mode === 'tail' ? ('any' as const) : ('live' as const);
    let held = false;
    if (planned.id === 'grok') {
      // Base behaviour: a live-mode prompt timed by file mtime has no turn to match.
      held =
        !contribution.timestampFromFile &&
        (await repository.findWorkspaceGrokTurn(
          workspaceKey,
          sessionId,
          contribution.timestampMs,
          since,
          until,
          match,
        )) !== undefined;
    } else if (planned.id === 'kimi-cli') {
      held = await repository.hasWorkspaceKimiTurn(
        workspaceKey,
        sessionId,
        contribution.timestampMs,
        since,
        until,
        match,
        contribution.kimiUsageRecordedAtMs,
      );
    } else if (planned.id === 'opencode' && planned.mode === 'tail') {
      held = await repository.hasWorkspaceOpenCodeTurn(
        workspaceKey,
        sessionId,
        contribution.timestampMs,
        since,
        until,
      );
    }
    cache.set(key, held);
    return held;
  }

  /** Fire-and-forget: a refresh only schedules a reconciliation pass and is never awaited. */
  private requestRefresh(): void {
    try {
      this.refresh?.requestRefresh();
    } catch (error: unknown) {
      // degradation-audit: reported - a failed refresh request leaves the stored
      // usage as it is; the summary still answers and the warning is logged.
      this.logger.warn('[UsageAnalytics] Usage refresh request failed', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  private async readImportStatuses(
    repository: SessionStatsRepository,
    signal: AbortSignal | undefined,
  ): Promise<ImportStatusRead> {
    if (signal?.aborted) return 'aborted';
    try {
      return await repository.getUsageImportStatuses();
    } catch (error: unknown) {
      // degradation-audit: reported - the caller turns 'failed' into a visible
      // "import status unavailable" hint; the warning is logged here.
      this.logger.warn('[UsageAnalytics] Usage import status unavailable', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return 'failed';
    }
  }

  /**
   * Per-worktree totals of one repository under `budget` (the per-repository
   * deadline combined with the handler signal). A deadline, an abort or an
   * error leaves `worktrees` absent and explains why; the reason is a clause
   * the dashboard places after its own "Worktree totals unavailable:" prefix.
   */
  private async readWorktreeTotals(
    repository: SessionStatsRepository,
    repositoryId: string,
    since: number,
    until: number,
    overrides: readonly AnalyticsUsageOverride[],
    budget: AbortSignal,
    signal: AbortSignal | undefined,
    filter: UsageReadFilter,
  ): Promise<WorktreeFields> {
    const stopped = (): WorktreeFields => ({
      worktreeTotalsUnavailableReason: signal?.aborted
        ? 'stopped when the usage summary ran out of time'
        : `stopped after the ${WORKTREE_TOTALS_BUDGET_MS / 1000} s time budget`,
    });
    if (budget.aborted) return stopped();
    try {
      const result = await untilAborted(
        repository.getRepositoryWorktreeTotals(
          repositoryId,
          since,
          until,
          overrides,
          budget,
          filter,
        ),
        budget,
      );
      if (result === ABORTED) return stopped();
      return {
        worktreeCount: result.total,
        worktrees: result.rows.map(
          ({
            path,
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            knownCostMicroUsd,
            hasUnknownTokens,
          }) => ({
            path,
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            knownCostMicroUsd,
            hasUnknownTokens,
          }),
        ),
      };
    } catch (error: unknown) {
      if (budget.aborted) return stopped();
      this.logger.warn('[UsageAnalytics] Worktree totals unavailable', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return {
        worktreeTotalsUnavailableReason:
          'could not be read from the usage store',
      };
    }
  }

  /**
   * A Grok turn ledgered without a price takes Grok's own reported cost from
   * the imported replay rows it owns (Grok reports cost only in its transcripts), when every one of them reports a
   * cost and their summed tokens equal the row's (so no completion is
   * missing). The cost is attached to the ledger row as an analytics
   * override, so the session keeps a single row whose tokens come from the
   * ledger only; the owned replay rows are already deduplicated. A row with
   * any unpriced replay keeps its estimate or stays unpriced rather than
   * showing a subtotal.
   */
  private async priceLedgerGrokTurns(
    repository: SessionStatsRepository,
    workspaceKey: string,
    since: number,
    until: number,
    addOverride: (override: AnalyticsUsageOverride) => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (signal?.aborted) return;
    const evidence = await repository.getGrokReplayCostEvidence(
      workspaceKey,
      since,
      until,
    );
    for (const { liveTurn, replays } of evidence) {
      if (signal?.aborted) return;
      let microUsd = 0;
      let complete = replays.length > 0;
      const tokens: GrokDiskTokens = {
        uncached: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      };
      for (const replay of replays) {
        if (
          replay.costAuthority !== 'provider-reported' ||
          replay.knownCostMicroUsd === null ||
          replay.inputTokens === null ||
          replay.outputTokens === null
        ) {
          complete = false;
          break;
        }
        microUsd += replay.knownCostMicroUsd;
        tokens.uncached += replay.inputTokens;
        tokens.output += replay.outputTokens;
        tokens.cacheRead += replay.cacheReadTokens ?? 0;
        tokens.cacheWrite += replay.cacheWriteTokens ?? 0;
      }
      if (
        !complete ||
        !Number.isSafeInteger(microUsd) ||
        !coversGrokTurn(liveTurn, tokens)
      )
        continue;
      addOverride({
        rowId: liveTurn.rowId,
        revision: liveTurn.revision,
        costMicroUsd: microUsd,
        costBasis: 'reported',
        costAuthority: 'provider-reported',
      });
    }
  }
}
