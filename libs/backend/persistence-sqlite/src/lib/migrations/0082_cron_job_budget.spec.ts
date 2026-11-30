import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './index';
import { sql } from './0082_cron_job_budget';

it('preserves existing scheduled jobs with nullable budget/provider columns', () => {
  const position = MIGRATIONS.findIndex((m) => m.version === 82);
  expect(MIGRATIONS[position]).toEqual({
    version: 82,
    name: '0082_cron_job_budget',
    sql,
  });
  const db = new DatabaseSync(':memory:');
  try {
    for (const migration of MIGRATIONS.slice(0, position)) {
      if (migration.sql) db.exec(migration.sql);
    }
    db.exec(`INSERT INTO scheduled_jobs (id,name,cron_expr,prompt,created_at,updated_at)
      VALUES ('job','n','* * * * *','p',0,0)`);
    db.exec(sql);
    expect(
      db.prepare('SELECT id, name, prompt FROM scheduled_jobs').get(),
    ).toEqual({ id: 'job', name: 'n', prompt: 'p' });
    expect(
      db
        .prepare('SELECT max_turns, provider_id, model FROM scheduled_jobs')
        .get(),
    ).toEqual({ max_turns: null, provider_id: null, model: null });
  } finally {
    db.close();
  }
});
