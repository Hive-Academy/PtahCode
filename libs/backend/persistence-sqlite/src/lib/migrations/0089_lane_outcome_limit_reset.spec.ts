import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { sql } from './0089_lane_outcome_limit_reset';
import { MIGRATIONS } from './index';

it('adds nullable limit window/reset columns and preserves the pre-0089 row', () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 88)) {
      if (migration.sql) db.exec(migration.sql);
    }
    db.exec(`INSERT INTO lane_outcome_records
      (run_id, executor_kind, lane_id, agent_id, model, verdict, ended_at, created_at, updated_at)
      VALUES ('old', 'cli', 'lane', 'agent', 'model', 'delivered', 1, 1, 1)`);
    const select = db.prepare("SELECT * FROM lane_outcome_records WHERE run_id = 'old'");
    const previous = select.get();
    const info = db.prepare('PRAGMA table_info(lane_outcome_records)');
    const initialColumns = info.all();
    expect(MIGRATIONS[MIGRATIONS.findIndex((entry) => entry.version === 88) + 1])
      .toEqual({ version: 89, name: '0089_lane_outcome_limit_reset', sql });
    db.exec(sql);
    expect(info.all()).toEqual([
      ...initialColumns,
      expect.objectContaining({ name: 'limit_window_kind', type: 'TEXT', notnull: 0, dflt_value: null }),
      expect.objectContaining({ name: 'limit_reset_at', type: 'INTEGER', notnull: 0, dflt_value: null }),
    ]);
    expect(select.get()).toEqual({ ...previous, limit_window_kind: null, limit_reset_at: null });
  } finally {
    db.close();
  }
});
