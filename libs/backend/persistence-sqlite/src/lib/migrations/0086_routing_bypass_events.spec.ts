import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { createMockLogger } from '../testing/mock-logger';
import { MIGRATIONS } from './index';

function open(file: string, archiveRoot: string) {
  const raw = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  const db = {
    exec: raw.exec.bind(raw),
    prepare: raw.prepare.bind(raw),
    pragma: (statement: string) => {
      if (statement === 'auto_vacuum') return raw.prepare('PRAGMA auto_vacuum').get()?.['auto_vacuum'];
      raw.exec('PRAGMA ' + statement);
      return undefined;
    },
  } as unknown as SqliteDatabase;
  return { raw, runner: new SqliteMigrationRunner(db, createMockLogger(), undefined, archiveRoot) };
}

it('migrates a fresh database through 0086 and ignores duplicate event IDs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-bypass-'));
  const { raw, runner } = open(':memory:', dir);
  try {
    await runner.applyAll(MIGRATIONS, { vecExtensionLoaded: false });
    expect(runner.readAppliedVersions()).toEqual(new Set(
      MIGRATIONS.filter((migration) => !migration.requiresVec || migration.sql).map(({ version }) => version),
    ));
    const columns = raw.prepare('PRAGMA table_info(routing_bypass_events)').all();
    expect(columns.map((column) => column['name'])).toEqual([
      'event_id', 'kind', 'session_id', 'workspace_root', 'lane_id', 'policy', 'has_pin_reason', 'occurred_at',
    ]);
    expect(columns[0]?.['pk']).toBe(1);
    const insert = raw.prepare(`INSERT INTO routing_bypass_events (event_id, kind, session_id, workspace_root, occurred_at)
      VALUES ('event', 'routed', 'session', '/workspace', ?) ON CONFLICT(event_id) DO NOTHING`);
    expect(Number(insert.run(1).changes)).toBe(1);
    expect(Number(insert.run(2).changes)).toBe(0);
  } finally {
    raw.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('reopens a database migrated to 0086 with audit services disabled and rejects an older migration bundle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-bypass-rollback-'));
  const file = join(dir, 'audit.sqlite');
  try {
    const initial = open(file, dir);
    try {
      const before = MIGRATIONS.filter(({ version }) => version <= 84);
      await initial.runner.applyAll(before, { vecExtensionLoaded: false });
      initial.raw.exec(`INSERT INTO lane_outcome_records
        (run_id, executor_kind, lane_id, agent_id, family, model, verdict, ended_at, created_at, updated_at)
        VALUES ('before', 'cli', 'codex', 'old', 'codex', 'model', 'delivered', 1, 1, 1)`);
      await initial.runner.applyAll(MIGRATIONS, { vecExtensionLoaded: false });
    } finally {
      initial.raw.close();
    }
    const reopened = open(file, dir);
    try {
      await expect(reopened.runner.applyAll(MIGRATIONS, { vecExtensionLoaded: false })).resolves.toMatchObject({
        finalVersion: MIGRATIONS[MIGRATIONS.length - 1]?.version, appliedVersions: [],
      });
      expect(reopened.raw.prepare('SELECT run_id, route_id FROM lane_outcome_records').get())
        .toEqual({ run_id: 'before', route_id: null });
      await expect(reopened.runner.applyAll(MIGRATIONS.filter(({ version }) => version < 86)))
        .rejects.toThrow('Refusing to downgrade');
    } finally {
      reopened.raw.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
