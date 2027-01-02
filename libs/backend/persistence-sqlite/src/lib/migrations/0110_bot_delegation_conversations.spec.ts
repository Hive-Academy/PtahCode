/**
 * Migration 0110 on a filled database, through the real runner: nothing is
 * lost, a failure in the middle leaves the 0108 state, and an older bundle
 * refuses the upgraded file.
 */
import 'reflect-metadata';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import { createMockLogger } from '../testing/mock-logger';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { run } from './0110_bot_delegation_conversations';
import { MIGRATIONS } from './index';

const BUNDLE_108 = MIGRATIONS.filter((m) => m.version <= 108);
const TO_110 = MIGRATIONS.filter((m) => m.version <= 110);
const TABLES = [
  'bot_conversations',
  'bot_session_links',
  'bot_runs',
  'bot_run_attachments',
] as const;

type Row = Record<string, unknown>;
type Snapshot = Record<(typeof TABLES)[number], Row[]>;

const id = (prefix: string, n: number): string =>
  `${prefix.repeat(8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BOT_A = id('a', 1);
const BOT_B = id('a', 2);
const CONV_ROLLING = id('c', 1);
const CONV_BUSY = id('c', 2);
const CONV_STARTING = id('c', 3);
const link = (n: number): string => id('d', n);
const runId = (n: number): string => id('e', n);

function wrap(raw: DatabaseSync): SqliteDatabase {
  return {
    exec: (text) => raw.exec(text),
    prepare: (text) => {
      const stmt = raw.prepare(text);
      return {
        run: (...params: unknown[]) => {
          const result = stmt.run(...(params as SQLInputValue[]));
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get: (...params: unknown[]) => stmt.get(...(params as SQLInputValue[])),
        all: (...params: unknown[]) => stmt.all(...(params as SQLInputValue[])),
        iterate: (...params: unknown[]) =>
          stmt.iterate(...(params as SQLInputValue[])),
      };
    },
    pragma: (pragma) =>
      pragma.includes('=')
        ? raw.exec(`PRAGMA ${pragma}`)
        : raw.prepare(`PRAGMA ${pragma}`).all(),
    close: () => raw.close(),
    get open() {
      return raw.isOpen;
    },
    get inTransaction() {
      return raw.isTransaction;
    },
    transaction: (fn) => fn,
  };
}

function insert(raw: DatabaseSync, table: string, row: Row): void {
  const columns = Object.keys(row);
  raw
    .prepare(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    )
    .run(...(Object.values(row) as SQLInputValue[]));
}

function insertRun(
  raw: DatabaseSync,
  n: number,
  conversationId: string,
  state: string,
  overrides: Row = {},
): void {
  const claimed = state !== 'queued' && state !== 'cancelled';
  insert(raw, 'bot_runs', {
    id: runId(n),
    conversation_id: conversationId,
    link_id: null,
    bot_id: conversationId === CONV_STARTING ? BOT_B : BOT_A,
    bot_revision: claimed ? 1 : null,
    bot_name: 'Reviewer',
    sequence: n,
    kind: 'message',
    source: 'ui',
    channel: 'tab',
    state,
    prompt: `Prompt ${n} "quoted" ünï`,
    client_message_id: `msg-${n}`,
    resolved_config_json: claimed ? '{"model":"m"}' : null,
    host_pid: claimed ? 4000 + n : null,
    host_started_at: claimed ? 10 : null,
    queued_at: 100 + n,
    started_at: claimed ? 200 + n : null,
    ended_at:
      claimed && state !== 'running' && state !== 'starting' ? 300 + n : null,
    ...overrides,
  });
}

/** Bot rows of every shape the 0108 schema can hold. */
function seed(raw: DatabaseSync): void {
  for (const [bot, name] of [
    [BOT_A, 'Reviewer'],
    [BOT_B, 'Writer'],
  ]) {
    insert(raw, 'bots', {
      id: bot,
      schema_version: 2,
      revision: 1,
      definition_json: '{}',
      scope_kind: 'user',
      workspace_root: null,
      name,
      enabled: 1,
      created_at: 1,
      updated_at: 1,
    });
    insert(raw, 'bot_revisions', {
      bot_id: bot,
      revision: 1,
      schema_version: 2,
      definition_json: '{}',
      created_at: 1,
    });
  }
  insert(raw, 'bot_conversations', {
    id: CONV_ROLLING,
    bot_id: BOT_A,
    workspace_root: '/ws/One',
    workspace_key: '/ws/One',
    rollover_token: 'token-1',
    rollover_started_at: 50,
    rollover_owner_pid: 4242,
    rollover_owner_started_at: 40,
    created_at: 11,
    updated_at: 51,
  });
  insert(raw, 'bot_conversations', {
    id: CONV_BUSY,
    bot_id: BOT_A,
    workspace_root: '/ws/two',
    workspace_key: '/ws/two',
    last_rollover_failure: 'Summary timed out.',
    created_at: 12,
    updated_at: 52,
  });
  insert(raw, 'bot_conversations', {
    id: CONV_STARTING,
    bot_id: BOT_B,
    workspace_root: '/ws/One',
    workspace_key: '/ws/One',
    created_at: 13,
    updated_at: 53,
  });

  const links: Row[] = [
    { id: link(1), conversation_id: CONV_ROLLING, state: 'superseded' },
    {
      id: link(2),
      conversation_id: CONV_ROLLING,
      state: 'active',
      predecessor_link_id: link(1),
      handoff_summary: 'Earlier work',
    },
    {
      id: link(3),
      conversation_id: CONV_ROLLING,
      state: 'failed',
      predecessor_link_id: link(2),
      failure: 'Host stopped',
    },
    {
      id: link(4),
      conversation_id: CONV_ROLLING,
      state: 'candidate',
      predecessor_link_id: link(2),
      handoff_summary: 'Next summary',
      sdk_session_id: null,
    },
    { id: link(5), conversation_id: CONV_BUSY, state: 'active' },
    { id: link(6), conversation_id: CONV_STARTING, state: 'active' },
  ];
  links.forEach((row, index) =>
    insert(raw, 'bot_session_links', {
      ordinal: index + 1,
      tab_id: `tab-${index + 1}`,
      sdk_session_id: `sdk-${index + 1}`,
      created_at: 20 + index,
      ended_at: row['state'] === 'active' ? null : 60 + index,
      ...row,
    }),
  );

  insertRun(raw, 1, CONV_ROLLING, 'completed', { link_id: link(1) });
  insertRun(raw, 2, CONV_ROLLING, 'failed', {
    link_id: link(2),
    error_code: 'BOT_MODEL_UNAVAILABLE',
  });
  insertRun(raw, 3, CONV_ROLLING, 'stopped', { link_id: link(2) });
  insertRun(raw, 4, CONV_BUSY, 'steered', { link_id: link(5) });
  insertRun(raw, 5, CONV_BUSY, 'interrupted', {
    link_id: link(5),
    steers_run_id: runId(4),
  });
  insertRun(raw, 6, CONV_BUSY, 'running', { link_id: link(5) });
  // A steer reservation of the running run, and plain queued runs.
  insertRun(raw, 7, CONV_BUSY, 'queued', {
    steers_run_id: runId(6),
    steer_pending: 1,
  });
  insertRun(raw, 8, CONV_BUSY, 'queued', { channel: 'voice' });
  insertRun(raw, 9, CONV_BUSY, 'cancelled', { ended_at: 309, channel: null });
  insertRun(raw, 10, CONV_STARTING, 'queued');

  const file = (run: number, ordinal: number, path: string): void =>
    insert(raw, 'bot_run_attachments', {
      run_id: runId(run),
      kind: 'file',
      ordinal,
      path,
    });
  file(7, 0, '/ws/two/a.ts');
  file(8, 0, '/ws/two/a.ts');
  file(8, 1, '/ws/two/b c.ts');
  file(10, 0, '/ws/One/x.ts');
  insert(raw, 'bot_run_attachments', {
    run_id: runId(8),
    kind: 'image',
    ordinal: 0,
    mime: 'image/png',
    bytes: 'aGVsbG8='.repeat(2000),
  });
  // Claimed after its attachment was written; a starting run keeps it.
  raw
    .prepare(
      `UPDATE bot_runs SET state = 'starting', link_id = ?, bot_revision = 1,
         resolved_config_json = '{}', host_pid = 9, host_started_at = 9, started_at = 210
       WHERE id = ?`,
    )
    .run(link(6), runId(10));
}

function snapshot(raw: DatabaseSync): Snapshot {
  const read = (table: string): Row[] =>
    raw
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .map((row) => ({ ...row }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {
    bot_conversations: read('bot_conversations'),
    bot_session_links: read('bot_session_links'),
    bot_runs: read('bot_runs'),
    bot_run_attachments: read('bot_run_attachments'),
  };
}

function schemaOf(raw: DatabaseSync): Row[] {
  return raw
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name LIKE '%bot_%' ORDER BY type, name",
    )
    .all()
    .map((row) => ({ ...row }));
}

function scalar(raw: DatabaseSync, statement: string): unknown {
  return Object.values(raw.prepare(statement).get() ?? {})[0];
}

const CAP = JSON.stringify({
  callerSessionId: 'caller-1',
  level: 'ask',
  deny: [],
  attended: true,
});

function insertConversation(
  raw: DatabaseSync,
  n: number,
  overrides: Row = {},
): void {
  insert(raw, 'bot_conversations', {
    id: id('f', n),
    bot_id: BOT_A,
    workspace_root: '/ws/two',
    workspace_key: '/ws/two',
    created_at: 1,
    updated_at: 1,
    ...overrides,
  });
}

describe('migration 0110_bot_delegation_conversations', () => {
  let raw: DatabaseSync;
  let db: SqliteDatabase;

  function apply(bundle: typeof MIGRATIONS) {
    return new SqliteMigrationRunner(db, createMockLogger()).applyAll(bundle, {
      vecExtensionLoaded: false,
    });
  }

  beforeEach(async () => {
    raw = new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys = ON');
    db = wrap(raw);
    expect((await apply(BUNDLE_108)).finalVersion).toBe(108);
    seed(raw);
  });

  afterEach(() => raw.close());

  it('is registered once as version 110 with a run() body', () => {
    const entries = MIGRATIONS.filter((m) => m.version === 110);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      version: 110,
      name: '0110_bot_delegation_conversations',
      run: expect.any(Function),
    });
  });

  it('keeps every row and column of a filled 0108 database', async () => {
    const before = snapshot(raw);
    expect(before.bot_conversations).toHaveLength(3);
    expect(before.bot_session_links).toHaveLength(6);
    expect(before.bot_runs).toHaveLength(10);
    expect(before.bot_run_attachments).toHaveLength(5);

    expect((await apply(TO_110)).appliedVersions).toEqual([110]);

    const after = snapshot(raw);
    for (const table of TABLES) {
      expect(after[table]).toHaveLength(before[table].length);
    }
    const added = {
      bot_conversations: {
        kind: 'direct',
        spawn_id: null,
        caller_cap_json: null,
        runtime_key: null,
      },
      bot_session_links: { runtime_key: null, runtime_session_id: null },
      bot_runs: {
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        cost_source: null,
        runtime_handle: null,
        result_text: null,
        transcript_ref: null,
      },
      bot_run_attachments: {},
    };
    for (const table of TABLES) {
      const key = (row: Row): string =>
        table === 'bot_run_attachments'
          ? `${row['run_id']}|${row['kind']}|${row['ordinal']}`
          : String(row['id']);
      const byKey = new Map(after[table].map((row) => [key(row), row]));
      for (const row of before[table]) {
        expect(byKey.get(key(row))).toEqual({ ...row, ...added[table] });
      }
    }

    expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(scalar(raw, 'PRAGMA foreign_keys')).toBe(1);
    expect(scalar(raw, 'PRAGMA user_version')).toBe(110);
    expect(scalar(raw, 'PRAGMA integrity_check')).toBe('ok');
  });

  it('keeps the RESTRICT references of links and runs on the rebuilt table', async () => {
    await apply(TO_110);

    for (const table of ['bot_session_links', 'bot_runs']) {
      const parents = raw
        .prepare(`PRAGMA foreign_key_list(${table})`)
        .all()
        .filter((fk) => fk['from'] === 'conversation_id');
      expect(parents).toEqual([
        expect.objectContaining({
          table: 'bot_conversations',
          on_delete: 'RESTRICT',
          on_update: 'RESTRICT',
        }),
      ]);
    }
    expect(() =>
      raw
        .prepare('DELETE FROM bot_conversations WHERE id = ?')
        .run(CONV_ROLLING),
    ).toThrow(/FOREIGN KEY/);
    expect(() => insertRun(raw, 30, id('c', 99), 'queued')).toThrow(
      /FOREIGN KEY/,
    );
  });

  it('keeps one direct conversation per bot and workspace and allows many delegations', async () => {
    await apply(TO_110);

    expect(() => insertConversation(raw, 1)).toThrow(/UNIQUE/);
    insertConversation(raw, 2, {
      kind: 'delegation',
      spawn_id: 'spawn-1',
      caller_cap_json: CAP,
    });
    insertConversation(raw, 3, {
      kind: 'delegation',
      spawn_id: 'spawn-2',
      caller_cap_json: CAP,
    });
    expect(() =>
      insertConversation(raw, 4, {
        kind: 'delegation',
        spawn_id: 'spawn-2',
        caller_cap_json: CAP,
      }),
    ).toThrow(/UNIQUE/);
  });

  it('requires a spawn id and a caller cap exactly for delegations and checks the new columns', async () => {
    await apply(TO_110);
    const other = { workspace_root: '/ws/3', workspace_key: '/ws/3' };

    for (const row of [
      { kind: 'delegation', spawn_id: 's' },
      { kind: 'delegation', spawn_id: 's', caller_cap_json: 'not json' },
      { kind: 'delegation', caller_cap_json: CAP },
      { kind: 'direct', caller_cap_json: CAP },
      { kind: 'direct', spawn_id: 's' },
      { kind: 'other' },
    ]) {
      expect(() => insertConversation(raw, 5, { ...other, ...row })).toThrow(
        /CHECK/,
      );
    }
    expect(() =>
      raw.exec("UPDATE bot_runs SET cost_source = 'guessed'"),
    ).toThrow(/CHECK/);

    const setSession = raw.prepare(
      "UPDATE bot_session_links SET runtime_session_id = 'cli-1' WHERE id = ?",
    );
    setSession.run(link(1));
    expect(() => setSession.run(link(2))).toThrow(/UNIQUE/);
  });

  it('rolls back completely when a statement in the middle fails, then applies cleanly', async () => {
    // Conflicts with an index the migration creates after the table rebuild.
    raw.exec(
      'CREATE INDEX idx_bot_session_links_runtime_session ON bot_session_links (created_at)',
    );
    const rows = snapshot(raw);
    const schema = schemaOf(raw);

    await expect(apply(TO_110)).rejects.toThrow(
      /0110_bot_delegation_conversations\) run\(\) failed/,
    );
    // The runner hides the text of node:sqlite errors; the body names the step.
    expect(() => run(db)).toThrow(
      /idx_bot_session_links_runtime_session already exists/,
    );

    expect(raw.isTransaction).toBe(false);
    expect(snapshot(raw)).toEqual(rows);
    expect(schemaOf(raw)).toEqual(schema);
    expect(
      raw.prepare('SELECT 1 FROM schema_migrations WHERE version = 110').get(),
    ).toBeUndefined();
    expect(scalar(raw, 'PRAGMA user_version')).toBe(108);
    expect(scalar(raw, 'PRAGMA foreign_keys')).toBe(1);

    raw.exec('DROP INDEX idx_bot_session_links_runtime_session');
    expect((await apply(TO_110)).appliedVersions).toEqual([110]);
    expect(snapshot(raw).bot_runs).toHaveLength(rows.bot_runs.length);
    expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  /** Leaves the link and the run of CONV_STARTING without a conversation. */
  function orphanStartingConversation(): void {
    raw.exec('PRAGMA foreign_keys = OFF');
    raw
      .prepare('DELETE FROM bot_conversations WHERE id = ?')
      .run(CONV_STARTING);
    raw.exec('PRAGMA foreign_keys = ON');
  }

  it('applies on a database that already has orphans and leaves them as they are', async () => {
    orphanStartingConversation();
    const violations = raw.prepare('PRAGMA foreign_key_check').all();
    expect(violations).toHaveLength(2);
    const before = snapshot(raw);

    expect((await apply(TO_110)).appliedVersions).toEqual([110]);

    expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual(violations);
    const after = snapshot(raw);
    for (const table of TABLES) {
      expect(after[table]).toHaveLength(before[table].length);
    }
    expect(after.bot_runs).toContainEqual(
      expect.objectContaining({
        id: runId(10),
        conversation_id: CONV_STARTING,
        state: 'starting',
      }),
    );
    expect(scalar(raw, 'PRAGMA foreign_keys')).toBe(1);
  });

  it.each([
    ['a clean database', false],
    ['a database that already has orphans', true],
  ])(
    'rolls back when the rebuild loses a conversation, on %s',
    async (_name, withOrphans) => {
      if (withOrphans) orphanStartingConversation();
      const rows = snapshot(raw);
      const schema = schemaOf(raw);
      // The copy step drops one row that links and runs refer to.
      const intact = db;
      db = Object.create(intact, {
        exec: {
          value: (text: string): void => {
            intact.exec(text);
            if (text.includes('INSERT INTO bot_conversations_new')) {
              raw
                .prepare('DELETE FROM bot_conversations_new WHERE id = ?')
                .run(CONV_BUSY);
            }
          },
        },
      }) as SqliteDatabase;

      await expect(apply(TO_110)).rejects.toThrow(/without its conversation/);

      expect(snapshot(raw)).toEqual(rows);
      expect(schemaOf(raw)).toEqual(schema);
      expect(
        raw
          .prepare('SELECT 1 FROM schema_migrations WHERE version = 110')
          .get(),
      ).toBeUndefined();
      expect(scalar(raw, 'PRAGMA foreign_keys')).toBe(1);

      db = intact;
      expect((await apply(TO_110)).appliedVersions).toEqual([110]);
    },
  );

  it('does nothing when a peer already recorded version 110', () => {
    raw.exec('INSERT INTO schema_migrations VALUES (110, 1)');
    const schema = schemaOf(raw);
    run(db);
    expect(schemaOf(raw)).toEqual(schema);
    expect(scalar(raw, 'PRAGMA foreign_keys')).toBe(1);
  });

  it('makes an app that stops at 0108 refuse the upgraded database and change nothing', async () => {
    await apply(TO_110);
    const rows = snapshot(raw);
    const schema = schemaOf(raw);

    await expect(apply(BUNDLE_108)).rejects.toThrow(/Refusing to downgrade/);

    expect(snapshot(raw)).toEqual(rows);
    expect(schemaOf(raw)).toEqual(schema);
    expect(scalar(raw, 'SELECT MAX(version) FROM schema_migrations')).toBe(110);
    expect(scalar(raw, 'PRAGMA user_version')).toBe(110);
  });
});
