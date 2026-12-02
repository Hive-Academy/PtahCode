import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './index';
import { sql as createLaneOutcomeRecords } from './0054_lane_outcome_records';
import { sql } from './0085_lane_outcome_route_identity';

it('registers 0085 and preserves existing rows with null route identity', () => {
  expect(MIGRATIONS.find(({ version }) => version === 85)).toEqual({
    version: 85,
    name: '0085_lane_outcome_route_identity',
    sql,
  });
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(createLaneOutcomeRecords);
    db.exec(`INSERT INTO lane_outcome_records
      (run_id, executor_kind, lane_id, agent_id, family, model, verdict,
       ended_at, created_at, updated_at)
      VALUES ('before', 'cli', 'codex', 'old', 'codex', 'model', 'delivered', 1, 1, 1)`);
    db.exec(sql);
    const columns = db.prepare('PRAGMA table_info(lane_outcome_records)').all();
    for (const name of ['route_id', 'phase_id']) {
      expect(columns).toContainEqual(expect.objectContaining({ name, type: 'TEXT', notnull: 0 }));
    }
    expect(db.prepare('SELECT run_id, routing_source, route_id, phase_id FROM lane_outcome_records').get())
      .toEqual({ run_id: 'before', routing_source: 'not-routed', route_id: null, phase_id: null });
  } finally {
    db.close();
  }
});
