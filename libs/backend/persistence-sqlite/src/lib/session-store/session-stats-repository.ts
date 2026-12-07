import { z } from 'zod';
import { subscriptionUsageProvider, canonicalUsageModelId, canonicalUsageProviderId, PHASE_KINDS, SessionCostBasisSchema, UNATTRIBUTED_MODEL_ID } from '@ptah-extension/shared';
import type { SessionUsageTotals, UsageExecutorType } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { ledgerWorkspaceKey } from './ledger-workspace-key';
import * as providerTurns from './provider-turn-queries';
import * as repositoryUsage from './repository-usage-queries';
import {
  billableAnalyticsUsageSql, canonicalProviderSql, costAuthoritySchema, NATIVE_ID_LIVE_PRODUCERS, NATIVE_ID_REPLAY_PROVIDERS,
  overlappingLiveUsageSql, safeInteger, text, workspaceKeyInput, type AnalyticsUsageOverride, type UsageReadFilter, type UsageStore,
} from './usage-analytics-sql';
import { importStatusRowSchema, type UsageImportStatus } from './usage-import-status';
import * as workspaceUsage from './workspace-usage-queries';

export { ANALYTICS_VALUATION_LIMIT, type AnalyticsUsageOverride, type UsageReadFilter } from './usage-analytics-sql';
export {
  REPOSITORY_WORKTREE_LIMIT, type RepositoryUsageTotals, type RepositoryWorktreeTotals, type RepositoryWorktreeUsage,
  type UnresolvedRepositoryUsageRow,
} from './repository-usage-queries';
export type { GrokReplayCostEvidence, GrokReplayCostRow, TurnMatch, WorkspaceGrokTurnMatch } from './provider-turn-queries';
export type { SessionUsageGroup, TopUsageSession } from './workspace-usage-queries';

export const usagePhaseKindSchema = z.enum(PHASE_KINDS);
export const usageExecutorTypeSchema: z.ZodType<UsageExecutorType> = z.enum(['sdk-subagent', 'session', 'lane']);
export type { UsageExecutorType } from '@ptah-extension/platform-core';

export const sessionUsageContributionSchema = z.object({
  sessionId: text,
  producer: text,
  runId: text,
  turnId: z.string(),
  eventKey: text,
  modelId: text,
  providerId: text,
  occurredAtMs: safeInteger,
  inputTokens: safeInteger.nullable(),
  outputTokens: safeInteger.nullable(),
  cacheReadTokens: safeInteger.nullable(),
  cacheWriteTokens: safeInteger.nullable(),
  knownCostMicroUsd: safeInteger.nullable(),
  costAuthority: z.enum(['provider-reported', 'model-priced', 'unpriced']),
  costBasis: SessionCostBasisSchema.optional(),
  source: z.enum(['live', 'replay', 'estimated']),
  nativeThreadId: text.nullable().optional(),
  repositoryId: text.nullable().optional(),
  worktreePath: text.nullable().optional(),
  missingReason: z.string().nullable().optional(),
  billable: z.boolean().optional(),
  coverageStartMs: safeInteger.nullable().optional(),
  coverageEndMs: safeInteger.nullable().optional(),
  pricingVersion: text.nullable(),
  revision: safeInteger,
  runCostSnapshot: z.boolean().optional(),
  workspaceKey: text.nullable().optional(),
  host: text.nullable().optional(),
  phaseKind: usagePhaseKindSchema.nullable().optional(),
  executorType: usageExecutorTypeSchema.nullable().optional(),
});

export type SessionUsageContribution = z.infer<
  typeof sessionUsageContributionSchema
>;

const statsRowSchema = z.object({
  session_id: z.string(),
  host: z.string(),
  workspace_key: z.string().nullable(),
  provider_id: z.string(),
  started_at_ms: safeInteger,
  last_usage_at_ms: safeInteger,
  finalized_at_ms: safeInteger.nullable(),
  status: z.string(),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  has_unpriced: z.number().int().min(0).max(1),
  source: z.string(),
  pricing_version: z.string().nullable(),
  revision: safeInteger,
  updated_at_ms: safeInteger,
  finalize_revision: safeInteger.nullable(),
  finalize_attempts: safeInteger,
  finalize_retry_at_ms: safeInteger,
  repository_id: z.string().nullable(),
  worktree_path: z.string().nullable(),
  missing_reason: z.string().nullable(),
});
export type SessionStatsRow = z.infer<typeof statsRowSchema>;

const dimensionTotalSchema = z.object({
  dimension: z.string(),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  has_unpriced: z.number().int().min(0).max(1),
});
export type UsageDimensionTotal = z.infer<typeof dimensionTotalSchema>;

const sessionModelRowSchema = z.object({
  model_id: z.string(),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  has_unpriced: z.number().int().min(0).max(1),
});
export type SessionModelUsageRow = z.infer<typeof sessionModelRowSchema>;

const producerModelTotalsSchema = z.object({
  model_id: z.string(),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  events: safeInteger,
  unpriced_events: safeInteger,
  authorities: z.string().nullable(),
  bases: z.string().nullable(),
});
const producerEventTotalsSchema = z.object({
  events: safeInteger,
  max_revision: safeInteger,
  duration_ms: safeInteger,
});
const coverageRowSchema = z.object({
  first_captured_at_ms: safeInteger,
  last_captured_at_ms: safeInteger,
});
export type SessionUsageCoverage = z.infer<typeof coverageRowSchema>;

/** One SQLite transaction per accepted contribution. Duplicate and older revisions are ignored. */
export class SessionStatsRepository {
  constructor(
    private readonly store: UsageStore,
    private readonly logger?: Pick<Logger, 'error'>,
  ) {}

  // Repository identity and per-repository totals (repository-usage-queries.ts).
  getUnresolvedRepositoryUsagePage(afterRowId: number, limit?: number) {
    return repositoryUsage.getUnresolvedRepositoryUsagePage(this.store, afterRowId, limit);
  }

  markRepositoryUsageUnresolved(rowIds: readonly number[]) {
    return repositoryUsage.markRepositoryUsageUnresolved(this.store, rowIds);
  }

  setRepositoryUsageIdentity(rows: readonly { rowId: number; repositoryId: string; worktreePath: string }[]) {
    return repositoryUsage.setRepositoryUsageIdentity(this.store, rows);
  }

  getRepositoryUsageTotals(repositoryId: string, fromMs: number, untilMs: number,
    overrides?: readonly AnalyticsUsageOverride[], filter?: UsageReadFilter) {
    return repositoryUsage.getRepositoryUsageTotals(this.store, repositoryId, fromMs, untilMs, overrides, filter);
  }

  getRepositoryWorktreeTotals(repositoryId: string, fromMs: number, untilMs: number,
    overrides: readonly AnalyticsUsageOverride[], signal?: AbortSignal, filter?: UsageReadFilter) {
    return repositoryUsage.getRepositoryWorktreeTotals(this.store, repositoryId, fromMs, untilMs, overrides, signal, filter);
  }

  getWorkspaceRepositoryIds(workspaceKey: string, fromMs: number, untilMs: number) {
    return repositoryUsage.getWorkspaceRepositoryIds(this.store, workspaceKey, fromMs, untilMs);
  }

  // Workspace analytics reads (workspace-usage-queries.ts).
  getAnalyticsValuationRows(workspaceKey: string, fromMs: number, untilMs: number, filter?: UsageReadFilter) {
    return workspaceUsage.getAnalyticsValuationRows(this.store, workspaceKey, fromMs, untilMs, filter);
  }

  getOtherWorktreeValuationRows(workspaceKey: string, repositoryId: string, fromMs: number, untilMs: number) {
    return workspaceUsage.getOtherWorktreeValuationRows(this.store, workspaceKey, repositoryId, fromMs, untilMs);
  }

  getWorkspaceUsageGroups(workspaceKey: string, fromMs: number, untilMs: number,
    overrides?: readonly AnalyticsUsageOverride[], filter?: UsageReadFilter) {
    return workspaceUsage.getWorkspaceUsageGroups(this.store, workspaceKey, fromMs, untilMs, overrides, filter);
  }

  getWorkspaceTopSessions(workspaceKey: string, fromMs: number, untilMs: number,
    overrides?: readonly AnalyticsUsageOverride[], filter?: UsageReadFilter) {
    return workspaceUsage.getWorkspaceTopSessions(this.store, workspaceKey, fromMs, untilMs, overrides, filter);
  }

  getWorkspaceSessionCount(workspaceKey: string, fromMs: number, untilMs: number, filter?: UsageReadFilter) {
    return workspaceUsage.getWorkspaceSessionCount(this.store, workspaceKey, fromMs, untilMs, filter);
  }

  getWorkspaceMessageCount(workspaceKey: string, fromMs: number, untilMs: number, filter?: UsageReadFilter) {
    return workspaceUsage.getWorkspaceMessageCount(this.store, workspaceKey, fromMs, untilMs, filter);
  }

  // Provider turn checks (provider-turn-queries.ts).
  hasWorkspaceKimiTurn(workspaceKey: string, sessionId: string, timestampMs: number, fromMs: number, untilMs: number,
    match: providerTurns.TurnMatch, usageRecordedAtMs?: number) {
    return providerTurns.hasWorkspaceKimiTurn(this.store, workspaceKey, sessionId, timestampMs, fromMs, untilMs,
      match, usageRecordedAtMs);
  }

  findWorkspaceGrokTurn(workspaceKey: string, sessionId: string, timestampMs: number, fromMs: number, untilMs: number,
    match: providerTurns.TurnMatch) {
    return providerTurns.findWorkspaceGrokTurn(this.store, workspaceKey, sessionId, timestampMs, fromMs, untilMs, match);
  }

  hasWorkspaceOpenCodeTurn(workspaceKey: string, sessionId: string, timestampMs: number, fromMs: number, untilMs: number) {
    return providerTurns.hasWorkspaceOpenCodeTurn(this.store, workspaceKey, sessionId, timestampMs, fromMs, untilMs);
  }

  getGrokReplayCostEvidence(workspaceKey: string, fromMs: number, untilMs: number) {
    return providerTurns.getGrokReplayCostEvidence(this.store, workspaceKey, fromMs, untilMs);
  }

  hasWorkspaceCodexRun(workspaceKey: string, nativeThreadId: string, fromMs: number, untilMs: number) {
    return providerTurns.hasWorkspaceCodexRun(this.store, workspaceKey, nativeThreadId, fromMs, untilMs);
  }

  async recordUsage(value: SessionUsageContribution): Promise<void> {
    await this.recordEvent([value]);
  }

  async recordEvent(
    values: readonly SessionUsageContribution[],
  ): Promise<void> {
    if (values.length === 0) return;
    const db = await this.store.ready();
    db.exec('BEGIN IMMEDIATE');
    try {
      this.writeEventInTransaction(db, values);
      db.exec('COMMIT');
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Write one event on the caller's connection without taking ownership of its transaction. */
  writeEventInTransaction(
    db: Pick<SqliteDatabase, 'exec' | 'prepare'>,
    values: readonly SessionUsageContribution[],
  ): void {
    if (values.length === 0) return;
    const inputs = values.map((value) =>
      sessionUsageContributionSchema.parse({ ...value, modelId: canonicalUsageModelId(value.providerId, value.modelId) }),
    );
    const first = inputs[0];
    if (!first || inputs.some((input) => input.sessionId !== first.sessionId || input.producer !== first.producer || input.eventKey !== first.eventKey || input.revision !== first.revision || input.runCostSnapshot !== first.runCostSnapshot)) {
      throw new Error('Usage event rows must share one identity and revision');
    }
    if (new Set(inputs.map((input) => input.modelId)).size !== inputs.length) {
      throw new Error('Usage event contains duplicate model rows');
    }
      const prior = db.prepare(`SELECT MAX(revision) AS revision,
        MAX(cost_authority = 'provider-reported') AS reported
        FROM session_usage_turns WHERE session_id = ? AND event_key = ?`)
        .get(first.sessionId, first.eventKey) as { revision: number | null; reported: number | null };
      const owner = db.prepare('SELECT producer FROM session_usage_turns WHERE session_id = ? AND event_key = ? LIMIT 1')
        .get(first.sessionId, first.eventKey) as { producer: string } | undefined;
      if (owner && owner.producer !== first.producer) throw new Error('Usage key belongs to another producer');
      if (prior.revision !== null && (first.revision < prior.revision ||
        (first.revision === prior.revision && (prior.reported === 1 || !inputs.some((input) => input.costAuthority === 'provider-reported')) &&
          !(prior.reported !== 1 && first.missingReason === null &&
            db.prepare(`SELECT 1 FROM session_usage_turns WHERE session_id = ? AND event_key = ?
              AND missing_reason = 'aborted-before-result' LIMIT 1`).get(first.sessionId, first.eventKey))))) {
        return;
      }
      if (first.runCostSnapshot) {
        if (first.producer !== 'sdk-owner') throw new Error('Only SDK owner can reprice a run');
        db.prepare(`UPDATE session_usage_turns SET known_cost_micro_usd = 0,
          cost_authority = 'model-priced', cost_basis = 'unknown'
          WHERE session_id = ? AND producer = ? AND run_id = ?`)
          .run(first.sessionId, first.producer, first.runId);
      }
      const canonicalProvider = canonicalUsageProviderId(first.providerId, first.modelId);
      const isCodex = canonicalProvider === 'openai-codex';
      const priorCodexThreads = first.source === 'live' && isCodex
        && ['codex-checkpoint', 'cli-lane'].includes(first.producer)
        ? db.prepare(`SELECT DISTINCT COALESCE(native_thread_id, CASE WHEN producer = 'codex-checkpoint' THEN run_id END) AS thread
          FROM session_usage_turns WHERE session_id = ? AND producer = ? AND event_key = ?`)
          .all(first.sessionId, first.producer, first.eventKey) as { thread: string | null }[]
        : [];
      const incomingModels = inputs.map((input) => input.modelId);
      db.prepare(`DELETE FROM session_usage_turns WHERE session_id = ? AND producer = ?
        AND event_key = ? AND model_id NOT IN (${incomingModels.map(() => '?').join(',')})`)
        .run(first.sessionId, first.producer, first.eventKey, ...incomingModels);
      const statement = db.prepare(`INSERT INTO session_usage_turns (
        session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
        provider_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        known_cost_micro_usd, cost_authority, cost_basis, source, pricing_version, revision,
        workspace_key, host, native_thread_id, repository_id, worktree_path,
        missing_reason, billable, coverage_start_ms, coverage_end_ms, phase_kind, executor_type
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id,event_key,model_id) DO UPDATE SET
        occurred_at_ms=excluded.occurred_at_ms, provider_id=excluded.provider_id, input_tokens=excluded.input_tokens,
        output_tokens=excluded.output_tokens, cache_read_tokens=excluded.cache_read_tokens,
        cache_write_tokens=excluded.cache_write_tokens,
        known_cost_micro_usd=COALESCE(excluded.known_cost_micro_usd,session_usage_turns.known_cost_micro_usd),
        cost_authority=CASE WHEN excluded.known_cost_micro_usd IS NULL AND session_usage_turns.known_cost_micro_usd IS NOT NULL
           THEN session_usage_turns.cost_authority ELSE excluded.cost_authority END,
         cost_basis=CASE WHEN excluded.known_cost_micro_usd IS NULL
           THEN COALESCE(session_usage_turns.cost_basis, excluded.cost_basis) ELSE excluded.cost_basis END,
         source=excluded.source,
        pricing_version=excluded.pricing_version, revision=excluded.revision,
        workspace_key=excluded.workspace_key, host=excluded.host,
        native_thread_id=excluded.native_thread_id, repository_id=excluded.repository_id,
        repository_backfill_attempted_at_ms=CASE
          WHEN session_usage_turns.worktree_path IS NOT excluded.worktree_path
            OR session_usage_turns.workspace_key IS NOT excluded.workspace_key THEN NULL
          ELSE session_usage_turns.repository_backfill_attempted_at_ms END,
        worktree_path=excluded.worktree_path, missing_reason=excluded.missing_reason,
        billable=excluded.billable, coverage_start_ms=excluded.coverage_start_ms,
        coverage_end_ms=excluded.coverage_end_ms,
        phase_kind=excluded.phase_kind, executor_type=excluded.executor_type`);
      for (const input of inputs) {
        statement.run(
          input.sessionId,
          input.producer,
          input.runId,
          input.turnId,
          input.modelId,
          input.eventKey,
          input.occurredAtMs,
          input.providerId,
          input.inputTokens,
          input.outputTokens,
          input.cacheReadTokens,
          input.cacheWriteTokens,
          input.knownCostMicroUsd,
          input.costAuthority,
           input.costBasis ?? (input.knownCostMicroUsd === null ? 'unknown'
             : input.costAuthority === 'provider-reported' ? 'reported'
             : input.costAuthority === 'model-priced' ? (subscriptionUsageProvider(input.providerId) ? 'covered-by-subscription' : 'estimated') : 'unknown'),
          input.source,
          input.pricingVersion,
          input.revision,
          input.workspaceKey == null ? null : ledgerWorkspaceKey(input.workspaceKey),
          input.host ?? null,
          input.nativeThreadId ?? null,
          input.repositoryId ?? null,
          input.worktreePath ?? null,
          input.missingReason ?? null,
          input.billable === false ? 0 : 1,
          input.coverageStartMs ?? null,
          input.coverageEndMs ?? null,
          input.phaseKind ?? null,
          input.executorType ?? null,
        );
      }
      const affectedReplaySessions: string[] = [];
      const liveCodexThread = first.source === 'live' && isCodex
        ? first.producer === 'codex-checkpoint' ? first.nativeThreadId ?? first.runId
          : first.producer === 'cli-lane' ? first.nativeThreadId ?? null : null
        : null;
      for (const thread of new Set([...priorCodexThreads.map((row) => row.thread), liveCodexThread].filter((value): value is string => value !== null))) {
        const affected = db.prepare(`SELECT DISTINCT session_id FROM session_usage_turns
          WHERE ${canonicalProviderSql('session_usage_turns')} = 'openai-codex' AND source = 'live'
            AND (native_thread_id = ? OR (producer = 'codex-checkpoint' AND run_id = ?))`)
          .all(thread, thread) as { session_id: string }[];
        affectedReplaySessions.push(...affected.map((row) => row.session_id));
        db.prepare(`UPDATE session_usage_turns AS lane SET billable = CASE
          WHEN lane.input_tokens IS NULL AND lane.output_tokens IS NULL
            AND lane.cache_read_tokens IS NULL AND lane.cache_write_tokens IS NULL THEN 0
          WHEN EXISTS (SELECT 1 FROM session_usage_turns AS checkpoint
            WHERE checkpoint.producer = 'codex-checkpoint' AND checkpoint.source = 'live'
              AND ${canonicalProviderSql('checkpoint')} = 'openai-codex' AND checkpoint.billable = 1
              AND COALESCE(checkpoint.native_thread_id, checkpoint.run_id) = lane.native_thread_id
              AND (checkpoint.input_tokens IS NOT NULL OR checkpoint.output_tokens IS NOT NULL
                OR checkpoint.cache_read_tokens IS NOT NULL OR checkpoint.cache_write_tokens IS NOT NULL)
              AND (checkpoint.coverage_start_ms IS NULL OR lane.coverage_end_ms IS NULL
                OR checkpoint.coverage_start_ms <= lane.coverage_end_ms)
              AND (lane.coverage_start_ms IS NULL OR checkpoint.coverage_end_ms IS NULL
                OR lane.coverage_start_ms <= checkpoint.coverage_end_ms)) THEN 0
          ELSE 1 END
          WHERE lane.source = 'live' AND lane.producer = 'cli-lane'
            AND ${canonicalProviderSql('lane')} = 'openai-codex' AND lane.native_thread_id = ?`)
          .run(thread);
        const replaySessions = db.prepare(`SELECT DISTINCT session_id FROM session_usage_turns
          WHERE source = 'replay' AND ${canonicalProviderSql('session_usage_turns')} = 'openai-codex' AND native_thread_id = ?`)
          .all(thread) as { session_id: string }[];
        affectedReplaySessions.push(...replaySessions.map((row) => row.session_id));
        db.prepare(`UPDATE session_usage_turns AS replay SET billable = CASE
          WHEN replay.missing_reason = 'unmatched-provider-event' THEN 0
          WHEN EXISTS (SELECT 1 FROM session_usage_turns AS live
            WHERE live.source = 'live' AND ${canonicalProviderSql('live')} = 'openai-codex' AND live.billable = 1
              AND ((live.producer = 'codex-checkpoint' AND
                COALESCE(live.native_thread_id, live.run_id) = replay.native_thread_id)
                OR (live.producer = 'cli-lane' AND live.native_thread_id = replay.native_thread_id))
              AND (live.input_tokens IS NOT NULL OR live.output_tokens IS NOT NULL
                OR live.cache_read_tokens IS NOT NULL OR live.cache_write_tokens IS NOT NULL)
              AND (live.coverage_start_ms IS NULL OR replay.occurred_at_ms >= live.coverage_start_ms)
              AND (live.coverage_end_ms IS NULL OR replay.occurred_at_ms <= live.coverage_end_ms)) THEN 0
          ELSE 1 END
          WHERE replay.source = 'replay' AND ${canonicalProviderSql('replay')} = 'openai-codex'
            AND replay.native_thread_id = ?`).run(thread);
      }
      if (first.source === 'live' && first.billable !== false &&
        !(first.producer === 'cli-lane' && isCodex && !first.nativeThreadId) &&
        inputs.some((row) => row.inputTokens !== null || row.outputTokens !== null || row.cacheReadTokens !== null || row.cacheWriteTokens !== null)) {
        const codexThread = first.producer === 'codex-checkpoint'
          ? first.nativeThreadId ?? first.runId
          : first.producer === 'cli-lane' && isCodex
            ? first.nativeThreadId ?? null : null;
        // Mirrors the native-id clause of overlappingLiveUsageSql, so the
        // replay-first and live-first orders demote the same replay rows.
        const nativeOwner = codexThread === null && NATIVE_ID_REPLAY_PROVIDERS.has(canonicalProvider)
          && NATIVE_ID_LIVE_PRODUCERS.has(first.producer)
          ? first.nativeThreadId ?? first.sessionId : null;
        const sessionOwnership = `session_id = ? AND (native_thread_id IS ? OR ? IS NULL)`;
        const ownership = codexThread !== null
          ? `native_thread_id = ?`
          : nativeOwner !== null
            ? `((${sessionOwnership}) OR native_thread_id = ?)`
            : sessionOwnership;
        const sessionArgs = [first.sessionId, first.nativeThreadId ?? null, first.nativeThreadId ?? null];
        const args = codexThread !== null
          ? [codexThread]
          : nativeOwner !== null ? [...sessionArgs, nativeOwner] : sessionArgs;
        const overlap = `source = 'replay' AND billable = 1 AND ${ownership}
          AND (? IS NULL OR occurred_at_ms >= ?)
          AND (? IS NULL OR occurred_at_ms <= ?)
          AND ${canonicalProviderSql('session_usage_turns')} IN (
            SELECT ${canonicalProviderSql('live')} FROM session_usage_turns AS live
            WHERE live.session_id = ? AND live.event_key = ? AND live.source = 'live' AND live.billable = 1
              AND (live.input_tokens IS NOT NULL OR live.output_tokens IS NOT NULL
                OR live.cache_read_tokens IS NOT NULL OR live.cache_write_tokens IS NOT NULL)
          )`;
        const overlapArgs = [...args, first.coverageStartMs ?? null, first.coverageStartMs ?? null,
          first.coverageEndMs ?? null, first.coverageEndMs ?? null, first.sessionId, first.eventKey];
        const affected = db.prepare(`SELECT DISTINCT session_id FROM session_usage_turns WHERE ${overlap}`)
          .all(...overlapArgs) as { session_id: string }[];
        affectedReplaySessions.push(...affected.map((row) => row.session_id));
        db.prepare(`UPDATE session_usage_turns SET billable = 0 WHERE ${overlap}`).run(...overlapArgs);
      }
      if (first.source === 'replay') {
        db.prepare(`UPDATE session_usage_turns AS replay SET billable = 0
          WHERE replay.session_id = ? AND replay.event_key = ? AND replay.source = 'replay'
          AND ${overlappingLiveUsageSql('replay')}`)
          .run(first.sessionId, first.eventKey);
      }
      for (const sessionId of new Set([first.sessionId, ...affectedReplaySessions])) db.prepare(
        `INSERT INTO session_stats (
        session_id, host, workspace_key, provider_id, started_at_ms, last_usage_at_ms,
        finalized_at_ms, status, input_tokens, output_tokens, cache_read_tokens,
        cache_write_tokens, known_cost_micro_usd, has_unpriced, source,
        pricing_version, revision, updated_at_ms, repository_id, worktree_path, missing_reason)
      SELECT ?, COALESCE(s.host, MAX(t.host), 'unknown'), COALESCE(s.ledger_workspace_key, MAX(t.workspace_key)), ?,
        MIN(t.occurred_at_ms), MAX(t.occurred_at_ms), NULL, 'active',
        COALESCE(SUM(t.input_tokens),0), COALESCE(SUM(t.output_tokens),0), COALESCE(SUM(t.cache_read_tokens),0),
        COALESCE(SUM(t.cache_write_tokens),0), SUM(t.known_cost_micro_usd),
        MAX(t.known_cost_micro_usd IS NULL OR (t.cost_authority <> 'provider-reported' AND (t.input_tokens IS NULL OR t.output_tokens IS NULL OR t.cache_read_tokens IS NULL OR t.cache_write_tokens IS NULL))),
        CASE WHEN MAX(t.source = 'live') = 1 THEN 'live' ELSE 'estimated' END,
        MAX(t.pricing_version), MAX(t.revision), ?, MAX(t.repository_id), MAX(t.worktree_path), MAX(t.missing_reason)
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE t.session_id = ? AND t.billable = 1
      HAVING COUNT(*) > 0
      ON CONFLICT (session_id) DO UPDATE SET
        host = excluded.host, workspace_key = excluded.workspace_key,
        provider_id = excluded.provider_id, started_at_ms = excluded.started_at_ms,
        last_usage_at_ms = excluded.last_usage_at_ms,
        finalized_at_ms = CASE WHEN session_stats.finalize_revision IS NULL
          OR (session_stats.status = 'finalized' AND excluded.revision > session_stats.finalize_revision) THEN NULL
          ELSE session_stats.finalized_at_ms END,
        status = CASE WHEN session_stats.finalize_revision IS NULL THEN 'active'
          WHEN session_stats.status = 'finalized' AND excluded.revision > session_stats.finalize_revision THEN 'finalize_pending'
          ELSE session_stats.status END,
        finalize_revision = CASE WHEN session_stats.finalize_revision IS NULL THEN NULL
          WHEN session_stats.status = 'finalized' AND excluded.revision > session_stats.finalize_revision THEN excluded.revision
          ELSE session_stats.finalize_revision END, finalize_attempts = 0,
        finalize_retry_at_ms = 0, input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens, cache_read_tokens = excluded.cache_read_tokens,
        cache_write_tokens = excluded.cache_write_tokens,
        known_cost_micro_usd = excluded.known_cost_micro_usd,
        has_unpriced = excluded.has_unpriced, source = excluded.source,
        pricing_version = excluded.pricing_version, revision = excluded.revision,
        updated_at_ms = excluded.updated_at_ms,
        repository_id = excluded.repository_id, worktree_path = excluded.worktree_path,
        missing_reason = excluded.missing_reason`,
      ).run(sessionId, first.providerId, Date.now(), sessionId);
      for (const sessionId of affectedReplaySessions) {
        db.prepare(`UPDATE session_stats SET
          input_tokens = COALESCE((SELECT SUM(input_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
          output_tokens = COALESCE((SELECT SUM(output_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
          cache_read_tokens = COALESCE((SELECT SUM(cache_read_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
          cache_write_tokens = COALESCE((SELECT SUM(cache_write_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
          known_cost_micro_usd = (SELECT SUM(known_cost_micro_usd) FROM session_usage_turns WHERE session_id = ? AND billable = 1),
          has_unpriced = COALESCE((SELECT MAX(known_cost_micro_usd IS NULL OR (cost_authority <> 'provider-reported' AND (input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_write_tokens IS NULL)))
            FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0)
          WHERE session_id = ?`).run(sessionId, sessionId, sessionId, sessionId, sessionId, sessionId, sessionId);
      }
      const stats = db.prepare('SELECT * FROM session_stats WHERE session_id = ?').get(first.sessionId);
      if (stats !== undefined) statsRowSchema.parse(stats);
      const workspaceKey = db.prepare(`SELECT COALESCE(s.ledger_workspace_key, MAX(t.workspace_key)) AS workspace_key,
        MIN(t.occurred_at_ms) AS first_at, MAX(t.occurred_at_ms) AS last_at,
        MIN(CASE WHEN t.source = 'live' THEN t.occurred_at_ms END) AS live_first_at,
        MAX(CASE WHEN t.source = 'live' THEN t.occurred_at_ms END) AS live_last_at
        FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
        WHERE t.session_id = ? AND t.billable = 1`).get(first.sessionId) as {
          workspace_key: string | null; first_at: number | null; last_at: number | null;
          live_first_at: number | null; live_last_at: number | null;
        };
      if (workspaceKey.workspace_key !== null && workspaceKey.first_at !== null && workspaceKey.last_at !== null) {
        // The live bounds widen only from live rows; replay leaves them as they
        // were. Multi-argument MIN/MAX return NULL on any NULL argument, so each
        // side falls back to the other before comparing.
        db.prepare(`INSERT INTO session_usage_coverage (workspace_key, first_captured_at_ms, last_captured_at_ms,
          live_first_captured_at_ms, live_last_captured_at_ms)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_key) DO UPDATE SET
          first_captured_at_ms = MIN(first_captured_at_ms, excluded.first_captured_at_ms),
          last_captured_at_ms = MAX(last_captured_at_ms, excluded.last_captured_at_ms),
          live_first_captured_at_ms = MIN(COALESCE(live_first_captured_at_ms, excluded.live_first_captured_at_ms),
            COALESCE(excluded.live_first_captured_at_ms, live_first_captured_at_ms)),
          live_last_captured_at_ms = MAX(COALESCE(live_last_captured_at_ms, excluded.live_last_captured_at_ms),
            COALESCE(excluded.live_last_captured_at_ms, live_last_captured_at_ms))`)
          .run(workspaceKey.workspace_key, workspaceKey.first_at, workspaceKey.last_at,
            workspaceKey.live_first_at, workspaceKey.live_last_at);
      }
  }

  async requestFinalization(sessionId: string, nowMs = Date.now()): Promise<void> {
    const db = await this.store.ready();
    db.prepare(`UPDATE session_stats SET status = 'finalize_pending',
      finalize_revision = revision, finalize_retry_at_ms = ?, finalize_attempts = 0,
      updated_at_ms = ? WHERE session_id = ? AND status != 'finalized'`)
      .run(safeInteger.parse(nowMs), nowMs, text.parse(sessionId));
  }

  async resumeSession(sessionId: string): Promise<void> {
    const db = await this.store.ready();
    db.prepare(`UPDATE session_stats SET status = 'active', finalized_at_ms = NULL,
      finalize_revision = NULL, finalize_attempts = 0, finalize_retry_at_ms = 0,
      updated_at_ms = ? WHERE session_id = ? AND status != 'active'`)
      .run(Date.now(), text.parse(sessionId));
  }

  /** A fixed pending batch. An idle scan is allowed only on the startup pass. */
  async reconcileFinalizations(nowMs = Date.now(), idleMs = 30 * 60_000,
    startup = false, liveSessionIds: readonly string[] = [], deadlineMs = Number.POSITIVE_INFINITY): Promise<number> {
    return (await this.reconcilePage(nowMs, idleMs, startup, liveSessionIds, null, deadlineMs)).changed;
  }

  async reconcileStartupPage(cursor: { updatedAtMs: number; sessionId: string } | null,
    liveSessionIds: readonly string[]): Promise<{
      changed: number;
      nextCursor: { updatedAtMs: number; sessionId: string } | null;
      full: boolean;
    }> {
    return this.reconcilePage(Date.now(), 30 * 60_000, true, liveSessionIds, cursor);
  }

  private async reconcilePage(nowMs: number, idleMs: number, startup: boolean,
    liveSessionIds: readonly string[], cursor: { updatedAtMs: number; sessionId: string } | null,
    deadlineMs = Number.POSITIVE_INFINITY) {
    const now = safeInteger.parse(nowMs);
    const idleBefore = safeInteger.parse(Math.max(0, now - idleMs));
    const db = await this.store.ready();
    const candidates = z.array(z.object({ session_id: text, revision: safeInteger,
      status: z.string(), finalize_attempts: safeInteger, updated_at_ms: safeInteger })).parse(
      db.prepare(`SELECT session_id, revision, status, finalize_attempts, updated_at_ms
        FROM session_stats WHERE
        ((status = 'finalize_pending' AND finalize_retry_at_ms <= ?)
        OR (? = 1 AND status = 'active' AND last_usage_at_ms <= ?
          AND updated_at_ms <= ?))
        AND (? = 0 OR updated_at_ms > ? OR
          (updated_at_ms = ? AND session_id > ?))
        ORDER BY updated_at_ms, session_id LIMIT 32`).all(now, startup ? 1 : 0,
        idleBefore, idleBefore, cursor === null ? 0 : 1,
        cursor?.updatedAtMs ?? 0, cursor?.updatedAtMs ?? 0, cursor?.sessionId ?? ''));
    let changed = 0;
    for (const row of candidates) {
      if (Date.now() >= deadlineMs) break;
      if (liveSessionIds.includes(row.session_id)) continue;
      try {
        const result = db.prepare(`UPDATE session_stats SET status = 'finalized', finalized_at_ms = ?,
          finalize_revision = revision, finalize_attempts = 0, finalize_retry_at_ms = 0,
          updated_at_ms = ? WHERE session_id = ? AND revision = ? AND status = ?
          AND (status = 'finalize_pending' OR (? = 1 AND last_usage_at_ms <= ?
            AND updated_at_ms <= ?))
          AND revision = (SELECT MAX(revision) FROM session_usage_turns
            WHERE session_id = session_stats.session_id)`)
          .run(now, now, row.session_id, row.revision, row.status,
            startup ? 1 : 0, idleBefore, idleBefore);
        changed += result.changes;
      } catch (error: unknown) {
        this.logger?.error('[persistence-sqlite] session finalization row failed',
          error instanceof Error ? error : new Error(String(error)));
        const attempts = row.finalize_attempts + 1;
        const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempts, 6));
        try {
          db.prepare(`UPDATE session_stats SET status = 'finalize_pending',
            finalize_revision = revision, finalize_attempts = ?, finalize_retry_at_ms = ?
            WHERE session_id = ? AND revision = ? AND status = ?`)
            .run(attempts, now + delay, row.session_id, row.revision, row.status);
        } catch (retryError: unknown) {
          this.logger?.error('[persistence-sqlite] session finalization retry update failed',
            retryError instanceof Error ? retryError : new Error(String(retryError)));
        }
        // A single failed row must not starve the rest of this bounded batch.
      }
    }
    const last = candidates.at(-1);
    return { changed, full: candidates.length === 32,
      nextCursor: last ? { updatedAtMs: last.updated_at_ms, sessionId: last.session_id } : null };
  }

  async getSessionStats(sessionId: string, workspaceKey: string): Promise<SessionStatsRow | null> {
    const db = await this.store.ready();
    const row: unknown = db
      .prepare(`SELECT st.* FROM session_stats st
        LEFT JOIN sessions s ON s.session_id = st.session_id
        WHERE st.session_id = ? AND COALESCE(s.ledger_workspace_key, st.workspace_key) = ?`)
      .get(text.parse(sessionId), workspaceKeyInput.parse(workspaceKey));
    return row === undefined ? null : statsRowSchema.parse(row);
  }

  /** Used only to prevent a foreign ledger identity from falling through to legacy JSONL reads. */
  async hasSessionStats(sessionId: string): Promise<boolean> {
    const db = await this.store.ready();
    const row: unknown = db.prepare('SELECT 1 AS present FROM session_stats WHERE session_id = ?')
      .get(text.parse(sessionId));
    return row !== undefined;
  }

  /**
   * Everything one producer persisted for one session, whatever its
   * workspace: a resumed owner seeds its lifetime totals from it. Null when
   * the producer persisted nothing for the session.
   */
  async getProducerUsageTotals(sessionId: string, producer: string): Promise<SessionUsageTotals | null> {
    const id = text.parse(sessionId);
    const owner = text.parse(producer);
    const db = await this.store.ready();
    const eventRow: unknown = db.prepare(`SELECT COUNT(*) AS events,
      COALESCE(MAX(revision), 0) AS max_revision, COALESCE(SUM(span), 0) AS duration_ms
      FROM (SELECT event_key, MAX(revision) AS revision,
        MAX(MAX(COALESCE(coverage_end_ms - coverage_start_ms, 0), 0)) AS span
        FROM session_usage_turns WHERE session_id = ? AND producer = ? GROUP BY event_key)`)
      .get(id, owner);
    const events = producerEventTotalsSchema.parse(eventRow);
    if (events.events === 0) return null;
    const rows: unknown[] = db.prepare(`SELECT model_id,
      COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens,
      COALESCE(SUM(cache_read_tokens),0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens),0) AS cache_write_tokens,
      SUM(known_cost_micro_usd) AS known_cost_micro_usd,
      COUNT(DISTINCT event_key) AS events,
      COUNT(DISTINCT CASE WHEN known_cost_micro_usd IS NULL THEN event_key END) AS unpriced_events,
      GROUP_CONCAT(DISTINCT cost_authority) AS authorities,
       GROUP_CONCAT(DISTINCT CASE WHEN known_cost_micro_usd IS NOT NULL THEN cost_basis END) AS bases
      FROM session_usage_turns WHERE session_id = ? AND producer = ?
      GROUP BY model_id ORDER BY model_id`).all(id, owner);
    return {
      events: events.events,
      maxRevision: events.max_revision,
      durationMs: events.duration_ms,
      models: rows.map((raw) => {
        const row = producerModelTotalsSchema.parse(raw);
        return {
          modelId: row.model_id === UNATTRIBUTED_MODEL_ID ? null : row.model_id,
          inputTokens: row.input_tokens,
          outputTokens: row.output_tokens,
          cacheReadTokens: row.cache_read_tokens,
          cacheCreationTokens: row.cache_write_tokens,
          knownCostMicroUsd: row.known_cost_micro_usd,
          events: row.events,
          unpricedEvents: row.unpriced_events,
          costAuthorities: (row.authorities ?? '').split(',').filter((value) => value !== '')
            .map((value) => costAuthoritySchema.parse(value)),
           ...(row.bases === null ? {} : {
             costBases: row.bases.split(',').map((value) => SessionCostBasisSchema.parse(value)),
           }),
        };
      }),
    };
  }

  /** Every import collector's stored progress, ordered by collector id. */
  async getUsageImportStatuses(): Promise<UsageImportStatus[]> {
    const db = await this.store.ready();
    const rows: unknown[] = db.prepare(`SELECT source_id AS sourceId, state, window_start_ms AS windowStartMs,
      first_pass_started_at_ms AS firstPassStartedAtMs, caught_up_at_ms AS caughtUpAtMs,
      last_pass_at_ms AS lastPassAtMs, last_error AS lastError,
      malformed_records AS malformedRecords, skipped_records AS skippedRecords,
      updated_at_ms AS updatedAtMs FROM usage_import_status ORDER BY source_id`).all();
    return rows.map((row) => importStatusRowSchema.parse(row));
  }

  async getSessionModelUsage(
    sessionId: string,
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
  ): Promise<SessionModelUsageRow[]> {
    const id = text.parse(sessionId);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until < from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const rows: unknown[] = db.prepare(`SELECT model_id,
      COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens,
      COALESCE(SUM(cache_read_tokens),0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens),0) AS cache_write_tokens,
      SUM(known_cost_micro_usd) AS known_cost_micro_usd,
      MAX(known_cost_micro_usd IS NULL) AS has_unpriced
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND t.session_id = ? AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
      GROUP BY t.model_id ORDER BY t.model_id`).all(id, workspaceKeyInput.parse(workspaceKey), from, until);
    return rows.map((row) => sessionModelRowSchema.parse(row));
  }

  async getSessionUsageEventCount(sessionId: string, workspaceKey: string, fromMs: number, untilMs: number): Promise<number> {
    const id = text.parse(sessionId);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until < from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const row: unknown = db.prepare(`SELECT COUNT(DISTINCT producer || ':' || event_key) AS event_count
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND t.session_id = ? AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`).get(id, workspaceKeyInput.parse(workspaceKey), from, until);
    return z.object({ event_count: safeInteger }).parse(row).event_count;
  }


  /** Separate totals avoid duplicating tokens across phase and executor views. */
  async getUsageDimensionTotals(sessionId: string): Promise<{
    byPhaseKind: UsageDimensionTotal[];
    byExecutorType: UsageDimensionTotal[];
  }> {
    const db = await this.store.ready();
    const scope = text.parse(sessionId);
    const totals = (column: 'phase_kind' | 'executor_type'): UsageDimensionTotal[] => {
      const rows: unknown[] = db.prepare(`SELECT COALESCE(${column}, 'unknown') AS dimension,
        SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(known_cost_micro_usd) AS known_cost_micro_usd,
        MAX(known_cost_micro_usd IS NULL) AS has_unpriced
        FROM session_usage_turns WHERE session_id = ? GROUP BY ${column} ORDER BY dimension`).all(scope);
      return rows.map((row) => dimensionTotalSchema.parse(row));
    };
    return { byPhaseKind: totals('phase_kind'), byExecutorType: totals('executor_type') };
  }

  /**
   * The live capture window of a workspace. Live capture alone cannot prove
   * complete historical coverage, and replay rows never widen it: a workspace
   * with replay usage only has no live window and reads as `null`.
   */
  async getWorkspaceCoverage(workspaceKey: string): Promise<SessionUsageCoverage | null> {
    const db = await this.store.ready();
    const row: unknown = db.prepare(`SELECT live_first_captured_at_ms AS first_captured_at_ms,
      live_last_captured_at_ms AS last_captured_at_ms
      FROM session_usage_coverage WHERE workspace_key = ?
        AND live_first_captured_at_ms IS NOT NULL AND live_last_captured_at_ms IS NOT NULL`)
      .get(workspaceKeyInput.parse(workspaceKey));
    return row === undefined ? null : coverageRowSchema.parse(row);
  }
}
