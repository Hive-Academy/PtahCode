import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';

const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};
const options = { vecExtensionLoaded: false };

const SCHEMA_SQL =
  "SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name";

describe('session store migrations', () => {
  let db: DatabaseSync;
  let runner: SqliteMigrationRunner;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    runner = new SqliteMigrationRunner(db as unknown as SqliteDatabase, logger);
  });

  afterEach(() => db.close());

  const applyUpTo = (version: number) =>
    runner.applyAll(
      SESSION_STORE_MIGRATIONS.filter(
        (migration) => migration.version <= version,
      ),
      options,
    );

  it('migrates a fresh session store to the latest version and skips applied migrations on rerun', async () => {
    const latest =
      SESSION_STORE_MIGRATIONS[SESSION_STORE_MIGRATIONS.length - 1].version;
    const initial = await runner.applyAll(SESSION_STORE_MIGRATIONS, options);
    expect(initial.finalVersion).toBe(latest);
    expect(initial.appliedVersions).toHaveLength(
      SESSION_STORE_MIGRATIONS.length,
    );

    const rerun = await runner.applyAll(SESSION_STORE_MIGRATIONS, options);
    expect(rerun).toEqual({
      finalVersion: latest,
      appliedVersions: [],
      skippedVersions: initial.appliedVersions,
    });
  });

  it('S0014 adds only the two tables and preserves existing usage rows and keys', async () => {
    await applyUpTo(13);
    db.exec(`INSERT INTO session_usage_turns
      (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms, provider_id,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, known_cost_micro_usd,
       cost_authority, source, revision, workspace_key, native_thread_id)
      VALUES ('legacy-session', 'transcript-replay', 'thread', 'turn', 'gpt-5', 'codex:thread:0:42',
        100, 'openai-codex', 100, 20, 10, 0, 42, 'model-priced', 'replay', 1, '/work/a', 'thread')`);
    const turns = db.prepare('SELECT rowid, * FROM session_usage_turns');
    const schema = db.prepare(SCHEMA_SQL);
    const originalTurns = turns.all();
    const originalSchema = schema.all();

    const result = await applyUpTo(14);
    expect(result.appliedVersions).toEqual([14]);
    expect(turns.all()).toEqual(originalTurns);
    const updatedSchema = schema.all();
    expect(
      updatedSchema.filter(
        (entry) =>
          entry.name !== 'codex_import_key_scope' &&
          entry.name !== 'session_usage_turn_accounts',
      ),
    ).toEqual(originalSchema);
    expect(
      updatedSchema.filter(
        (entry) => !originalSchema.some(({ name }) => entry.name === name),
      ),
    ).toMatchObject([
      { name: 'codex_import_key_scope', type: 'table' },
      { name: 'session_usage_turn_accounts', type: 'table' },
    ]);

    const migration = SESSION_STORE_MIGRATIONS.find(
      ({ version }) => version === 14,
    );
    if (!migration?.sql) throw new Error('S0014 must define static SQL');
    db.exec(migration.sql);
    expect(schema.all()).toEqual(updatedSchema);
    expect(turns.all()).toEqual(originalTurns);
  });

  it('S0016 preserves populated v15 usage rows and totals on upgrade and rerun', async () => {
    await applyUpTo(15);
    db.exec(`INSERT INTO session_usage_turns
      (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms, provider_id,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, known_cost_micro_usd,
       cost_authority, source, revision, workspace_key, native_thread_id)
      VALUES ('legacy-session', 'transcript-replay', 'thread', 'turn', 'gpt-5', 'codex:thread:0:42',
        100, 'openai-codex', 100, 20, 10, 0, 42, 'model-priced', 'replay', 1, '/work/a', 'thread')`);
    const turns = db.prepare('SELECT rowid, * FROM session_usage_turns');
    const before = turns.all();
    expect((await applyUpTo(16)).appliedVersions).toEqual([16]);
    db.exec(
      'INSERT INTO session_first_call_metrics (input_tokens) VALUES (999)',
    );
    expect((await applyUpTo(16)).appliedVersions).toEqual([]);
    expect(turns.all()).toEqual(before);
    expect(
      db
        .prepare('SELECT SUM(input_tokens) AS total FROM session_usage_turns')
        .get(),
    ).toEqual({ total: 100 });
  });

  it('S0017 adds NULL rate columns to a populated v16 store and keeps its rows', async () => {
    await applyUpTo(16);
    db.exec(`INSERT INTO session_usage_turns
      (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms, provider_id,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, known_cost_micro_usd,
       cost_authority, source, revision, workspace_key, native_thread_id)
      VALUES ('legacy-session', 'transcript-replay', 'thread', 'turn', 'gpt-5', 'codex:thread:0:42',
        100, 'openai-codex', 100, 20, 10, 0, 42, 'model-priced', 'replay', 1, '/work/a', 'thread')`);
    const before = db.prepare('SELECT rowid, * FROM session_usage_turns').all();
    expect((await applyUpTo(17)).appliedVersions).toEqual([17]);
    expect((await applyUpTo(17)).appliedVersions).toEqual([]);
    expect(
      db
        .prepare(
          `SELECT input_rate_micro_usd_per_mtok AS i, output_rate_micro_usd_per_mtok AS o,
            cache_read_rate_micro_usd_per_mtok AS cr, cache_creation_rate_micro_usd_per_mtok AS cc,
            pricing_source AS src FROM session_usage_turns`,
        )
        .all(),
    ).toEqual([{ i: null, o: null, cr: null, cc: null, src: null }]);
    const after = db
      .prepare('SELECT rowid, * FROM session_usage_turns')
      .all() as Array<Record<string, unknown>>;
    for (const row of after) {
      for (const key of [
        'input_rate_micro_usd_per_mtok',
        'output_rate_micro_usd_per_mtok',
        'cache_read_rate_micro_usd_per_mtok',
        'cache_creation_rate_micro_usd_per_mtok',
        'pricing_source',
      ])
        delete row[key];
    }
    expect(after).toEqual(before);
  });

  it('S0015 adds the coverage column to an existing version 14 store without a backfill', async () => {
    await applyUpTo(14);
    db.exec(`INSERT INTO usage_import_status
      (source_id, state, window_start_ms, caught_up_at_ms, last_pass_at_ms, updated_at_ms)
      VALUES ('codex-rollout', 'caught-up', 100, 200, 300, 400)`);
    const schema = db.prepare(SCHEMA_SQL);
    const originalSchema = schema.all();

    const result = await applyUpTo(15);
    expect(result.appliedVersions).toEqual([15]);

    // The existing row keeps every value and defaults to complete coverage.
    expect(db.prepare('SELECT * FROM usage_import_status').all()).toEqual([
      {
        source_id: 'codex-rollout',
        state: 'caught-up',
        window_start_ms: 100,
        first_pass_started_at_ms: null,
        caught_up_at_ms: 200,
        last_pass_at_ms: 300,
        last_error: null,
        malformed_records: 0,
        skipped_records: 0,
        updated_at_ms: 400,
        cycle_incomplete: 0,
      },
    ]);

    // usage_import_status is the only schema entry S0015 rewrites.
    const updatedSchema = schema.all();
    expect(
      updatedSchema.filter((entry) => entry.name !== 'usage_import_status'),
    ).toEqual(
      originalSchema.filter((entry) => entry.name !== 'usage_import_status'),
    );
    expect(
      updatedSchema.find((entry) => entry.name === 'usage_import_status')?.sql,
    ).toContain('cycle_incomplete INTEGER NOT NULL DEFAULT 0');
  });
});
