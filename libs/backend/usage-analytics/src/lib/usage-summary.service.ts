import { inject, injectable } from 'tsyringe';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import { canonicalUsageProviderId, isUsageSentinelModelId, UNATTRIBUTED_MODEL_ID, UsageSummaryParamsSchema, UsageSummarySchema, UsageTopSessionSchema } from '@ptah-extension/shared';
import { ANALYTICS_VALUATION_LIMIT, SessionStatsRepository, type AnalyticsUsageOverride } from '@ptah-extension/persistence-sqlite';
import type { UsageFact, UsageRepositoryTotals, UsageSummary, UsageSummaryParams, UsageSourceStatus, UsageTopSession } from '@ptah-extension/shared';
import { ClaudeLedgerSource } from './sources/claude-ledger.source';
import { CliSessionSource } from './cli-session.source';
import { CodexSource } from './sources/codex.source';
import { OpenCodeSource } from './sources/opencode.source';
import { GrokSource } from './sources/grok.source';
import { KimiSource } from './sources/kimi.source';
import { UsagePricingService } from './usage-pricing.service';
import type { UsageContribution, UsageSource, UsageSourceResult } from './usage-source.types';
import { setImmediate as yieldImmediate } from 'node:timers/promises';

const DAY_MS = 86_400_000;
const LEDGER_SLICE_MS = 3_600_000;
const SOURCE_BUDGET_MS = 10_000;
const SOURCE_ABORT_GRACE_MS = 1_000;
const MAX_FACTS = 100_000;
/** Source ids in the same order as `UsageAnalyticsService.sources`. */
const EXTERNAL_SOURCE_IDS = ['codex', 'opencode', 'grok', 'kimi-cli', 'antigravity', 'ollama-cloud'] as const;
type PriceSource = UsageSummary['pricing']['source'];

@injectable()
export class UsageAnalyticsService {
  private readonly sources: readonly UsageSource[];
  private readonly sourceIds: readonly string[];

  constructor(
    @inject(ClaudeLedgerSource) claude: UsageSource,
    @inject(UsagePricingService) private readonly pricing: Pick<UsagePricingService, 'price'>,
    @inject(TOKENS.LOGGER) private readonly logger: Pick<Logger, 'warn'>,
    @inject(SessionStatsRepository, { isOptional: true }) private readonly statsRepository?: SessionStatsRepository,
  ) {
    const external = [new CodexSource(), new OpenCodeSource(), new GrokSource(), new KimiSource(), new CliSessionSource('antigravity'), new CliSessionSource('ollama-cloud')];
    this.sources = statsRepository ? external : [claude, ...external];
    this.sourceIds = statsRepository ? EXTERNAL_SOURCE_IDS : ['claude-ledger', ...EXTERNAL_SOURCE_IDS];
  }

  /** workspace is an already authorized absolute workspace path from the RPC boundary. */
  async summarize(params: UsageSummaryParams, workspacePath: string, signal?: AbortSignal): Promise<UsageSummary> {
    const validated = UsageSummaryParamsSchema.parse(params);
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
    const ledgerKimiTurns = new Map<string, boolean>();
    let workspaceKey: string | undefined;
    let messageCount = 0;
    let priceSource: PriceSource = 'unavailable';
    let repositories: UsageRepositoryTotals[] | undefined;
    let repositoryIds: string[] = [];
    const overrides: AnalyticsUsageOverride[] = [];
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
      try {
        // The repository derives the ledger key; folding here would lose POSIX case.
        workspaceKey = workspacePath;
        if (signal?.aborted) throw new Error('time-budget');
        const coverage = await this.statsRepository.getWorkspaceCoverage(workspaceKey);
        const byHour = new Map<number, AnalyticsUsageOverride[]>();
        let valuationPartial = false;
        try {
          if (!signal?.aborted) repositoryIds = await this.statsRepository.getWorkspaceRepositoryIds(workspaceKey, since, until);
        } catch (error: unknown) {
          this.logger.warn('[UsageAnalytics] Repository identities unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
        }
        try {
          if (!signal?.aborted) {
            const candidates = await this.statsRepository.getAnalyticsValuationRows(workspaceKey, since, until);
            const budget = AbortSignal.timeout(SOURCE_BUDGET_MS);
            const valuationSignal = signal ? AbortSignal.any([signal, budget]) : budget;
            const codex = candidates.some((row) => row.providerId === 'openai-codex' && row.modelId === UNATTRIBUTED_MODEL_ID)
              ? await untilAborted(sourceReads[0], valuationSignal) : undefined;
            const models = codex && codex !== ABORTED && codex.ok
              ? codexSessionModels(codex.result.contributions) : new Map<string, string | null>();
            const valued = await valueLedgerRows(candidates, models, this.pricing, valuationSignal);
            valuationPartial = valued.partial;
            priceSource = valued.priceSource;
            for (const { timestampMs, ...override } of valued.overrides) {
              overrides.push(override);
              const hour = Math.floor(timestampMs / LEDGER_SLICE_MS) * LEDGER_SLICE_MS;
              const slice = byHour.get(hour);
              if (slice) slice.push(override);
              else byHour.set(hour, [override]);
            }
          }
        } catch (error: unknown) {
          valuationPartial = true;
          this.logger.warn('[UsageAnalytics] Ledger valuation unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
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
          if (row.source === 'replay') hasReplay = true;
          if (signal?.aborted) break;
          const costSource = row.has_unpriced === 0 && (row.cost_authority === 'provider-reported' || row.cost_authority === 'model-priced')
            ? row.cost_authority : 'unpriced';
          const fact: UsageFact = {
            day: row.day, providerId: canonicalUsageProviderId(row.provider_id, row.model_id), modelId: row.model_id,
            sourceId: 'claude-ledger', costSource,
            inputUncachedTokens: row.input_tokens, outputTokens: row.output_tokens,
            cacheReadTokens: row.cache_read_tokens, cacheWriteTokens: row.cache_write_tokens,
            costUsd: costSource === 'unpriced' ? null : (row.known_cost_micro_usd ?? 0) / 1_000_000,
            ...(row.known_cost_micro_usd !== null ? { knownCostUsd: row.known_cost_micro_usd / 1_000_000 } : {}),
            cacheSavingsUsd: null,
          };
          const key = JSON.stringify([fact.day, fact.providerId, fact.modelId, fact.sourceId, fact.costSource, row.source]);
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
            modelId: row.model_id,
            costUsd: row.known_cost_micro_usd === null ? null : row.known_cost_micro_usd / 1_000_000,
            unpriced: row.has_unpriced === 1,
            tokens: row.input_tokens + row.output_tokens + row.cache_read_tokens + row.cache_write_tokens,
            messageCount: row.message_count,
            subagentCount: 0,
            lastActive: new Date(row.last_active_ms).toISOString(),
          }));
        }
        }
        statuses.push({ sourceId: 'claude-ledger', status: 'partial', ...(coverage ? { coverageStart: new Date(coverage.first_captured_at_ms).toISOString().slice(0, 10) } : {}), reason: signal?.aborted ? 'time-budget' : factLimitReached
          ? 'fact-limit' : valuationPartial ? 'Stored usage valuation is partial' : coverage
            ? hasReplay ? 'Historical replay included; coverage may remain incomplete; subagent counts unavailable' : `Historical sessions were not backfilled; data starts ${new Date(coverage.first_captured_at_ms).toISOString()}; subagent counts unavailable`
            : 'Historical sessions were not backfilled; no live usage captured yet' });
      } catch (error: unknown) {
        if (signal?.aborted) {
          statuses.push({ sourceId: 'claude-ledger', status: 'partial', reason: 'time-budget' });
        } else {
        this.logger.warn('[UsageAnalytics] Session ledger unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
        statuses.push({ sourceId: 'claude-ledger', status: 'unavailable', reason: 'Session ledger unavailable' });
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
          const budget = AbortSignal.timeout(SOURCE_BUDGET_MS);
          const valuationSignal = signal ? AbortSignal.any([signal, budget]) : budget;
          const foreign = await valueLedgerRows(foreignRows, new Map(), this.pricing, valuationSignal);
          const totals = await this.statsRepository.getRepositoryUsageTotals(id, since, until, [...overrides, ...foreign.overrides]);
          repositories.push({ ...totals, worktreePaths: totals.worktreePaths.slice(0, 1000) });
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
          if (sourceId === 'kimi-cli' && contribution.sessionId && this.statsRepository && workspaceKey) {
            const turnKey = JSON.stringify([contribution.sessionId, contribution.timestampMs]);
            let overlaps = ledgerKimiTurns.get(turnKey);
            if (overlaps === undefined) {
              overlaps = await this.statsRepository.hasWorkspaceKimiTurn(
                workspaceKey, contribution.sessionId, contribution.timestampMs, since, until,
              );
              ledgerKimiTurns.set(turnKey, overlaps);
            }
            if (overlaps) continue;
          }
          const dedupKey = `${contribution.sourceId}:${contribution.key}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          const priced = await untilAborted(this.pricing.price(contribution), signal);
          if (priced === ABORTED) { interrupted = true; break; }
          const day = new Date(contribution.timestampMs).toISOString().slice(0, 10);
          const key = JSON.stringify([day, contribution.providerId, contribution.modelId, contribution.sourceId, priced.costSource]);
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
        statuses.push({ sourceId, status: 'unavailable', reason: 'Usage source failed' });
      }
    }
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
      sources: statuses,
      ...(repositories ? { repositories } : {}),
      pricing: { source: priceSource, asOf: priceSource === 'unavailable' ? null : new Date(now).toISOString() },
    };
    const checked = UsageSummarySchema.parse(summary);
    return checked;
  }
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

/** A session-wide ledger total can only be attributed when disk evidence agrees on one model. */
function codexSessionModels(contributions: readonly UsageContribution[]): Map<string, string | null> {
  const models = new Map<string, string | null>();
  for (const { sessionId, modelId } of contributions) {
    if (!sessionId || !usableModel(modelId)) continue;
    const previous = models.get(sessionId);
    models.set(sessionId, previous === undefined || previous === modelId ? modelId : null);
  }
  return models;
}

async function valueLedgerRows(
  rows: Awaited<ReturnType<SessionStatsRepository['getAnalyticsValuationRows']>>,
  models: ReadonlyMap<string, string | null>,
  pricing: Pick<UsagePricingService, 'price'>,
  signal: AbortSignal,
) {
  const overrides: (AnalyticsUsageOverride & { timestampMs: number })[] = [];
  let priceSource: PriceSource = 'unavailable';
  let lastYield = performance.now();
  let partial = rows.length > ANALYTICS_VALUATION_LIMIT;
  for (const row of rows.slice(0, ANALYTICS_VALUATION_LIMIT)) {
    if (performance.now() - lastYield >= 20) {
      await yieldImmediate();
      lastYield = performance.now();
    }
    if (signal.aborted) { partial = true; break; }
    const resolvedModel = row.providerId === 'openai-codex' && row.modelId === UNATTRIBUTED_MODEL_ID && row.nativeSessionId
      ? models.get(row.nativeSessionId) ?? undefined : undefined;
    const modelId = resolvedModel ?? row.modelId;
    const { rowId, revision, timestampMs, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = row;
    let costMicroUsd: number | undefined;
    if (row.needsPrice && usableModel(modelId) && inputTokens !== null && outputTokens !== null &&
        cacheReadTokens !== null && cacheWriteTokens !== null) {
      const priced = await untilAborted(pricing.price({
        key: String(rowId), timestampMs, providerId: row.providerId, modelId, sourceId: 'claude-ledger',
        // The repository normalizes gross Codex lane input to disjoint buckets.
        inputUncachedTokens: inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
      }), signal);
      if (priced === ABORTED) { partial = true; break; }
      if (priced.costSource === 'model-priced' && priced.costUsd !== null) {
        const microUsd = Math.round(priced.costUsd * 1_000_000);
        if (Number.isSafeInteger(microUsd) && microUsd >= 0) {
          costMicroUsd = microUsd;
          if (priced.priceSource === 'openrouter' || priceSource === 'unavailable') priceSource = priced.priceSource;
        }
      }
    }
    if (resolvedModel !== undefined || costMicroUsd !== undefined) {
      overrides.push({ rowId, revision, timestampMs, modelId: resolvedModel, costMicroUsd });
    }
  }
  return { overrides, priceSource, partial };
}

const ABORTED: unique symbol = Symbol('aborted');

/** Stops this caller's wait on abort; the shared work behind `work` keeps running for other callers. */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | typeof ABORTED> {
  if (!signal) return work;
  if (signal.aborted) return Promise.resolve(ABORTED);
  return new Promise<T | typeof ABORTED>((resolve, reject) => {
    const onAbort = (): void => resolve(ABORTED);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function validContribution(row: UsageContribution, since: number, until: number): boolean {
  return Number.isFinite(row.timestampMs) && row.timestampMs >= since && row.timestampMs < until &&
    [row.inputUncachedTokens, row.cacheReadTokens, row.cacheWriteTokens, row.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0);
}

/** Statuses for the sources after `lastIndex` that did not run. */
function skippedSources(sourceIds: readonly string[], lastIndex: number, reason: 'time-budget' | 'fact-limit'): UsageSourceStatus[] {
  return sourceIds.slice(lastIndex + 1).map((sourceId) => ({ sourceId, status: 'unavailable', reason }));
}
