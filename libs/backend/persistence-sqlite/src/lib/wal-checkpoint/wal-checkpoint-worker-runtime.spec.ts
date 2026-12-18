import {
  mkdtempSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  runWalCheckpoint,
  type CheckpointDatabase,
} from './wal-checkpoint-worker-runtime';

class RecordingDatabase implements CheckpointDatabase {
  readonly pragmas: string[] = [];
  closed = false;
  constructor(private readonly checkpointRows: unknown) {}
  pragma(source: string): unknown {
    this.pragmas.push(source);
    if (source === 'wal_checkpoint(PASSIVE)') {
      if (this.checkpointRows instanceof Error) throw this.checkpointRows;
      return this.checkpointRows;
    }
    if (source === 'wal_checkpoint(TRUNCATE)') {
      return [{ busy: 0, log: 0, checkpointed: 0 }];
    }
    return [];
  }
  close(): void {
    this.closed = true;
  }
}

const request = { type: 'checkpoint', requestId: 7, dbPath: '' };
const limit = 64 * 1024 * 1024;

describe('runWalCheckpoint', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'ptah-wal-size-'));
    request.dbPath = join(directory, 'ptah.sqlite');
    writeFileSync(request.dbPath + '-wal', '');
    truncateSync(request.dbPath + '-wal', limit);
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('keeps a small WAL PASSIVE without consuming the throttle', () => {
    const db = new RecordingDatabase([{ busy: 0, log: 0, checkpointed: 0 }]);
    const throttle = { nextAttemptAt: 0 };
    truncateSync(request.dbPath + '-wal', limit - 1);
    runWalCheckpoint(request, () => db, Date.now, throttle);
    expect(db.pragmas).not.toContain('wal_checkpoint(TRUNCATE)');
    expect(throttle.nextAttemptAt).toBe(0);
  });

  it.each([false, true])(
    'preserves TRUNCATE failure when restore fails=%s',
    (restoreFails) => {
      const db = new RecordingDatabase([{ busy: 0, log: 0, checkpointed: 0 }]);
      const pragma = db.pragma.bind(db);
      db.pragma = (source) => {
        const result = pragma(source);
        if (source === 'wal_checkpoint(TRUNCATE)')
          throw new Error('truncate failed');
        if (
          restoreFails &&
          source === 'busy_timeout = 1000' &&
          db.pragmas.length > 1
        ) {
          throw new Error('restore failed');
        }
        return result;
      };
      expect(runWalCheckpoint(request, () => db)).toEqual({
        type: 'checkpoint-error',
        requestId: 7,
        message: 'truncate failed',
      });
      expect(db.pragmas.slice(-2)).toEqual([
        'wal_checkpoint(TRUNCATE)',
        'busy_timeout = 1000',
      ]);
      expect(db.closed).toBe(true);
    },
  );

  it('runs a PASSIVE checkpoint on a fresh connection and closes it', () => {
    const db = new RecordingDatabase([
      { busy: 0, log: 120, checkpointed: 120 },
    ]);
    const opened: string[] = [];
    let clock = 100;

    const reply = runWalCheckpoint(
      request,
      (dbPath) => {
        opened.push(dbPath);
        return db;
      },
      () => (clock += 25),
    );

    expect(opened).toEqual([request.dbPath]);
    expect(db.pragmas).toEqual([
      'busy_timeout = 1000',
      'journal_size_limit = 67108864',
      'wal_checkpoint(PASSIVE)',
      'busy_timeout = 50',
      'wal_checkpoint(TRUNCATE)',
      'busy_timeout = 1000',
    ]);
    expect(db.closed).toBe(true);
    expect(reply).toEqual({
      type: 'checkpoint-result',
      requestId: 7,
      busy: false,
      walFrames: 120,
      checkpointedFrames: 120,
      durationMs: 25,
      truncate: { busy: false, log: 0, checkpointed: 0, durationMs: 25 },
    });
  });

  it('backs off while a reader pins the WAL and truncates on a later poll', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-wal-'));
    const dbPath = join(dir, 'test.sqlite');
    const reader = new DatabaseSync(dbPath);
    const throttle = { nextAttemptAt: 0 };
    const poll = (time: number) =>
      runWalCheckpoint(
        { ...request, dbPath },
        (file) => {
          const db = new DatabaseSync(file);
          return {
            pragma: (source) => db.prepare(`PRAGMA ${source}`).all(),
            close: () => db.close(),
          };
        },
        () => time,
        throttle,
      );
    try {
      reader.exec(
        'PRAGMA journal_mode=WAL; CREATE TABLE t(x); BEGIN; SELECT * FROM t',
      );
      // Simulate preallocated space beyond the active frames.
      truncateSync(dbPath + '-wal', limit);
      expect(poll(300)).toMatchObject({
        busy: false,
        truncate: { busy: true },
      });
      reader.exec('COMMIT');
      expect(poll(30_000)).toMatchObject({ truncate: undefined });
      expect(statSync(dbPath + '-wal').size).toBeGreaterThan(0);
      expect(poll(300_000)).toMatchObject({ truncate: { busy: false } });
      expect(statSync(dbPath + '-wal').size).toBe(0);
    } finally {
      reader.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { busy: 0, log: 100, checkpointed: 40 },
    { busy: 1, log: 100, checkpointed: 100 },
    { busy: 0, log: -1, checkpointed: -1 },
  ])('skips truncation for an ineligible PASSIVE result %j', (row) => {
    const db = new RecordingDatabase([row]);
    runWalCheckpoint(request, () => db);
    expect(db.pragmas).not.toContain('wal_checkpoint(TRUNCATE)');
  });

  it('reports busy and a partial checkpoint as SQLite returned them', () => {
    const db = new RecordingDatabase([{ busy: 1, log: 300, checkpointed: 40 }]);
    const reply = runWalCheckpoint(request, () => db);
    expect(reply).toEqual(
      expect.objectContaining({
        busy: true,
        walFrames: 300,
        checkpointedFrames: 40,
      }),
    );
  });

  it('answers a checkpoint error with the message and still closes', () => {
    const db = new RecordingDatabase(new Error('SQLITE_IOERR'));
    const reply = runWalCheckpoint(request, () => db);
    expect(reply).toEqual({
      type: 'checkpoint-error',
      requestId: 7,
      message: 'SQLITE_IOERR',
    });
    expect(db.closed).toBe(true);
  });

  it('answers an open failure without a connection to close', () => {
    const reply = runWalCheckpoint(request, () => {
      throw new Error('SQLITE_CANTOPEN');
    });
    expect(reply).toEqual({
      type: 'checkpoint-error',
      requestId: 7,
      message: 'SQLITE_CANTOPEN',
    });
  });

  it('rejects an unexpected pragma result shape', () => {
    const db = new RecordingDatabase([{ busy: 'no' }]);
    const reply = runWalCheckpoint(request, () => db);
    expect(reply.type).toBe('checkpoint-error');
    expect(db.closed).toBe(true);
  });

  it('answers an invalid request with requestId -1 and opens nothing', () => {
    const open = jest.fn();
    const reply = runWalCheckpoint({ type: 'checkpoint', dbPath: '' }, open);
    expect(reply).toEqual(
      expect.objectContaining({ type: 'checkpoint-error', requestId: -1 }),
    );
    expect(open).not.toHaveBeenCalled();
  });
});
