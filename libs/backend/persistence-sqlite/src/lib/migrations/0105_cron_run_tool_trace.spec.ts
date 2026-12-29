import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './index';
import { sql } from './0105_cron_run_tool_trace';

it('preserves existing cron runs with a nullable tool trace', () => {
  const position = MIGRATIONS.findIndex((m) => m.version === 105);
  expect(MIGRATIONS[position]).toEqual({
    version: 105,
    name: '0105_cron_run_tool_trace',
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
