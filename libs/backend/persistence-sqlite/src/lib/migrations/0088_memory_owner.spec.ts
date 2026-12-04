import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { createMockLogger } from '../testing/mock-logger';
import { MIGRATIONS } from './index';
import { sql } from './0088_memory_owner';

const BEFORE_0088 = MIGRATIONS.filter(({ version }) => version <= 87);

function open(file: string, archiveRoot: string) {
  const raw = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  const db = {
    exec: raw.exec.bind(raw),
    prepare: raw.prepare.bind(raw),
    pragma: (statement: string) => {
      if (statement === 'auto_vacuum') {
        return raw.prepare('PRAGMA auto_vacuum').get()?.['auto_vacuum'];
      }
      raw.exec('PRAGMA ' + statement);
      return undefined;
    },
  } as unknown as SqliteDatabase;
  return {
    raw,
    runner: new SqliteMigrationRunner(db, createMockLogger(), undefined, archiveRoot),
  };
}

/** A fresh in-memory database migrated through the real registry. */
async function withMigrated(
  prefix: string,
  body: (raw: DatabaseSync) => void,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const { raw, runner } = open(':memory:', dir);
  try {
    await runner.applyAll(MIGRATIONS, { vecExtensionLoaded: false });
    raw.exec('PRAGMA foreign_keys = ON');
    body(raw);
  } finally {
    raw.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function insertMemory(raw: DatabaseSync, id: string, owner: string | null): void {
  raw
    .prepare(
      `INSERT INTO memories (id, tier, kind, content, created_at, updated_at, last_used_at, owner_bot_id)
       VALUES (?, 'core', 'fact', ?, 1, 1, 1, ?)`,
    )
    .run(id, 'content of ' + id, owner);
}

function insertChunk(
  raw: DatabaseSync,
  id: string,
  memoryId: string,
  text: string,
  owned: 0 | 1,
): void {
  raw
    .prepare(
      `INSERT INTO memory_chunks (id, memory_id, ord, text, token_count, created_at, owned)
       VALUES (?, ?, 0, ?, 1, 1, ?)`,
    )
    .run(id, memoryId, text, owned);
}

function chunkIdsMatching(raw: DatabaseSync, table: string, term: string): string[] {
  return raw
    .prepare(
      `SELECT c.id FROM memory_chunks c
       WHERE c.rowid IN (SELECT rowid FROM ${table} WHERE ${table} MATCH ?)
       ORDER BY c.id`,
    )
    .all(term)
    .map((row) => String(row['id']));
}

function docsizeIds(raw: DatabaseSync, table: string): number[] {
  return raw
    .prepare(`SELECT id FROM ${table}_docsize ORDER BY id`)
    .all()
    .map((row) => Number(row['id']));
}

function chunkRowids(raw: DatabaseSync, owned: 0 | 1): number[] {
  return raw
    .prepare('SELECT rowid AS id FROM memory_chunks WHERE owned = ? ORDER BY rowid')
    .all(owned)
    .map((row) => Number(row['id']));
}

describe('0088_memory_owner', () => {
  it('registers version 88 as the last entry, immediately after version 87', () => {
    const entries = MIGRATIONS.filter((migration) => migration.version === 88);
    expect(entries).toEqual([{ version: 88, name: '0088_memory_owner', sql }]);
    expect(MIGRATIONS[MIGRATIONS.indexOf(entries[0]) - 1]?.version).toBe(87);
    expect(MIGRATIONS[MIGRATIONS.length - 1]).toBe(entries[0]);
  });

  it('migrates a ledger at 87 to 88, keeps legacy rows unowned and leaves the FTS index untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'memory-owner-'));
    const file = join(dir, 'memory.sqlite');
    try {
      const { raw, runner } = open(file, dir);
      try {
        await runner.applyAll(BEFORE_0088, { vecExtensionLoaded: false });
        expect(Math.max(...runner.readAppliedVersions())).toBe(87);

        raw.exec(`
          INSERT INTO memories (id, session_id, workspace_root, tier, kind, subject, content,
                                salience, hits, pinned, created_at, updated_at, last_used_at, expires_at)
          VALUES ('m1', 's1', '/ws', 'core', 'fact', 'alpha', 'alpha content', 0.5, 3, 1, 10, 11, 12, NULL),
                 ('m2', NULL, NULL, 'recall', 'event', NULL, 'beta content', 0, 0, 0, 20, 21, 22, 99);
          INSERT INTO memory_chunks (id, memory_id, ord, text, token_count, created_at)
          VALUES ('c1', 'm1', 0, 'legacy zebra chunk', 3, 10),
                 ('c2', 'm1', 1, 'legacy quokka chunk', 3, 11),
                 ('c3', 'm2', 0, 'legacy wombat chunk', 3, 20);
          INSERT INTO observation_queue (session_id, workspace_root, kind, tool_name, captured_at, processed_at)
          VALUES ('s1', '/ws', 'tool', 'Read', 100, NULL),
                 ('s2', NULL, 'prompt', NULL, 200, 201);
        `);

        const read = (query: string) => raw.prepare(query).all();
        const memoriesBefore = read('SELECT * FROM memories ORDER BY id');
        const chunksBefore = read('SELECT * FROM memory_chunks ORDER BY id');
        const queueBefore = read('SELECT * FROM observation_queue ORDER BY id');
        const docsizeBefore = read('SELECT * FROM memory_chunks_fts_docsize ORDER BY id');
        const dataBefore = read('SELECT * FROM memory_chunks_fts_data ORDER BY id');
        expect(memoriesBefore).toHaveLength(2);
        expect(chunksBefore).toHaveLength(3);
        expect(queueBefore).toHaveLength(2);
        expect(docsizeBefore).toHaveLength(3);

        const result = await runner.applyAll(MIGRATIONS, { vecExtensionLoaded: false });
        expect(result.appliedVersions).toEqual([88]);
        expect(result.finalVersion).toBe(88);

        expect(read('SELECT * FROM memories ORDER BY id')).toEqual(
          memoriesBefore.map((row) => ({ ...row, owner_bot_id: null })),
        );
        expect(read('SELECT * FROM memory_chunks ORDER BY id')).toEqual(
          chunksBefore.map((row) => ({ ...row, owned: 0 })),
        );
        expect(read('SELECT * FROM observation_queue ORDER BY id')).toEqual(
          queueBefore.map((row) => ({ ...row, owner_bot_id: null, acting_bot_id: null })),
        );
        expect(read('SELECT * FROM memory_chunks_fts_docsize ORDER BY id')).toEqual(docsizeBefore);
        expect(read('SELECT * FROM memory_chunks_fts_data ORDER BY id')).toEqual(dataBefore);
        expect(chunkIdsMatching(raw, 'memory_chunks_fts', 'zebra')).toEqual(['c1']);
        expect(read('SELECT rowid FROM memory_chunks_owned_fts')).toEqual([]);
      } finally {
        raw.close();
      }

      const reopened = open(file, dir);
      try {
        await expect(
          reopened.runner.applyAll(MIGRATIONS.filter(({ version }) => version < 88)),
        ).rejects.toThrow('Refusing to downgrade');
      } finally {
        reopened.raw.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates the owner columns, the partial owner and actor indexes and the provenance table', async () => {
    await withMigrated('memory-owner-schema-', (raw) => {
      const columns = (table: string) =>
        raw
          .prepare(
            `SELECT name, type, "notnull" AS required, dflt_value AS default_value
             FROM pragma_table_info(?) ORDER BY cid`,
          )
          .all(table);
      expect(columns('memories')).toContainEqual({
        name: 'owner_bot_id', type: 'TEXT', required: 0, default_value: null,
      });
      expect(columns('observation_queue')).toEqual(
        expect.arrayContaining([
          { name: 'owner_bot_id', type: 'TEXT', required: 0, default_value: null },
          { name: 'acting_bot_id', type: 'TEXT', required: 0, default_value: null },
        ]),
      );
      expect(columns('memory_chunks')).toContainEqual({
        name: 'owned', type: 'INTEGER', required: 1, default_value: '0',
      });
      expect(columns('bot_session_provenance').map((column) => column['name'])).toEqual([
        'session_id', 'role', 'state', 'bot_id', 'workspace_root', 'parent_session_id',
        'alias_of', 'refusal_reason', 'created_at', 'updated_at',
      ]);

      const index = (table: string, name: string) => ({
        list: raw
          .prepare(`SELECT name, "unique" AS is_unique, partial FROM pragma_index_list(?) WHERE name = ?`)
          .all(table, name),
        columns: raw
          .prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')
          .all(name)
          .map((row) => row['name']),
      });
      expect(index('observation_queue', 'idx_obs_queue_actor')).toEqual({
        list: [{ name: 'idx_obs_queue_actor', is_unique: 0, partial: 1 }],
        columns: ['acting_bot_id', 'session_id'],
      });
      expect(index('observation_queue', 'idx_obs_queue_owner')).toEqual({
        list: [{ name: 'idx_obs_queue_owner', is_unique: 0, partial: 1 }],
        columns: ['owner_bot_id', 'session_id'],
      });
      expect(index('memories', 'idx_memories_owner_root')).toEqual({
        list: [{ name: 'idx_memories_owner_root', is_unique: 0, partial: 1 }],
        columns: ['owner_bot_id', 'workspace_root'],
      });
      expect(
        index('bot_session_provenance', 'idx_bot_session_provenance_bot').columns,
      ).toEqual(['bot_id']);
      expect(
        index('bot_session_provenance', 'idx_bot_session_provenance_alias'),
      ).toEqual({
        list: [
          { name: 'idx_bot_session_provenance_alias', is_unique: 0, partial: 1 },
        ],
        columns: ['alias_of'],
      });
    });
  });

  it('rejects a non-refused child provenance row without a parent', async () => {
    await withMigrated('memory-owner-provenance-', (raw) => {
      const insert = raw.prepare(
        `INSERT INTO bot_session_provenance
           (session_id, role, state, bot_id, parent_session_id, created_at, updated_at)
         VALUES (?, ?, ?, 'bot-a', ?, 1, 1)`,
      );
      expect(() => insert.run('root', 'root', 'active', null)).not.toThrow();
      expect(() => insert.run('child', 'child', 'active', 'root')).not.toThrow();
      expect(() => insert.run('refused', 'child', 'refused', null)).not.toThrow();
      expect(() => insert.run('orphan', 'child', 'active', null)).toThrow(/CHECK constraint failed/);
      expect(() => insert.run('orphan-alias', 'child', 'aliased', null)).toThrow(
        /CHECK constraint failed/,
      );
      expect(() => insert.run('bad-role', 'peer', 'active', 'root')).toThrow(/CHECK constraint failed/);
      expect(() => insert.run('bad-state', 'root', 'paused', null)).toThrow(/CHECK constraint failed/);
      expect(
        raw.prepare('SELECT session_id FROM bot_session_provenance ORDER BY session_id').all(),
      ).toEqual([{ session_id: 'child' }, { session_id: 'refused' }, { session_id: 'root' }]);
    });
  });

  it('routes owned chunks only to the owned index and unowned chunks only to memory_chunks_fts', async () => {
    await withMigrated('memory-owner-routing-', (raw) => {
      insertMemory(raw, 'owned', 'bot-a');
      insertMemory(raw, 'shared', null);
      insertChunk(raw, 'oc', 'owned', 'secret zebra note', 1);
      insertChunk(raw, 'sc', 'shared', 'public quokka note', 0);

      expect(chunkIdsMatching(raw, 'memory_chunks_owned_fts', 'zebra')).toEqual(['oc']);
      expect(chunkIdsMatching(raw, 'memory_chunks_fts', 'zebra')).toEqual([]);
      expect(chunkIdsMatching(raw, 'memory_chunks_fts', 'quokka')).toEqual(['sc']);
      expect(chunkIdsMatching(raw, 'memory_chunks_owned_fts', 'quokka')).toEqual([]);

      // memory_chunks.owned must match the parent's ownership at insert.
      expect(() => insertChunk(raw, 'bad-owned', 'owned', 'leak', 0)).toThrow(
        'memory_chunks.owned must match the parent owner',
      );
      expect(() => insertChunk(raw, 'bad-shared', 'shared', 'leak', 1)).toThrow(
        'memory_chunks.owned must match the parent owner',
      );
      expect(chunkIdsMatching(raw, 'memory_chunks_fts', 'leak')).toEqual([]);
      expect(chunkIdsMatching(raw, 'memory_chunks_owned_fts', 'leak')).toEqual([]);
    });
  });

  it('keeps a text update in the index of its partition', async () => {
    await withMigrated('memory-owner-update-', (raw) => {
      insertMemory(raw, 'owned', 'bot-a');
      insertMemory(raw, 'shared', null);
      insertChunk(raw, 'oc', 'owned', 'secret zebra note', 1);
      insertChunk(raw, 'sc', 'shared', 'public quokka note', 0);

      raw.exec(`UPDATE memory_chunks SET text = 'secret wombat note' WHERE id = 'oc'`);
      raw.exec(`UPDATE memory_chunks SET text = 'public platypus note' WHERE id = 'sc'`);

      expect(chunkIdsMatching(raw, 'memory_chunks_owned_fts', 'zebra')).toEqual([]);
      expect(chunkIdsMatching(raw, 'memory_chunks_owned_fts', 'wombat')).toEqual(['oc']);
      expect(chunkIdsMatching(raw, 'memory_chunks_fts', 'wombat')).toEqual([]);
      expect(chunkIdsMatching(raw, 'memory_chunks_fts', 'quokka')).toEqual([]);
      expect(chunkIdsMatching(raw, 'memory_chunks_fts', 'platypus')).toEqual(['sc']);
      expect(chunkIdsMatching(raw, 'memory_chunks_owned_fts', 'platypus')).toEqual([]);
      expect(docsizeIds(raw, 'memory_chunks_fts')).toEqual(chunkRowids(raw, 0));
      expect(docsizeIds(raw, 'memory_chunks_owned_fts')).toEqual(chunkRowids(raw, 1));
    });
  });

  it('keeps ownership immutable on memories and on chunks', async () => {
    await withMigrated('memory-owner-immutable-', (raw) => {
      insertMemory(raw, 'owned', 'bot-a');
      insertMemory(raw, 'shared', null);
      insertChunk(raw, 'oc', 'owned', 'secret zebra note', 1);
      insertChunk(raw, 'sc', 'shared', 'public quokka note', 0);

      const immutable = 'memories.owner_bot_id is immutable';
      expect(() => raw.exec(`UPDATE memories SET owner_bot_id = 'bot-a' WHERE id = 'shared'`))
        .toThrow(immutable);
      expect(() => raw.exec(`UPDATE memories SET owner_bot_id = NULL WHERE id = 'owned'`))
        .toThrow(immutable);
      expect(() => raw.exec(`UPDATE memories SET owner_bot_id = 'bot-b' WHERE id = 'owned'`))
        .toThrow(immutable);
      // Rewriting the same owner is not a change.
      expect(() =>
        raw.exec(`UPDATE memories SET owner_bot_id = 'bot-a', content = 'x' WHERE id = 'owned'`),
      ).not.toThrow();

      const mismatch = 'memory_chunks.owned must match the parent owner';
      expect(() => raw.exec(`UPDATE memory_chunks SET owned = 0 WHERE id = 'oc'`)).toThrow(mismatch);
      expect(() => raw.exec(`UPDATE memory_chunks SET owned = 1 WHERE id = 'sc'`)).toThrow(mismatch);
      expect(() => raw.exec(`UPDATE memory_chunks SET memory_id = 'shared' WHERE id = 'oc'`))
        .toThrow(mismatch);
      expect(() => raw.exec(`UPDATE memory_chunks SET memory_id = 'owned' WHERE id = 'sc'`))
        .toThrow(mismatch);

      expect(
        raw.prepare('SELECT id, memory_id, owned FROM memory_chunks ORDER BY id').all(),
      ).toEqual([
        { id: 'oc', memory_id: 'owned', owned: 1 },
        { id: 'sc', memory_id: 'shared', owned: 0 },
      ]);
      expect(raw.prepare('SELECT id, owner_bot_id FROM memories ORDER BY id').all()).toEqual([
        { id: 'owned', owner_bot_id: 'bot-a' },
        { id: 'shared', owner_bot_id: null },
      ]);
    });
  });

  it('routes cascade deletes by old.owned so both docsize tables match their chunk sets', async () => {
    await withMigrated('memory-owner-delete-', (raw) => {
      insertMemory(raw, 'owned-1', 'bot-a');
      insertMemory(raw, 'owned-2', 'bot-a');
      insertMemory(raw, 'shared-1', null);
      insertMemory(raw, 'shared-2', null);
      insertChunk(raw, 'o1a', 'owned-1', 'zebra one', 1);
      insertChunk(raw, 'o1b', 'owned-1', 'zebra two', 1);
      insertChunk(raw, 'o2a', 'owned-2', 'zebra three', 1);
      insertChunk(raw, 's1a', 'shared-1', 'quokka one', 0);
      insertChunk(raw, 's1b', 'shared-1', 'quokka two', 0);
      insertChunk(raw, 's2a', 'shared-2', 'quokka three', 0);

      raw.exec(`DELETE FROM memories WHERE id IN ('owned-1', 'shared-1')`);

      expect(raw.prepare('SELECT id FROM memory_chunks ORDER BY id').all()).toEqual([
        { id: 'o2a' }, { id: 's2a' },
      ]);
      expect(docsizeIds(raw, 'memory_chunks_fts')).toEqual(chunkRowids(raw, 0));
      expect(docsizeIds(raw, 'memory_chunks_owned_fts')).toEqual(chunkRowids(raw, 1));
      expect(chunkIdsMatching(raw, 'memory_chunks_owned_fts', 'zebra')).toEqual(['o2a']);
      expect(chunkIdsMatching(raw, 'memory_chunks_fts', 'quokka')).toEqual(['s2a']);
    });
  });
});
