import { inject, injectable } from 'tsyringe';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import { canonicalUsageModelId, canonicalUsageProviderId, isUsageSentinelModelId, UNATTRIBUTED_MODEL_ID, UsageSummaryParamsSchema, UsageSummarySchema, UsageTopSessionSchema } from '@ptah-extension/shared';
import { ANALYTICS_VALUATION_LIMIT, SessionStatsRepository, type AnalyticsUsageOverride, type UsageImportStatus, type WorkspaceGrokTurnMatch } from '@ptah-extension/persistence-sqlite';
import type { UsageFact, UsageRepositoryTotals, UsageSummary, UsageSummaryParams, UsageSourceStatus, UsageTopSession } from '@ptah-extension/shared';
import { ClaudeLedgerSource } from './sources/claude-ledger.source';
import { CliSessionSource } from './cli-session.source';
import { CodexSource } from './sources/codex.source';
import { OpenCodeSource } from './sources/opencode.source';
import { GrokSource } from './sources/grok.source';
import { KimiSource } from './sources/kimi.source';
import { UsagePricingService } from './usage-pricing.service';
import { ABORTED, untilAborted } from './usage-deadline';
import { IMPORT_STATUS_PROVIDER_IDS, type ImportCollectorId, type ImportProviderId } from './collectors';
import { USAGE_RECONCILIATION_TOKENS, type UsageReconciliationRefresh } from './usage-reconciliation.service';
import type { UsageContribution, UsageSource, UsageSourceResult } from './usage-source.types';
import { setImmediate as yieldImmediate } from 'node:timers/promises';

const DAY_MS = 86_400_000;
const LEDGER_SLICE_MS = 3_600_000;
const SOURCE_BUDGET_MS = 10_000;
// Reserve room for source reads and ledger aggregation within Electron's 24 s RPC.
const CODEX_MODEL_BUDGET_MS = 5_000;
/** Per-repository bound on the worktree totals query (plan D-8). */
const WORKTREE_TOTALS_BUDGET_MS = 2_000;
const SOURCE_ABORT_GRACE_MS = 1_000;
const MAX_FACTS = 100_000;
/**
 * Live source ids in the same order as `UsageAnalyticsService.sources`. With
 * the session store, Grok, Kimi, OpenCode and Antigravity come from imported
 * ledger rows (D-7); Codex keeps its live scan (D11).
 */
const LEDGER_MODE_SOURCE_IDS = ['codex', 'ollama-cloud'] as const;
const FALLBACK_SOURCE_IDS = ['claude-ledger', 'codex', 'opencode', 'grok', 'kimi-cli', 'antigravity', 'ollama-cloud'] as const;
/** Imported providers, in the order their statuses have always been listed. */
const IMPORTED_PROVIDER_IDS: readonly ImportProviderId[] = ['opencode', 'grok', 'kimi-cli', 'antigravity'];
const USAGE_SOURCE_FAILED = 'Usage source failed';
type PriceSource = UsageSummary['pricing']['source'];
type ValuationRows = Awaited<ReturnType<SessionStatsRepository['getAnalyticsValuationRows']>>;
type WorktreeFields = Pick<UsageRepositoryTotals, 'worktrees' | 'worktreeCount' | 'worktreeTotalsUnavailableReason'>;
/** Import status rows, or why they could not be read. */
type ImportStatusRead = readonly UsageImportStatus[] | 'aborted' | 'failed';

@injectable()
export class UsageAnalyticsService {
  private readonly codex = new CodexSource();
  private readonly sources: readonly UsageSource[];
  private readonly sourceIds: readonly string[];

  constructor(
    @inject(ClaudeLedgerSource) claude: UsageSource,
    @inject(UsagePricingService) private readonly pricing: Pick<UsagePricingService, 'price'>,
    @inject(TOKENS.LOGGER) private readonly logger: Pick<Logger, 'warn'>,
    @inject(SessionStatsRepository, { isOptional: true }) private readonly statsRepository?: SessionStatsRepository,
    @inject(USAGE_RECONCILIATION_TOKENS.REFRESH, { isOptional: true }) private readonly refresh?: UsageReconciliationRefresh,
  ) {
    this.sources = statsRepository
      ? [this.codex, new CliSessionSource('ollama-cloud')]
      : [claude, this.codex, new OpenCodeSource(), new GrokSource(), new KimiSource(), new CliSessionSource('antigravity'), new CliSessionSource('ollama-cloud')];
    this.sourceIds = statsRepository ? LEDGER_MODE_SOURCE_IDS : FALLBACK_SOURCE_IDS;
  }

  /** workspace is an already authorized absolute workspace path from the RPC boundary. */
  async summarize(params: UsageSummaryParams, workspacePath: string, signal?: AbortSignal): Promise<UsageSummary> {
    const validated = UsageSummaryParamsSchema.parse(params);
    this.requestRefresh();
    const now = Date.now();
    const today = Math.floor(now / DAY_MS) * DAY_MS;
    const since = today - (validated.range - 1) * DAY_MS;
    const until = today + DAY_MS;
    const statuses: UsageSourceStatus[] = [];
    const seen = new Set<string>();
    const groups = new Map<string, UsageFact>();
    const sessions = new Map<string, UsageTopSession>();
    const ledgerTopSessions: UsageTopSession[] = [];
    let ledgerSessionCount = 0;
    const sessionModels = new Map<string, Map<string, { providerId: string; modelId: string; costUsd: number | null; tokens: number }>>();
    const subagents = new Set<string>();
    const invalidSessionSources = new Set<string>();
    const ledgerCodexSessions = new Map<string, boolean>();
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
    // Start independent disk/SQLite readers together. Consume in source order so
    // deduplication, partial statuses, and fact-limit behavior remain stable.
    const sourceBudgets: AbortController[] = [];
    const sourceReads = signal?.aborted ? [] : this.sources.map((source, sourceIndex) => {
      const budget = new AbortController();
      sourceBudgets.push(budget);
      let rejectParent: ((error: Error) => void) | undefined;
      const parentAbort = new Promise<never>((_resolve, reject) => { rejectParent = reject; });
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
          graceTimer = setTimeout(() => reject(new Error('Usage source deadline')), SOURCE_ABORT_GRACE_MS);
          graceTimer.unref?.();
        }, SOURCE_BUDGET_MS);
        timer.unref?.();
      });
      const read = Promise.resolve().then(async (): Promise<UsageSourceResult> => {
        // Give a completed first source one turn to settle before later sources
        // can abort the shared RPC budget. Slow readers still overlap.
        if (sourceIndex > 0) await new Promise<void>((resolve) => setImmediate(resolve));
        if (budget.signal.aborted) return { contributions: [], status: { sourceId: this.sourceIds[sourceIndex], status: 'partial', reason: 'time-budget' } };
        return source.read(workspacePath, since, until, budget.signal);
      });
      return Promise.race([read, deadline, parentAbort])
        .then((result) => ({ ok: true as const, result, timedOut: budget.signal.aborted && !signal?.aborted, abortedAtRead: signal?.aborted === true }),
          (error: unknown) => ({ ok: false as const, error, timedOut: budget.signal.aborted && !signal?.aborted, abortedAtRead: signal?.aborted === true }))
        .finally(() => { clearTimeout(timer); clearTimeout(graceTimer); signal?.removeEventListener('abort', onAbort); });
    });
    if (this.statsRepository) {
      importStatuses = await this.readImportStatuses(this.statsRepository, signal);
      try {
        // The repository derives the ledger key; folding here would lose POSIX case.
        workspaceKey = workspacePath;
        if (signal?.aborted) throw new Error('time-budget');
        const coverage = await this.statsRepository.getWorkspaceCoverage(workspaceKey);
        const byHour = new Map<number, AnalyticsUsageOverride[]>();
        // One override per row and revision: a second one would join the row twice.
        const overrideAt = new Map<string, { index: number; hour: number }>();
        const addOverride = (override: AnalyticsUsageOverride, timestampMs: number): void => {
          const rowKey = `${override.rowId}:${override.revision}`;
          const existing = overrideAt.get(rowKey);
          if (existing) {
            const prior = overrides[existing.index];
            if (override.costAuthority !== 'provider-reported' || prior.costAuthority === 'provider-reported') return;
            // A complete provider-reported cost replaces the API-rate estimate in
            // every view that joins this row (sliced groups and top sessions).
            const reported: AnalyticsUsageOverride = { ...prior, costMicroUsd: override.costMicroUsd,
              costBasis: override.costBasis, costAuthority: override.costAuthority };
            overrides[existing.index] = reported;
            const slice = byHour.get(existing.hour);
            const sliceIndex = slice?.indexOf(prior) ?? -1;
            if (slice && sliceIndex >= 0) slice[sliceIndex] = reported;
            return;
          }
          const hour = Math.floor(timestampMs / LEDGER_SLICE_MS) * LEDGER_SLICE_MS;
          overrideAt.set(rowKey, { index: overrides.length, hour });
          overrides.push(override);
          const slice = byHour.get(hour);
          if (slice) slice.push(override);
          else byHour.set(hour, [override]);
        };
        const valuationReasons = new Set<string>();
        try {
          if (!signal?.aborted) repositoryIds = await this.statsRepository.getWorkspaceRepositoryIds(workspaceKey, since, until);
        } catch (error: unknown) {
          this.logger.warn('[UsageAnalytics] Repository identities unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
        }
        let valuationStep = 'candidate read';
        try {
          if (!signal?.aborted) {
            const candidates = await this.statsRepository.getAnalyticsValuationRows(workspaceKey, since, until);
            if (candidates.length > ANALYTICS_VALUATION_LIMIT) valuationReasons.add('row limit');
            const known: ValuationRows = [];
            const legacy: ValuationRows = [];
            const threadIds = new Set<string>();
            for (const row of candidates.slice(0, ANALYTICS_VALUATION_LIMIT)) {
              if (row.providerId === 'openai-codex' && row.modelId === UNATTRIBUTED_MODEL_ID) {
                if (row.nativeSessionId) {
                  legacy.push(row);
                  threadIds.add(row.nativeSessionId);
                }
              } else {
                known.push(row);
              }
            }
            const value = async (rows: ValuationRows, models: ReadonlyMap<string, string | null>, step: string) => {
              if (!rows.length) return;
              const valued = await valueLedgerRows(rows, models, this.pricing, takeBudget(SOURCE_BUDGET_MS), catalogBudget);
              if (valued.timedOut) valuationReasons.add(`${step} time budget`);
              if (valued.priceSource === 'openrouter' || priceSource === 'unavailable') priceSource = valued.priceSource;
              for (const { timestampMs, ...override } of valued.overrides) addOverride(override, timestampMs);
            };
            valuationStep = 'known-model pricing';
            await value(known, new Map(), valuationStep);
            if (threadIds.size && !signal?.aborted) {
              valuationStep = 'Codex model lookup';
              const modelSignal = takeBudget(CODEX_MODEL_BUDGET_MS);
              const models = await untilAborted(this.codex.readLedgerModels(threadIds, modelSignal), modelSignal);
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
          this.logger.warn('[UsageAnalytics] Ledger valuation unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
        }
        try {
          await this.priceLedgerGrokTurns(this.statsRepository, workspaceKey, since, until, addOverride, signal);
        } catch (error: unknown) {
          valuationReasons.add('Grok reported-cost lookup error');
          this.logger.warn('[UsageAnalytics] Grok ledger pricing unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
        }
        let factLimitReached = false;
        let hasReplay = false;
        for (let cursor = since; cursor < until; cursor += signal ? LEDGER_SLICE_MS : until - since) {
          if (signal?.aborted) break;
          const ledgerGroups = await this.statsRepository.getWorkspaceUsageGroups(
            workspaceKey, cursor, Math.min(until, cursor + (signal ? LEDGER_SLICE_MS : until - since)),
            signal ? byHour.get(cursor) : overrides,
          );
          for (const row of ledgerGroups) {
          if (signal?.aborted) break;
          // The groups hold billable rows only, so a replay row deduplicated
          // against live usage never reaches here and adds no replay caveat.
          if (row.source === 'replay') hasReplay = true;
          const costSource = row.has_unpriced === 0 && (row.cost_authority === 'provider-reported' || row.cost_authority === 'model-priced')
            ? row.cost_authority : 'unpriced';
          const fact: UsageFact = {
            day: row.day, providerId: canonicalUsageProviderId(row.provider_id, row.model_id), modelId: canonicalUsageModelId(row.provider_id, row.model_id),
            sourceId: 'claude-ledger', costSource,
             ...(row.cost_basis === undefined ? {} : { costBasis: row.cost_basis }),
            inputUncachedTokens: row.input_tokens, outputTokens: row.output_tokens,
            cacheReadTokens: row.cache_read_tokens, cacheWriteTokens: row.cache_write_tokens,
            costUsd: costSource === 'unpriced' ? null : (row.known_cost_micro_usd ?? 0) / 1_000_000,
            ...(row.known_cost_micro_usd !== null ? { knownCostUsd: row.known_cost_micro_usd / 1_000_000 } : {}),
            cacheSavingsUsd: null,
          };
          ledgerProviders.add(fact.providerId);
          const key = JSON.stringify([fact.day, fact.providerId, fact.modelId, fact.sourceId, fact.costSource, fact.costBasis, row.source]);
          const prior = groups.get(key);
          if (!prior && groups.size >= MAX_FACTS) { factLimitReached = true; continue; }
          groups.set(key, prior ? {
            ...fact,
            inputUncachedTokens: prior.inputUncachedTokens + fact.inputUncachedTokens,
            outputTokens: prior.outputTokens + fact.outputTokens,
            cacheReadTokens: prior.cacheReadTokens + fact.cacheReadTokens,
            cacheWriteTokens: prior.cacheWriteTokens + fact.cacheWriteTokens,
            costUsd: prior.costUsd === null || fact.costUsd === null ? null : prior.costUsd + fact.costUsd,
            ...mergeKnownCost(prior.knownCostUsd, fact.knownCostUsd),
          } : fact);
          }
          await yieldImmediate();
        }
        if (!signal?.aborted) {
        ledgerSessionCount = await this.statsRepository.getWorkspaceSessionCount(workspaceKey, since, until);
        await yieldImmediate();
        if (signal?.aborted) throw new Error('time-budget');
        messageCount += await this.statsRepository.getWorkspaceMessageCount(workspaceKey, since, until);
        await yieldImmediate();
        if (signal?.aborted) throw new Error('time-budget');
        const topRows = await this.statsRepository.getWorkspaceTopSessions(workspaceKey, since, until, overrides);
        await yieldImmediate();
        for (const row of topRows) {
          ledgerTopSessions.push(UsageTopSessionSchema.parse({
            sessionId: row.session_id,
            title: (row.title.trim() || `Session ${row.session_id.slice(0, 8)}`).slice(0, 500),
            providerId: canonicalUsageProviderId(row.provider_id, row.model_id),
            modelId: canonicalUsageModelId(row.provider_id, row.model_id),
            costUsd: row.known_cost_micro_usd === null ? null : row.known_cost_micro_usd / 1_000_000,
            unpriced: row.has_unpriced === 1,
            tokens: row.input_tokens + row.output_tokens + row.cache_read_tokens + row.cache_write_tokens,
            messageCount: row.message_count,
            subagentCount: 0,
            lastActive: new Date(row.last_active_ms).toISOString(),
          }));
        }
        }
        const coverageStart = coverage ? { coverageStart: dayOf(coverage.first_captured_at_ms) } : {};
        if (signal?.aborted || factLimitReached || valuationReasons.size) {
          const reasonCode = signal?.aborted ? 'time-budget' : factLimitReached ? 'fact-limit' : 'valuation-partial';
          statuses.push({ sourceId: 'claude-ledger', status: 'partial', ...coverageStart, severity: 'actionable', reasonCode,
            reason: reasonCode === 'valuation-partial' ? `Stored usage valuation is partial (${[...valuationReasons].join(', ')})` : reasonCode });
        } else {
          // Only permanent caveats remain, so the ledger is as complete as it can be (D9).
          statuses.push({ sourceId: 'claude-ledger', status: 'complete', ...coverageStart, severity: 'info', reasonCode: 'permanent-caveat',
            reason: coverage
              ? hasReplay ? 'Historical replay included; coverage may remain incomplete; subagent counts unavailable' : `Historical sessions were not backfilled; data starts ${new Date(coverage.first_captured_at_ms).toISOString()}; subagent counts unavailable`
              : 'Historical sessions were not backfilled; no live usage captured yet' });
        }
      } catch (error: unknown) {
        if (signal?.aborted) {
          statuses.push({ sourceId: 'claude-ledger', status: 'partial', reason: 'time-budget' });
        } else {
        this.logger.warn('[UsageAnalytics] Session ledger unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
        statuses.push({ sourceId: 'claude-ledger', status: 'unavailable', reason: 'Session ledger unavailable', reasonCode: 'source-failed', severity: 'actionable' });
        }
      }
    }
    if (this.statsRepository && workspaceKey && !signal?.aborted) {
      try {
        repositories = [];
        let lastRepositoryYield = performance.now();
        for (const id of repositoryIds) {
          if (signal?.aborted) break;
          const foreignRows = await this.statsRepository.getOtherWorktreeValuationRows(workspaceKey, id, since, until);
          const foreign = await valueLedgerRows(foreignRows, new Map(), this.pricing, takeBudget(SOURCE_BUDGET_MS), catalogBudget);
          const repositoryOverrides = [...overrides, ...foreign.overrides];
          const totals = await this.statsRepository.getRepositoryUsageTotals(id, since, until, repositoryOverrides);
          const reasons = [foreign.capped ? 'row limit' : null, foreign.timedOut ? 'time budget' : null].filter(Boolean);
          const worktreeFields = await this.readWorktreeTotals(this.statsRepository, id, since, until, repositoryOverrides,
            takeBudget(WORKTREE_TOTALS_BUDGET_MS), signal);
          repositories.push({
            ...totals, worktreePaths: totals.worktreePaths.slice(0, 1000),
            ...(reasons.length ? { valuationPartialReason: `Other worktree valuation reached its ${reasons.join(' and ')}` } : {}),
            ...worktreeFields,
          });
          if (performance.now() - lastRepositoryYield >= 20) {
            await yieldImmediate();
            if (signal?.aborted) break;
            lastRepositoryYield = performance.now();
          }
        }
      } catch (error: unknown) {
        this.logger.warn('[UsageAnalytics] Repository totals unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
      }
    }
    for (const [sourceIndex] of this.sources.entries()) {
      const sourceId = this.sourceIds[sourceIndex];
      if (signal?.aborted) {
        statuses.push({ sourceId, status: 'partial', reason: 'time-budget' });
        statuses.push(...skippedSources(this.sourceIds, sourceIndex, 'time-budget'));
        break;
      }
      let sourceTimedOut = false;
      let sourceAborted = false;
      try {
        const read = await sourceReads[sourceIndex];
        sourceTimedOut = read.timedOut;
        sourceAborted = read.abortedAtRead;
        if (!read.ok) throw read.error;
        const result = read.result;
        let overflow = false;
        let interrupted = false;
        let lastYield = performance.now();
        for (const raw of result.contributions) {
          const contribution = sourceId === 'codex' && !usableModel(raw.modelId)
            ? { ...raw, modelId: UNATTRIBUTED_MODEL_ID } : raw;
          if (performance.now() - lastYield >= 20) {
            await yieldImmediate();
            lastYield = performance.now();
          }
          if (signal?.aborted) { interrupted = true; break; }
          if (!validContribution(contribution, since, until)) continue;
          if (sourceId === 'codex' && contribution.sessionId && this.statsRepository && workspaceKey) {
            let overlaps = ledgerCodexSessions.get(contribution.sessionId);
            if (overlaps === undefined) {
              overlaps = await this.statsRepository.hasWorkspaceCodexRun(workspaceKey, contribution.sessionId, since, until);
              ledgerCodexSessions.set(contribution.sessionId, overlaps);
            }
            if (overlaps) continue;
          }
          const dedupKey = `${contribution.sourceId}:${contribution.key}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          const priced = await untilAborted(this.pricing.price(contribution, catalogBudget), signal);
          if (priced === ABORTED) { interrupted = true; break; }
          const day = new Date(contribution.timestampMs).toISOString().slice(0, 10);
          const key = JSON.stringify([day, contribution.providerId, contribution.modelId, contribution.sourceId, priced.costSource, priced.costBasis]);
          const previous = groups.get(key);
          if (!previous && groups.size >= MAX_FACTS) { overflow = true; break; }
          const validSessionId = contribution.sessionId && UsageTopSessionSchema.shape.sessionId.safeParse(contribution.sessionId).success;
          if (contribution.sessionId && !validSessionId && !invalidSessionSources.has(contribution.sourceId)) {
            invalidSessionSources.add(contribution.sourceId);
            this.logger.warn('[UsageAnalytics] Invalid session id omitted', { sourceId: contribution.sourceId });
          }
          if (validSessionId && contribution.sessionId) {
            const sessionKey = `${contribution.sourceId}:${contribution.sessionId}`;
            const previousSession = sessions.get(sessionKey);
            const tokens = contribution.inputUncachedTokens + contribution.cacheReadTokens + contribution.cacheWriteTokens + contribution.outputTokens;
            let models = sessionModels.get(sessionKey);
            if (!models) { models = new Map(); sessionModels.set(sessionKey, models); }
            const modelKey = JSON.stringify([contribution.providerId, contribution.modelId]);
            const previousModel = models.get(modelKey);
            models.set(modelKey, {
              providerId: contribution.providerId, modelId: contribution.modelId,
              costUsd: priced.costUsd === null ? (previousModel?.costUsd ?? null) : (previousModel?.costUsd ?? 0) + priced.costUsd,
              tokens: (previousModel?.tokens ?? 0) + tokens,
            });
            const dominantModel = [...models.values()].sort((a, b) =>
              (a.costUsd === null ? 1 : 0) - (b.costUsd === null ? 1 : 0) ||
              (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.tokens - a.tokens ||
              a.modelId.localeCompare(b.modelId, 'en'),
            )[0];
            const agentKey = contribution.subagentId ? `${sessionKey}:${contribution.subagentId}` : null;
            const newAgent = agentKey !== null && !subagents.has(agentKey);
            if (agentKey) subagents.add(agentKey);
            sessions.set(sessionKey, {
              sessionId: contribution.sessionId,
              title: (contribution.sessionTitle?.trim() || `Session ${contribution.sessionId.slice(0, 8)}`).slice(0, 500),
              providerId: dominantModel.providerId,
              modelId: dominantModel.modelId,
              costUsd: priced.costUsd === null ? (previousSession?.costUsd ?? null) : (previousSession?.costUsd ?? 0) + priced.costUsd,
              unpriced: (previousSession?.unpriced ?? false) || priced.costUsd === null,
              tokens: (previousSession?.tokens ?? 0) + tokens,
              messageCount: (previousSession?.messageCount ?? 0) + (contribution.requestCount ?? 1),
              subagentCount: (previousSession?.subagentCount ?? 0) + Number(newAgent),
              lastActive: new Date(Math.max(contribution.timestampMs, previousSession ? Date.parse(previousSession.lastActive) : 0)).toISOString(),
            });
            messageCount += contribution.requestCount ?? 1;
          }
          if (priced.priceSource === 'openrouter' || (priced.priceSource === 'bundled' && priceSource === 'unavailable')) priceSource = priced.priceSource;
          const row: UsageFact = {
            day, providerId: contribution.providerId, modelId: contribution.modelId,
            sourceId: contribution.sourceId, costSource: priced.costSource,
             ...(priced.costBasis === undefined ? {} : { costBasis: priced.costBasis }),
            inputUncachedTokens: (previous?.inputUncachedTokens ?? 0) + contribution.inputUncachedTokens,
            cacheReadTokens: (previous?.cacheReadTokens ?? 0) + contribution.cacheReadTokens,
            cacheWriteTokens: (previous?.cacheWriteTokens ?? 0) + contribution.cacheWriteTokens,
            outputTokens: (previous?.outputTokens ?? 0) + contribution.outputTokens,
            costUsd: priced.costUsd === null ? null : (previous?.costUsd ?? 0) + priced.costUsd,
            cacheSavingsUsd: priced.cacheSavingsUsd === null ? null : (previous?.cacheSavingsUsd ?? 0) + priced.cacheSavingsUsd,
            ...(contribution.requestCount !== undefined ? { requestCount: (previous?.requestCount ?? 0) + contribution.requestCount } : {}),
          };
          groups.set(key, row);
        }
        statuses.push(sourceAborted || interrupted || sourceTimedOut ? { ...result.status, status: 'partial', reason: 'time-budget' } : overflow ? { ...result.status, status: 'partial', reason: 'fact-limit' } : result.status);
        if (signal?.aborted || overflow) {
          if (overflow) sourceBudgets.slice(sourceIndex + 1).forEach((budget) => budget.abort());
          statuses.push(...skippedSources(this.sourceIds, sourceIndex, signal?.aborted ? 'time-budget' : 'fact-limit'));
          break;
        }
      } catch (error: unknown) {
        if (sourceTimedOut && !signal?.aborted) {
          statuses.push({ sourceId, status: 'partial', reason: 'time-budget' });
          continue;
        }
        if (signal?.aborted) {
          statuses.push({ sourceId, status: 'partial', reason: 'time-budget' });
          statuses.push(...skippedSources(this.sourceIds, sourceIndex, 'time-budget'));
          break;
        }
        this.logger.warn('[UsageAnalytics] Source failed', { reason: error instanceof Error ? error.name : 'unknown' });
        statuses.push({ sourceId, status: 'unavailable', reason: USAGE_SOURCE_FAILED });
      }
    }
    if (this.statsRepository) statuses.push(...importedProviderStatuses(importStatuses, ledgerProviders));
    const summary: UsageSummary = {
      version: 1, generatedAt: new Date(now).toISOString(), timeZone: 'UTC',
      fromDay: new Date(since).toISOString().slice(0, 10),
      untilDayExclusive: new Date(until).toISOString().slice(0, 10),
      facts: [...groups.values()].sort((a, b) => JSON.stringify([a.day, a.providerId, a.modelId]).localeCompare(JSON.stringify([b.day, b.providerId, b.modelId]), 'en')),
      topSessions: [...ledgerTopSessions, ...sessions.values()].sort((a, b) =>
        (a.costUsd === null ? 1 : 0) - (b.costUsd === null ? 1 : 0) ||
        (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.tokens - a.tokens ||
        a.sessionId.localeCompare(b.sessionId, 'en'),
      ).slice(0, 5),
      sessionCount: ledgerSessionCount + sessions.size, messageCount, subagentCount: subagents.size,
      sources: orderStatuses(statuses.map(classifyStatus)),
      ...(repositories ? { repositories } : {}),
      pricing: { source: priceSource, asOf: priceSource === 'unavailable' ? null : new Date(now).toISOString() },
    };
    const checked = UsageSummarySchema.parse(summary);
    return checked;
  }

  /** Fire-and-forget: a refresh only schedules a reconciliation pass and is never awaited. */
  private requestRefresh(): void {
    try {
      this.refresh?.requestRefresh();
    } catch (error: unknown) {
      // degradation-audit: reported - a failed refresh request leaves the stored
      // usage as it is; the summary still answers and the warning is logged.
      this.logger.warn('[UsageAnalytics] Usage refresh request failed', { reason: error instanceof Error ? error.name : 'unknown' });
    }
  }

  private async readImportStatuses(repository: SessionStatsRepository, signal: AbortSignal | undefined): Promise<ImportStatusRead> {
    if (signal?.aborted) return 'aborted';
    try {
      return await repository.getUsageImportStatuses();
    } catch (error: unknown) {
      this.logger.warn('[UsageAnalytics] Usage import status unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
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
  ): Promise<WorktreeFields> {
    const stopped = (): WorktreeFields => ({
      worktreeTotalsUnavailableReason: signal?.aborted
        ? 'stopped when the usage summary ran out of time'
        : `stopped after the ${WORKTREE_TOTALS_BUDGET_MS / 1000} s time budget`,
    });
    if (budget.aborted) return stopped();
    try {
      const result = await untilAborted(repository.getRepositoryWorktreeTotals(repositoryId, since, until, overrides, budget), budget);
      if (result === ABORTED) return stopped();
      return {
        worktreeCount: result.total,
        worktrees: result.rows.map(({ path, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, knownCostMicroUsd, hasUnknownTokens }) =>
          ({ path, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, knownCostMicroUsd, hasUnknownTokens })),
      };
    } catch (error: unknown) {
      if (budget.aborted) return stopped();
      this.logger.warn('[UsageAnalytics] Worktree totals unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
      return { worktreeTotalsUnavailableReason: 'could not be read from the usage store' };
    }
  }

  /**
   * A Grok turn ledgered without a price takes Grok's own reported cost from
   * the imported replay rows it owns (D-5), when every one of them reports a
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
    addOverride: (override: AnalyticsUsageOverride, timestampMs: number) => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (signal?.aborted) return;
    const evidence = await repository.getGrokReplayCostEvidence(workspaceKey, since, until);
    for (const { liveTurn, replays } of evidence) {
      if (signal?.aborted) return;
      let microUsd = 0;
      let complete = replays.length > 0;
      const tokens: GrokDiskTokens = { uncached: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      for (const replay of replays) {
        if (replay.costAuthority !== 'provider-reported' || replay.knownCostMicroUsd === null ||
            replay.inputTokens === null || replay.outputTokens === null) {
          complete = false;
          break;
        }
        microUsd += replay.knownCostMicroUsd;
        tokens.uncached += replay.inputTokens;
        tokens.output += replay.outputTokens;
        tokens.cacheRead += replay.cacheReadTokens ?? 0;
        tokens.cacheWrite += replay.cacheWriteTokens ?? 0;
      }
      if (!complete || !Number.isSafeInteger(microUsd) || !coversGrokTurn(liveTurn, tokens)) continue;
      addOverride({
        rowId: liveTurn.rowId, revision: liveTurn.revision, costMicroUsd: microUsd,
        costBasis: 'reported', costAuthority: 'provider-reported',
      }, liveTurn.occurredAtMs);
    }
  }
}

/** Token buckets of the replay rows a live Grok turn owns; input is uncached input. */
interface GrokDiskTokens { uncached: number; output: number; cacheRead: number; cacheWrite: number }

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function isImportCollectorId(sourceId: string): sourceId is ImportCollectorId {
  return Object.prototype.hasOwnProperty.call(IMPORT_STATUS_PROVIDER_IDS, sourceId);
}

/**
 * Statuses of the imported providers from `usage_import_status` (D-7). Rows
 * are keyed by collector id and always emitted under the provider id; a row
 * of an unknown collector is ignored. Skipped records (for example steps
 * without token usage) are expected and never make a provider actionable.
 */
function importedProviderStatuses(read: ImportStatusRead, ledgerProviders: ReadonlySet<string>): UsageSourceStatus[] {
  if (read === 'aborted' || read === 'failed') {
    return IMPORTED_PROVIDER_IDS.map((sourceId) => read === 'aborted'
      ? { sourceId, status: 'partial', reason: 'time-budget', reasonCode: 'time-budget', severity: 'actionable' }
      : { sourceId, status: 'partial', reason: 'Import status could not be read', reasonCode: 'source-failed', severity: 'actionable' });
  }
  const byProvider = new Map<string, UsageImportStatus>();
  for (const row of read) {
    if (isImportCollectorId(row.sourceId)) byProvider.set(IMPORT_STATUS_PROVIDER_IDS[row.sourceId], row);
  }
  return IMPORTED_PROVIDER_IDS.map((sourceId) => importedProviderStatus(sourceId, byProvider.get(sourceId), ledgerProviders.has(sourceId)));
}

function importedProviderStatus(sourceId: ImportProviderId, row: UsageImportStatus | undefined, hasRows: boolean): UsageSourceStatus {
  const coverageStart = row?.windowStartMs != null ? { coverageStart: dayOf(row.windowStartMs) } : {};
  if (!row || row.state === 'importing') {
    return { sourceId, status: 'partial', ...coverageStart, reason: 'Importing local history; totals may be incomplete',
      reasonCode: 'importing', severity: 'actionable' };
  }
  if (row.state === 'caught-up') {
    if (row.malformedRecords === 0) return { sourceId, status: 'complete', ...coverageStart };
    return { sourceId, status: 'partial', ...coverageStart, malformedRecords: row.malformedRecords,
      reason: `${row.malformedRecords} malformed ${row.malformedRecords === 1 ? 'record was' : 'records were'} skipped`,
      reasonCode: 'malformed-records', severity: 'actionable' };
  }
  if (row.state === 'missing') {
    return { sourceId, status: 'unavailable', reason: 'No local history found', reasonCode: 'no-local-history', severity: 'info' };
  }
  return { sourceId, status: hasRows ? 'partial' : 'unavailable', ...coverageStart,
    reason: (row.lastError?.trim() || 'Local history could not be read').slice(0, 500),
    reasonCode: 'source-unreadable', severity: 'actionable' };
}

/**
 * Tags a live-source status that has no classification yet: a budget or cap
 * needs attention, a missing local store is informational.
 */
function classifyStatus(status: UsageSourceStatus): UsageSourceStatus {
  if (status.status === 'complete') return status;
  // A budget or cap overrides whatever the source classified before it was cut short.
  if (status.reason === 'time-budget' || status.reason === 'fact-limit') {
    return { ...status, reasonCode: status.reason, severity: 'actionable' };
  }
  if (status.severity !== undefined) return status;
  if (status.reason === USAGE_SOURCE_FAILED) return { ...status, reasonCode: 'source-failed', severity: 'actionable' };
  if (status.status === 'unavailable' && status.reason !== undefined && /\bmissing$/i.test(status.reason)) {
    return { ...status, reasonCode: 'no-local-history', severity: 'info' };
  }
  return { ...status, severity: 'actionable' };
}

/** Lists statuses in the long-standing source order whichever way they were produced. */
function orderStatuses(statuses: readonly UsageSourceStatus[]): UsageSourceStatus[] {
  const rank = (sourceId: string): number => {
    const index = (FALLBACK_SOURCE_IDS as readonly string[]).indexOf(sourceId);
    return index === -1 ? FALLBACK_SOURCE_IDS.length : index;
  };
  return [...statuses].sort((a, b) => rank(a.sourceId) - rank(b.sourceId));
}

/**
 * Whether the disk prompts matched to a Grok ledger row account for all of
 * that row's usage. Timestamps alone only show the prompts fall inside the
 * row's coverage window, not that no other completion contributed to it, so
 * a reported-cost override needs the token buckets to agree. The row's input
 * is accepted as either the uncached input (current ACP producer) or the gross
 * input Grok reports (older rows).
 */
function coversGrokTurn(match: WorkspaceGrokTurnMatch, disk: GrokDiskTokens): boolean {
  if (match.inputTokens === null || match.outputTokens === null) return false;
  const cacheRead = match.cacheReadTokens ?? 0;
  const cacheWrite = match.cacheWriteTokens ?? 0;
  if (match.outputTokens !== disk.output || cacheRead !== disk.cacheRead || cacheWrite !== disk.cacheWrite) return false;
  return match.inputTokens === disk.uncached || match.inputTokens === disk.uncached + disk.cacheRead + disk.cacheWrite;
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

function usableModel(model: string): boolean {
  return model !== 'unknown' && !isUsageSentinelModelId(model) && UsageTopSessionSchema.shape.modelId.safeParse(model).success;
}

async function valueLedgerRows(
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
    if (signal.aborted) { timedOut = true; break; }
    const observedModel = row.providerId === 'openai-codex' && row.modelId === UNATTRIBUTED_MODEL_ID && row.nativeSessionId
      ? models.get(row.nativeSessionId) : undefined;
    const resolvedModel = observedModel && usableModel(observedModel) ? observedModel : undefined;
    const modelId = resolvedModel ?? row.modelId;
    const { rowId, revision, timestampMs, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = row;
    let costMicroUsd: number | undefined;
    let costBasis: AnalyticsUsageOverride['costBasis'];
    if (row.needsPrice && usableModel(modelId) && inputTokens !== null && outputTokens !== null &&
        cacheReadTokens !== null && cacheWriteTokens !== null) {
      const priced = await untilAborted(pricing.price({
        key: String(rowId), timestampMs, providerId: row.providerId, modelId, sourceId: 'claude-ledger',
        // The repository normalizes gross Codex lane input to disjoint buckets.
        inputUncachedTokens: inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
      }, catalogBudget), signal);
      if (priced === ABORTED) { timedOut = true; break; }
      if (priced.costSource === 'model-priced' && priced.costUsd !== null) {
        const microUsd = Math.round(priced.costUsd * 1_000_000);
        if (Number.isSafeInteger(microUsd) && microUsd >= 0) {
          costMicroUsd = microUsd;
          costBasis = priced.costBasis;
          if (priced.priceSource === 'openrouter' || priceSource === 'unavailable') priceSource = priced.priceSource;
        }
      }
    }
    if (resolvedModel !== undefined || costMicroUsd !== undefined) {
      overrides.push({ rowId, revision, timestampMs, modelId: resolvedModel, costMicroUsd, costBasis });
    }
  }
  return { overrides, priceSource, timedOut, capped: rows.length > ANALYTICS_VALUATION_LIMIT };
}

function validContribution(row: UsageContribution, since: number, until: number): boolean {
  return Number.isFinite(row.timestampMs) && row.timestampMs >= since && row.timestampMs < until &&
    [row.inputUncachedTokens, row.cacheReadTokens, row.cacheWriteTokens, row.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0);
}

/** Statuses for the sources after `lastIndex` that did not run. */
function skippedSources(sourceIds: readonly string[], lastIndex: number, reason: 'time-budget' | 'fact-limit'): UsageSourceStatus[] {
  return sourceIds.slice(lastIndex + 1).map((sourceId) => ({ sourceId, status: 'unavailable', reason }));
}
