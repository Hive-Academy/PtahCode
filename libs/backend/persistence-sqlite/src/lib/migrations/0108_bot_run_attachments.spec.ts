import 'reflect-metadata';
import { CHAT_TURN_ATTACHMENT_LIMITS } from '@ptah-extension/shared';
import { sql } from './0108_bot_run_attachments';
import { MIGRATIONS } from './index';

type Param = string | number | null;

interface DatabaseShape {
  exec(statement: string): void;
  prepare(statement: string): {
    run(...params: Param[]): unknown;
    get(...params: Param[]): unknown;
    all(...params: Param[]): unknown;
  };
  close(): void;
}

const BOT = '11111111-1111-4111-8111-111111111111';
const CONV = '33333333-3333-4333-8333-333333333333';
const RUN_1 = '88888888-8888-4888-8888-888888888888';
const RUN_2 = '99999999-9999-4999-8999-999999999999';

function openAt(maxVersion: number): DatabaseShape {
  const { DatabaseSync } = require('node:sqlite') as {
    DatabaseSync: new (file: string) => DatabaseShape;
  };
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const migration of MIGRATIONS.filter((m) => m.version <= maxVersion)) {
    if (migration.sql) db.exec(migration.sql);
  }
  return db;
}

function seed(db: DatabaseShape): void {
  db.prepare(
    `INSERT INTO bots (id, schema_version, revision, definition_json, scope_kind, workspace_root, name, enabled, created_at, updated_at)
     VALUES (?, 2, 1, '{}', 'user', NULL, 'Bot', 1, 1, 1)`,
  ).run(BOT);
  db.prepare(
    `INSERT INTO bot_revisions (bot_id, revision, schema_version, definition_json, created_at) VALUES (?, 1, 2, '{}', 1)`,
  ).run(BOT);
  db.prepare(
    `INSERT INTO bot_conversations (id, bot_id, workspace_root, workspace_key, created_at, updated_at) VALUES (?, ?, '/ws', '/ws', 1, 1)`,
  ).run(CONV, BOT);
}

function insertRun(db: DatabaseShape, id: string, sequence: number): void {
  db.prepare(
    `INSERT INTO bot_runs (id, conversation_id, bot_id, bot_name, sequence, kind, source, state, prompt, client_message_id, queued_at)
     VALUES (?, ?, ?, 'Bot', ?, 'message', 'ui', 'queued', 'hi', ?, 1)`,
  ).run(id, CONV, BOT, sequence, `msg-${sequence}`);
}

function attach(
  db: DatabaseShape,
  row: {
    runId?: string;
    kind: string;
    ordinal?: number;
    path?: string | null;
    mime?: string | null;
    bytes?: string | null;
  },
): void {
  db.prepare(
    'INSERT INTO bot_run_attachments (run_id, kind, ordinal, path, mime, bytes) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    row.runId ?? RUN_1,
    row.kind,
    row.ordinal ?? 0,
    row.path ?? null,
    row.mime ?? null,
    row.bytes ?? null,
  );
}

function count(db: DatabaseShape, runId = RUN_1): number {
  return (
    db
      .prepare('SELECT COUNT(*) AS n FROM bot_run_attachments WHERE run_id = ?')
      .get(runId) as { n: number }
  ).n;
}

describe('migration 0108_bot_run_attachments', () => {
  let db: DatabaseShape;

  beforeEach(() => {
    db = openAt(108);
    seed(db);
    insertRun(db, RUN_1, 1);
  });

  afterEach(() => db.close());

  it('registers once after 0105 as a static migration', () => {
    const index = MIGRATIONS.findIndex((m) => m.version === 108);
    expect(MIGRATIONS[index]).toEqual({
      version: 108,
      name: '0108_bot_run_attachments',
      sql,
    });
    expect(MIGRATIONS.filter((m) => m.version === 108)).toHaveLength(1);
    expect(MIGRATIONS[index - 1]?.version).toBeLessThan(108);
    expect(MIGRATIONS[index + 1]?.version ?? Infinity).toBeGreaterThan(108);
    expect(sql).not.toContain('${');
    // No data change outside the trigger bodies.
    const outsideTriggers = sql.replace(/BEGIN[\s\S]*?END;/g, '');
    expect(outsideTriggers).not.toMatch(/^\s*(DELETE|UPDATE|INSERT|DROP)\b/im);
  });

  it('adds a nullable channel with a check, and keeps old rows null', () => {
    const old = openAt(105);
    try {
      seed(old);
      insertRun(old, RUN_1, 1);
      old.exec(sql);
      expect(
        old.prepare('SELECT channel FROM bot_runs WHERE id = ?').get(RUN_1),
      ).toEqual({ channel: null });
    } finally {
      old.close();
    }
    for (const channel of ['tab', 'voice', 'remote', 'cli', 'lane']) {
      db.prepare('UPDATE bot_runs SET channel = ? WHERE id = ?').run(
        channel,
        RUN_1,
      );
    }
    expect(() =>
      db
        .prepare('UPDATE bot_runs SET channel = ? WHERE id = ?')
        .run('phone', RUN_1),
    ).toThrow(/CHECK/);
  });

  it('keeps file and image rows in their shape and within the chat bounds', () => {
    const L = CHAT_TURN_ATTACHMENT_LIMITS;
    attach(db, { kind: 'file', path: '/ws/a.ts' });
    attach(db, { kind: 'image', mime: 'image/png', bytes: 'aGVsbG8=' });
    attach(db, {
      kind: 'image',
      ordinal: L.maxImages - 1,
      mime: 'image/png',
      bytes: 'a'.repeat(L.maxImageDataLength),
    });
    expect(count(db)).toBe(3);

    const refused: Array<Parameters<typeof attach>[1]> = [
      { kind: 'other', path: '/x' },
      { kind: 'file', ordinal: 1, path: null },
      { kind: 'file', ordinal: 1, path: '' },
      { kind: 'file', ordinal: 1, path: 'x'.repeat(L.maxFilePathLength + 1) },
      { kind: 'file', ordinal: 1, path: '/x', mime: 'image/png' },
      { kind: 'file', ordinal: L.maxFiles, path: '/x' },
      { kind: 'image', ordinal: 1, mime: 'image/png', bytes: null },
      { kind: 'image', ordinal: 1, mime: null, bytes: 'aGVsbG8=' },
      {
        kind: 'image',
        ordinal: 1,
        mime: 'image/png',
        bytes: 'a'.repeat(L.maxImageDataLength + 1),
      },
      {
        kind: 'image',
        ordinal: L.maxImages,
        mime: 'image/png',
        bytes: 'aGVsbG8=',
      },
      {
        kind: 'image',
        ordinal: 1,
        path: '/x',
        mime: 'image/png',
        bytes: 'aGVsbG8=',
      },
      { kind: 'file', ordinal: -1, path: '/x' },
    ];
    for (const row of refused) {
      expect(() => attach(db, row)).toThrow();
    }
    // Same (run, kind, ordinal) twice.
    expect(() => attach(db, { kind: 'file', path: '/ws/b.ts' })).toThrow();
    expect(count(db)).toBe(3);
  });

  it('accepts attachments only for a queued run', () => {
    db.prepare(
      "UPDATE bot_runs SET state = 'cancelled', ended_at = 2 WHERE id = ?",
    ).run(RUN_1);
    expect(() => attach(db, { kind: 'file', path: '/ws/a.ts' })).toThrow(
      /queued/,
    );
    expect(() =>
      attach(db, { runId: RUN_2, kind: 'file', path: '/ws/a.ts' }),
    ).toThrow();
  });

  it('deletes the rows once the run leaves queued and starting', () => {
    insertRun(db, RUN_2, 2);
    attach(db, { kind: 'file', path: '/ws/a.ts' });
    attach(db, { runId: RUN_2, kind: 'file', path: '/ws/a.ts' });

    // A steer reservation and a claim keep them.
    db.prepare(
      'UPDATE bot_runs SET steer_pending = 1, steers_run_id = ? WHERE id = ?',
    ).run(RUN_2, RUN_1);
    db.prepare(
      "UPDATE bot_runs SET steer_pending = 0, state = 'starting', bot_revision = 1, resolved_config_json = '{}', started_at = 2 WHERE id = ?",
    ).run(RUN_1);
    expect(count(db)).toBe(1);

    // The host accepted the turn.
    db.prepare("UPDATE bot_runs SET state = 'running' WHERE id = ?").run(RUN_1);
    expect(count(db)).toBe(0);

    // A queued run that ends without being accepted.
    db.prepare(
      "UPDATE bot_runs SET state = 'cancelled', ended_at = 3 WHERE id = ?",
    ).run(RUN_2);
    expect(count(db, RUN_2)).toBe(0);
  });

  it('refuses to delete a run before its attachments (purge order)', () => {
    attach(db, { kind: 'file', path: '/ws/a.ts' });
    expect(() =>
      db.prepare('DELETE FROM bot_runs WHERE id = ?').run(RUN_1),
    ).toThrow(/FOREIGN KEY/);
    db.prepare('DELETE FROM bot_run_attachments WHERE run_id = ?').run(RUN_1);
    db.prepare('DELETE FROM bot_runs WHERE id = ?').run(RUN_1);
    expect(count(db)).toBe(0);
  });
});
