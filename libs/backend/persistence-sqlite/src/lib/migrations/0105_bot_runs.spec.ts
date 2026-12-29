import 'reflect-metadata';
import { sql as sql0084 } from './0084_bots';
import { sql } from './0105_bot_runs';
import { MIGRATIONS } from './index';

type Param = string | number | null | Uint8Array;

interface DatabaseShape {
  exec(statement: string): void;
  prepare(statement: string): {
    run(...params: Param[]): unknown;
    get(...params: Param[]): unknown;
    all(...params: Param[]): unknown;
  };
  close(): void;
}

const BOT_A = '11111111-1111-4111-8111-111111111111';
const BOT_B = '22222222-2222-4222-8222-222222222222';
const CONV_A = '33333333-3333-4333-8333-333333333333';
const CONV_B = '44444444-4444-4444-8444-444444444444';
const LINK_1 = '55555555-5555-4555-8555-555555555555';
const LINK_2 = '66666666-6666-4666-8666-666666666666';
const LINK_3 = '77777777-7777-4777-8777-777777777777';
const RUN_1 = '88888888-8888-4888-8888-888888888888';
const RUN_2 = '99999999-9999-4999-8999-999999999999';
const MSG_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const MSG_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

function newDatabase(): DatabaseShape {
  const { DatabaseSync } = require('node:sqlite') as {
    DatabaseSync: new (file: string) => DatabaseShape;
  };
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

function openAt(maxVersion: number): DatabaseShape {
  const db = newDatabase();
  for (const migration of MIGRATIONS.filter((m) => m.version <= maxVersion)) {
    if (migration.sql) db.exec(migration.sql);
  }
  return db;
}

function tableNames(db: DatabaseShape): string[] {
  return (
    db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function indexNames(db: DatabaseShape, table: string): string[] {
  return (
    db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function triggerNames(db: DatabaseShape): string[] {
  return (
    db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger'`)
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function insertRow(
  db: DatabaseShape,
  table: string,
  row: Record<string, Param>,
): void {
  const columns = Object.keys(row);
  const marks = columns.map(() => '?').join(', ');
  db.prepare(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${marks})`,
  ).run(...columns.map((column) => row[column] ?? null));
}

function seedBot(db: DatabaseShape, botId = BOT_A, revision = 1): void {
  insertRow(db, 'bots', {
    id: botId,
    schema_version: 2,
    revision,
    definition_json: '{}',
    scope_kind: 'user',
    workspace_root: null,
    name: 'Bot',
    enabled: 1,
    created_at: 1,
    updated_at: 1,
    archived_at: null,
    deleted_at: null,
    retain_memory: null,
    retain_history: null,
  });
  insertRow(db, 'bot_revisions', {
    bot_id: botId,
    revision,
    schema_version: 2,
    definition_json: '{}',
    created_at: 1,
  });
}

function seedConversation(
  db: DatabaseShape,
  overrides: Record<string, Param> = {},
): void {
  insertRow(db, 'bot_conversations', {
    id: CONV_A,
    bot_id: BOT_A,
    workspace_root: '/ws',
    workspace_key: '/ws',
    rollover_token: null,
    rollover_started_at: null,
    rollover_owner_pid: null,
    rollover_owner_started_at: null,
    last_rollover_failure: null,
    created_at: 10,
    updated_at: 10,
    ...overrides,
  });
}

function seedLink(
  db: DatabaseShape,
  overrides: Record<string, Param> = {},
): void {
  insertRow(db, 'bot_session_links', {
    id: LINK_1,
    conversation_id: CONV_A,
    ordinal: 1,
    tab_id: 'tab-1',
    sdk_session_id: null,
    state: 'active',
    predecessor_link_id: null,
    handoff_summary: null,
    failure: null,
    created_at: 10,
    ended_at: null,
    ...overrides,
  });
}

function seedRun(
  db: DatabaseShape,
  overrides: Record<string, Param> = {},
): void {
  insertRow(db, 'bot_runs', {
    id: RUN_1,
    conversation_id: CONV_A,
    link_id: null,
    bot_id: BOT_A,
    bot_revision: null,
    bot_name: 'Bot',
    sequence: 1,
    kind: 'message',
    trigger: 'manual',
    source: 'ui',
    state: 'queued',
    prompt: 'hello',
    client_message_id: MSG_1,
    steers_run_id: null,
    steer_pending: 0,
    resolved_config_json: null,
    host_pid: null,
    host_started_at: null,
    error_code: null,
    queued_at: 10,
    started_at: null,
    ended_at: null,
    ...overrides,
  });
}

describe('migration 0105_bot_runs', () => {
  it('registers once after 0104 as a static migration', () => {
    const index = MIGRATIONS.findIndex((m) => m.version === 105);
    expect(MIGRATIONS[index]).toEqual({
      version: 105,
      name: '0105_bot_runs',
      sql,
    });
    expect(MIGRATIONS.filter((m) => m.version === 105)).toHaveLength(1);
    expect(MIGRATIONS[index - 1]?.version).toBe(104);
    expect(MIGRATIONS[index + 1]?.version ?? Infinity).toBeGreaterThan(105);
    expect(sql).not.toContain('${');
    expect(sql).not.toMatch(/^\s*(DELETE|UPDATE|INSERT|DROP)\b/im);
  });

  it('migrates a 0104 database and an empty database (with 0084 prerequisite)', () => {
    const expected = ['bot_conversations', 'bot_session_links', 'bot_runs'];
    const at0104 = openAt(104);
    try {
      expect(tableNames(at0104)).not.toContain('bot_runs');
      at0104.exec(sql);
      expect(tableNames(at0104)).toEqual(expect.arrayContaining(expected));
    } finally {
      at0104.close();
    }

    const empty = newDatabase();
    try {
      empty.exec(sql0084);
      empty.exec(sql);
      expect(tableNames(empty)).toEqual(expect.arrayContaining(expected));
    } finally {
      empty.close();
    }
  });

  it('creates expected partial unique indexes and immutability trigger', () => {
    const db = openAt(105);
    try {
      expect(indexNames(db, 'bot_session_links')).toEqual(
        expect.arrayContaining([
          'idx_bot_session_links_one_active',
          'idx_bot_session_links_one_candidate',
          'idx_bot_session_links_one_successor',
        ]),
      );
      expect(indexNames(db, 'bot_runs')).toEqual(
        expect.arrayContaining([
          'idx_bot_runs_one_active',
          'idx_bot_runs_bot_id',
          'idx_bot_runs_unsettled',
          'idx_bot_runs_link',
        ]),
      );
      expect(triggerNames(db)).toContain('bot_runs_reference_immutable');
    } finally {
      db.close();
    }
  });

  it('enforces bot_conversations uniqueness, FKs and rollover token pair checks', () => {
    const db = openAt(105);
    try {
      seedBot(db);
      seedConversation(db);
      // Duplicate (bot_id, workspace_key) rejected
      expect(() => seedConversation(db, { id: CONV_B })).toThrow();
      // Missing bot FK rejected
      expect(() =>
        seedConversation(db, { id: CONV_B, bot_id: BOT_B }),
      ).toThrow();
      // Rollover token without started_at / owner identity (and vice versa) rejected
      expect(() =>
        seedConversation(db, {
          id: CONV_B,
          workspace_key: '/ws2',
          rollover_token: 'tok-1',
          rollover_started_at: null,
          rollover_owner_pid: 123,
          rollover_owner_started_at: 10,
        }),
      ).toThrow();
      expect(() =>
        seedConversation(db, {
          id: CONV_B,
          workspace_key: '/ws2',
          rollover_token: 'tok-1',
          rollover_started_at: 100,
          rollover_owner_pid: null,
          rollover_owner_started_at: 10,
        }),
      ).toThrow();
      expect(() =>
        seedConversation(db, {
          id: CONV_B,
          workspace_key: '/ws2',
          rollover_token: null,
          rollover_started_at: 100,
        }),
      ).toThrow();
      // Valid rollover tuple accepted
      seedConversation(db, {
        id: CONV_B,
        workspace_key: '/ws2',
        rollover_token: 'tok-1',
        rollover_started_at: 100,
        rollover_owner_pid: 123,
        rollover_owner_started_at: 10,
      });
    } finally {
      db.close();
    }
  });

  it('enforces bot_session_links partial unique indexes and state checks', () => {
    const db = openAt(105);
    try {
      seedBot(db);
      seedConversation(db);
      seedLink(db, { id: LINK_1, ordinal: 1, tab_id: 't1', state: 'active' });

      // Second active link in same conversation rejected
      expect(() =>
        seedLink(db, { id: LINK_2, ordinal: 2, tab_id: 't2', state: 'active' }),
      ).toThrow();

      // Candidate link allowed alongside active link
      seedLink(db, {
        id: LINK_2,
        ordinal: 2,
        tab_id: 't2',
        state: 'candidate',
        predecessor_link_id: LINK_1,
      });

      // Second candidate in same conversation rejected
      expect(() =>
        seedLink(db, {
          id: LINK_3,
          ordinal: 3,
          tab_id: 't3',
          state: 'candidate',
        }),
      ).toThrow();

      // Second non-failed successor for same predecessor rejected even if failed wasn't the blocker
      db.prepare(
        `UPDATE bot_session_links SET state = 'failed', failure = 'timeout' WHERE id = ?`,
      ).run(LINK_2);
      // After failing LINK_2, a new candidate successor for LINK_1 is allowed!
      seedLink(db, {
        id: LINK_3,
        ordinal: 3,
        tab_id: 't3',
        state: 'candidate',
        predecessor_link_id: LINK_1,
      });

      // Invalid state or blank tab_id rejected
      expect(() =>
        seedLink(db, {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
          ordinal: 4,
          tab_id: '   ',
          state: 'superseded',
        }),
      ).toThrow();
      expect(() =>
        seedLink(db, {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
          ordinal: 5,
          tab_id: 't5',
          state: 'unknown',
        }),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it('enforces bot_runs checks, partial active index, and trigger immutability', () => {
    const db = openAt(105);
    try {
      seedBot(db, BOT_A, 1);
      insertRow(db, 'bot_revisions', {
        bot_id: BOT_A,
        revision: 2,
        schema_version: 2,
        definition_json: '{}',
        created_at: 2,
      });
      seedConversation(db);
      seedLink(db);

      // trigger !== 'manual' or blank bot_name rejected
      expect(() => seedRun(db, { trigger: 'cron' })).toThrow();
      expect(() => seedRun(db, { bot_name: '   ' })).toThrow();

      // steer_pending must be 0 or 1 and non-null
      expect(() => seedRun(db, { steer_pending: 2 })).toThrow();
      expect(() => seedRun(db, { steer_pending: -1 })).toThrow();
      expect(() => seedRun(db, { steer_pending: null })).toThrow();

      // Non-queued/non-cancelled run without revision or config rejected (except failed queued run with error_code & null started_at)
      expect(() =>
        seedRun(db, { state: 'starting', bot_revision: null }),
      ).toThrow();
      expect(() =>
        seedRun(db, {
          state: 'running',
          bot_revision: 1,
          resolved_config_json: null,
        }),
      ).toThrow();
      expect(() =>
        seedRun(db, {
          state: 'completed',
          bot_revision: 1,
          resolved_config_json: null,
        }),
      ).toThrow();
      expect(() =>
        seedRun(db, {
          state: 'completed',
          bot_revision: null,
          resolved_config_json: null,
          error_code: 'ERR',
          started_at: null,
        }),
      ).toThrow();
      // Failed row with null revision/config rejected when error_code is null, started_at is set, or partial snapshot
      expect(() =>
        seedRun(db, {
          state: 'failed',
          bot_revision: null,
          resolved_config_json: null,
          error_code: null,
          started_at: null,
        }),
      ).toThrow();
      expect(() =>
        seedRun(db, {
          state: 'failed',
          bot_revision: null,
          resolved_config_json: null,
          error_code: 'BOT_RUNTIME_UNSUPPORTED',
          started_at: 10,
        }),
      ).toThrow();
      expect(() =>
        seedRun(db, {
          state: 'failed',
          bot_revision: null,
          resolved_config_json: '{}',
          error_code: 'BOT_RUNTIME_UNSUPPORTED',
          started_at: null,
        }),
      ).toThrow();

      // Non-existent (bot_id, bot_revision) FK rejected
      expect(() =>
        seedRun(db, {
          state: 'starting',
          bot_revision: 99,
          resolved_config_json: '{}',
        }),
      ).toThrow();

      // Valid queued run accepted without revision/config
      seedRun(db, { id: RUN_1, sequence: 1, client_message_id: MSG_1 });

      // Transition queued -> starting sets revision, bot_name & config (allowed once)
      db.prepare(
        `UPDATE bot_runs SET state = 'starting', link_id = ?, bot_revision = 1, bot_name = 'RenamedBot', resolved_config_json = '{}' WHERE id = ?`,
      ).run(LINK_1, RUN_1);

      // Second starting/running run in same conversation rejected by partial unique index
      expect(() =>
        seedRun(db, {
          id: RUN_2,
          sequence: 2,
          client_message_id: MSG_2,
          state: 'running',
          bot_revision: 1,
          resolved_config_json: '{}',
        }),
      ).toThrow();

      // Trigger bot_runs_reference_immutable aborts changes to bot_id, bot_revision, bot_name, resolved_config_json once set
      expect(() =>
        db
          .prepare(`UPDATE bot_runs SET bot_revision = 2 WHERE id = ?`)
          .run(RUN_1),
      ).toThrow(/immutable/);
      expect(() =>
        db
          .prepare(`UPDATE bot_runs SET bot_name = 'OtherBot' WHERE id = ?`)
          .run(RUN_1),
      ).toThrow(/immutable/);
      expect(() =>
        db
          .prepare(
            `UPDATE bot_runs SET resolved_config_json = '{"v":2}' WHERE id = ?`,
          )
          .run(RUN_1),
      ).toThrow(/immutable/);

      seedBot(db, BOT_B, 1);
      expect(() =>
        db
          .prepare(`UPDATE bot_runs SET bot_id = ? WHERE id = ?`)
          .run(BOT_B, RUN_1),
      ).toThrow(/immutable/);

      // State updates that leave reference unchanged succeed
      db.prepare(
        `UPDATE bot_runs SET state = 'completed', ended_at = 50 WHERE id = ?`,
      ).run(RUN_1);

      // Relaxed CHECK: queued run failed before start keeps null revision/config with non-null error_code and null started_at
      seedRun(db, {
        id: RUN_2,
        sequence: 2,
        client_message_id: MSG_2,
        state: 'queued',
        bot_revision: null,
        resolved_config_json: null,
      });
      db.prepare(
        `UPDATE bot_runs SET state = 'failed', error_code = 'BOT_RUNTIME_UNSUPPORTED', ended_at = 60 WHERE id = ?`,
      ).run(RUN_2);
      expect(() =>
        db
          .prepare(`UPDATE bot_runs SET bot_revision = 1 WHERE id = ?`)
          .run(RUN_2),
      ).toThrow(/immutable/);
      expect(() =>
        db
          .prepare(
            `UPDATE bot_runs SET resolved_config_json = '{}' WHERE id = ?`,
          )
          .run(RUN_2),
      ).toThrow(/immutable/);
      expect(() =>
        db
          .prepare(`UPDATE bot_runs SET bot_name = 'Other' WHERE id = ?`)
          .run(RUN_2),
      ).toThrow(/immutable/);
    } finally {
      db.close();
    }
  });

  it('rolls back cleanly when migration transaction aborts', () => {
    const db = openAt(104);
    try {
      db.exec('BEGIN IMMEDIATE');
      db.exec(sql);
      expect(tableNames(db)).toContain('bot_runs');
      db.exec('ROLLBACK');
      const names = tableNames(db);
      expect(names).not.toContain('bot_conversations');
      expect(names).not.toContain('bot_session_links');
      expect(names).not.toContain('bot_runs');
    } finally {
      db.close();
    }
  });
});
