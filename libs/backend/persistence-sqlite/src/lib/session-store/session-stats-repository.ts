import {
  setImmediate as yieldImmediate,
  setTimeout as delay,
} from 'node:timers/promises';
import { z } from 'zod';
import {
  appliedModelRateSchema,
  subscriptionUsageProvider,
  canonicalUsageModelId,
  canonicalUsageProviderId,
  PHASE_KINDS,
  SessionCostBasisSchema,
  UNATTRIBUTED_MODEL_ID,
} from '@ptah-extension/shared';
import {
  FIRST_CALL_FIELDS,
  firstCallBindings,
  type FirstCallMetrics,
} from '@ptah-extension/platform-core';
import type {
  SessionUsageTotals,
  UsageExecutorType,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { ledgerWorkspaceKey } from './ledger-workspace-key';
import * as providerTurns from './provider-turn-queries';
import * as repositoryUsage from './repository-usage-queries';
import {
  billableAnalyticsUsageSql,
  canonicalProviderSql,
  costAuthoritySchema,
  NATIVE_ID_LIVE_PRODUCERS,
  NATIVE_ID_REPLAY_PROVIDERS,
  overlappingLiveUsageSql,
  readLedgerChangeToken,
  safeInteger,
  text,
  timeChunks,
  turnAccountRefSql,
  workspaceKeyInput,
  type AnalyticsUsageOverride,
  type ReadOnlyUsageConnection,
  type UsageReadFilter,
  type UsageStore,
} from './usage-analytics-sql';
import {
  importStatusRowSchema,
  type UsageImportStatus,
} from './usage-import-status';
import * as workspaceUsage from './workspace-usage-queries';
import { preparedStatement } from './prepared-statement-cache';
import {
  SessionAggregateBatch,
  statsRowSchema,
} from './session-aggregate-rebuild';

export {
  ANALYTICS_VALUATION_LIMIT,
  type AnalyticsUsageOverride,
  type UsageReadFilter,
} from './usage-analytics-sql';
export {
  REPOSITORY_WORKTREE_LIMIT,
  type RepositoryUsageTotals,
  type RepositoryWorktreeTotals,
  type RepositoryWorktreeUsage,
  type UnresolvedRepositoryUsageRow,
} from './repository-usage-queries';
export type {
  CodexLaneWindow,
  CodexOwnershipEvidence,
  CodexThreadEvidence,
  GrokReplayCostEvidence,
  GrokReplayCostRow,
  TurnMatch,
  WorkspaceGrokTurnMatch,
} from './provider-turn-queries';
export type {
  SessionUsageGroup,
  TopUsageSession,
} from './workspace-usage-queries';

/**
 * The ledger totals of a workspace range and every Codex fallback suppression
 * input, read from one database state (one read transaction).
 */
export interface WorkspaceUsageSnapshot {
  /** The workspace usage groups, as `getWorkspaceUsageGroups` returns them. */
  readonly groups: workspaceUsage.SessionUsageGroup[];
  /** Codex checkpoint membership, lane windows and replay multiplicities per account and thread. */
  readonly codexThreads: providerTurns.CodexOwnershipEvidence;
}

export const usagePhaseKindSchema = z.enum(PHASE_KINDS);
export const usageExecutorTypeSchema: z.ZodType<UsageExecutorType> = z.enum([
  'sdk-subagent',
  'session',
  'lane',
]);
export type { UsageExecutorType } from '@ptah-extension/platform-core';

export const sessionUsageContributionSchema = z.object({
  sessionId: text,
  producer: text,
  runId: text,
  turnId: z.string(),
  eventKey: text,
  modelId: text,
  providerId: text,
  accountRef: z.string().min(1).max(128).optional(),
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
  rate: appliedModelRateSchema.nullable().optional(),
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

export type SessionStatsRow = z.infer<typeof statsRowSchema>;

/** Demotes a replay event's rows that a billable live row owns; built once (see overlappingLiveUsageSql). */
const REPLAY_DEMOTION_SQL = `UPDATE session_usage_turns AS replay SET billable = 0
  WHERE replay.session_id = ? AND replay.event_key = ? AND replay.source = 'replay'
  AND ${overlappingLiveUsageSql('replay')}`;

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

/** Thrown when a fallback store cannot observe a consistent multi-slice state after bounded retries. */
export class UsageSnapshotContentionError extends Error {
  readonly code = 'USAGE_SNAPSHOT_CONTENTION';

  constructor() {
    super(
      'Usage snapshot could not observe a consistent state under concurrent writes',
    );
    this.name = 'UsageSnapshotContentionError';
  }
}

/** One SQLite transaction per accepted contribution. Duplicate and older revisions are ignored. */
export class SessionStatsRepository {
  constructor(
    private readonly store: UsageStore,
    private readonly logger?: Pick<Logger, 'error'>,
  ) {}

  // Repository identity and per-repository totals (repository-usage-queries.ts).
  getUnresolvedRepositoryUsagePage(afterRowId: number, limit?: number) {
    return repositoryUsage.getUnresolvedRepositoryUsagePage(
      this.store,
      afterRowId,
      limit,
    );
  }

  markRepositoryUsageUnresolved(rowIds: readonly number[]) {
    return repositoryUsage.markRepositoryUsageUnresolved(this.store, rowIds);
  }

  setRepositoryUsageIdentity(
    rows: readonly {
      rowId: number;
      repositoryId: string;
      worktreePath: string;
    }[],
  ) {
    return repositoryUsage.setRepositoryUsageIdentity(this.store, rows);
  }

  getRepositoryUsageTotals(
    repositoryId: string,
    fromMs: number,
    untilMs: number,
    overrides?: readonly AnalyticsUsageOverride[],
    filter?: UsageReadFilter,
  ) {
    return repositoryUsage.getRepositoryUsageTotals(
      this.store,
      repositoryId,
      fromMs,
      untilMs,
      overrides,
      filter,
    );
  }

  getRepositoryWorktreeTotals(
    repositoryId: string,
    fromMs: number,
    untilMs: number,
    overrides: readonly AnalyticsUsageOverride[],
    signal?: AbortSignal,
    filter?: UsageReadFilter,
  ) {
    return repositoryUsage.getRepositoryWorktreeTotals(
      this.store,
      repositoryId,
      fromMs,
      untilMs,
      overrides,
      signal,
      filter,
    );
  }

  getWorkspaceRepositoryIds(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
  ) {
    return repositoryUsage.getWorkspaceRepositoryIds(
      this.store,
      workspaceKey,
      fromMs,
      untilMs,
    );
  }

  // Workspace analytics reads (workspace-usage-queries.ts).
  getAnalyticsValuationRows(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
    filter?: UsageReadFilter,
  ) {
    return workspaceUsage.getAnalyticsValuationRows(
      this.store,
      workspaceKey,
      fromMs,
      untilMs,
      filter,
    );
  }

  getOtherWorktreeValuationRows(
    workspaceKey: string,
    repositoryId: string,
    fromMs: number,
    untilMs: number,
  ) {
    return workspaceUsage.getOtherWorktreeValuationRows(
      this.store,
      workspaceKey,
      repositoryId,
      fromMs,
      untilMs,
    );
  }

  getWorkspaceUsageGroups(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
    overrides?: readonly AnalyticsUsageOverride[],
    filter?: UsageReadFilter,
  ) {
    return workspaceUsage.getWorkspaceUsageGroups(
      this.store,
      workspaceKey,
      fromMs,
      untilMs,
      overrides,
      filter,
    );
  }

  /**
   * Monotonic token (`PRAGMA data_version` + `total_changes()`) that changes
   * whenever any connection commits a write to the session store. Returns
   * `null` if the backing store does not support those probes.
   */
  async getLedgerChangeToken(): Promise<string | null> {
    const db = await this.store.ready();
    return readLedgerChangeToken(db);
  }

  /**
   * The workspace usage groups and the Codex ownership evidence (checkpoint
   * membership, lane windows, replay multiplicities) for the whole range, from
   * ONE database state. Short ranges run in one deferred read transaction;
   * longer ranges prefer a separate read-only WAL connection holding one
   * deferred read transaction across `setImmediate` yields (never blocking
   * writers and never running a synchronous full-range fallback). When the
   * backing store cannot open a WAL read-only connection, bounded chunked
   * retries with a short delay run instead and throw
   * {@link UsageSnapshotContentionError} if concurrent writes persist.
   */
  async readWorkspaceUsageSnapshot(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
    overrides?: readonly AnalyticsUsageOverride[],
    filter?: UsageReadFilter,
    signal?: AbortSignal,
  ): Promise<WorkspaceUsageSnapshot> {
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    signal?.throwIfAborted();
    const chunks = timeChunks(from, until);
    if (chunks.length === 1) {
      const db = await this.store.ready();
      signal?.throwIfAborted();
      return this.readInTransaction(db, () => ({
        groups: workspaceUsage.readWorkspaceUsageGroups(
          db,
          workspaceKey,
          from,
          until,
          overrides,
          filter,
        ),
        codexThreads: providerTurns.readCodexOwnershipEvidence(
          db,
          workspaceKey,
          from,
          until,
        ),
      }));
    }

    // degradation-audit: optional-capability - a second connection only makes
    // the read faster. Without it, the bounded reads below use the primary
    // connection, and that connection reports a real database fault.
    const roConn =
      (await this.store.openReadOnlyConnection?.().catch(() => null)) ?? null;
    if (roConn !== null) {
      // The delegate owns the connection: it checks the signal and always closes it.
      return this.readSnapshotOnReadOnlyConnection(
        roConn,
        workspaceKey,
        chunks,
        overrides,
        filter,
        signal,
      );
    }
    signal?.throwIfAborted();

    const db = await this.store.ready();
    signal?.throwIfAborted();
    const MAX_CHUNKED_ATTEMPTS = 3;
    const RETRY_DELAY_MS = 25;
    for (let attempt = 0; attempt < MAX_CHUNKED_ATTEMPTS; attempt++) {
      signal?.throwIfAborted();
      const tokenBefore = readLedgerChangeToken(db);
      if (tokenBefore === null) {
        return this.readUnsynchronizedSlices(
          db,
          workspaceKey,
          chunks,
          overrides,
          filter,
          signal,
        );
      }
      const groups: workspaceUsage.SessionUsageGroup[] = [];
      const codexThreads: providerTurns.MutableCodexOwnershipEvidence =
        new Map();
      let consistent = true;
      for (let i = 0; i < chunks.length; i++) {
        signal?.throwIfAborted();
        const [chunkFrom, chunkUntil] = chunks[i];
        const part = this.readInTransaction(db, () => {
          const currentToken = readLedgerChangeToken(db);
          if (currentToken !== tokenBefore) return null;
          return {
            groups: workspaceUsage.readWorkspaceUsageGroups(
              db,
              workspaceKey,
              chunkFrom,
              chunkUntil,
              overrides,
              filter,
            ),
            codexThreads: providerTurns.readCodexOwnershipEvidence(
              db,
              workspaceKey,
              chunkFrom,
              chunkUntil,
            ),
          };
        });
        if (part === null) {
          consistent = false;
          break;
        }
        for (const row of part.groups) {
          if (groups.length < 100_001) groups.push(row);
        }
        providerTurns.mergeCodexOwnershipEvidence(
          codexThreads,
          part.codexThreads,
        );
        if (i + 1 < chunks.length) await yieldImmediate();
      }
      if (consistent && readLedgerChangeToken(db) === tokenBefore) {
        return { groups, codexThreads };
      }
      if (attempt + 1 < MAX_CHUNKED_ATTEMPTS) {
        await delay(RETRY_DELAY_MS * (attempt + 1), undefined, { signal });
      }
    }
    throw new UsageSnapshotContentionError();
  }

  private async readSnapshotOnReadOnlyConnection(
    roConn: ReadOnlyUsageConnection,
    workspaceKey: string,
    chunks: readonly [number, number][],
    overrides: readonly AnalyticsUsageOverride[] | undefined,
    filter: UsageReadFilter | undefined,
    signal: AbortSignal | undefined,
  ): Promise<WorkspaceUsageSnapshot> {
    let inTxn = false;
    try {
      signal?.throwIfAborted();
      if (!roConn.isOpen) throw new Error('Session store is closed');
      roConn.exec('BEGIN DEFERRED');
      inTxn = true;
      const groups: workspaceUsage.SessionUsageGroup[] = [];
      const codexThreads: providerTurns.MutableCodexOwnershipEvidence =
        new Map();
      for (let i = 0; i < chunks.length; i++) {
        signal?.throwIfAborted();
        if (!roConn.isOpen) throw new Error('Session store is closed');
        const [chunkFrom, chunkUntil] = chunks[i];
        const sliceGroups = workspaceUsage.readWorkspaceUsageGroups(
          roConn,
          workspaceKey,
          chunkFrom,
          chunkUntil,
          overrides,
          filter,
        );
        const sliceThreads = providerTurns.readCodexOwnershipEvidence(
          roConn,
          workspaceKey,
          chunkFrom,
          chunkUntil,
        );
        for (const row of sliceGroups) {
          if (groups.length < 100_001) groups.push(row);
        }
        providerTurns.mergeCodexOwnershipEvidence(codexThreads, sliceThreads);
        if (i + 1 < chunks.length) await yieldImmediate();
      }
      signal?.throwIfAborted();
      if (!roConn.isOpen) throw new Error('Session store is closed');
      return { groups, codexThreads };
    } finally {
      if (inTxn && roConn.isOpen) {
        this.rollbackTransaction(roConn, 'usage snapshot read');
      }
      if (roConn.isOpen) {
        roConn.close();
      }
    }
  }

  private async readUnsynchronizedSlices(
    db: Pick<SqliteDatabase, 'exec' | 'prepare'>,
    workspaceKey: string,
    chunks: readonly [number, number][],
    overrides: readonly AnalyticsUsageOverride[] | undefined,
    filter: UsageReadFilter | undefined,
    signal: AbortSignal | undefined,
  ): Promise<WorkspaceUsageSnapshot> {
    const groups: workspaceUsage.SessionUsageGroup[] = [];
    const codexThreads: providerTurns.MutableCodexOwnershipEvidence = new Map();
    for (let i = 0; i < chunks.length; i++) {
      signal?.throwIfAborted();
      const [chunkFrom, chunkUntil] = chunks[i];
      const part = this.readInTransaction(db, () => ({
        groups: workspaceUsage.readWorkspaceUsageGroups(
          db,
          workspaceKey,
          chunkFrom,
          chunkUntil,
          overrides,
          filter,
        ),
        codexThreads: providerTurns.readCodexOwnershipEvidence(
          db,
          workspaceKey,
          chunkFrom,
          chunkUntil,
        ),
      }));
      for (const row of part.groups) {
        if (groups.length < 100_001) groups.push(row);
      }
      providerTurns.mergeCodexOwnershipEvidence(
        codexThreads,
        part.codexThreads,
      );
      if (i + 1 < chunks.length) await yieldImmediate();
    }
    return { groups, codexThreads };
  }

  /**
   * Runs synchronous reads in one deferred transaction: every read inside sees
   * the same database state. `read` must not await (the transaction would stay
   * open across other work on this connection).
   */
  private readInTransaction<T>(
    db: Pick<SqliteDatabase, 'exec'>,
    read: () => T,
  ): T {
    db.exec('BEGIN DEFERRED');
    try {
      const result = read();
      db.exec('COMMIT');
      return result;
    } catch (error: unknown) {
      this.rollbackTransaction(db, 'usage read');
      throw error;
    }
  }

  getWorkspaceTopSessions(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
    overrides?: readonly AnalyticsUsageOverride[],
    filter?: UsageReadFilter,
  ) {
    return workspaceUsage.getWorkspaceTopSessions(
      this.store,
      workspaceKey,
      fromMs,
      untilMs,
      overrides,
      filter,
    );
  }

  getWorkspaceSessionCount(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
    filter?: UsageReadFilter,
  ) {
    return workspaceUsage.getWorkspaceSessionCount(
      this.store,
      workspaceKey,
      fromMs,
      untilMs,
      filter,
    );
  }

  getWorkspaceMessageCount(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
    filter?: UsageReadFilter,
  ) {
    return workspaceUsage.getWorkspaceMessageCount(
      this.store,
      workspaceKey,
      fromMs,
      untilMs,
      filter,
    );
  }

  // Provider turn checks (provider-turn-queries.ts).
  hasWorkspaceKimiTurn(
    workspaceKey: string,
    sessionId: string,
    timestampMs: number,
    fromMs: number,
    untilMs: number,
    match: providerTurns.TurnMatch,
    usageRecordedAtMs?: number,
  ) {
    return providerTurns.hasWorkspaceKimiTurn(
      this.store,
      workspaceKey,
      sessionId,
      timestampMs,
      fromMs,
      untilMs,
      match,
      usageRecordedAtMs,
    );
  }

  findWorkspaceGrokTurn(
    workspaceKey: string,
    sessionId: string,
    timestampMs: number,
    fromMs: number,
    untilMs: number,
    match: providerTurns.TurnMatch,
  ) {
    return providerTurns.findWorkspaceGrokTurn(
      this.store,
      workspaceKey,
      sessionId,
      timestampMs,
      fromMs,
      untilMs,
      match,
    );
  }

  hasWorkspaceOpenCodeTurn(
    workspaceKey: string,
    sessionId: string,
    timestampMs: number,
    fromMs: number,
    untilMs: number,
  ) {
    return providerTurns.hasWorkspaceOpenCodeTurn(
      this.store,
      workspaceKey,
      sessionId,
      timestampMs,
      fromMs,
      untilMs,
    );
  }

  getGrokReplayCostEvidence(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
  ) {
    return providerTurns.getGrokReplayCostEvidence(
      this.store,
      workspaceKey,
      fromMs,
      untilMs,
    );
  }

  codexReplayCounts(
    workspaceKey: string,
    threadId: string,
    accountRef: string,
    fromMs: number,
    untilMs: number,
  ) {
    return providerTurns.codexReplayCounts(
      this.store,
      workspaceKey,
      threadId,
      accountRef,
      fromMs,
      untilMs,
    );
  }

  hasWorkspaceCodexRun(
    workspaceKey: string,
    nativeThreadId: string,
    ...range:
      | [
          accountRef: string,
          fromMs: number,
          untilMs: number,
          includeLanes?: boolean,
        ]
      | [fromMs: number, untilMs: number]
  ) {
    if (typeof range[0] === 'number') {
      return providerTurns.hasWorkspaceCodexRun(
        this.store,
        workspaceKey,
        nativeThreadId,
        'ambient',
        range[0],
        range[1] as number,
      );
    }
    const [accountRef, fromMs, untilMs, includeLanes] = range as [
      string,
      number,
      number,
      boolean?,
    ];
    return providerTurns.hasWorkspaceCodexRun(
      this.store,
      workspaceKey,
      nativeThreadId,
      accountRef,
      fromMs,
      untilMs,
      includeLanes,
    );
  }

  codexLaneWindows(
    workspaceKey: string,
    threadId: string,
    accountRef: string,
    fromMs: number,
    untilMs: number,
  ) {
    return providerTurns.codexLaneWindows(
      this.store,
      workspaceKey,
      threadId,
      accountRef,
      fromMs,
      untilMs,
    );
  }

  async insertFirstCall(sample: FirstCallMetrics): Promise<void> {
    const values = firstCallBindings(sample);
    if (!values) return;
    const db = await this.store.ready();
    db.prepare(
      `INSERT INTO session_first_call_metrics (${FIRST_CALL_FIELDS.join(', ')})
      VALUES (${FIRST_CALL_FIELDS.map(() => '?').join(', ')})`,
    ).run(...values);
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
      this.writeEventsInTransaction(db, [values]);
      db.exec('COMMIT');
    } catch (error: unknown) {
      this.rollbackTransaction(db);
      throw error;
    }
  }

  /**
   * Rolls back a failed write transaction without hiding why it failed. When
   * SQLite already rolled back (disk full, I/O error), ROLLBACK itself throws;
   * that failure is logged here so the caller can rethrow the original error.
   */
  rollbackTransaction(
    db: Pick<SqliteDatabase, 'exec'>,
    operation = 'usage write',
  ): void {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackError: unknown) {
      // degradation-audit: reported - logged at error; the caller rethrows the
      // operation's own error, which is the failure that explains the rollback.
      this.logger?.error(
        `[persistence-sqlite] ROLLBACK after a failed ${operation} also failed`,
        rollbackError instanceof Error
          ? rollbackError
          : new Error(String(rollbackError)),
      );
    }
  }

  /**
   * Write events in order on the caller's connection without taking ownership
   * of its transaction. Each event's rows, dedupe and demotions are applied as
   * it is written; the aggregate and workspace coverage of every session the
   * events touched are rebuilt once, after the last event.
   */
  writeEventsInTransaction(
    db: Pick<SqliteDatabase, 'exec' | 'prepare'>,
    events: readonly (readonly SessionUsageContribution[])[],
  ): void {
    const batch = new SessionAggregateBatch();
    for (const values of events) this.writeEventRows(db, values, batch);
    batch.rebuild(db);
  }

  private writeEventRows(
    db: Pick<SqliteDatabase, 'exec' | 'prepare'>,
    values: readonly SessionUsageContribution[],
    batch: SessionAggregateBatch,
  ): void {
    if (values.length === 0) return;
    const inputs = values.map((value) =>
      sessionUsageContributionSchema.parse({
        ...value,
        modelId: canonicalUsageModelId(value.providerId, value.modelId),
      }),
    );
    const first = inputs[0];
    if (
      !first ||
      inputs.some(
        (input) =>
          input.sessionId !== first.sessionId ||
          input.producer !== first.producer ||
          input.eventKey !== first.eventKey ||
          input.revision !== first.revision ||
          input.runCostSnapshot !== first.runCostSnapshot,
      )
    ) {
      throw new Error('Usage event rows must share one identity and revision');
    }
    if (new Set(inputs.map((input) => input.modelId)).size !== inputs.length) {
      throw new Error('Usage event contains duplicate model rows');
    }
    const accountRef = inputs.find(
      (input) => input.accountRef !== undefined,
    )?.accountRef;
    if (
      inputs.some(
        (input) =>
          input.accountRef !== undefined && input.accountRef !== accountRef,
      )
    ) {
      throw new Error('Usage event rows must share one account reference');
    }
    const prior = preparedStatement(
      db,
      `SELECT MAX(revision) AS revision,
        MAX(cost_authority = 'provider-reported') AS reported
        FROM session_usage_turns WHERE session_id = ? AND event_key = ?`,
    ).get(first.sessionId, first.eventKey) as {
      revision: number | null;
      reported: number | null;
    };
    const owner = preparedStatement(
      db,
      'SELECT producer FROM session_usage_turns WHERE session_id = ? AND event_key = ? LIMIT 1',
    ).get(first.sessionId, first.eventKey) as { producer: string } | undefined;
    if (owner && owner.producer !== first.producer)
      throw new Error('Usage key belongs to another producer');
    if (
      prior.revision !== null &&
      (first.revision < prior.revision ||
        (first.revision === prior.revision &&
          (prior.reported === 1 ||
            !inputs.some(
              (input) => input.costAuthority === 'provider-reported',
            )) &&
          !(
            prior.reported !== 1 &&
            first.missingReason === null &&
            preparedStatement(
              db,
              `SELECT 1 FROM session_usage_turns WHERE session_id = ? AND event_key = ?
              AND missing_reason = 'aborted-before-result' LIMIT 1`,
            ).get(first.sessionId, first.eventKey)
          )))
    ) {
      return;
    }
    if (first.runCostSnapshot) {
      if (first.producer !== 'sdk-owner')
        throw new Error('Only SDK owner can reprice a run');
      preparedStatement(
        db,
        `UPDATE session_usage_turns SET known_cost_micro_usd = 0,
          cost_authority = 'model-priced', cost_basis = 'unknown'
          WHERE session_id = ? AND producer = ? AND run_id = ?`,
      ).run(first.sessionId, first.producer, first.runId);
    }
    const canonicalProvider = canonicalUsageProviderId(
      first.providerId,
      first.modelId,
    );
    const isCodex = canonicalProvider === 'openai-codex';
    const priorCodexThreads =
      first.source === 'live' &&
      isCodex &&
      ['codex-checkpoint', 'cli-lane'].includes(first.producer)
        ? (preparedStatement(
            db,
            `SELECT DISTINCT COALESCE(native_thread_id, CASE WHEN producer = 'codex-checkpoint' THEN run_id END) AS thread
          FROM session_usage_turns WHERE session_id = ? AND producer = ? AND event_key = ?`,
          ).all(first.sessionId, first.producer, first.eventKey) as {
            thread: string | null;
          }[])
        : [];
    const incomingModels = inputs.map((input) => input.modelId);
    preparedStatement(
      db,
      `DELETE FROM session_usage_turns WHERE session_id = ? AND producer = ?
        AND event_key = ? AND model_id NOT IN (${incomingModels.map(() => '?').join(',')})`,
    ).run(first.sessionId, first.producer, first.eventKey, ...incomingModels);
    const statement = preparedStatement(
      db,
      `INSERT INTO session_usage_turns (
        session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
        provider_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        known_cost_micro_usd, cost_authority, cost_basis, source, pricing_version,
        input_rate_micro_usd_per_mtok, output_rate_micro_usd_per_mtok,
        cache_read_rate_micro_usd_per_mtok, cache_creation_rate_micro_usd_per_mtok, pricing_source,
        revision,
        workspace_key, host, native_thread_id, repository_id, worktree_path,
        missing_reason, billable, coverage_start_ms, coverage_end_ms, phase_kind, executor_type
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        pricing_version=CASE WHEN excluded.pricing_source IS NOT NULL THEN excluded.pricing_version
          WHEN session_usage_turns.pricing_source IS NOT NULL THEN session_usage_turns.pricing_version
          ELSE excluded.pricing_version END,
        input_rate_micro_usd_per_mtok=CASE WHEN excluded.pricing_source IS NOT NULL THEN excluded.input_rate_micro_usd_per_mtok ELSE session_usage_turns.input_rate_micro_usd_per_mtok END,
        output_rate_micro_usd_per_mtok=CASE WHEN excluded.pricing_source IS NOT NULL THEN excluded.output_rate_micro_usd_per_mtok ELSE session_usage_turns.output_rate_micro_usd_per_mtok END,
        cache_read_rate_micro_usd_per_mtok=CASE WHEN excluded.pricing_source IS NOT NULL THEN excluded.cache_read_rate_micro_usd_per_mtok ELSE session_usage_turns.cache_read_rate_micro_usd_per_mtok END,
        cache_creation_rate_micro_usd_per_mtok=CASE WHEN excluded.pricing_source IS NOT NULL THEN excluded.cache_creation_rate_micro_usd_per_mtok ELSE session_usage_turns.cache_creation_rate_micro_usd_per_mtok END,
        pricing_source=CASE WHEN excluded.pricing_source IS NOT NULL THEN excluded.pricing_source ELSE session_usage_turns.pricing_source END,
        revision=excluded.revision,
        workspace_key=excluded.workspace_key, host=excluded.host,
        native_thread_id=excluded.native_thread_id, repository_id=excluded.repository_id,
        repository_backfill_attempted_at_ms=CASE
          WHEN session_usage_turns.worktree_path IS NOT excluded.worktree_path
            OR session_usage_turns.workspace_key IS NOT excluded.workspace_key THEN NULL
          ELSE session_usage_turns.repository_backfill_attempted_at_ms END,
        worktree_path=excluded.worktree_path, missing_reason=excluded.missing_reason,
        billable=excluded.billable, coverage_start_ms=excluded.coverage_start_ms,
        coverage_end_ms=excluded.coverage_end_ms,
        phase_kind=excluded.phase_kind, executor_type=excluded.executor_type`,
    );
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
        input.costBasis ??
          (input.knownCostMicroUsd === null
            ? 'unknown'
            : input.costAuthority === 'provider-reported'
              ? 'reported'
              : input.costAuthority === 'model-priced'
                ? subscriptionUsageProvider(input.providerId)
                  ? 'covered-by-subscription'
                  : 'estimated'
                : 'unknown'),
        input.source,
        // A rate carries its own version (null when unknown); the event-level
        // one belongs to the last priced model of the turn.
        input.rate ? input.rate.version : input.pricingVersion,
        input.rate?.inputMicroUsdPerMtok ?? null,
        input.rate?.outputMicroUsdPerMtok ?? null,
        input.rate?.cacheReadMicroUsdPerMtok ?? null,
        input.rate?.cacheCreationMicroUsdPerMtok ?? null,
        input.rate?.source ?? null,
        input.revision,
        input.workspaceKey == null
          ? null
          : ledgerWorkspaceKey(input.workspaceKey),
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
    // A turn has one account, fixed by its first write: a later revision never adds or moves it.
    if (
      prior.revision === null &&
      accountRef !== undefined &&
      accountRef !== 'ambient'
    ) {
      preparedStatement(
        db,
        `INSERT INTO session_usage_turn_accounts (session_id, producer, event_key, account_ref)
          VALUES (?, ?, ?, ?) ON CONFLICT (session_id, producer, event_key) DO NOTHING`,
      ).run(first.sessionId, first.producer, first.eventKey, accountRef);
    }
    const affectedReplaySessions: string[] = [];
    const liveCodexThread =
      first.source === 'live' && isCodex
        ? first.producer === 'codex-checkpoint'
          ? (first.nativeThreadId ?? first.runId)
          : first.producer === 'cli-lane'
            ? (first.nativeThreadId ?? null)
            : null
        : null;
    const storedAccount =
      liveCodexThread !== null || priorCodexThreads.length > 0
        ? (
            preparedStatement(
              db,
              `SELECT COALESCE((SELECT account_ref FROM session_usage_turn_accounts
            WHERE session_id = ? AND producer = ? AND event_key = ?), 'ambient') AS account_ref`,
            ).get(first.sessionId, first.producer, first.eventKey) as {
              account_ref: string;
            }
          ).account_ref
        : 'ambient';
    for (const thread of new Set(
      [...priorCodexThreads.map((row) => row.thread), liveCodexThread].filter(
        (value): value is string => value !== null,
      ),
    )) {
      const affected = preparedStatement(
        db,
        `SELECT DISTINCT session_id FROM session_usage_turns
          WHERE ${canonicalProviderSql('session_usage_turns')} = 'openai-codex' AND source = 'live'
            AND (native_thread_id = ? OR (producer = 'codex-checkpoint' AND run_id = ?))
            AND ${turnAccountRefSql('session_usage_turns')} = ?`,
      ).all(thread, thread, storedAccount) as { session_id: string }[];
      affectedReplaySessions.push(...affected.map((row) => row.session_id));
      preparedStatement(
        db,
        `UPDATE session_usage_turns AS lane SET billable = CASE
          WHEN lane.input_tokens IS NULL AND lane.output_tokens IS NULL
            AND lane.cache_read_tokens IS NULL AND lane.cache_write_tokens IS NULL THEN 0
          WHEN EXISTS (SELECT 1 FROM session_usage_turns AS checkpoint
            WHERE checkpoint.producer = 'codex-checkpoint' AND checkpoint.source = 'live'
              AND ${canonicalProviderSql('checkpoint')} = 'openai-codex' AND checkpoint.billable = 1
              AND COALESCE(checkpoint.native_thread_id, checkpoint.run_id) = lane.native_thread_id
              AND ${turnAccountRefSql('checkpoint')} = ${turnAccountRefSql('lane')}
              AND (checkpoint.input_tokens IS NOT NULL OR checkpoint.output_tokens IS NOT NULL
                OR checkpoint.cache_read_tokens IS NOT NULL OR checkpoint.cache_write_tokens IS NOT NULL)
              AND (checkpoint.coverage_start_ms IS NULL OR lane.coverage_end_ms IS NULL
                OR checkpoint.coverage_start_ms <= lane.coverage_end_ms)
              AND (lane.coverage_start_ms IS NULL OR checkpoint.coverage_end_ms IS NULL
                OR lane.coverage_start_ms <= checkpoint.coverage_end_ms)) THEN 0
          ELSE 1 END
          WHERE lane.source = 'live' AND lane.producer = 'cli-lane'
            AND ${canonicalProviderSql('lane')} = 'openai-codex' AND lane.native_thread_id = ?
            AND ${turnAccountRefSql('lane')} = ?`,
      ).run(thread, storedAccount);
      const replaySessions = preparedStatement(
        db,
        `SELECT DISTINCT session_id FROM session_usage_turns
          WHERE source = 'replay' AND ${canonicalProviderSql('session_usage_turns')} = 'openai-codex' AND native_thread_id = ?
            AND ${turnAccountRefSql('session_usage_turns')} = ?`,
      ).all(thread, storedAccount) as { session_id: string }[];
      affectedReplaySessions.push(
        ...replaySessions.map((row) => row.session_id),
      );
      preparedStatement(
        db,
        `UPDATE session_usage_turns AS replay SET billable = CASE
          WHEN replay.missing_reason = 'unmatched-provider-event' THEN 0
          WHEN EXISTS (SELECT 1 FROM session_usage_turns AS live
            WHERE live.source = 'live' AND ${canonicalProviderSql('live')} = 'openai-codex' AND live.billable = 1
              AND ((live.producer = 'codex-checkpoint' AND
                COALESCE(live.native_thread_id, live.run_id) = replay.native_thread_id)
                OR (live.producer = 'cli-lane' AND live.native_thread_id = replay.native_thread_id))
              AND ${turnAccountRefSql('live')} = ${turnAccountRefSql('replay')}
              AND (live.input_tokens IS NOT NULL OR live.output_tokens IS NOT NULL
                OR live.cache_read_tokens IS NOT NULL OR live.cache_write_tokens IS NOT NULL)
              AND (live.coverage_start_ms IS NULL OR replay.occurred_at_ms >= live.coverage_start_ms)
              AND (live.coverage_end_ms IS NULL OR replay.occurred_at_ms <= live.coverage_end_ms)) THEN 0
          ELSE 1 END
          WHERE replay.source = 'replay' AND ${canonicalProviderSql('replay')} = 'openai-codex'
            AND replay.native_thread_id = ? AND ${turnAccountRefSql('replay')} = ?`,
      ).run(thread, storedAccount);
    }
    if (
      first.source === 'live' &&
      first.billable !== false &&
      !(first.producer === 'cli-lane' && isCodex && !first.nativeThreadId) &&
      inputs.some(
        (row) =>
          row.inputTokens !== null ||
          row.outputTokens !== null ||
          row.cacheReadTokens !== null ||
          row.cacheWriteTokens !== null,
      )
    ) {
      const codexThread =
        first.producer === 'codex-checkpoint'
          ? (first.nativeThreadId ?? first.runId)
          : first.producer === 'cli-lane' && isCodex
            ? (first.nativeThreadId ?? null)
            : null;
      // Mirrors the native-id clause of overlappingLiveUsageSql, so the
      // replay-first and live-first orders demote the same replay rows.
      const nativeOwner =
        codexThread === null &&
        NATIVE_ID_REPLAY_PROVIDERS.has(canonicalProvider) &&
        NATIVE_ID_LIVE_PRODUCERS.has(first.producer)
          ? (first.nativeThreadId ?? first.sessionId)
          : null;
      const sessionOwnership = `session_id = ? AND (native_thread_id IS ? OR ? IS NULL)`;
      const ownership =
        codexThread !== null
          ? `native_thread_id = ?`
          : nativeOwner !== null
            ? `((${sessionOwnership}) OR native_thread_id = ?)`
            : sessionOwnership;
      const accountOwnership =
        codexThread !== null && isCodex
          ? `AND ${turnAccountRefSql('session_usage_turns')} = ?`
          : '';
      const sessionArgs = [
        first.sessionId,
        first.nativeThreadId ?? null,
        first.nativeThreadId ?? null,
      ];
      const args =
        codexThread !== null
          ? [codexThread]
          : nativeOwner !== null
            ? [...sessionArgs, nativeOwner]
            : sessionArgs;
      const overlap = `source = 'replay' AND billable = 1 AND ${ownership} ${accountOwnership}
          AND (? IS NULL OR occurred_at_ms >= ?)
          AND (? IS NULL OR occurred_at_ms <= ?)
          AND ${canonicalProviderSql('session_usage_turns')} IN (
            SELECT ${canonicalProviderSql('live')} FROM session_usage_turns AS live
            WHERE live.session_id = ? AND live.event_key = ? AND live.source = 'live' AND live.billable = 1
              AND (live.input_tokens IS NOT NULL OR live.output_tokens IS NOT NULL
                OR live.cache_read_tokens IS NOT NULL OR live.cache_write_tokens IS NOT NULL)
          )`;
      const overlapArgs = [
        ...args,
        ...(accountOwnership ? [storedAccount] : []),
        first.coverageStartMs ?? null,
        first.coverageStartMs ?? null,
        first.coverageEndMs ?? null,
        first.coverageEndMs ?? null,
        first.sessionId,
        first.eventKey,
      ];
      const affected = preparedStatement(
        db,
        `SELECT DISTINCT session_id FROM session_usage_turns WHERE ${overlap}`,
      ).all(...overlapArgs) as { session_id: string }[];
      affectedReplaySessions.push(...affected.map((row) => row.session_id));
      preparedStatement(
        db,
        `UPDATE session_usage_turns SET billable = 0 WHERE ${overlap}`,
      ).run(...overlapArgs);
    }
    if (first.source === 'replay') {
      preparedStatement(db, REPLAY_DEMOTION_SQL).run(
        first.sessionId,
        first.eventKey,
      );
    }
    batch.touch(first.sessionId, first.providerId, affectedReplaySessions);
  }

  async requestFinalization(
    sessionId: string,
    nowMs = Date.now(),
  ): Promise<void> {
    const db = await this.store.ready();
    db.prepare(
      `UPDATE session_stats SET status = 'finalize_pending',
      finalize_revision = revision, finalize_retry_at_ms = ?, finalize_attempts = 0,
      updated_at_ms = ? WHERE session_id = ? AND status != 'finalized'`,
    ).run(safeInteger.parse(nowMs), nowMs, text.parse(sessionId));
  }

  async resumeSession(sessionId: string): Promise<void> {
    const db = await this.store.ready();
    db.prepare(
      `UPDATE session_stats SET status = 'active', finalized_at_ms = NULL,
      finalize_revision = NULL, finalize_attempts = 0, finalize_retry_at_ms = 0,
      updated_at_ms = ? WHERE session_id = ? AND status != 'active'`,
    ).run(Date.now(), text.parse(sessionId));
  }

  /** A fixed pending batch. An idle scan is allowed only on the startup pass. */
  async reconcileFinalizations(
    nowMs = Date.now(),
    idleMs = 30 * 60_000,
    startup = false,
    liveSessionIds: readonly string[] = [],
    deadlineMs = Number.POSITIVE_INFINITY,
  ): Promise<number> {
    return (
      await this.reconcilePage(
        nowMs,
        idleMs,
        startup,
        liveSessionIds,
        null,
        deadlineMs,
      )
    ).changed;
  }

  async reconcileStartupPage(
    cursor: { updatedAtMs: number; sessionId: string } | null,
    liveSessionIds: readonly string[],
  ): Promise<{
    changed: number;
    nextCursor: { updatedAtMs: number; sessionId: string } | null;
    full: boolean;
  }> {
    return this.reconcilePage(
      Date.now(),
      30 * 60_000,
      true,
      liveSessionIds,
      cursor,
    );
  }

  private async reconcilePage(
    nowMs: number,
    idleMs: number,
    startup: boolean,
    liveSessionIds: readonly string[],
    cursor: { updatedAtMs: number; sessionId: string } | null,
    deadlineMs = Number.POSITIVE_INFINITY,
  ) {
    const now = safeInteger.parse(nowMs);
    const idleBefore = safeInteger.parse(Math.max(0, now - idleMs));
    const db = await this.store.ready();
    const candidates = z
      .array(
        z.object({
          session_id: text,
          revision: safeInteger,
          status: z.string(),
          finalize_attempts: safeInteger,
          updated_at_ms: safeInteger,
        }),
      )
      .parse(
        db
          .prepare(
            `SELECT session_id, revision, status, finalize_attempts, updated_at_ms
        FROM session_stats WHERE
        ((status = 'finalize_pending' AND finalize_retry_at_ms <= ?)
        OR (? = 1 AND status = 'active' AND last_usage_at_ms <= ?
          AND updated_at_ms <= ?))
        AND (? = 0 OR updated_at_ms > ? OR
          (updated_at_ms = ? AND session_id > ?))
        ORDER BY updated_at_ms, session_id LIMIT 32`,
          )
          .all(
            now,
            startup ? 1 : 0,
            idleBefore,
            idleBefore,
            cursor === null ? 0 : 1,
            cursor?.updatedAtMs ?? 0,
            cursor?.updatedAtMs ?? 0,
            cursor?.sessionId ?? '',
          ),
      );
    let changed = 0;
    for (const row of candidates) {
      if (Date.now() >= deadlineMs) break;
      if (liveSessionIds.includes(row.session_id)) continue;
      try {
        const result = db
          .prepare(
            `UPDATE session_stats SET status = 'finalized', finalized_at_ms = ?,
          finalize_revision = revision, finalize_attempts = 0, finalize_retry_at_ms = 0,
          updated_at_ms = ? WHERE session_id = ? AND revision = ? AND status = ?
          AND (status = 'finalize_pending' OR (? = 1 AND last_usage_at_ms <= ?
            AND updated_at_ms <= ?))
          AND revision = (SELECT MAX(revision) FROM session_usage_turns
            WHERE session_id = session_stats.session_id)`,
          )
          .run(
            now,
            now,
            row.session_id,
            row.revision,
            row.status,
            startup ? 1 : 0,
            idleBefore,
            idleBefore,
          );
        changed += result.changes;
      } catch (error: unknown) {
        this.logger?.error(
          '[persistence-sqlite] session finalization row failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        const attempts = row.finalize_attempts + 1;
        const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempts, 6));
        try {
          db.prepare(
            `UPDATE session_stats SET status = 'finalize_pending',
            finalize_revision = revision, finalize_attempts = ?, finalize_retry_at_ms = ?
            WHERE session_id = ? AND revision = ? AND status = ?`,
          ).run(
            attempts,
            now + delay,
            row.session_id,
            row.revision,
            row.status,
          );
        } catch (retryError: unknown) {
          this.logger?.error(
            '[persistence-sqlite] session finalization retry update failed',
            retryError instanceof Error
              ? retryError
              : new Error(String(retryError)),
          );
        }
        // A single failed row must not starve the rest of this bounded batch.
      }
    }
    const last = candidates.at(-1);
    return {
      changed,
      full: candidates.length === 32,
      nextCursor: last
        ? { updatedAtMs: last.updated_at_ms, sessionId: last.session_id }
        : null,
    };
  }

  async getSessionStats(
    sessionId: string,
    workspaceKey: string,
  ): Promise<SessionStatsRow | null> {
    const db = await this.store.ready();
    const row: unknown = db
      .prepare(
        `SELECT st.* FROM session_stats st
        LEFT JOIN sessions s ON s.session_id = st.session_id
        WHERE st.session_id = ? AND COALESCE(s.ledger_workspace_key, st.workspace_key) = ?`,
      )
      .get(text.parse(sessionId), workspaceKeyInput.parse(workspaceKey));
    return row === undefined ? null : statsRowSchema.parse(row);
  }

  /** Used only to prevent a foreign ledger identity from falling through to legacy JSONL reads. */
  async hasSessionStats(sessionId: string): Promise<boolean> {
    const db = await this.store.ready();
    const row: unknown = db
      .prepare('SELECT 1 AS present FROM session_stats WHERE session_id = ?')
      .get(text.parse(sessionId));
    return row !== undefined;
  }

  /**
   * Everything one producer persisted for one session, whatever its
   * workspace: a resumed owner seeds its lifetime totals from it. Null when
   * the producer persisted nothing for the session.
   */
  async getProducerUsageTotals(
    sessionId: string,
    producer: string,
  ): Promise<SessionUsageTotals | null> {
    const id = text.parse(sessionId);
    const owner = text.parse(producer);
    const db = await this.store.ready();
    const eventRow: unknown = db
      .prepare(
        `SELECT COUNT(*) AS events,
      COALESCE(MAX(revision), 0) AS max_revision, COALESCE(SUM(span), 0) AS duration_ms
      FROM (SELECT event_key, MAX(revision) AS revision,
        MAX(MAX(COALESCE(coverage_end_ms - coverage_start_ms, 0), 0)) AS span
        FROM session_usage_turns WHERE session_id = ? AND producer = ? GROUP BY event_key)`,
      )
      .get(id, owner);
    const events = producerEventTotalsSchema.parse(eventRow);
    if (events.events === 0) return null;
    const rows: unknown[] = db
      .prepare(
        `SELECT model_id,
      COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens,
      COALESCE(SUM(cache_read_tokens),0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens),0) AS cache_write_tokens,
      SUM(known_cost_micro_usd) AS known_cost_micro_usd,
      COUNT(DISTINCT event_key) AS events,
      COUNT(DISTINCT CASE WHEN known_cost_micro_usd IS NULL THEN event_key END) AS unpriced_events,
      GROUP_CONCAT(DISTINCT cost_authority) AS authorities,
       GROUP_CONCAT(DISTINCT CASE WHEN known_cost_micro_usd IS NOT NULL THEN cost_basis END) AS bases
      FROM session_usage_turns WHERE session_id = ? AND producer = ?
      GROUP BY model_id ORDER BY model_id`,
      )
      .all(id, owner);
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
          costAuthorities: (row.authorities ?? '')
            .split(',')
            .filter((value) => value !== '')
            .map((value) => costAuthoritySchema.parse(value)),
          ...(row.bases === null
            ? {}
            : {
                costBases: row.bases
                  .split(',')
                  .map((value) => SessionCostBasisSchema.parse(value)),
              }),
        };
      }),
    };
  }

  /** Every import collector's stored progress, ordered by collector id. */
  async getUsageImportStatuses(): Promise<UsageImportStatus[]> {
    const db = await this.store.ready();
    const rows: unknown[] = db
      .prepare(
        `SELECT source_id AS sourceId, state, window_start_ms AS windowStartMs,
      first_pass_started_at_ms AS firstPassStartedAtMs, caught_up_at_ms AS caughtUpAtMs,
      last_pass_at_ms AS lastPassAtMs, last_error AS lastError,
      malformed_records AS malformedRecords, skipped_records AS skippedRecords,
      updated_at_ms AS updatedAtMs, cycle_incomplete AS cycleIncomplete FROM usage_import_status ORDER BY source_id`,
      )
      .all();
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
    const rows: unknown[] = db
      .prepare(
        `SELECT model_id,
      COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens,
      COALESCE(SUM(cache_read_tokens),0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens),0) AS cache_write_tokens,
      SUM(known_cost_micro_usd) AS known_cost_micro_usd,
      MAX(known_cost_micro_usd IS NULL) AS has_unpriced
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND t.session_id = ? AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
      GROUP BY t.model_id ORDER BY t.model_id`,
      )
      .all(id, workspaceKeyInput.parse(workspaceKey), from, until);
    return rows.map((row) => sessionModelRowSchema.parse(row));
  }

  async getSessionUsageEventCount(
    sessionId: string,
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
  ): Promise<number> {
    const id = text.parse(sessionId);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until < from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const row: unknown = db
      .prepare(
        `SELECT COUNT(DISTINCT producer || ':' || event_key) AS event_count
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND t.session_id = ? AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`,
      )
      .get(id, workspaceKeyInput.parse(workspaceKey), from, until);
    return z.object({ event_count: safeInteger }).parse(row).event_count;
  }

  /** Separate totals avoid duplicating tokens across phase and executor views. */
  async getUsageDimensionTotals(sessionId: string): Promise<{
    byPhaseKind: UsageDimensionTotal[];
    byExecutorType: UsageDimensionTotal[];
  }> {
    const db = await this.store.ready();
    const scope = text.parse(sessionId);
    const totals = (
      column: 'phase_kind' | 'executor_type',
    ): UsageDimensionTotal[] => {
      const rows: unknown[] = db
        .prepare(
          `SELECT COALESCE(${column}, 'unknown') AS dimension,
        SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(known_cost_micro_usd) AS known_cost_micro_usd,
        MAX(known_cost_micro_usd IS NULL) AS has_unpriced
        FROM session_usage_turns WHERE session_id = ? GROUP BY ${column} ORDER BY dimension`,
        )
        .all(scope);
      return rows.map((row) => dimensionTotalSchema.parse(row));
    };
    return {
      byPhaseKind: totals('phase_kind'),
      byExecutorType: totals('executor_type'),
    };
  }

  /**
   * The live capture window of a workspace. Live capture alone cannot prove
   * complete historical coverage, and replay rows never widen it: a workspace
   * with replay usage only has no live window and reads as `null`.
   */
  async getWorkspaceCoverage(
    workspaceKey: string,
  ): Promise<SessionUsageCoverage | null> {
    const db = await this.store.ready();
    const row: unknown = db
      .prepare(
        `SELECT live_first_captured_at_ms AS first_captured_at_ms,
      live_last_captured_at_ms AS last_captured_at_ms
      FROM session_usage_coverage WHERE workspace_key = ?
        AND live_first_captured_at_ms IS NOT NULL AND live_last_captured_at_ms IS NOT NULL`,
      )
      .get(workspaceKeyInput.parse(workspaceKey));
    return row === undefined ? null : coverageRowSchema.parse(row);
  }
}
