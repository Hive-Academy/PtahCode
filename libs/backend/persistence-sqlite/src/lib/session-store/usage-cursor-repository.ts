import { z } from 'zod';
import { canonicalUsageProviderId, SESSION_RESIDUAL_MODEL_ID, SessionCostBasisSchema, UNATTRIBUTED_MODEL_ID } from '@ptah-extension/shared';
import type { SessionUsageContribution as CollectedUsage } from '@ptah-extension/platform-core';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SessionStatsRepository, type SessionUsageContribution as UsageRow, usagePhaseKindSchema, usageExecutorTypeSchema } from './session-stats-repository';

export interface UsageSourceCursor {
  sourceId: string;
  sourcePath: string;
  fingerprint: string;
  mtimeMs: number;
  /**
   * Resume position in the source. For line-oriented files it is a byte
   * offset; a collector reading a database source (e.g. a SQLite message
   * table) may store its rowid high-water mark here instead. The value is
   * opaque to this repository beyond being a non-negative safe integer.
   */
  byteOffset: number;
  lastEventKey: string | null;
}

export type UsageImportState = 'importing' | 'caught-up' | 'missing' | 'error';

/** One row of `usage_import_status`: progress of one import collector. */
export interface UsageImportStatus {
  sourceId: string;
  state: UsageImportState;
  /** Start of the covered import window; set once, never moved. */
  windowStartMs: number | null;
  firstPassStartedAtMs: number | null;
  caughtUpAtMs: number | null;
  lastPassAtMs: number | null;
  lastError: string | null;
  malformedRecords: number;
  skippedRecords: number;
  updatedAtMs: number;
}

/**
 * A status write. `state` is required; an omitted field keeps its stored value
 * (or its default on first insert), while an explicit `null` clears it.
 * Counts are absolute values, not increments.
 */
export type UsageImportStatusPatch = Partial<Omit<UsageImportStatus, 'sourceId' | 'updatedAtMs'>> & {
  state: UsageImportStatus['state'];
};

export interface UsageCursorRepository {
  load(sourceId: string, sourcePath: string): Promise<UsageSourceCursor | null>;
  commit(cursor: UsageSourceCursor, events: readonly CollectedUsage[]): Promise<void>;
  loadDiscoveryIndex(): Promise<number>;
  saveDiscoveryIndex(index: number): Promise<void>;
  loadDiscoveryKey(): Promise<string | null>;
  saveDiscoveryKey(key: string | null): Promise<void>;
  loadImportStatus(sourceId: string): Promise<UsageImportStatus | null>;
  /** Upserts; `window_start_ms` is written only while it is still NULL. */
  saveImportStatus(sourceId: string, patch: UsageImportStatusPatch): Promise<void>;
}

/** Longest stored `last_error`, in code points. */
const USAGE_IMPORT_ERROR_MAX_LENGTH = 500;

const nonempty = z.string().min(1);
const safeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const importStateSchema = z.enum(['importing', 'caught-up', 'missing', 'error']);
const importStatusRowSchema = z.object({
  sourceId: nonempty, state: importStateSchema,
  windowStartMs: safeInteger.nullable(), firstPassStartedAtMs: safeInteger.nullable(),
  caughtUpAtMs: safeInteger.nullable(), lastPassAtMs: safeInteger.nullable(),
  lastError: z.string().nullable(), malformedRecords: safeInteger,
  skippedRecords: safeInteger, updatedAtMs: safeInteger,
}).strict();
const importStatusPatchSchema = z.object({
  state: importStateSchema,
  windowStartMs: safeInteger.nullable().optional(),
  firstPassStartedAtMs: safeInteger.nullable().optional(),
  caughtUpAtMs: safeInteger.nullable().optional(),
  lastPassAtMs: safeInteger.nullable().optional(),
  lastError: z.string().nullable().optional(),
  malformedRecords: safeInteger.optional(),
  skippedRecords: safeInteger.optional(),
}).strict();

function capError(message: string): string {
  const points = Array.from(message);
  return points.length <= USAGE_IMPORT_ERROR_MAX_LENGTH
    ? message
    : points.slice(0, USAGE_IMPORT_ERROR_MAX_LENGTH).join('');
}

// Each optional column takes a "provided" flag (1/0) so an omitted patch field
// keeps the stored value while an explicit null clears it.
const SAVE_IMPORT_STATUS_SQL = `INSERT INTO usage_import_status
  (source_id, state, window_start_ms, first_pass_started_at_ms, caught_up_at_ms,
   last_pass_at_ms, last_error, malformed_records, skipped_records, updated_at_ms)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(source_id) DO UPDATE SET
    state = excluded.state,
    window_start_ms = COALESCE(usage_import_status.window_start_ms, excluded.window_start_ms),
    first_pass_started_at_ms = CASE WHEN ? THEN excluded.first_pass_started_at_ms
      ELSE usage_import_status.first_pass_started_at_ms END,
    caught_up_at_ms = CASE WHEN ? THEN excluded.caught_up_at_ms
      ELSE usage_import_status.caught_up_at_ms END,
    last_pass_at_ms = CASE WHEN ? THEN excluded.last_pass_at_ms
      ELSE usage_import_status.last_pass_at_ms END,
    last_error = CASE WHEN ? THEN excluded.last_error ELSE usage_import_status.last_error END,
    malformed_records = CASE WHEN ? THEN excluded.malformed_records
      ELSE usage_import_status.malformed_records END,
    skipped_records = CASE WHEN ? THEN excluded.skipped_records
      ELSE usage_import_status.skipped_records END,
    updated_at_ms = excluded.updated_at_ms`;
const cursorSchema = z.object({
  sourceId: nonempty, sourcePath: nonempty, fingerprint: nonempty,
  mtimeMs: safeInteger, byteOffset: safeInteger, lastEventKey: nonempty.nullable(),
}).strict();
const modelSchema = z.object({
  modelId: nonempty.nullable(), inputTokens: safeInteger.nullable(),
  outputTokens: safeInteger.nullable(), cacheReadTokens: safeInteger.nullable(),
  cacheCreationTokens: safeInteger.nullable(), knownCostMicroUsd: safeInteger.nullable(),
  costAuthority: z.enum(['provider-reported', 'model-priced', 'unpriced']),
  costBasis: SessionCostBasisSchema.optional(),
});
const replaySchema = z.object({
  phaseKind: usagePhaseKindSchema.nullable().optional(),
  executorType: usageExecutorTypeSchema.nullable().optional(),
  sessionId: nonempty, producer: z.literal('transcript-replay'), runId: nonempty,
  nativeThreadId: nonempty.nullable().optional(), turnId: nonempty.nullable(),
  eventKey: nonempty, providerId: nonempty.nullable(), occurredAtMs: safeInteger,
  revision: safeInteger, models: z.array(modelSchema).max(256),
  totalCostMicroUsd: safeInteger.nullable(),
  totalCostAuthority: z.enum(['provider-reported', 'model-priced', 'unpriced']),
  totalCostBasis: SessionCostBasisSchema.optional(),
  pricingVersion: nonempty.nullable(), source: z.literal('replay'),
  missingReason: z.string().nullable().optional(), billable: z.boolean().optional(),
  coverageStartMs: safeInteger.nullable().optional(), coverageEndMs: safeInteger.nullable().optional(),
  workspaceKey: nonempty.nullable().optional(), repositoryId: nonempty.nullable().optional(),
  worktreePath: nonempty.nullable().optional(), host: nonempty.nullable().optional(),
  parentSessionId: nonempty.nullable(), subagentId: nonempty.nullable(),
});

function toRows(event: CollectedUsage): UsageRow[] {
  const parsed = replaySchema.parse(event);
  const models = parsed.models.length > 0 ? parsed.models : [{
    modelId: null, inputTokens: null, outputTokens: null, cacheReadTokens: null,
    cacheCreationTokens: null, knownCostMicroUsd: parsed.totalCostMicroUsd,
    costAuthority: parsed.totalCostAuthority, costBasis: parsed.totalCostBasis,
  }];
  const rows: UsageRow[] = models.map((model) => ({
    sessionId: parsed.sessionId, producer: parsed.producer, runId: parsed.runId,
    nativeThreadId: parsed.nativeThreadId ?? null, turnId: parsed.turnId ?? '',
    eventKey: parsed.eventKey, modelId: model.modelId ?? UNATTRIBUTED_MODEL_ID,
    providerId: canonicalUsageProviderId(parsed.providerId, model.modelId), occurredAtMs: parsed.occurredAtMs,
    revision: parsed.revision, inputTokens: model.inputTokens,
    outputTokens: model.outputTokens, cacheReadTokens: model.cacheReadTokens,
    cacheWriteTokens: model.cacheCreationTokens, knownCostMicroUsd: model.knownCostMicroUsd,
    costAuthority: model.costAuthority, costBasis: model.costBasis, source: 'replay', pricingVersion: parsed.pricingVersion,
    workspaceKey: parsed.workspaceKey ?? null, repositoryId: parsed.repositoryId ?? null,
    worktreePath: parsed.worktreePath ?? null, host: parsed.host ?? null,
    phaseKind: parsed.phaseKind ?? null, executorType: parsed.executorType ?? null,
    missingReason: parsed.missingReason ?? null, billable: parsed.billable ?? true,
    coverageStartMs: parsed.coverageStartMs ?? null, coverageEndMs: parsed.coverageEndMs ?? null,
  }));
  const attributed = rows.reduce((sum, row) => sum + (row.knownCostMicroUsd ?? 0), 0);
  if (!Number.isSafeInteger(attributed)) throw new Error('Replay cost overflow');
  if (parsed.models.length > 0 && parsed.totalCostMicroUsd !== null && parsed.totalCostMicroUsd > attributed) {
    rows.push({ ...rows[0], modelId: SESSION_RESIDUAL_MODEL_ID,
      providerId: canonicalUsageProviderId(parsed.providerId, SESSION_RESIDUAL_MODEL_ID), inputTokens: 0,
      outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      knownCostMicroUsd: parsed.totalCostMicroUsd - attributed,
      costAuthority: parsed.totalCostAuthority, costBasis: parsed.totalCostBasis });
  }
  return rows;
}

/** Commits replay rows, aggregate changes, and the read cursor on one connection. */
export class SqliteUsageCursorRepository implements UsageCursorRepository {
  constructor(
    private readonly store: { ready(): Promise<Pick<SqliteDatabase, 'exec' | 'prepare'>> },
    private readonly stats: SessionStatsRepository,
  ) {}

  async loadDiscoveryIndex(): Promise<number> {
    const db = await this.store.ready();
    const row = db.prepare(`SELECT byte_offset AS byteOffset FROM usage_source_cursor
      WHERE source_id = 'discovery' AND source_path = 'all-roots'`).get() as { byteOffset: number } | undefined;
    return row?.byteOffset ?? 0;
  }

  async saveDiscoveryIndex(index: number): Promise<void> {
    const db = await this.store.ready();
    db.prepare(`INSERT INTO usage_source_cursor
      (source_id, source_path, fingerprint, mtime_ms, byte_offset, last_event_key, updated_at_ms)
      VALUES ('discovery', 'all-roots', 'index', 0, ?, NULL, ?)
      ON CONFLICT(source_id, source_path) DO UPDATE SET byte_offset = excluded.byte_offset,
        updated_at_ms = excluded.updated_at_ms`).run(safeInteger.parse(index), Date.now());
  }

  async loadDiscoveryKey(): Promise<string | null> {
    const db = await this.store.ready();
    const row = db.prepare(`SELECT last_event_key AS key FROM usage_source_cursor
      WHERE source_id = 'discovery' AND source_path = 'all-roots'`).get() as { key: string | null } | undefined;
    return row?.key ?? null;
  }

  async saveDiscoveryKey(key: string | null): Promise<void> {
    const db = await this.store.ready();
    db.prepare(`INSERT INTO usage_source_cursor
      (source_id, source_path, fingerprint, mtime_ms, byte_offset, last_event_key, updated_at_ms)
      VALUES ('discovery', 'all-roots', 'key', 0, 0, ?, ?)
      ON CONFLICT(source_id, source_path) DO UPDATE SET last_event_key = excluded.last_event_key,
        updated_at_ms = excluded.updated_at_ms`).run(key, Date.now());
  }

  async loadImportStatus(sourceId: string): Promise<UsageImportStatus | null> {
    const id = nonempty.parse(sourceId);
    const db = await this.store.ready();
    const row = db.prepare(`SELECT source_id AS sourceId, state, window_start_ms AS windowStartMs,
      first_pass_started_at_ms AS firstPassStartedAtMs, caught_up_at_ms AS caughtUpAtMs,
      last_pass_at_ms AS lastPassAtMs, last_error AS lastError,
      malformed_records AS malformedRecords, skipped_records AS skippedRecords,
      updated_at_ms AS updatedAtMs FROM usage_import_status WHERE source_id = ?`).get(id);
    return row === undefined ? null : importStatusRowSchema.parse(row);
  }

  async saveImportStatus(sourceId: string, patch: UsageImportStatusPatch): Promise<void> {
    const id = nonempty.parse(sourceId);
    const next = importStatusPatchSchema.parse(patch);
    const lastError = next.lastError === undefined || next.lastError === null ? null : capError(next.lastError);
    const provided = (value: unknown): number => (value === undefined ? 0 : 1);
    const db = await this.store.ready();
    db.prepare(SAVE_IMPORT_STATUS_SQL).run(
      id, next.state, next.windowStartMs ?? null, next.firstPassStartedAtMs ?? null,
      next.caughtUpAtMs ?? null, next.lastPassAtMs ?? null, lastError,
      next.malformedRecords ?? 0, next.skippedRecords ?? 0, Date.now(),
      provided(next.firstPassStartedAtMs), provided(next.caughtUpAtMs),
      provided(next.lastPassAtMs), provided(next.lastError),
      provided(next.malformedRecords), provided(next.skippedRecords),
    );
  }

  async load(sourceId: string, sourcePath: string): Promise<UsageSourceCursor | null> {
    nonempty.parse(sourceId);
    nonempty.parse(sourcePath);
    if (sourceId === 'discovery' && sourcePath === 'all-roots') throw new Error('Reserved discovery cursor');
    const db = await this.store.ready();
    const row = db.prepare(`SELECT source_id AS sourceId, source_path AS sourcePath,
      fingerprint, mtime_ms AS mtimeMs, byte_offset AS byteOffset,
      last_event_key AS lastEventKey FROM usage_source_cursor
      WHERE source_id = ? AND source_path = ?`).get(sourceId, sourcePath);
    return row === undefined ? null : cursorSchema.parse(row);
  }

  async commit(cursor: UsageSourceCursor, events: readonly CollectedUsage[]): Promise<void> {
    const next = cursorSchema.parse(cursor);
    if (next.sourceId === 'discovery' && next.sourcePath === 'all-roots') throw new Error('Reserved discovery cursor');
    const rows = events.map(toRows);
    const db = await this.store.ready();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const eventRows of rows) this.stats.writeEventInTransaction(db, eventRows);
      db.prepare(`INSERT INTO usage_source_cursor
        (source_id, source_path, fingerprint, mtime_ms, byte_offset, last_event_key, updated_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id, source_path) DO UPDATE SET
          fingerprint = excluded.fingerprint, mtime_ms = excluded.mtime_ms,
          byte_offset = excluded.byte_offset, last_event_key = excluded.last_event_key,
          updated_at_ms = excluded.updated_at_ms`).run(
          next.sourceId, next.sourcePath, next.fingerprint, next.mtimeMs,
          next.byteOffset, next.lastEventKey, Date.now(),
        );
      db.exec('COMMIT');
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
