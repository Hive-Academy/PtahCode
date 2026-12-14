import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SessionRecord } from '@ptah-extension/platform-core';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { resolveSessionStoreDbPath } from './session-store-db-path';
import { SessionStoreDatabase } from './session-store-database';
import { SessionStatsRepository } from './session-stats-repository';
import { SqliteUsageCursorRepository } from './usage-cursor-repository';
import { SqliteSessionRecordRepository } from './sqlite-session-record-repository';
import { SqliteHostRunLeaseRepository } from './sqlite-host-run-lease-repository';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';
import { SqliteMigrationRunner } from '../migration-runner';

interface RawDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
  };
  close(): void;
}

/** Real better-sqlite3 when it loads under Jest, else node:sqlite. */
function resolveFactory(): ((file: string) => SqliteDatabase) | null {
  try {
    const Database = require('better-sqlite3') as new (
      file: string,
    ) => RawDatabase;
    new Database(':memory:').close();
    return (file) => new Database(file) as unknown as SqliteDatabase;
  } catch {
    // Electron's native ABI may not load in Jest.
  }
  try {
    const { DatabaseSync } = require('node:sqlite') as {
      DatabaseSync: new (file: string) => RawDatabase;
    };
    new DatabaseSync(':memory:').close();
    return (file) => new DatabaseSync(file) as unknown as SqliteDatabase;
  } catch {
    return null;
  }
}

const factory = resolveFactory();
const describeDb = factory ? describe : describe.skip;
/** Only called inside describeDb, which is skipped when no driver loads. */
const openDb = (file: string): SqliteDatabase => {
  if (!factory) throw new Error('no SQLite driver');
  return factory(file);
};

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
} as unknown as Logger;

function record(overrides: Partial<SessionRecord> = {}): SessionRecord {
  const sessionId =
    overrides.sessionId ?? '11111111-1111-4111-8111-111111111111';
  return {
    sessionId,
    workspacePath: '/work/alpha',
    host: 'electron',
    name: 'Session',
    createdAt: 1000,
    lastActiveAt: 2000,
    isChild: false,
    summary: { sessionId, name: 'Session' },
    detail: { sessionId, name: 'Session', workingDirectory: '/work/alpha' },
    ...overrides,
  };
}

describe('resolveSessionStoreDbPath', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('uses a file of its own next to ptah.sqlite, per profile', () => {
    delete process.env['PTAH_SESSIONS_DB_PATH'];
    const state = path.join(os.homedir(), '.ptah', 'state');
    expect(resolveSessionStoreDbPath({ isDev: false })).toBe(
      path.join(state, 'sessions.sqlite'),
    );
    expect(resolveSessionStoreDbPath({ isDev: true })).toBe(
      path.join(state, 'sessions-dev.sqlite'),
    );
  });

  it('honours PTAH_SESSIONS_DB_PATH over everything', () => {
    process.env['PTAH_SESSIONS_DB_PATH'] = ' /tmp/x/sessions-e2e.sqlite ';
    expect(resolveSessionStoreDbPath({ isDev: true })).toBe(
      path.resolve('/tmp/x/sessions-e2e.sqlite'),
    );
  });
});

describeDb('SessionStoreDatabase', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-session-store-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('creates its own file and ledger, and opening twice is a no-op', async () => {
    const file = path.join(dir, 'nested', 'sessions.sqlite');
    const store = new SessionStoreDatabase(file, logger, openDb);
    const db = await store.ready();
    await store.ready();

    expect(fs.existsSync(file)).toBe(true);
    const versions = (
      db
        .prepare('SELECT version FROM schema_migrations ORDER BY version')
        .all() as {
        version: number;
      }[]
    ).map((r) => r.version);
    expect(versions).toEqual(SESSION_STORE_MIGRATIONS.map((m) => m.version));
    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'sessions',
        'session_migration_sources',
        'host_run_leases',
      ]),
    );
    const columns = db.prepare('PRAGMA table_info(session_usage_turns)').all() as { name: string }[];
    const indexes = db.prepare('PRAGMA index_list(session_usage_turns)').all() as { name: string }[];
    expect(columns.map((column) => column.name)).toContain('repository_backfill_attempted_at_ms');
    expect(indexes.map((index) => index.name)).toEqual(expect.arrayContaining([
      'idx_session_usage_backfill_rowid', 'idx_session_usage_codex_run',
    ]));
    store.close();
  });

  it('upgrades a populated version 7 session store without losing rows', async () => {
    const file = path.join(dir, 'upgrade.sqlite');
    const oldDb = openDb(file);
    await new SqliteMigrationRunner(oldDb, logger).applyAll(SESSION_STORE_MIGRATIONS.filter((migration) => migration.version <= 7), { vecExtensionLoaded: false });
    oldDb.exec(`INSERT INTO session_usage_turns
      (session_id,producer,run_id,turn_id,model_id,event_key,occurred_at_ms,provider_id,cost_authority,source,revision)
      VALUES ('saved','codex-checkpoint','run','turn','model','event',1,'codex','unpriced','live',1)`);
    oldDb.close();
    const store = new SessionStoreDatabase(file, logger, openDb);
    const db = await store.ready();
    const row = db.prepare('SELECT session_id, repository_backfill_attempted_at_ms FROM session_usage_turns').get() as { session_id: string; repository_backfill_attempted_at_ms: number | null };
    expect(row).toEqual({ session_id: 'saved', repository_backfill_attempted_at_ms: null });
    const indexes = db.prepare('PRAGMA index_list(session_usage_turns)').all() as { name: string }[];
    expect(indexes.map((index) => index.name)).toEqual(expect.arrayContaining([
      'idx_session_usage_backfill_rowid', 'idx_session_usage_codex_run',
    ]));
    store.close();
  });

  it('creates the S0012 import status table and nullable live coverage columns on a fresh store', async () => {
    const store = new SessionStoreDatabase(path.join(dir, 'fresh.sqlite'), logger, openDb);
    const db = await store.ready();
    const status = db.prepare('PRAGMA table_info(usage_import_status)').all() as { name: string; notnull: number; pk: number }[];
    expect(status.map((column) => column.name)).toEqual([
      'source_id', 'state', 'window_start_ms', 'first_pass_started_at_ms', 'caught_up_at_ms',
      'last_pass_at_ms', 'last_error', 'malformed_records', 'skipped_records', 'updated_at_ms', 'cycle_incomplete',
    ]);
    expect(status.find((column) => column.name === 'source_id')?.pk).toBe(1);
    const coverage = db.prepare('PRAGMA table_info(session_usage_coverage)').all() as { name: string; notnull: number }[];
    expect(coverage).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'first_captured_at_ms', notnull: 1 }),
      expect.objectContaining({ name: 'last_captured_at_ms', notnull: 1 }),
      expect.objectContaining({ name: 'live_first_captured_at_ms', notnull: 0 }),
      expect.objectContaining({ name: 'live_last_captured_at_ms', notnull: 0 }),
    ]));
    expect(() => db.prepare(`INSERT INTO usage_import_status (source_id, state, updated_at_ms)
      VALUES ('grok-updates', 'done', 1)`).run()).toThrow();
    store.close();
  });

  it('upgrades version 14 with complete-by-default coverage and retains partial coverage across restart', async () => {
    const file = path.join(dir, 'upgrade-v14.sqlite');
    const oldDb = openDb(file);
    try {
      await new SqliteMigrationRunner(oldDb, logger).applyAll(
        SESSION_STORE_MIGRATIONS.filter(migration => migration.version <= 14), { vecExtensionLoaded: false },
      );
      oldDb.exec(`INSERT INTO usage_import_status (source_id, state, last_pass_at_ms, caught_up_at_ms, updated_at_ms)
        VALUES ('codex-rollout', 'caught-up', 10, 20, 30)`);
    } finally { oldDb.close(); }

    const store = new SessionStoreDatabase(file, logger, openDb);
    const times = { lastPassAtMs: 10, caughtUpAtMs: 20 };
    try {
      const stats = new SessionStatsRepository(store);
      expect(await stats.getUsageImportStatuses()).toEqual([
        expect.objectContaining({ ...times, state: 'caught-up', cycleIncomplete: false, updatedAtMs: 30 }),
      ]);
      const cursors = new SqliteUsageCursorRepository(store, stats);
      await cursors.saveImportStatus('codex-rollout', { state: 'importing', cycleIncomplete: true });
    } finally { store.close(); }

    const restarted = new SessionStoreDatabase(file, logger, openDb);
    try {
      const stats = new SessionStatsRepository(restarted);
      const cursors = new SqliteUsageCursorRepository(restarted, stats);
      const row = await cursors.loadImportStatus('codex-rollout');
      expect(row).toMatchObject({ ...times, state: 'importing', cycleIncomplete: true });
      expect(await stats.getUsageImportStatuses()).toEqual([row]);
    } finally { restarted.close(); }
  });

  it('upgrades a populated version 11 store: live-only coverage and native ids from detail_json', async () => {
    const file = path.join(dir, 'upgrade-v11.sqlite');
    const oldDb = openDb(file);
    await new SqliteMigrationRunner(oldDb, logger).applyAll(SESSION_STORE_MIGRATIONS.filter((migration) => migration.version <= 11), { vecExtensionLoaded: false });
    oldDb.exec(`INSERT INTO sessions
      (session_id, workspace_key, workspace_path, host, name, created_at, last_active_at,
       summary_json, detail_json, updated_at, ledger_workspace_key) VALUES
      ('ps-1', '/ws/a', '/ws/a', 'electron', 'A', 1, 1, '{}',
        '{"providerSessionThread":{"nativeSessionId":"native-1"}}', 1, '/ws/a'),
      ('ps-bad', '/ws/a', '/ws/a', 'electron', 'B', 1, 1, '{}', 'not json', 1, '/ws/a'),
      ('ps-kept', '/ws/a', '/ws/a', 'electron', 'C', 1, 1, '{}',
        '{"providerSessionThread":{"nativeSessionId":"other"}}', 1, '/ws/a'),
      ('lane-1', '/ws/a', '/ws/a', 'electron', 'D', 1, 1, '{}',
        '{"providerSessionThread":{"nativeSessionId":"lane-native"}}', 1, '/ws/a');
      INSERT INTO session_usage_turns
        (session_id, producer, run_id, native_thread_id, turn_id, model_id, event_key,
         occurred_at_ms, provider_id, cost_authority, source, revision, workspace_key, billable) VALUES
      ('ps-1', 'provider-session', 'r', NULL, 't', 'm', 'live-a', 200, 'grok', 'unpriced', 'live', 1, '/ws/a', 1),
      ('ps-bad', 'provider-session', 'r', NULL, 't', 'm', 'live-b', 300, 'grok', 'unpriced', 'live', 1, '/ws/a', 1),
      ('ps-kept', 'provider-session', 'r', 'kept', 't', 'm', 'live-c', 250, 'grok', 'unpriced', 'live', 1, '/ws/a', 1),
      ('lane-1', 'cli-lane', 'r', NULL, 't', 'm', 'live-d', 150, 'grok', 'unpriced', 'live', 1, NULL, 1),
      ('lane-1', 'cli-lane', 'r', NULL, 't', 'm', 'live-unbilled', 10, 'grok', 'unpriced', 'live', 1, '/ws/a', 0),
      ('replay-1', 'transcript-replay', 'r', 'replay-1', 't', 'm', 'replay-a', 50, 'grok', 'unpriced', 'replay', 1, '/ws/a', 1),
      ('replay-2', 'transcript-replay', 'r', 'replay-2', 't', 'm', 'replay-b', 900, 'grok', 'unpriced', 'replay', 1, '/ws/a', 1),
      ('replay-3', 'transcript-replay', 'r', 'replay-3', 't', 'm', 'replay-c', 70, 'codex', 'unpriced', 'replay', 1, '/ws/replay-only', 1);
      INSERT INTO session_usage_coverage (workspace_key, first_captured_at_ms, last_captured_at_ms) VALUES
      ('/ws/a', 50, 900), ('/ws/replay-only', 70, 70);`);
    oldDb.close();

    const store = new SessionStoreDatabase(file, logger, openDb);
    const db = await store.ready();
    const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[])
      .map((row) => row.version);
    expect(versions).toContain(12);
    expect(db.prepare(`SELECT workspace_key, first_captured_at_ms, last_captured_at_ms,
      live_first_captured_at_ms, live_last_captured_at_ms FROM session_usage_coverage ORDER BY workspace_key`).all())
      .toEqual([
        { workspace_key: '/ws/a', first_captured_at_ms: 50, last_captured_at_ms: 900,
          live_first_captured_at_ms: 150, live_last_captured_at_ms: 300 },
        { workspace_key: '/ws/replay-only', first_captured_at_ms: 70, last_captured_at_ms: 70,
          live_first_captured_at_ms: null, live_last_captured_at_ms: null },
      ]);
    expect(db.prepare(`SELECT event_key, native_thread_id FROM session_usage_turns
      WHERE event_key IN ('live-a', 'live-b', 'live-c', 'live-d') ORDER BY event_key`).all())
      .toEqual([
        { event_key: 'live-a', native_thread_id: 'native-1' },
        { event_key: 'live-b', native_thread_id: null },
        { event_key: 'live-c', native_thread_id: 'kept' },
        { event_key: 'live-d', native_thread_id: null },
      ]);
    expect(db.prepare('SELECT COUNT(*) AS count FROM usage_import_status').get()).toEqual({ count: 0 });
    store.close();
  });

  it('is independent of ptah.sqlite: a newer main schema does not block it', async () => {
    const main = openDb(path.join(dir, 'ptah.sqlite'));
    main.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at INTEGER);' +
        "INSERT INTO schema_migrations VALUES (999, 'from_a_newer_build', 0);",
    );
    (main as unknown as RawDatabase).close();

    const store = new SessionStoreDatabase(
      path.join(dir, 'sessions.sqlite'),
      logger,
      openDb,
    );
    await expect(store.ready()).resolves.toBeDefined();
    store.close();
  });
  it('never reopens after close, also when close races the first open', async () => {
    const file = path.join(dir, 'sessions.sqlite');
    const opened: RawDatabase[] = [];
    const tracking = (dbPath: string) => {
      const db = openDb(dbPath);
      opened.push(db as unknown as RawDatabase);
      return db;
    };
    const store = new SessionStoreDatabase(file, logger, tracking);
    await store.ready();
    store.close();
    await expect(store.ready()).rejects.toThrow('Session store is closed');
    expect(opened).toHaveLength(1);

    const racing = new SessionStoreDatabase(path.join(dir, 'racing.sqlite'), logger, tracking);
    const pending = racing.ready();
    racing.close();
    await expect(pending).rejects.toThrow('Session store is closed');
    expect(opened).toHaveLength(2);
    // The connection the racing open made was closed, not kept.
    expect(() => opened[1].prepare('SELECT 1')).toThrow();
  });
});

describeDb('SqliteSessionRecordRepository', () => {
  let dir: string;
  let store: SessionStoreDatabase;
  let electron: SqliteSessionRecordRepository;
  let cli: SqliteSessionRecordRepository;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-session-repo-'));
    store = new SessionStoreDatabase(
      path.join(dir, 'sessions.sqlite'),
      logger,
      openDb,
    );
    electron = new SqliteSessionRecordRepository(store, 'electron');
    cli = new SqliteSessionRecordRepository(store, 'cli');
  });
  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips a record by id and replaces it on upsert', async () => {
    const first = record();
    await electron.upsert(first);
    expect(await electron.get(first.sessionId)).toEqual(first);

    const renamed = record({
      name: 'Renamed',
      lastActiveAt: 3000,
      detail: { sessionId: first.sessionId, name: 'Renamed' },
    });
    await electron.upsert(renamed);
    expect(await electron.get(first.sessionId)).toEqual(renamed);
  });

  it('returns null for an unknown id and forgets a deleted one', async () => {
    expect(
      await electron.get('22222222-2222-4222-8222-222222222222'),
    ).toBeNull();
    const r = record();
    await electron.upsert(r);
    await electron.delete(r.sessionId);
    expect(await electron.get(r.sessionId)).toBeNull();
  });

  it('lists one project newest first, whatever spelling the path has', async () => {
    await electron.upsert(
      record({
        sessionId: 'a-old',
        workspacePath: '/work/alpha',
        lastActiveAt: 10,
      }),
    );
    await electron.upsert(
      record({
        sessionId: 'a-new',
        workspacePath: '/work/alpha/',
        lastActiveAt: 30,
      }),
    );
    await electron.upsert(
      record({ sessionId: 'b', workspacePath: '/work/beta', lastActiveAt: 20 }),
    );

    const alpha = await electron.listForWorkspace('/work/alpha//');
    expect(alpha.map((r) => r.sessionId)).toEqual(['a-new', 'a-old']);
    const all = await electron.listAll();
    expect(all.map((r) => r.sessionId)).toEqual(['a-new', 'b', 'a-old']);
  });

  it('hides child sessions unless asked', async () => {
    await electron.upsert(record({ sessionId: 'parent' }));
    await electron.upsert(record({ sessionId: 'child', isChild: true }));
    expect(
      (await electron.listForWorkspace('/work/alpha')).map((r) => r.sessionId),
    ).toEqual(['parent']);
    expect(
      (
        await electron.listForWorkspace('/work/alpha', {
          includeChildren: true,
        })
      ).length,
    ).toBe(2);
  });

  it('stamps its own host, lists only that host, and reads any host by id', async () => {
    await electron.upsert(record({ sessionId: 'desk', host: 'cli' }));
    expect((await electron.get('desk'))?.host).toBe('electron');
    await cli.upsert(record({ sessionId: 'term', host: 'cli' }));
    expect((await electron.get('term'))?.host).toBe('cli');

    expect((await electron.listAll()).map((r) => r.sessionId)).toEqual([
      'desk',
    ]);
    expect((await cli.listAll()).map((r) => r.sessionId)).toEqual(['term']);
    expect(await electron.get('term')).not.toBeNull();
  });

  it('keeps migration receipts per host, source and fingerprint', async () => {
    expect(await electron.hasMigrationSource('/ws/a', 'f1')).toBe(false);
    await electron.recordMigrationSource('/ws/a', 'f1', 3);
    await electron.recordMigrationSource('/ws/a', 'f1', 3);
    expect(await electron.hasMigrationSource('/ws/a', 'f1')).toBe(true);
    expect(await electron.hasMigrationSource('/ws/a', 'f2')).toBe(false);
    expect(await cli.hasMigrationSource('/ws/a', 'f1')).toBe(false);
  });

  it('keeps a projectless session out of project lists but in listAll', async () => {
    await electron.upsert(
      record({ sessionId: 'orchestrator', workspacePath: null }),
    );
    expect(await electron.listForWorkspace('/work/alpha')).toEqual([]);
    expect((await electron.listAll()).map((r) => r.sessionId)).toEqual([
      'orchestrator',
    ]);
  });
});

describeDb('SqliteHostRunLeaseRepository', () => {
  let dir: string;
  let file: string;
  let electronStore: SessionStoreDatabase;
  let cliStore: SessionStoreDatabase;
  let electron: SqliteHostRunLeaseRepository;
  let cli: SqliteHostRunLeaseRepository;

  // Two connections to one file: the Electron and CLI processes.
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-host-run-lease-'));
    file = path.join(dir, 'sessions.sqlite');
    electronStore = new SessionStoreDatabase(file, logger, openDb);
    cliStore = new SessionStoreDatabase(file, logger, openDb);
    electron = new SqliteHostRunLeaseRepository(electronStore);
    cli = new SqliteHostRunLeaseRepository(cliStore);
  });
  afterEach(() => {
    electronStore.close();
    cliStore.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('shows one connection the beats and withdrawal of the other', async () => {
    expect(await cli.get('run-a')).toBeNull();
    await electron.beat('run-a', 4242, 1000);
    expect(await cli.get('run-a')).toEqual({
      hostRunId: 'run-a',
      pid: 4242,
      heartbeatAt: 1000,
    });

    await electron.beat('run-a', 4242, 31_000);
    expect((await cli.get('run-a'))?.heartbeatAt).toBe(31_000);

    await electron.withdraw('run-a');
    expect(await cli.get('run-a')).toBeNull();
    await expect(electron.withdraw('run-a')).resolves.toBeUndefined();
  });

  it('lists only leases older than the cutoff and deletes nothing', async () => {
    await electron.beat('old', 1, 1_000);
    await electron.beat('edge', 2, 5_000);
    await cli.beat('recent', 3, 9_000);

    expect(await cli.listStale(5_000)).toEqual([
      { hostRunId: 'old', pid: 1, heartbeatAt: 1_000 },
    ]);
    expect(await electron.get('old')).not.toBeNull();

    // The caller prunes a lease it proved dead by withdrawing it.
    await cli.withdraw('old');
    expect(await cli.listStale(5_000)).toEqual([]);
  });

  it('deletes conditionally: a renewed or re-owned lease survives', async () => {
    await electron.beat('run-a', 4242, 1_000);
    const observed = { hostRunId: 'run-a', pid: 4242, heartbeatAt: 1_000 };

    await electron.beat('run-a', 4242, 31_000);
    expect(await cli.withdrawIfUnchanged(observed)).toBe(false);
    expect(await cli.withdrawIfUnchanged({ ...observed, pid: 7, heartbeatAt: 31_000 })).toBe(false);
    expect((await cli.get('run-a'))?.heartbeatAt).toBe(31_000);

    expect(await cli.withdrawIfUnchanged({ ...observed, heartbeatAt: 31_000 })).toBe(true);
    expect(await electron.get('run-a')).toBeNull();
  });

  it('reads a malformed row as no lease', async () => {
    const db = await electronStore.ready();
    db.prepare(
      'INSERT INTO host_run_leases (host_run_id, pid, heartbeat_at) VALUES (?, ?, ?)',
    ).run('bad', 0, 1_000);

    expect(await cli.get('bad')).toBeNull();
    expect(await cli.listStale(5_000)).toEqual([]);
  });
});
