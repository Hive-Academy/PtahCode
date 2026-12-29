import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { sql } from './0103_lane_outcome_run_facts';
import { MIGRATIONS } from './index';

it('adds nullable run and PR fact columns and preserves the pre-0103 row', () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 102)) {
      if (migration.sql) db.exec(migration.sql);
    }
    db.exec(`INSERT INTO lane_outcome_records
      (run_id, executor_kind, lane_id, agent_id, model, verdict, ended_at, created_at, updated_at)
      VALUES ('old', 'cli', 'lane', 'agent', 'model', 'delivered', 1, 1, 1)`);
    const select = db.prepare("SELECT * FROM lane_outcome_records WHERE run_id = 'old'");
    const previous = select.get();
    const info = db.prepare('PRAGMA table_info(lane_outcome_records)');
    const initialColumns = info.all();
    expect(MIGRATIONS[MIGRATIONS.findIndex((entry) => entry.version === 102) + 1])
      .toEqual({ version: 103, name: '0103_lane_outcome_run_facts', sql });
    db.exec(sql);
    const additions = [
      ['host_version', 'TEXT'],
      ['decision_snapshot_json', 'TEXT'],
      ['phase_kind_origin', 'TEXT'],
      ['machine_capabilities_json', 'TEXT'],
      ['machine_capabilities_origin', 'TEXT'],
      ['planned_tokens', 'INTEGER'],
      ['planned_tokens_origin', 'TEXT'],
      ['user_verified_pin', 'INTEGER'],
      ['overlapped', 'INTEGER'],
      ['base_commit', 'TEXT'],
      ['head_sha', 'TEXT'],
      ['skills_delivered_json', 'TEXT'],
      ['skill_delivery', 'TEXT'],
      ['pr_key', 'TEXT'],
      ['first_ci_commit', 'TEXT'],
      ['first_ci_result', 'TEXT'],
      ['first_ci_started_at', 'INTEGER'],
      ['first_ci_completed_at', 'INTEGER'],
      ['first_ci_contradicted_at', 'INTEGER'],
      ['unclaimed_share', 'REAL'],
      ['files_changed', 'INTEGER'],
      ['lines_changed', 'INTEGER'],
      ['rework', 'INTEGER'],
    ] as const;
    expect(info.all()).toEqual([
      ...initialColumns,
      ...additions.map(([name, type]) =>
        expect.objectContaining({ name, type, notnull: 0, dflt_value: null }),
      ),
    ]);
    expect(select.get()).toEqual({
      ...previous,
      ...Object.fromEntries(additions.map(([name]) => [name, null])),
    });
  } finally {
    db.close();
  }
});
