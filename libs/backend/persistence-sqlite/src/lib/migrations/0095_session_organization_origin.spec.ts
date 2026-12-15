import { DatabaseSync } from 'node:sqlite';
import { sql as organizationSql } from './0050_session_organization';
import { sql } from './0095_session_organization_origin';
import { MIGRATIONS } from './index';

describe('0095_session_organization_origin', () => {
  it('registers the origin migration at version 95', () => {
    expect(MIGRATIONS.filter(({ version }) => version === 95)).toEqual([
      { version: 95, name: '0095_session_organization_origin', sql },
    ]);
  });

  it('defaults existing and new rows to chat and preserves existing links', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(organizationSql);
      db.exec(`
        INSERT INTO session_organization VALUES (
          '/ws', 'existing', 'high', 'waiting', 1, '/wt', 'feature',
          'parent', 'fork', 'agent', 42
        );
        INSERT INTO session_task_links VALUES ('/ws', 'existing', 'TASK_1', 'primary', 'user', 8);
        INSERT INTO session_pr_links VALUES (
          '/ws', 'existing', 'https://github.com/acme/repo/pull/1', 1, 'acme/repo', 'open', 'user', 9
        );
      `);
      const existing = db.prepare('SELECT * FROM session_organization').get();
      const taskLinks = db.prepare('SELECT * FROM session_task_links').all();
      const prLinks = db.prepare('SELECT * FROM session_pr_links').all();

      db.exec(sql);
      expect(db.prepare('SELECT * FROM session_organization').get()).toEqual({
        ...existing,
        origin: 'chat',
      });
      expect(db.prepare('SELECT * FROM session_task_links').all()).toEqual(taskLinks);
      expect(db.prepare('SELECT * FROM session_pr_links').all()).toEqual(prLinks);

      db.prepare('INSERT INTO session_organization (workspace_root, session_id, updated_at) VALUES (?, ?, ?)').run('/ws', 'fresh', 43);
      expect(db.prepare('SELECT origin FROM session_organization WHERE session_id = ?').get('fresh')).toEqual({ origin: 'chat' });
    } finally {
      db.close();
    }
  });
});
