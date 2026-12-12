import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import * as skillPipelineArchive from '../skill-pipeline-archive';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { createMockLogger } from '../testing/mock-logger';
import { sql } from './0095_provider_account_codex';
import { MIGRATIONS } from './index';

const columnsByTable = {
  provider_account_ambient_routes: [
    'route_fingerprint',
    'canonical_path',
    'registered_provider',
    'label',
    'label_revision',
    'updated_at',
  ],
  provider_account_last_picks: [
    'workspace_root',
    'provider',
    'scope',
    'account_ref',
    'updated_at',
  ],
  provider_account_codex_run_evidence: [
    'run_id',
    'canonical_path',
    'route_fingerprint',
    'provider',
    'profile_id',
    'credential_kind',
    'identity_hash',
    'credential_revision',
    'label_at_start',
  ],
};

const profileIndex = 'idx_provider_account_codex_run_evidence_profile';
const through0094 = MIGRATIONS.filter((entry) => entry.version < 95);
const through0095 = MIGRATIONS.filter((entry) => entry.version <= 95);
const migrationOptions = { vecExtensionLoaded: false };

// Match 0094's node:sqlite adapter for the runner and older migrations.
function asSqlite(db: DatabaseSync): SqliteDatabase {
  return {
    exec: db.exec.bind(db),
    prepare: db.prepare.bind(db),
    pragma: (pragma: string, options?: { simple?: boolean }) => {
      if (pragma.includes('=')) return db.exec(`PRAGMA ${pragma}`);
      const rows = db.prepare(`PRAGMA ${pragma}`).all();
      return options?.simple ? Object.values(rows[0] ?? {})[0] : rows;
    },
  } as unknown as SqliteDatabase;
}

function insertClaudeRows(db: DatabaseSync): void {
  const fingerprint = 'a'.repeat(64);
  db.prepare(`INSERT INTO provider_account_profiles
    (profile_id, provider, label, canonical_route, route_fingerprint, created_at, updated_at)
    VALUES ('profile-1', 'claude', 'Work', '/account/claude', ?, 1, 2)`)
    .run(fingerprint);
  db.exec(`INSERT INTO provider_account_selections
    (workspace_root, provider, scope, profile_id, revision, updated_at)
    VALUES ('/workspace', 'claude', 'chat', 'profile-1', 3, 4)`);
  db.prepare(`INSERT INTO provider_account_operations
    (operation_id, route_fingerprint, profile_id, provider, kind, auth_epoch,
     expected_revision, owner_id, created_at)
    VALUES ('operation-1', ?, 'profile-1', 'claude', 'sign-in', 0, 1, 'owner-1', 5)`)
    .run(fingerprint);
  db.prepare(`INSERT INTO provider_account_run_bindings
    (run_id, provider, profile_id, route_revision, route_fingerprint, auth_epoch,
     identity_kind, owner_key_hash, created_at)
    VALUES ('run-1', 'claude', 'profile-1', 0, ?, 0, 'unknown', NULL, 6)`)
    .run(fingerprint);
  db.prepare(`INSERT INTO provider_account_run_leases
    (lease_id, run_id, provider, profile_id, route_fingerprint, owner_id, acquired_at)
    VALUES ('lease-1', 'run-1', 'claude', 'profile-1', ?, 'owner-1', 7)`)
    .run(fingerprint);
}

function readClaudeRows(db: DatabaseSync) {
  return [
    db.prepare('SELECT * FROM provider_account_profiles').all(),
    db.prepare('SELECT * FROM provider_account_selections').all(),
    db.prepare('SELECT * FROM provider_account_operations').all(),
    db.prepare('SELECT * FROM provider_account_run_bindings').all(),
    db.prepare('SELECT * FROM provider_account_run_leases').all(),
  ];
}

describe('migration 0095_provider_account_codex', () => {
  let db: DatabaseSync;
  let runner: SqliteMigrationRunner;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    // Archive behavior belongs to 0057. Keep this migration spec in memory.
    jest.spyOn(skillPipelineArchive, 'archiveSkillPipeline').mockReturnValue({
      archivePath: 'verified',
    } as ReturnType<typeof skillPipelineArchive.archiveSkillPipeline>);
    runner = new SqliteMigrationRunner(asSqlite(db), createMockLogger());
  });

  afterEach(() => {
    jest.restoreAllMocks();
    db.close();
  });

  it('registers 0095 once, immediately after 0094', () => {
    const previousIndex = MIGRATIONS.findIndex((entry) => entry.version === 94);
    const migration = { version: 95, name: '0095_provider_account_codex', sql };
    expect(MIGRATIONS.filter((entry) => entry.version === 95)).toEqual([migration]);
    expect(MIGRATIONS[previousIndex + 1]).toEqual(migration);
  });

  it('adds exactly the three expected tables and indexes run evidence by profile', async () => {
    await runner.applyAll(through0094, migrationOptions);
    const listTables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'");
    const previousNames = new Set(listTables.all().map((row) => row['name']));

    const result = await runner.applyAll(through0095, migrationOptions);
    expect(result.appliedVersions).toEqual([95]);
    expect(result.finalVersion).toBe(95);
    expect(listTables.all().map((row) => row['name'])
      .filter((name) => !previousNames.has(name)).sort())
      .toEqual(Object.keys(columnsByTable).sort());

    const tableInfo = db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid');
    for (const [table, columns] of Object.entries(columnsByTable)) {
      expect(tableInfo.all(table).map((row) => row['name'])).toEqual(columns);
    }
    expect(db.prepare(`SELECT name FROM pragma_index_list('provider_account_codex_run_evidence')
      WHERE name = ?`).all(profileIndex)).toEqual([{ name: profileIndex }]);
    expect(db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(profileIndex))
      .toEqual([{ name: 'profile_id' }]);
  });

  it('preserves every existing Claude account row and skips a second runner invocation', async () => {
    await runner.applyAll(through0094, migrationOptions);
    insertClaudeRows(db);
    const before = readClaudeRows(db);

    await runner.applyAll(through0095, migrationOptions);
    expect(readClaudeRows(db)).toStrictEqual(before);

    const repeated = await runner.applyAll(through0095, migrationOptions);
    expect(repeated.appliedVersions).toEqual([]);
    expect(repeated.skippedVersions).toContain(95);
    expect(readClaudeRows(db)).toStrictEqual(before);
  });

  it('replays the static SQL without changing schema or rows', async () => {
    await runner.applyAll(through0095, migrationOptions);
    db.prepare(`INSERT INTO provider_account_codex_run_evidence
      (run_id, canonical_path, route_fingerprint, provider, credential_kind,
       credential_revision, label_at_start)
      VALUES ('run-2', '/account/codex', ?, 'openai-codex', 'chatgpt', 1, 'Default Codex account')`)
      .run('b'.repeat(64));
    const schema = db.prepare('PRAGMA schema_version');
    const changes = db.prepare('SELECT total_changes() AS changes');
    const schemaBefore = schema.get();
    const changesBefore = changes.get();

    db.exec(sql);

    expect(schema.get()).toStrictEqual(schemaBefore);
    expect(changes.get()).toStrictEqual(changesBefore);
  });
});
