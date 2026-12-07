import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { sql } from './0091_task_specs_excluded';
import { MIGRATIONS } from './index';

describe('0091_task_specs_excluded', () => {
  it('is registered once as version 91, after every earlier migration', () => {
    const entries = MIGRATIONS.filter((entry) => entry.version === 91);
    expect(entries).toEqual([{ version: 91, name: '0091_task_specs_excluded', sql }]);
    const index = MIGRATIONS.findIndex((entry) => entry.version === 91);
    expect(MIGRATIONS.slice(0, index).every((entry) => entry.version < 91)).toBe(true);
  });

  it("adds excluded_json defaulting to '[]' and keeps the pre-0091 meta row", () => {
    const db = new DatabaseSync(':memory:');
    try {
      for (const migration of MIGRATIONS.filter((entry) => entry.version < 91)) {
        if (migration.sql) db.exec(migration.sql);
      }
      db.exec(
        `INSERT INTO task_specs_scan_meta (workspace_root, excluded_count, last_full_scan_at)
         VALUES ('d:/ws', 2, 123)`,
      );
      const select = db.prepare("SELECT * FROM task_specs_scan_meta WHERE workspace_root = 'd:/ws'");
      const previous = select.get();
      db.exec(sql);
      const columns = db.prepare('PRAGMA table_info(task_specs_scan_meta)').all();
      expect(columns).toContainEqual(
        expect.objectContaining({ name: 'excluded_json', type: 'TEXT', notnull: 1, dflt_value: "'[]'" }),
      );
      expect(select.get()).toEqual({ ...previous, excluded_json: '[]' });
    } finally {
      db.close();
    }
  });
});
