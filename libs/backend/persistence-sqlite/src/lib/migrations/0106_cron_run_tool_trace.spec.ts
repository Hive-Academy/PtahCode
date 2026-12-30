import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { MIGRATIONS } from './index';
import { sql } from './0106_cron_run_tool_trace';

it('preserves existing cron runs with a nullable tool trace', () => {
  const position = MIGRATIONS.findIndex((m) => m.version === 106);
  expect(MIGRATIONS[position]).toEqual({
    version: 106,
    name: '0106_cron_run_tool_trace',
    sql,
  });
  const db = new DatabaseSync(':memory:');
  try {
    for (const migration of MIGRATIONS.slice(0, position)) {
      if (migration.sql) db.exec(migration.sql);
    }
    db.exec(`INSERT INTO scheduled_jobs (id,name,cron_expr,prompt,created_at,updated_at)
      VALUES ('job','n','* * * * *','p',0,0);
      INSERT INTO job_runs (id,job_id,scheduled_for,status) VALUES ('run','job',0,'pending')`);
    db.exec(sql);
    expect(db.prepare('SELECT * FROM job_runs').get()).toMatchObject({
      id: 'run',
      job_id: 'job',
      status: 'pending',
      tool_trace: null,
    });
  } finally {
    db.close();
  }
});

// The runner's own migrations call `db.pragma`, so this case needs the
// better-sqlite3 driver the app uses. It is skipped where that binary is absent.
let Driver: (new (file: string) => SqliteDatabase) | undefined;
try {
  Driver = require('better-sqlite3');
  new (Driver as NonNullable<typeof Driver>)(':memory:').close();
} catch {
  Driver = undefined;
}
const itWithDriver = Driver ? it : it.skip;

// 0108 landed before 0106. A database that already recorded 0108 must still
// get this one.
itWithDriver(
  'applies 0106 to a populated database that already recorded 0108',
  async () => {
    const bundle = MIGRATIONS.filter((m) => m.version <= 108);
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const db = new (Driver as NonNullable<typeof Driver>)(':memory:');
    try {
      const runner = new SqliteMigrationRunner(db, logger);
      const options = { vecExtensionLoaded: false };
      // The database ran the bundle that had 0108 and not yet 0106.
      const before = await runner.applyAll(
        bundle.filter((m) => m.version !== 106),
        options,
      );
      expect(before.finalVersion).toBe(108);
      db.exec(`INSERT INTO scheduled_jobs (id,name,cron_expr,prompt,created_at,updated_at)
      VALUES ('job','n','* * * * *','p',0,0);
      INSERT INTO job_runs (id,job_id,scheduled_for,status) VALUES ('run','job',0,'pending')`);
      const result = await runner.applyAll(bundle, options);
      expect(result.appliedVersions).toEqual([106]);
      expect(result.finalVersion).toBe(108);
      // The late 0106 must not move user_version back down from 108.
      expect(db.pragma('user_version', { simple: true })).toBe(108);
      expect(
        db.prepare('SELECT status, tool_trace FROM job_runs').get(),
      ).toMatchObject({ status: 'pending', tool_trace: null });
      expect((await runner.applyAll(bundle, options)).appliedVersions).toEqual(
        [],
      );
    } finally {
      db.close();
    }
  },
);
