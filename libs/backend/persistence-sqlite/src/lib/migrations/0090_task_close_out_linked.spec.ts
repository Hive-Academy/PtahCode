import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './index';
import { sql } from './0090_task_close_out_linked';

it('registers version 90 immediately after version 89', () => {
  const entries = MIGRATIONS.filter((migration) => migration.version === 90);
  expect(entries).toEqual([
    { version: 90, name: '0090_task_close_out_linked', sql },
  ]);
  expect(MIGRATIONS[MIGRATIONS.indexOf(entries[0]) - 1]?.version).toBe(89);
});

it('defaults every existing close-out run to linked = 1', () => {
  const position = MIGRATIONS.findIndex((m) => m.version === 90);
  const db = new DatabaseSync(':memory:');
  try {
    for (const migration of MIGRATIONS.slice(0, position)) {
      if (migration.sql) db.exec(migration.sql);
    }
    db.exec(`INSERT INTO task_close_out_runs
      (run_id, repo_id, task_id, pr_number, pr_url, main_root,
       worktree_path, branch, created_at, updated_at)
      VALUES ('run', 'repo', 'task', 1, 'https://example.test/pr/1', '/repo',
       '/repo/task', 'task', 10, 20)`);

    db.exec(sql);

    expect(
      db.prepare('SELECT run_id, linked FROM task_close_out_runs').get(),
    ).toEqual({ run_id: 'run', linked: 1 });
    expect(
      db
        .prepare(
          `SELECT type, "notnull" AS required, dflt_value AS default_value
           FROM pragma_table_info('task_close_out_runs') WHERE name = 'linked'`,
        )
        .all(),
    ).toEqual([{ type: 'INTEGER', required: 1, default_value: '1' }]);
  } finally {
    db.close();
  }
});
