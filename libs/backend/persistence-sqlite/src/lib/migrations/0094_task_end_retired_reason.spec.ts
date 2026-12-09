import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { run } from './0094_task_end_retired_reason';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { MIGRATIONS } from './index';

/**
 * `node:sqlite` has no `pragma()`; the migration uses the better-sqlite3-shaped
 * `SqliteDatabase.pragma`. Add a minimal one: assignments run, reads return rows.
 */
function asSqlite(db: DatabaseSync): SqliteDatabase {
  const wrapper = Object.create(db) as Record<string, unknown>;
  wrapper['exec'] = db.exec.bind(db);
  wrapper['prepare'] = db.prepare.bind(db);
  wrapper['pragma'] = (pragma: string): unknown =>
    pragma.includes('=') ? db.exec(`PRAGMA ${pragma}`) : db.prepare(`PRAGMA ${pragma}`).all();
  return wrapper as unknown as SqliteDatabase;
}

function applyThrough(db: DatabaseSync, version: number): void {
  for (const migration of MIGRATIONS.filter((entry) => entry.version <= version)) {
    // 0009 (auto_vacuum) requires SqliteDatabase.pragma/dbPath; not relevant to task_end schema.
    if (migration.version === 9) continue;
    if (migration.sql) db.exec(migration.sql);
    if (migration.run) migration.run(asSqlite(db));
  }
}

function insertTransitionAndRun(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO task_end_transitions (
      transition_id, repo_id, task_id, episode, from_status, to_status,
      source, seen_root, observed_at, no_run_reason
    ) VALUES (
      'tr-1', 'repo-1', 'TASK_2026_001', 1, 'in_review', 'done',
      'write', '/repo', 100, NULL
    );
    INSERT INTO task_end_runs (
      run_id, transition_id, repo_id, task_id, episode, source, from_status, to_status,
      seen_root, main_root, state, reason, queue_seq, settle_until,
      created_at, started_at, ended_at, updated_at
    ) VALUES (
      'run-1', 'tr-1', 'repo-1', 'TASK_2026_001', 1, 'write', 'in_review', 'done',
      '/repo', '/repo', 'completed', 'steps-terminal', 1, 100,
      100, 100, 200, 200
    );
  `);
}

describe('0094_task_end_retired_reason', () => {
  it('is registered once as version 94 with a run() body', () => {
    const entries = MIGRATIONS.filter((entry) => entry.version === 94);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual(
      expect.objectContaining({ version: 94, name: '0094_task_end_retired_reason' }),
    );
    expect(typeof entries[0].run).toBe('function');
    expect(entries[0].sql).toBeUndefined();
    const index = MIGRATIONS.findIndex((entry) => entry.version === 94);
    expect(MIGRATIONS.slice(0, index).every((entry) => entry.version < 94)).toBe(true);
  });

  it("rebuilds task_end_transitions to allow 'retired' and preserves existing rows/FK", () => {
    const db = new DatabaseSync(':memory:');
    try {
      applyThrough(db, 93);
      // Sanity: 0072 table exists with the old CHECK.
      expect(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'task_end_transitions'").get()).toBeTruthy();
      insertTransitionAndRun(db);

      run(asSqlite(db));

      // Existing transition + run preserved and still join.
      const joined = db.prepare(
        `SELECT r.run_id, r.transition_id, t.no_run_reason
         FROM task_end_runs r JOIN task_end_transitions t ON t.transition_id = r.transition_id`,
      ).get() as { run_id: string; transition_id: string; no_run_reason: string | null };
      expect(joined).toEqual({ run_id: 'run-1', transition_id: 'tr-1', no_run_reason: null });

      // 'retired' is accepted.
      expect(() =>
        db.exec(`
          INSERT INTO task_end_transitions (
            transition_id, repo_id, task_id, episode, from_status, to_status,
            source, seen_root, observed_at, no_run_reason
          ) VALUES (
            'tr-retired', 'repo-1', 'TASK_2026_002', 1, 'in_review', 'cancelled',
            'write', '/repo', 200, 'retired'
          );
        `),
      ).not.toThrow();

      // 'bogus' is still rejected.
      expect(() =>
        db.exec(`
          INSERT INTO task_end_transitions (
            transition_id, repo_id, task_id, episode, from_status, to_status,
            source, seen_root, observed_at, no_run_reason
          ) VALUES (
            'tr-bad', 'repo-1', 'TASK_2026_003', 1, 'in_review', 'cancelled',
            'write', '/repo', 300, 'bogus'
          );
        `),
      ).toThrow();

      // FK enforcement is on after migration.
      expect((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1);
      // No FK violations.
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

      // Index recreated.
      const indexes = db.prepare("PRAGMA index_list('task_end_transitions')").all() as Array<{ name: string }>;
      expect(indexes.map((i) => i.name)).toContain('idx_task_end_transitions_task_episode');
      // Finding 8: PRAGMA user_version = 94 is set atomically inside migration 0094's transaction.
      expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(94);
    } finally {
      db.close();
    }
  });

  it('N3: ledger already holds version 94 -> no rebuild, table unchanged, FK reads 1', () => {
    const db = new DatabaseSync(':memory:');
    try {
      applyThrough(db, 93);
      db.exec('PRAGMA user_version = 93');
      insertTransitionAndRun(db);
      // Pretend a peer applied it: insert ledger row and leave table as-is (old CHECK).
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(94, 1);
      const before = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'task_end_transitions'").get();

      run(asSqlite(db));

      const after = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'task_end_transitions'").get();
      expect(after).toEqual(before);
      // Old CHECK still in effect ('retired' rejected) proving no rebuild happened.
      expect(() =>
        db.exec(`
          INSERT INTO task_end_transitions (
            transition_id, repo_id, task_id, episode, from_status, to_status,
            source, seen_root, observed_at, no_run_reason
          ) VALUES ('tr-x','repo','TASK_2026_9',1,'in_review','cancelled','write','/r',1,'retired');
        `),
      ).toThrow();
      expect((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1);
    } finally {
      db.close();
    }
  });

  it('N3: stale task_end_transitions_new table present -> migration succeeds', () => {
    const db = new DatabaseSync(':memory:');
    try {
      applyThrough(db, 93);
      db.exec('PRAGMA user_version = 93');
      insertTransitionAndRun(db);
      // Simulate crashed earlier attempt leaving the temp table behind.
      db.exec(`CREATE TABLE task_end_transitions_new (junk TEXT);`);

      expect(() => run(asSqlite(db))).not.toThrow();

      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE name = 'task_end_transitions_new'").get(),
      ).toBeUndefined();
      expect((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1);
      // migrated data present
      expect(
        (db.prepare('SELECT COUNT(*) AS n FROM task_end_transitions').get() as { n: number }).n,
      ).toBe(1);
    } finally {
      db.close();
    }
  });

  it('N3: mid-body failure -> error rethrown, original table intact, no open tx, FK reads 1', () => {
    const db = new DatabaseSync(':memory:');
    try {
      applyThrough(db, 93);
      db.exec('PRAGMA user_version = 93');
      insertTransitionAndRun(db);
      const before = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'task_end_transitions'").get();
      const countBefore = (db.prepare('SELECT COUNT(*) AS n FROM task_end_transitions').get() as { n: number }).n;

      // Wrap prepare to throw when the migration tries to record its ledger row.
      const realPrepare = db.prepare.bind(db);
      const throwingDb = Object.create(db) as DatabaseSync;
      (throwingDb as unknown as { prepare: typeof db.prepare }).prepare = ((sql: string) => {
        if (sql.includes('INSERT OR REPLACE INTO schema_migrations') && sql.includes('VALUES')) {
          return {
            run: () => {
              throw new Error('forced-mid-body');
            },
            get: () => undefined,
            all: () => [],
          } as unknown as ReturnType<typeof db.prepare>;
        }
        return realPrepare(sql);
      }) as typeof db.prepare;
      // exec is used by run(); delegate.
      (throwingDb as unknown as { exec: typeof db.exec }).exec = db.exec.bind(db);

      expect(() => run(asSqlite(throwingDb))).toThrow('forced-mid-body');

      // Original table intact.
      const after = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'task_end_transitions'").get();
      expect(after).toEqual(before);
      expect((db.prepare('SELECT COUNT(*) AS n FROM task_end_transitions').get() as { n: number }).n).toBe(
        countBefore,
      );
      // No open transaction.
      // node:sqlite exposes no inTransaction; verify by being able to start one.
      expect(() => {
        db.exec('BEGIN IMMEDIATE');
        db.exec('ROLLBACK');
      }).not.toThrow();
      // FK restored.
      expect((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1);
      // user_version was rolled back (not bumped to 94).
      expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(93);
      // Temp table cleaned up by rollback of the DROP/CREATE sequence? DROP TABLE is transactional in SQLite,
      // so ROLLBACK removes task_end_transitions_new created inside the tx.
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE name = 'task_end_transitions_new'").get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
