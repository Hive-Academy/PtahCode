import { DatabaseSync } from 'node:sqlite';
import { sql as organizationSql } from './0050_session_organization';
import { sql as originSql } from './0095_session_organization_origin';
import { sql } from './0096_command_center_origin_repair';
import { MIGRATIONS } from './index';

describe('0096_command_center_origin_repair', () => {
  it('registers the repair migration at version 96', () => {
    expect(MIGRATIONS.filter(({ version }) => version === 96)).toEqual([
      { version: 96, name: '0096_command_center_origin_repair', sql },
    ]);
  });

  it('clears a command-center origin that already has a parent or an agent starter, and keeps a real root', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(organizationSql);
      db.exec(originSql);
      db.exec(`
        INSERT INTO session_organization VALUES (
          '/ws', 'child-with-parent', 'normal', 'active', 0, NULL, NULL,
          'root-a', NULL, 'user', 1, 'command-center'
        );
        INSERT INTO session_organization VALUES (
          '/ws', 'agent-started-child', 'normal', 'active', 0, '/wt', 'feature',
          NULL, NULL, 'agent', 2, 'command-center'
        );
        INSERT INTO session_organization VALUES (
          '/ws', 'real-root', 'normal', 'active', 0, NULL, NULL,
          NULL, NULL, 'user', 3, 'command-center'
        );
        INSERT INTO session_organization VALUES (
          '/ws', 'plain-chat', 'normal', 'active', 0, NULL, NULL,
          NULL, NULL, 'user', 4, 'chat'
        );
      `);

      db.exec(sql);

      const rows = db
        .prepare(
          'SELECT session_id, origin FROM session_organization ORDER BY session_id',
        )
        .all();
      expect(rows).toEqual([
        { session_id: 'agent-started-child', origin: 'chat' },
        { session_id: 'child-with-parent', origin: 'chat' },
        { session_id: 'plain-chat', origin: 'chat' },
        { session_id: 'real-root', origin: 'command-center' },
      ]);
    } finally {
      db.close();
    }
  });
});
