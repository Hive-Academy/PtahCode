import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './index';
import { sql } from './0083_task_close_out_learning';

it('registers version 83 immediately after version 82', () => {
  const entries = MIGRATIONS.filter((migration) => migration.version === 83);
  expect(entries).toEqual([
    { version: 83, name: '0083_task_close_out_learning', sql },
  ]);
  expect(MIGRATIONS[MIGRATIONS.indexOf(entries[0]) - 1]?.version).toBe(82);
});

it('requeues only capped no-carrier learning failures in a version-82 database', () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const migration of MIGRATIONS) {
      if (migration.version > 82) break;
      if (migration.sql) db.exec(migration.sql);
    }

    const mergeRefColumns = db.prepare(
      `SELECT name FROM pragma_table_info('task_close_out_runs')
       WHERE name IN ('merge_commit', 'head_oid')`,
    );
    expect(mergeRefColumns.all()).toEqual([]);

    db.exec(`
      WITH fixture(run_id, pr_number) AS (
        VALUES ('at-cap', 1), ('over-cap', 2), ('under-cap', 3),
               ('different-reason', 4), ('running', 5), ('ok', 6)
      )
      INSERT INTO task_close_out_runs (
        run_id, repo_id, task_id, pr_number, pr_url, main_root,
        worktree_path, branch, created_at, updated_at
      )
      SELECT run_id, 'repo', run_id, pr_number, 'https://example.test/pr/' || pr_number,
             '/repo', '/worktrees/' || run_id, run_id, 10, 20
      FROM fixture;

      INSERT INTO task_close_out_steps (run_id, step, state, reason, attempts, updated_at)
      VALUES ('at-cap', 'learning', 'failed', 'no-carrier', 5, 30),
             ('at-cap', 'memory', 'failed', 'no-carrier', 5, 31),
             ('at-cap', 'worktree', 'failed', 'no-carrier', 5, 32),
             ('at-cap', 'branch', 'failed', 'no-carrier', 5, 33),
             ('over-cap', 'learning', 'failed', 'no-carrier', 7, 34),
             ('under-cap', 'learning', 'failed', 'no-carrier', 4, 35),
             ('different-reason', 'learning', 'failed', 'task-not-completed', 5, 36),
             ('running', 'learning', 'running', 'no-carrier', 5, 37),
             ('ok', 'learning', 'ok', 'no-carrier', 5, 38);
    `);

    const readRuns = () =>
      db.prepare('SELECT * FROM task_close_out_runs ORDER BY run_id').all();
    const readSteps = () =>
      db.prepare('SELECT * FROM task_close_out_steps ORDER BY run_id, step').all();
    const runsBefore = readRuns();
    const stepsBefore = readSteps();

    db.exec(sql);

    expect(
      db
        .prepare(
          `SELECT type, "notnull" AS required, dflt_value AS default_value
           FROM pragma_table_info('task_close_out_runs')
           WHERE name = 'identity_conflict'`,
        )
        .all(),
    ).toEqual([{ type: 'TEXT', required: 0, default_value: null }]);
    expect(
      db
        .prepare(
          `SELECT name, type, "notnull" AS required, dflt_value AS default_value
           FROM pragma_table_info('task_close_out_steps')
           WHERE name IN ('waits', 'detail') ORDER BY cid`,
        )
        .all(),
    ).toEqual([
      { name: 'waits', type: 'INTEGER', required: 1, default_value: '0' },
      { name: 'detail', type: 'TEXT', required: 0, default_value: null },
    ]);

    const runsAfter = readRuns();
    const stepsAfter = readSteps();
    expect(runsAfter).toEqual(
      runsBefore.map((run) => ({ ...run, identity_conflict: null })),
    );
    expect(stepsAfter).toEqual(
      stepsBefore.map((step) => {
        if (
          step.step === 'learning' &&
          (step.run_id === 'at-cap' || step.run_id === 'over-cap')
        ) {
          return {
            ...step,
            state: 'pending',
            reason: 'requeued-no-carrier',
            attempts: 0,
            waits: 0,
            detail: JSON.stringify({
              requeuedFrom: {
                state: 'failed',
                reason: 'no-carrier',
                attempts: step.run_id === 'at-cap' ? 5 : 7,
              },
            }),
          };
        }
        return { ...step, waits: 0, detail: null };
      }),
    );

    // The migration registry applies the ALTERs once. Replay the requeue SQL itself.
    db.exec(sql.slice(sql.indexOf('UPDATE task_close_out_steps')));
    expect(readRuns()).toEqual(runsAfter);
    expect(readSteps()).toEqual(stepsAfter);
  } finally {
    db.close();
  }
});
