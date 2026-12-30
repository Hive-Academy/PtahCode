import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { MIGRATIONS } from './index';
import { sql } from './0107_bot_drafts';

type Param = string | number | null;

function newDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

function tableNames(db: DatabaseSync): string[] {
  return (
    db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function indexNames(db: DatabaseSync, table: string): string[] {
  return (
    db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function insertDraft(
  db: DatabaseSync,
  overrides: Record<string, Param> = {},
): void {
  const row: Record<string, Param> = {
    draft_id: '11111111-1111-4111-8111-111111111111',
    session_id: 'session-1',
    root_session_id: 'root-session-1',
    session_kind: 'top-level',
    session_title: null,
    workspace_root: '/ws',
    surface: 'chat',
    operation: 'create',
    target_bot_id: null,
    base_revision: null,
    status: 'pending-review',
    draft_revision: 1,
    client_key: null,
    normalized_name: 'helper',
    proposed_json: '{}',
    proposed_hash: 'a'.repeat(64),
    rationale: null,
    hints_json: '[]',
    suggested_json: '{}',
    created_at: 1,
    updated_at: 1,
    expires_at: 100,
    absolute_expires_at: 1000,
    superseded_by: null,
    accept_claim: null,
    accept_claimed_at: null,
    result_json: null,
    edited_by_user: 0,
    final_name: null,
    ...overrides,
  };
  const columns = Object.keys(row);
  const marks = columns.map(() => '?').join(', ');
  db.prepare(
    `INSERT INTO bot_drafts (${columns.join(', ')}) VALUES (${marks})`,
  ).run(...columns.map((column) => row[column] ?? null));
}

describe('migration 0107_bot_drafts', () => {
  it('contains static DDL only', () => {
    expect(sql).not.toContain('${');
    expect(sql).not.toMatch(/^\s*(DELETE|UPDATE|INSERT|DROP)\b/im);
  });

  it('creates bot_drafts and its 4 planned indexes', () => {
    const db = newDatabase();
    try {
      db.exec(sql);
      expect(tableNames(db)).toContain('bot_drafts');
      expect(indexNames(db, 'bot_drafts')).toEqual(
        expect.arrayContaining([
          'idx_bot_drafts_session_status',
          'idx_bot_drafts_root_status',
          'idx_bot_drafts_status_expires',
          'idx_bot_drafts_session_client_key',
        ]),
      );
    } finally {
      db.close();
    }
  });

  it('is idempotent when executed twice and preserves existing rows', () => {
    const db = newDatabase();
    try {
      db.exec(sql);
      insertDraft(db);
      expect(() => db.exec(sql)).not.toThrow();
      const count = db
        .prepare(`SELECT COUNT(*) AS n FROM bot_drafts`)
        .get() as { n: number };
      expect(count).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  it('enforces CHECK constraints on status, surface, operation, draft_revision and edited_by_user', () => {
    const db = newDatabase();
    try {
      db.exec(sql);
      const badRows: Array<Record<string, Param>> = [
        { status: 'invalid' },
        { surface: 'cli' },
        { operation: 'delete' },
        { draft_revision: 0 },
        { edited_by_user: 2 },
      ];
      badRows.forEach((overrides, index) => {
        expect(() =>
          insertDraft(db, {
            draft_id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(index).padStart(12, '0')}`,
            ...overrides,
          }),
        ).toThrow();
      });
    } finally {
      db.close();
    }
  });

  it('enforces unique (session_id, client_key) when client_key is set and allows multiple NULL client_keys', () => {
    const db = newDatabase();
    try {
      db.exec(sql);
      insertDraft(db, {
        draft_id: '11111111-1111-4111-8111-111111111111',
        client_key: null,
      });
      insertDraft(db, {
        draft_id: '22222222-2222-4222-8222-222222222222',
        client_key: null,
      });
      insertDraft(db, {
        draft_id: '33333333-3333-4333-8333-333333333333',
        client_key: 'key-1',
      });
      expect(() =>
        insertDraft(db, {
          draft_id: '44444444-4444-4444-8444-444444444444',
          client_key: 'key-1',
        }),
      ).toThrow();
    } finally {
      db.close();
    }
  });
});

// The runner's own migrations call `db.pragma`, so this case needs the
// better-sqlite3 driver the app uses. It is skipped where that binary is absent.
let Driver: (new (file: string) => SqliteDatabase) | undefined;
try {
  Driver = require('better-sqlite3');
  new (Driver as NonNullable<typeof Driver>)(':memory:').close();
} catch {
  Driver = undefined;
}
const itWithDriver = Driver ? it : it.skip;

// 0106 and 0108 landed before 0107. A database that already recorded them must
// still get this one.
itWithDriver('applies 0107 after 0106 and 0108 are recorded', async () => {
  const bundle = MIGRATIONS.filter((m) => m.version <= 108);
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const db = new (Driver as NonNullable<typeof Driver>)(':memory:');
  try {
    const runner = new SqliteMigrationRunner(db, logger);
    const options = { vecExtensionLoaded: false };
    const before = await runner.applyAll(
      bundle.filter((m) => m.version !== 107),
      options,
    );
    expect(before.finalVersion).toBe(108);
    const result = await runner.applyAll(bundle, options);
    expect(result.appliedVersions).toEqual([107]);
    expect(result.finalVersion).toBe(108);
    expect(db.pragma('user_version', { simple: true })).toBe(108);
    expect(
      db.prepare('SELECT count(*) AS n FROM bot_drafts').get(),
    ).toMatchObject({ n: 0 });
    expect((await runner.applyAll(bundle, options)).appliedVersions).toEqual(
      [],
    );
  } finally {
    db.close();
  }
});
