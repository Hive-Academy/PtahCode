import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { sql } from './0093_task_specs_superseded_by';
import { MIGRATIONS } from './index';

describe('0093_task_specs_superseded_by', () => {
  it('is registered once as version 93, after every earlier migration', () => {
    const entries = MIGRATIONS.filter((entry) => entry.version === 93);
    expect(entries).toEqual([{ version: 93, name: '0093_task_specs_superseded_by', sql }]);
    const index = MIGRATIONS.findIndex((entry) => entry.version === 93);
    expect(MIGRATIONS.slice(0, index).every((entry) => entry.version < 93)).toBe(true);
  });

  it("adds superseded_by defaulting to NULL and keeps pre-0093 task rows", () => {
    const db = new DatabaseSync(':memory:');
    try {
      for (const migration of MIGRATIONS.filter((entry) => entry.version < 93)) {
        if (migration.sql) db.exec(migration.sql);
      }
      db.exec(
        `INSERT INTO task_specs (
           workspace_root, folder_name, task_id, status, type, title, description,
           assignee, depends_on, executor, claim, created_at, updated_at,
           frontmatter_valid, validation_issues, last_indexed_at
         ) VALUES (
           'd:/ws', 'TASK_2026_001', 'TASK_2026_001', 'backlog', 'FEATURE', 'T', NULL,
           NULL, '[]', NULL, NULL, '2026-01-01', '2026-01-02',
           1, '[]', 123
         )`,
      );
      const select = db.prepare("SELECT * FROM task_specs WHERE workspace_root = 'd:/ws' AND folder_name = 'TASK_2026_001'");
      const previous = select.get() as Record<string, unknown>;
      db.exec(sql);
      const columns = db.prepare('PRAGMA table_info(task_specs)').all();
      expect(columns).toContainEqual(
        expect.objectContaining({ name: 'superseded_by', type: 'TEXT', notnull: 0, dflt_value: null }),
      );
      expect(select.get()).toEqual({ ...previous, superseded_by: null });
    } finally {
      db.close();
    }
  });
});
