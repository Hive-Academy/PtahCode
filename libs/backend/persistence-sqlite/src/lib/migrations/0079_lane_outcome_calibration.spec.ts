import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { sql } from './0079_lane_outcome_calibration';
import { MIGRATIONS } from './index';

it('adds nullable calibration columns and preserves the pre-0079 row', () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 78)) {
      if (migration.sql) db.exec(migration.sql);
    }
    db.exec(`INSERT INTO lane_outcome_records
      (run_id, executor_kind, lane_id, agent_id, model, verdict, ended_at, created_at, updated_at)
      VALUES ('old', 'cli', 'lane', 'agent', 'model', 'delivered', 1, 1, 1)`);
    const select = db.prepare("SELECT * FROM lane_outcome_records WHERE run_id = 'old'");
    const previous = select.get();
    const info = db.prepare('PRAGMA table_info(lane_outcome_records)');
    const initialColumns = info.all();
    expect(MIGRATIONS[MIGRATIONS.findIndex((entry) => entry.version === 78) + 1])
      .toEqual({ version: 79, name: '0079_lane_outcome_calibration', sql });
    db.exec(sql);
    const added = {
      calibration_task_type: null,
      calibration_depth: null,
      proposal_task_type: null,
      proposal_depth: null,
    };
    expect(info.all()).toEqual([
      ...initialColumns,
      ...Object.keys(added).map((name) =>
        expect.objectContaining({ name, type: 'TEXT', notnull: 0, dflt_value: null })),
      expect.objectContaining({ name: 'calibration_proposal_confidence', type: 'REAL', notnull: 0, dflt_value: null }),
    ]);
    expect(select.get()).toEqual({ ...previous, ...added, calibration_proposal_confidence: null });
  } finally {
    db.close();
  }
});
