/**
 * RunStore.tryClaim — the at-most-once slot claim, pinned across the move of
 * `isUniqueConstraintError` into `@ptah-extension/persistence-sqlite`
 * (TASK_2026_180 B0.1).
 *
 * The predicate is now imported rather than declared here, and that import is
 * exactly the kind of change nothing else would notice: `tryClaim` still
 * compiles, still inserts, and only misbehaves in the one branch that fires
 * when two runners race for the same slot. So this file asserts the branch
 * directly — a UNIQUE violation becomes `SlotAlreadyClaimedError`, and every
 * other SQLite error keeps propagating untouched. If a future edit widened the
 * predicate, the second test is what fails.
 *
 * A map-backed fake stands in for better-sqlite3, which this repo rebuilds
 * against Electron's ABI and therefore cannot load in the Jest runner — the
 * same reason `job.store.spec.ts` fakes it.
 */
import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '@ptah-extension/persistence-sqlite';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import { JobId } from '@ptah-extension/shared';
import {
  LIST_TRACE_CHAR_BUDGET,
  RunStore,
  SlotAlreadyClaimedError,
} from './run.store';

const JOB_ID = JobId.from('01ARZ3NDEKTSV4RRFFQ69G5FAV');

/** better-sqlite3's error surface for the two cases tryClaim distinguishes. */
function sqliteError(code: string): Error {
  return Object.assign(new Error(`sqlite failure: ${code}`), { code });
}

class FakeJobRunsDatabase {
  /** Keyed `${job_id}:${scheduled_for}` — the UNIQUE(job_id, scheduled_for). */
  private readonly slots = new Set<string>();
  /** Inserted rows, so the SELECT paths can be exercised. */
  private readonly rows: Record<string, unknown>[] = [];
  /** When set, the next INSERT throws this instead of succeeding. */
  private nextInsertError: Error | null = null;

  failNextInsertWith(error: Error): void {
    this.nextInsertError = error;
  }

  get slotCount(): number {
    return this.slots.size;
  }

  prepare = (sql: string) => {
    const slots = this.slots;
    const rows = this.rows;
    const takeError = (): Error | null => {
      const error = this.nextInsertError;
      this.nextInsertError = null;
      return error;
    };

    if (/INSERT INTO job_runs/i.test(sql)) {
      return {
        run: (...params: unknown[]) => {
          const error = takeError();
          if (error) throw error;
          const [id, jobId, scheduledFor] = params as [string, string, number];
          const key = `${jobId}:${scheduledFor}`;
          if (slots.has(key)) {
            throw sqliteError('SQLITE_CONSTRAINT_UNIQUE');
          }
          slots.add(key);
          rows.push({
            id,
            job_id: jobId,
            scheduled_for: scheduledFor,
            started_at: null,
            ended_at: null,
            status: 'pending',
            result_summary: null,
            error_message: null,
            session_id: null,
            tool_trace: null,
          });
          return { changes: 1, lastInsertRowid: 0 };
        },
        get: () => undefined,
        all: () => [],
        iterate: () => [][Symbol.iterator](),
      };
    }

    // markFailed — writes error_message, missing_outputs, result_summary.
    if (/UPDATE job_runs SET status = 'failed'/i.test(sql)) {
      return {
        run: (...params: unknown[]) => {
          const [endedAt, errorMessage, missingOutputs, resultSummary, id] =
            params;
          const row = rows.find((candidate) => candidate.id === id);
          if (!row) return { changes: 0, lastInsertRowid: 0 };
          row.status = 'failed';
          row.ended_at = endedAt;
          row.error_message = errorMessage;
          row.missing_outputs = missingOutputs;
          row.result_summary = resultSummary;
          return { changes: 1, lastInsertRowid: 0 };
        },
        get: () => undefined,
        all: () => [],
        iterate: () => [][Symbol.iterator](),
      };
    }

    // setSessionId — `WHERE id = ? AND session_id IS NULL`, so only the first
    // write for a run lands.
    if (/UPDATE job_runs SET session_id/i.test(sql)) {
      const writeOnce = /session_id IS NULL/i.test(sql);
      return {
        run: (...params: unknown[]) => {
          const [sessionId, id] = params;
          const row = rows.find(
            (candidate) =>
              candidate.id === id &&
              (!writeOnce || candidate.session_id === null),
          );
          if (!row) return { changes: 0, lastInsertRowid: 0 };
          row.session_id = sessionId;
          return { changes: 1, lastInsertRowid: 0 };
        },
        get: () => undefined,
        all: () => [],
        iterate: () => [][Symbol.iterator](),
      };
    }

    // setToolTrace — the bounded tool record, written once when the stream ends.
    if (/UPDATE job_runs SET tool_trace/i.test(sql)) {
      return {
        run: (...params: unknown[]) => {
          const [trace, id] = params;
          const row = rows.find((candidate) => candidate.id === id);
          if (!row) return { changes: 0, lastInsertRowid: 0 };
          row.tool_trace = trace;
          return { changes: 1, lastInsertRowid: 0 };
        },
        get: () => undefined,
        all: () => [],
        iterate: () => [][Symbol.iterator](),
      };
    }

    if (/SELECT \* FROM job_runs/i.test(sql)) {
      const forJob = (jobId: unknown) =>
        rows.filter((row) => row.job_id === jobId);
      return {
        run: () => ({ changes: 0, lastInsertRowid: 0 }),
        get: (...params: unknown[]) => forJob(params[0])[0],
        all: (...params: unknown[]) => forJob(params[0]),
        iterate: () => [][Symbol.iterator](),
      };
    }

    return {
      run: () => ({ changes: 0, lastInsertRowid: 0 }),
      get: () => undefined,
      all: () => [],
      iterate: () => [][Symbol.iterator](),
    };
  };

  exec() {
    return undefined;
  }
  pragma() {
    return [];
  }
  close() {
    return undefined;
  }
  get open() {
    return true;
  }
  get inTransaction() {
    return false;
  }
  transaction<T extends (...args: unknown[]) => unknown>(fn: T): T {
    return fn;
  }
}

function buildStore() {
  const fakeDb = new FakeJobRunsDatabase();
  const connection = { db: fakeDb } as unknown as SqliteConnectionService;
  const logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  } as unknown as Logger;
  return { store: new RunStore(connection, logger), fakeDb };
}

describe('RunStore.tryClaim', () => {
  it('claims a free slot and returns a pending run', () => {
    const { store, fakeDb } = buildStore();

    const run = store.tryClaim(JOB_ID, 1_770_000_000_000);

    expect(run.jobId).toBe(JOB_ID);
    expect(run.scheduledFor).toBe(1_770_000_000_000);
    expect(run.status).toBe('pending');
    expect(run.startedAt).toBeNull();
    expect(run.endedAt).toBeNull();
    expect(fakeDb.slotCount).toBe(1);
  });

  it('turns a UNIQUE violation into SlotAlreadyClaimedError', () => {
    const { store } = buildStore();
    store.tryClaim(JOB_ID, 1_770_000_000_000);

    // Second runner, same slot. This is the branch that routes through the
    // relocated `isUniqueConstraintError`.
    expect(() => store.tryClaim(JOB_ID, 1_770_000_000_000)).toThrow(
      SlotAlreadyClaimedError,
    );
  });

  it('claims independently per scheduled_for', () => {
    const { store, fakeDb } = buildStore();

    store.tryClaim(JOB_ID, 1_770_000_000_000);
    expect(() => store.tryClaim(JOB_ID, 1_770_000_060_000)).not.toThrow();
    expect(fakeDb.slotCount).toBe(2);
  });

  it('propagates every other SQLite error unchanged', () => {
    // A widened predicate would convert these into "another runner won" and
    // silently drop real failures on the floor.
    for (const code of [
      'SQLITE_BUSY',
      'SQLITE_CONSTRAINT',
      'SQLITE_CONSTRAINT_NOTNULL',
      'SQLITE_CONSTRAINT_FOREIGNKEY',
    ]) {
      const { store, fakeDb } = buildStore();
      fakeDb.failNextInsertWith(sqliteError(code));

      let thrown: unknown;
      try {
        store.tryClaim(JOB_ID, 1_770_000_000_000);
      } catch (error: unknown) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(SlotAlreadyClaimedError);
      expect((thrown as Error).message).toBe(`sqlite failure: ${code}`);
      expect((thrown as { code?: unknown }).code).toBe(code);
    }
  });
});

/**
 * `job_runs.session_id` links a prompt run to the SDK session that executes
 * it. The stream can report the session id more than once, so the write is
 * guarded in SQL: the first id stays.
 */
describe('RunStore.setSessionId', () => {
  it('starts a new run without a session id', () => {
    const { store } = buildStore();

    const run = store.tryClaim(JOB_ID, 1_770_000_000_000);

    expect(run.sessionId).toBeNull();
    expect(store.latestForJob(JOB_ID)?.sessionId).toBeNull();
  });

  it('writes the session id and returns it on read', () => {
    const { store } = buildStore();
    const run = store.tryClaim(JOB_ID, 1_770_000_000_000);

    store.setSessionId(run.id, 'session-first');

    expect(store.latestForJob(JOB_ID)?.sessionId).toBe('session-first');
    expect(store.list(JOB_ID).map((row) => row.sessionId)).toEqual([
      'session-first',
    ]);
  });

  it('keeps the first session id when called again with another id', () => {
    const { store } = buildStore();
    const run = store.tryClaim(JOB_ID, 1_770_000_000_000);
    store.setSessionId(run.id, 'session-first');

    store.setSessionId(run.id, 'session-second');

    expect(store.latestForJob(JOB_ID)?.sessionId).toBe('session-first');
  });

  it('does not throw for an unknown run id and leaves other runs alone', () => {
    const { store } = buildStore();
    store.tryClaim(JOB_ID, 1_770_000_000_000);
    // A run id minted against another database: valid shape, no row here.
    const unknownRunId = buildStore().store.tryClaim(
      JOB_ID,
      1_770_000_000_000,
    ).id;

    expect(() => store.setSessionId(unknownRunId, 'session-x')).not.toThrow();
    expect(store.latestForJob(JOB_ID)?.sessionId).toBeNull();
  });
});

/**
 * `job_runs.tool_trace` is the bounded record of what a scheduled run did
 * (issue #1687). It is written once when the stream ends and read back as a
 * parsed list, like `missing_outputs`.
 */
describe('RunStore.setToolTrace', () => {
  it('stores the trace JSON and reads it back parsed', () => {
    const { store } = buildStore();
    const run = store.tryClaim(JOB_ID, 1_770_000_000_000);

    store.setToolTrace(
      run.id,
      JSON.stringify([
        { tool: 'Bash', toolUseId: 'tu-1', result: 'denied', isError: true },
      ]),
    );

    expect(store.latestForJob(JOB_ID)?.toolTrace).toEqual([
      { tool: 'Bash', toolUseId: 'tu-1', result: 'denied', isError: true },
    ]);
  });

  it('reads a malformed trace as absent', () => {
    const { store } = buildStore();
    const run = store.tryClaim(JOB_ID, 1_770_000_000_000);
    // The fake database writes whatever it is given; the reader validates.
    store.setToolTrace(run.id, 'not json');

    expect(store.latestForJob(JOB_ID)?.toolTrace).toBeNull();
  });
});

/**
 * System jobs are upserted with deterministic handles rather than ULIDs
 * (`IJobStore.upsert`), so `job_runs.job_id` is NOT a ULID for any of them.
 * Row mapping used to push it through `JobId.from`, which made every read of a
 * skills-drain run history throw `Invalid JobId format` and surfaced in the UI
 * as "skillSynthesis:queue failed".
 */
describe('RunStore reads runs of system jobs', () => {
  const SYSTEM_JOB_ID = '@ptah/skills-drain-frequent' as unknown as JobId;

  it('lists runs whose job_id is a non-ULID system handle', () => {
    const { store } = buildStore();
    store.tryClaim(SYSTEM_JOB_ID, 1_770_000_000_000);

    const runs = store.list(SYSTEM_JOB_ID);

    expect(runs).toHaveLength(1);
    expect(runs[0].jobId).toBe('@ptah/skills-drain-frequent');
    expect(runs[0].status).toBe('pending');
  });

  it('returns the latest run for a non-ULID system handle', () => {
    const { store } = buildStore();
    store.tryClaim(SYSTEM_JOB_ID, 1_770_000_000_000);

    expect(store.latestForJob(SYSTEM_JOB_ID)?.jobId).toBe(
      '@ptah/skills-drain-frequent',
    );
  });
});

it('round trips output metadata and warns on corrupt JSON', () => {
  const db = new DatabaseSync(':memory:');
  const logger = { debug: jest.fn(), warn: jest.fn() };
  const connection = { db } as unknown as SqliteConnectionService;
  try {
    for (const migration of MIGRATIONS.filter((m) =>
      [4, 76, 81, 106].includes(m.version),
    )) {
      if (migration.sql) db.exec(migration.sql);
    }
    db.prepare(
      `INSERT INTO scheduled_jobs (id,name,cron_expr,prompt,created_at,updated_at)
      VALUES (?,'n','* * * * *','p',0,0)`,
    ).run(JOB_ID);
    const store = new RunStore(connection, logger as unknown as Logger);
    const run = store.tryClaim(JOB_ID, 0);
    store.setTerminalFacts(run.id, 'success', 2, 'end_turn');
    store.markFailed(run.id, 'missing', 1, ['report'], 'tail of output');
    expect(store.get(run.id)).toMatchObject({
      status: 'failed',
      errorMessage: 'missing',
      terminalSubtype: 'success',
      numTurns: 2,
      stopReason: 'end_turn',
      missingOutputs: ['report'],
      resultSummary: 'tail of output',
    });
    const failedWithoutSummary = store.tryClaim(JOB_ID, 1);
    store.markFailed(failedWithoutSummary.id, 'sdk boom', 2);
    expect(store.get(failedWithoutSummary.id)).toMatchObject({
      status: 'failed',
      errorMessage: 'sdk boom',
      missingOutputs: null,
      resultSummary: null,
    });
    db.exec("UPDATE job_runs SET missing_outputs = 'invalid'");
    expect(store.latestForJob(JOB_ID)?.missingOutputs).toBeNull();
    const aborted = store.tryClaim(JOB_ID, 2);
    store.markSkipped(aborted.id, 'aborted', 3, 'runner-abort');
    expect(store.get(aborted.id)?.cancelSource).toBe('runner-abort');
    const traced = store.tryClaim(JOB_ID, 3);
    store.setToolTrace(
      traced.id,
      JSON.stringify([{ tool: 'Bash', toolUseId: 'tu-1', isError: true }]),
    );
    expect(store.get(traced.id)?.toolTrace).toEqual([
      { tool: 'Bash', toolUseId: 'tu-1', isError: true },
    ]);
    db.prepare("UPDATE job_runs SET tool_trace = 'not json' WHERE id = ?").run(
      traced.id,
    );
    expect(store.get(traced.id)?.toolTrace).toBeNull();
    expect(logger.warn).toHaveBeenCalled();
  } finally {
    db.close();
  }
});

describe('RunStore.markFailed', () => {
  it('stores resultSummary when provided and null when omitted', () => {
    const { store } = buildStore();
    const withTail = store.tryClaim(JOB_ID, 1_770_000_000_000);
    store.markFailed(
      withTail.id,
      'missing required outputs: PREP-DONE',
      1_770_000_005_000,
      ['PREP-DONE'],
      'last 500 chars of output',
    );
    const withoutTail = store.tryClaim(JOB_ID, 1_770_000_060_000);
    store.markFailed(withoutTail.id, 'handler exploded', 1_770_000_065_000);

    const rows = store.list(JOB_ID);
    expect(rows[0]).toMatchObject({
      id: withTail.id,
      status: 'failed',
      errorMessage: 'missing required outputs: PREP-DONE',
      missingOutputs: ['PREP-DONE'],
      resultSummary: 'last 500 chars of output',
    });
    expect(rows[1]).toMatchObject({
      id: withoutTail.id,
      status: 'failed',
      errorMessage: 'handler exploded',
      missingOutputs: null,
      resultSummary: null,
    });
  });
});

describe('RunStore.list trace budget', () => {
  it('bounds total toolTrace size across multi-run lists and keeps full trace for limit 1', () => {
    const db = new DatabaseSync(':memory:');
    const logger = { debug: jest.fn(), warn: jest.fn() };
    const connection = { db } as unknown as SqliteConnectionService;
    try {
      for (const migration of MIGRATIONS.filter((m) =>
        [4, 76, 81, 106].includes(m.version),
      )) {
        if (migration.sql) db.exec(migration.sql);
      }
      db.prepare(
        `INSERT INTO scheduled_jobs (id,name,cron_expr,prompt,created_at,updated_at)
        VALUES (?,'n','* * * * *','p',0,0)`,
      ).run(JOB_ID);
      const store = new RunStore(connection, logger as unknown as Logger);
      const entries = Array.from({ length: 40 }, (_, i) => ({
        tool: 'Bash',
        toolUseId: `tu-${i}`,
        input: 'a'.repeat(120),
        result: 'b'.repeat(120),
      }));
      const serialized = JSON.stringify(entries);
      expect(serialized.length).toBeGreaterThan(LIST_TRACE_CHAR_BUDGET);

      const noTrace = store.tryClaim(JOB_ID, 500);
      const older = store.tryClaim(JOB_ID, 1_000);
      store.setToolTrace(older.id, serialized);
      const newer = store.tryClaim(JOB_ID, 2_000);
      store.setToolTrace(newer.id, serialized);

      const listed = store.list(JOB_ID);
      expect(listed).toHaveLength(3);
      expect(listed[0].id).toBe(newer.id);
      const latestTrace = listed[0].toolTrace;
      expect(latestTrace).not.toBeNull();
      if (!latestTrace) throw new Error('expected bounded trace');
      expect(latestTrace.length).toBeLessThan(entries.length);
      expect(latestTrace[latestTrace.length - 1].toolUseId).toBe('tu-39');
      expect(JSON.stringify(latestTrace).length).toBeLessThanOrEqual(
        LIST_TRACE_CHAR_BUDGET,
      );
      expect(listed[0].toolTraceTruncated).toBe(true);
      expect(listed[1].toolTrace).toBeNull();
      expect(listed[1].toolTraceTruncated).toBe(true);
      expect(listed[2].id).toBe(noTrace.id);
      expect(listed[2].toolTrace).toBeNull();
      expect(listed[2].toolTraceTruncated).toBeUndefined();

      const single = store.list(JOB_ID, { limit: 1 });
      expect(single).toHaveLength(1);
      expect(single[0].toolTrace).toHaveLength(40);
      expect(single[0].toolTraceTruncated).toBeUndefined();

      const second = store.list(JOB_ID, { limit: 1, offset: 1 });
      expect(second).toHaveLength(1);
      expect(second[0].id).toBe(older.id);
      expect(second[0].toolTrace).toHaveLength(40);
      expect(second[0].toolTraceTruncated).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
