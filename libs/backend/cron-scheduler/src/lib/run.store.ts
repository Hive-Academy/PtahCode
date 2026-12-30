/**
 * RunStore — CRUD over `job_runs` (schema 0004_cron.sql + 0076 `session_id`).
 *
 * The store's load-bearing primitive is {@link RunStore.tryClaim}: it inserts
 * a `pending` row with `UNIQUE(job_id, scheduled_for)`. The caller treats a
 * thrown `SQLITE_CONSTRAINT_UNIQUE` (better-sqlite3 surface: `err.code`) as
 * "another runner already claimed this slot — skip" rather than retrying or
 * upserting. This is the *single* primitive the architecture (§8.5) names as
 * the at-most-once mechanism for cron — no `INSERT OR IGNORE`, no UPSERT.
 *
 * Time format: integer epoch ms (architecture §8.5 / 0004_cron.sql).
 */
import { inject, injectable } from 'tsyringe';
import { ulid } from 'ulid';
import {
  isUniqueConstraintError,
  PERSISTENCE_TOKENS,
  SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  RunId,
  type CronToolTraceEntry,
  type JobId,
} from '@ptah-extension/shared';
import {
  readOutputJson,
  missingOutputsSchema,
  toolTraceSchema,
} from './output-schema';
import type { JobRun, JobRunStatus } from './types';

/**
 * Total JSON characters of `toolTrace` kept across a multi-row `RunStore.list`
 * response. Keeps `cron:runs` and `ptah_cron_runs` bounded; pass `limit: 1` or
 * call `get(runId)` for an unbounded single-run trace.
 */
export const LIST_TRACE_CHAR_BUDGET = 8_000;

interface JobRunRow {
  id: string;
  job_id: string;
  terminal_subtype: string | null;
  num_turns: number | null;
  stop_reason: string | null;
  cancel_source: JobRun['cancelSource'];
  missing_outputs: string | null;
  tool_trace: string | null;
  scheduled_for: number;
  started_at: number | null;
  ended_at: number | null;
  status: JobRunStatus;
  result_summary: string | null;
  error_message: string | null;
  session_id: string | null;
}

/** Thrown when a slot is already claimed by another runner. */
export class SlotAlreadyClaimedError extends Error {
  constructor(jobId: JobId, scheduledFor: number) {
    super(
      `Slot already claimed for job ${jobId} scheduled_for=${scheduledFor}`,
    );
    this.name = 'SlotAlreadyClaimedError';
  }
}

export interface IRunStore {
  /**
   * Atomically reserves an at-most-once slot. Returns the new run on success;
   * throws {@link SlotAlreadyClaimedError} when the unique constraint fires.
   */
  tryClaim(jobId: JobId, scheduledFor: number): JobRun;
  markStarted(id: RunId, startedAt?: number): void;
  markSucceeded(id: RunId, summary?: string, endedAt?: number): void;
  markFailed(
    id: RunId,
    errorMessage: string,
    endedAt?: number,
    missingOutputs?: string[],
    resultSummary?: string,
  ): void;
  markSkipped(
    id: RunId,
    reason?: string,
    endedAt?: number,
    cancelSource?: JobRun['cancelSource'],
  ): void;
  /**
   * Records the SDK session id that executes a prompt run. Written once, when
   * the stream reports it; a second call for the same run is ignored.
   */
  setSessionId(id: RunId, sessionId: string): void;
  setTerminalFacts(
    id: RunId,
    subtype: string | null,
    numTurns: number | null,
    stopReason: string | null,
  ): void;
  /**
   * Stores the bounded tool trace of the run (JSON, see `ToolTrace`). Written
   * once when the run's stream ends, including when it ends early.
   */
  setToolTrace(id: RunId, trace: string | null): void;
  list(jobId: JobId, opts?: { limit?: number; offset?: number }): JobRun[];
  get(id: RunId): JobRun | null;
  /** Returns the most-recent run for a job (any status) or null. */
  latestForJob(jobId: JobId): JobRun | null;
}

@injectable()
export class RunStore implements IRunStore {
  constructor(
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly sqlite: SqliteConnectionService,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
  ) {}

  tryClaim(jobId: JobId, scheduledFor: number): JobRun {
    const id = ulid();
    try {
      this.sqlite.db
        .prepare(
          `INSERT INTO job_runs
             (id, job_id, scheduled_for, started_at, ended_at, status,
              result_summary, error_message)
           VALUES (?, ?, ?, NULL, NULL, 'pending', NULL, NULL)`,
        )
        .run(id, jobId, scheduledFor);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new SlotAlreadyClaimedError(jobId, scheduledFor);
      }
      throw err;
    }
    return {
      id: RunId.from(id),
      jobId,
      scheduledFor,
      startedAt: null,
      endedAt: null,
      status: 'pending',
      resultSummary: null,
      errorMessage: null,
      terminalSubtype: null,
      numTurns: null,
      stopReason: null,
      cancelSource: null,
      missingOutputs: null,
      toolTrace: null,
      sessionId: null,
    };
  }

  markStarted(id: RunId, startedAt: number = Date.now()): void {
    this.sqlite.db
      .prepare(
        `UPDATE job_runs SET status = 'running', started_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(startedAt, id);
  }

  markSucceeded(
    id: RunId,
    summary?: string,
    endedAt: number = Date.now(),
  ): void {
    this.sqlite.db
      .prepare(
        `UPDATE job_runs SET status = 'succeeded', ended_at = ?,
           result_summary = ?
         WHERE id = ?`,
      )
      .run(endedAt, summary ?? null, id);
  }

  markFailed(
    id: RunId,
    errorMessage: string,
    endedAt: number = Date.now(),
    missingOutputs?: string[],
    resultSummary?: string,
  ): void {
    this.sqlite.db
      .prepare(
        `UPDATE job_runs SET status = 'failed', ended_at = ?,
           error_message = ?, missing_outputs = ?, result_summary = ?
         WHERE id = ?`,
      )
      .run(
        endedAt,
        errorMessage,
        missingOutputs ? JSON.stringify(missingOutputs) : null,
        resultSummary ?? null,
        id,
      );
  }

  markSkipped(
    id: RunId,
    reason: string | undefined,
    endedAt: number = Date.now(),
    cancelSource?: JobRun['cancelSource'],
  ): void {
    this.sqlite.db
      .prepare(
        `UPDATE job_runs SET status = 'skipped', ended_at = ?,
           result_summary = ?, cancel_source = ?
         WHERE id = ?`,
      )
      .run(endedAt, reason ?? null, cancelSource ?? null, id);
  }

  setTerminalFacts(
    id: RunId,
    subtype: string | null,
    numTurns: number | null,
    stopReason: string | null,
  ): void {
    this.sqlite.db
      .prepare(
        'UPDATE job_runs SET terminal_subtype = ?, num_turns = ?, stop_reason = ? WHERE id = ?',
      )
      .run(subtype, numTurns, stopReason, id);
  }

  setSessionId(id: RunId, sessionId: string): void {
    this.sqlite.db
      .prepare(
        `UPDATE job_runs SET session_id = ?
         WHERE id = ? AND session_id IS NULL`,
      )
      .run(sessionId, id);
  }

  setToolTrace(id: RunId, trace: string | null): void {
    this.sqlite.db
      .prepare('UPDATE job_runs SET tool_trace = ? WHERE id = ?')
      .run(trace, id);
  }

  list(jobId: JobId, opts?: { limit?: number; offset?: number }): JobRun[] {
    const limit = opts?.limit ?? 50;
    const offset = opts?.offset ?? 0;
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM job_runs
         WHERE job_id = ?
         ORDER BY scheduled_for DESC
         LIMIT ? OFFSET ?`,
      )
      .all(jobId, limit, offset) as JobRunRow[];
    if (limit === 1) {
      return rows.map((row) => mapRunRow(row, this.logger));
    }
    let remainingTraceChars = LIST_TRACE_CHAR_BUDGET;
    return rows.map((row) => {
      if (!row.tool_trace) {
        return mapRunRow(row, this.logger, false);
      }
      if (remainingTraceChars <= 0) {
        return {
          ...mapRunRow(row, this.logger, false),
          toolTraceTruncated: true,
        };
      }
      if (row.tool_trace.length <= remainingTraceChars) {
        remainingTraceChars -= row.tool_trace.length;
        return mapRunRow(row, this.logger, true);
      }
      const run = mapRunRow(row, this.logger, true);
      const bounded = boundTraceToBudget(run.toolTrace, remainingTraceChars);
      remainingTraceChars = 0;
      const truncated = Boolean(
        run.toolTrace && run.toolTrace.length > (bounded?.length ?? 0),
      );
      return {
        ...run,
        toolTrace: bounded,
        ...(truncated ? { toolTraceTruncated: true } : {}),
      };
    });
  }

  get(id: RunId): JobRun | null {
    const row = this.sqlite.db
      .prepare('SELECT * FROM job_runs WHERE id = ?')
      .get(id) as JobRunRow | undefined;
    return row ? mapRunRow(row, this.logger) : null;
  }

  latestForJob(jobId: JobId): JobRun | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT * FROM job_runs WHERE job_id = ?
         ORDER BY scheduled_for DESC LIMIT 1`,
      )
      .get(jobId) as JobRunRow | undefined;
    return row ? mapRunRow(row, this.logger) : null;
  }
}

function boundTraceToBudget(
  trace: CronToolTraceEntry[] | null | undefined,
  budget: number,
): CronToolTraceEntry[] | null {
  if (!trace || trace.length === 0 || budget <= 0) return null;
  let start = trace.length;
  let total = 2; // "[]"
  for (let i = trace.length - 1; i >= 0; i -= 1) {
    const entryLen =
      JSON.stringify(trace[i]).length + (start < trace.length ? 1 : 0);
    if (total + entryLen > budget) break;
    total += entryLen;
    start = i;
  }
  return start < trace.length ? trace.slice(start) : null;
}

function mapRunRow(
  row: JobRunRow,
  logger: Logger,
  includeToolTrace = true,
): JobRun {
  return {
    // `id` is always minted by `tryClaim` via `ulid()`, so it is validated.
    // `job_id` is NOT: system jobs are upserted with deterministic handles
    // (`@ptah/skills-drain-frequent`, `@ptah/daily-backup`) that are not
    // ULIDs, exactly as `IJobStore.upsert` documents and `JobStore.mapRow`
    // reads them back. Validating here made every read of a system job's run
    // history throw instead of returning rows.
    id: RunId.from(row.id),
    jobId: row.job_id as unknown as JobId,
    scheduledFor: row.scheduled_for,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status,
    resultSummary: row.result_summary,
    errorMessage: row.error_message,
    terminalSubtype: row.terminal_subtype ?? null,
    numTurns: row.num_turns ?? null,
    stopReason: row.stop_reason ?? null,
    cancelSource: row.cancel_source ?? null,
    missingOutputs: readOutputJson(
      row.missing_outputs,
      missingOutputsSchema,
      () =>
        logger.warn('[cron-scheduler] invalid stored output JSON', {
          column: 'missing_outputs',
        }),
    ),
    toolTrace: includeToolTrace
      ? readOutputJson(row.tool_trace, toolTraceSchema, () =>
          logger.warn('[cron-scheduler] invalid stored output JSON', {
            column: 'tool_trace',
          }),
        )
      : null,
    sessionId: row.session_id ?? null,
  };
}
