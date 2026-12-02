import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './index';
import { sql } from './0081_cron_run_terminal_detail';

it('preserves existing cron rows with nullable terminal detail', () => {
  const position = MIGRATIONS.findIndex((m) => m.version === 81);
  expect(MIGRATIONS[position]).toEqual({
    version: 81,
    name: '0081_cron_run_terminal_detail',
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
    expect(
      db
        .prepare(
          'SELECT id, name, prompt, required_outputs FROM scheduled_jobs',
        )
        .get(),
    ).toEqual({ id: 'job', name: 'n', prompt: 'p', required_outputs: null });
    expect(db.prepare('SELECT * FROM job_runs').get()).toMatchObject({
      id: 'run',
      job_id: 'job',
      status: 'pending',
      terminal_subtype: null,
      num_turns: null,
      stop_reason: null,
      cancel_source: null,
      missing_outputs: null,
    });
  } finally {
    db.close();
  }
});
