import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';

const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const options = { vecExtensionLoaded: false };

describe('session store migration S0014', () => {
  let db: DatabaseSync;
  let runner: SqliteMigrationRunner;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    runner = new SqliteMigrationRunner(db as unknown as SqliteDatabase, logger);
  });

  afterEach(() => db.close());

  it('migrates a fresh session store to version 14 and skips applied migrations on rerun', async () => {
    const initial = await runner.applyAll(SESSION_STORE_MIGRATIONS, options);
    expect(initial.finalVersion).toBe(14);
    expect(initial.appliedVersions).toHaveLength(14);

    const rerun = await runner.applyAll(SESSION_STORE_MIGRATIONS, options);
    expect(rerun).toEqual({
      finalVersion: 14,
      appliedVersions: [],
      skippedVersions: initial.appliedVersions,
    });
  });

  it('adds only the two tables and preserves existing usage rows and keys', async () => {
    await runner.applyAll(SESSION_STORE_MIGRATIONS.filter(({ version }) => version <= 13), options);
    db.exec(`INSERT INTO session_usage_turns
      (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms, provider_id,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, known_cost_micro_usd,
       cost_authority, source, revision, workspace_key, native_thread_id)
      VALUES ('legacy-session', 'transcript-replay', 'thread', 'turn', 'gpt-5', 'codex:thread:0:42',
        100, 'openai-codex', 100, 20, 10, 0, 42, 'model-priced', 'replay', 1, '/work/a', 'thread')`);
    const turns = db.prepare('SELECT rowid, * FROM session_usage_turns');
    const schema = db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name");
    const originalTurns = turns.all();
    const originalSchema = schema.all();

    const result = await runner.applyAll(SESSION_STORE_MIGRATIONS, options);
    expect(result.appliedVersions).toEqual([14]);
    expect(turns.all()).toEqual(originalTurns);
    const updatedSchema = schema.all();
    expect(updatedSchema.filter((entry) => entry.name !== 'codex_import_key_scope' &&
      entry.name !== 'session_usage_turn_accounts')).toEqual(originalSchema);
    expect(updatedSchema.filter((entry) => !originalSchema.some(({ name }) => entry.name === name)))
      .toMatchObject([
        { name: 'codex_import_key_scope', type: 'table' },
        { name: 'session_usage_turn_accounts', type: 'table' },
      ]);

    const migration = SESSION_STORE_MIGRATIONS.find(({ version }) => version === 14);
    if (!migration?.sql) throw new Error('S0014 must define static SQL');
    db.exec(migration.sql);
    expect(schema.all()).toEqual(updatedSchema);
    expect(turns.all()).toEqual(originalTurns);
  });
});
