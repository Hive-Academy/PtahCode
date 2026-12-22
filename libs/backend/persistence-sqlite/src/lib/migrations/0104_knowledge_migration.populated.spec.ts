/**
 * D17 gate — migration 0104 proven on a COPY of a POPULATED database.
 *
 * User decision U5 requires every database change to be additive, and decision
 * D16-REVISED forbids rebuilding `embedding_index_meta`, because its
 * `namespace_id` values literally name the live vector tables. A renumbered id
 * orphans every memory and code vector, and that failure is invisible in a code
 * read. So this test seeds a database through version 103 with session
 * memories, code symbols, registry rows (including `namespace_id = 1`), jobs,
 * dirty keys, code vector keys and populated vector tables, snapshots all of
 * it, applies 0104, RESTARTS the connection, and then asserts six things.
 *
 * This test gates batch B1. No later batch may merge while it fails.
 */
import 'reflect-metadata';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SqliteMigrationRunner } from '../migration-runner';
import { VectorIndexSchemaService } from '../vector-index-schema.service';
import { createMockLogger } from '../testing/mock-logger';
import type { SqliteDatabase } from '../sqlite-connection.service';
import type { Migration } from './index';
import { sql as knowledgeStoreSql } from './0104_knowledge_store';

const KNOWLEDGE_VERSION = 104;

const space = {
  providerId: 'local',
  endpointId: 'local',
  modelId: 'gte',
  dim: 768,
  formatRevision: 'cls',
};

let Database:
  | (new (file: string) => SqliteDatabase & {
      loadExtension?: (p: string) => void;
    })
  | undefined;
let vecExtPath: string | undefined;
let ready = false;
try {
  Database = require('better-sqlite3');
  const sqliteVec = require('sqlite-vec') as { getLoadablePath: () => string };
  vecExtPath = sqliteVec.getLoadablePath();
  const probe = new (Database as NonNullable<typeof Database>)(':memory:');
  probe.loadExtension?.(vecExtPath);
  probe.close();
  ready = true;
} catch {
  ready = false;
}

const maybe = ready ? describe : describe.skip;

interface Snapshot {
  readonly rows: Record<string, unknown[]>;
  readonly vectorTables: { name: string; sql: string }[];
  readonly vectorCounts: Record<string, number>;
  readonly sequence: number | null;
}

/** Tables whose every row must be byte-identical across the migration. */
const PRESERVED_TABLES = [
  'memories',
  'memory_chunks',
  'code_symbols',
  'embedding_index_meta',
  'embedding_index_jobs',
  'embedding_index_dirty',
  'code_vector_keys',
] as const;

maybe('0104_knowledge_store on a populated database (D17)', () => {
  let root: string;
  let file: string;
  let db: SqliteDatabase;

  function open(): SqliteDatabase {
    const opened = new (Database as NonNullable<typeof Database>)(file);
    opened.loadExtension?.(vecExtPath as string);
    return opened;
  }

  function namespacedVectorTables(
    connection: SqliteDatabase,
  ): { name: string; sql: string }[] {
    return connection
      .prepare(
        `SELECT name, COALESCE(sql,'') AS sql FROM sqlite_schema
         WHERE type='table'
           AND (name GLOB 'memory_chunks_vec_[0-9]*' OR name GLOB 'code_symbols_vec_[0-9]*')
           AND name NOT GLOB '*_rowids' AND name NOT GLOB '*_chunks'
           AND name NOT GLOB '*_info' AND name NOT GLOB '*_vector_chunks*'
         ORDER BY name`,
      )
      .all() as { name: string; sql: string }[];
  }

  function snapshot(connection: SqliteDatabase): Snapshot {
    const rows: Record<string, unknown[]> = {};
    for (const table of PRESERVED_TABLES) {
      // Sorted in JS, not SQL: embedding_index_dirty is WITHOUT ROWID, and the
      // preserved tables do not share a sortable column.
      rows[table] = (
        connection.prepare(`SELECT * FROM ${table}`).all() as unknown[]
      )
        .map((row) => JSON.stringify(row))
        .sort();
    }
    const vectorTables = namespacedVectorTables(connection);
    const vectorCounts: Record<string, number> = {};
    for (const { name } of vectorTables) {
      vectorCounts[name] = (
        connection
          .prepare(`SELECT count(*) AS n FROM ${name}_rowids`)
          .get() as { n: number }
      ).n;
    }
    const sequence = connection
      .prepare(
        "SELECT seq FROM sqlite_sequence WHERE name='embedding_index_meta'",
      )
      .get() as { seq: number } | undefined;
    return {
      rows,
      vectorTables,
      vectorCounts,
      sequence: sequence?.seq ?? null,
    };
  }

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-migration-'));
    file = path.join(root, 'populated.db');
    db = open();
    const { MIGRATIONS } = require('./index') as {
      MIGRATIONS: readonly Migration[];
    };
    const runner = new SqliteMigrationRunner(
      db,
      createMockLogger(),
      undefined,
      root,
    );
    const applied = await runner.applyAll(
      MIGRATIONS.filter((m) => m.version < KNOWLEDGE_VERSION),
      { vecExtensionLoaded: true },
    );
    expect(applied.finalVersion).toBeGreaterThanOrEqual(103);
    expect(
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='knowledge_chunk'")
        .get(),
    ).toBeUndefined();

    // Populate: session memories, chunks, a code symbol, then real registry
    // rows and real vector tables through the shipped service, so the snapshot
    // covers live data rather than hand-written DDL.
    db.exec(`
      INSERT INTO memories(id,tier,kind,subject,content,created_at,updated_at,last_used_at)
        VALUES ('m1','core','fact','subject-a','body-a',1,1,1),
               ('m2','recall','fact','subject-b','body-b',2,2,2);
      INSERT INTO memory_chunks(id,memory_id,ord,text,token_count,created_at)
        VALUES ('c1','m1',0,'needle alpha',2,1),
               ('c2','m2',0,'needle beta',2,2);
      INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,token_count,created_at,updated_at,text_hash)
        VALUES ('s1','/repo','a.ts','function','alpha','code:alpha','needle gamma',2,1,1,'hash-a');
    `);
    const schema = new VectorIndexSchemaService(db);
    const memoryHandle = schema.ensure(space, 'memory');
    const codeHandle = schema.ensure(space, 'code');
    if (!memoryHandle || !codeHandle)
      throw new Error('Expected memory and code vector tables in the fixture');
    expect(memoryHandle.namespaceId).toBe(1);
    db.prepare(
      `INSERT INTO ${memoryHandle.table}(rowid, embedding) VALUES (?, ?)`,
    ).run(
      BigInt(
        (
          db
            .prepare('SELECT rowid AS id FROM memory_chunks WHERE id=?')
            .get('c1') as { id: number }
        ).id,
      ),
      Buffer.alloc(space.dim * 4),
    );
    db.prepare(
      'INSERT INTO code_vector_keys(namespace_id,text_hash) VALUES (?,?)',
    ).run(codeHandle.namespaceId, 'hash-a');
    db.prepare(
      `INSERT INTO ${codeHandle.table}(rowid, embedding) VALUES (?, ?)`,
    ).run(
      BigInt(
        (
          db
            .prepare(
              'SELECT vector_id AS id FROM code_vector_keys WHERE text_hash=?',
            )
            .get('hash-a') as { id: number }
        ).id,
      ),
      Buffer.alloc(space.dim * 4),
    );
    db.prepare(
      `INSERT INTO embedding_index_jobs(namespace_id,scope,selection_revision,generation,stage,updated_at)
       VALUES (?,'*',0,1,'ready',1)`,
    ).run(memoryHandle.namespaceId);
    db.prepare('INSERT INTO embedding_index_dirty VALUES (?,?,?,?)').run(
      memoryHandle.namespaceId,
      '*',
      'c2',
      'rev-1',
    );
  });

  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('1: contains CREATE statements only', () => {
    // Statement-level check. INSERT inside a trigger body is the only write
    // form allowed, and only because the FTS triggers need it.
    const withoutComments = knowledgeStoreSql.replace(/^\s*--.*$/gm, '');
    const outsideTriggers = withoutComments.replace(
      /CREATE TRIGGER[\s\S]*?\bEND;/gi,
      '',
    );
    for (const forbidden of [
      /\bALTER\s+TABLE\b/i,
      /\bDROP\s+(TABLE|TRIGGER|INDEX|VIEW)\b/i,
      /\bDELETE\s+FROM\b/i,
      /\bUPDATE\s+\w+\s+SET\b/i,
      /\bINSERT\s+INTO\b/i,
      /\bPRAGMA\b/i,
    ]) {
      expect(outsideTriggers).not.toMatch(forbidden);
    }
    const statements = outsideTriggers
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) {
      expect(statement.toUpperCase().startsWith('CREATE')).toBe(true);
    }
  });

  it('2-6: leaves every existing row, vector table and sequence untouched, and installs a knowledge namespace beside them', async () => {
    const before = snapshot(db);
    expect(before.vectorTables.map((t) => t.name)).toEqual([
      'code_symbols_vec_2',
      'memory_chunks_vec_1',
    ]);
    expect(before.vectorCounts['memory_chunks_vec_1']).toBe(1);
    expect(before.vectorCounts['code_symbols_vec_2']).toBe(1);
    expect(before.sequence).not.toBeNull();
    expect(before.rows['memories']).toHaveLength(2);

    const { MIGRATIONS } = require('./index') as {
      MIGRATIONS: readonly Migration[];
    };
    const runner = new SqliteMigrationRunner(
      db,
      createMockLogger(),
      undefined,
      root,
    );
    const result = await runner.applyAll(MIGRATIONS, {
      vecExtensionLoaded: true,
    });
    expect(result.appliedVersions).toContain(KNOWLEDGE_VERSION);

    // Restart: a close and reopen proves nothing was held only in memory.
    db.close();
    db = open();

    const after = snapshot(db);

    // 2: every preserved row is byte-identical.
    for (const table of PRESERVED_TABLES) {
      expect(after.rows[table]).toEqual(before.rows[table]);
    }

    // 3: existing vector table names, DDL and row counts are identical.
    expect(after.vectorTables).toEqual(before.vectorTables);
    expect(after.vectorCounts).toEqual(before.vectorCounts);

    // 6: the embedding_index_meta AUTOINCREMENT sequence is unchanged. This is
    // the assertion that catches the one failure that would orphan every
    // existing vector.
    expect(after.sequence).toBe(before.sequence);

    // 4: a knowledge namespace that also receives namespace_id 1 creates its
    // own vector table and touches neither of the others.
    const knowledge = new VectorIndexSchemaService(db, 'knowledge');
    const knowledgeHandle = knowledge.ensure(space, 'knowledge');
    expect(knowledgeHandle?.namespaceId).toBe(1);
    expect(knowledgeHandle?.table).toBe('knowledge_chunks_vec_1');
    const afterKnowledge = snapshot(db);
    expect(afterKnowledge.vectorTables).toEqual(before.vectorTables);
    expect(afterKnowledge.vectorCounts).toEqual(before.vectorCounts);
    expect(afterKnowledge.sequence).toBe(before.sequence);
    for (const table of PRESERVED_TABLES) {
      expect(afterKnowledge.rows[table]).toEqual(before.rows[table]);
    }

    // 5: referential integrity holds.
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    // The knowledge registry is separate and the shared CHECK still rejects it.
    expect(
      db.prepare('SELECT count(*) AS n FROM knowledge_index_meta').get(),
    ).toEqual({ n: 1 });
    expect(() =>
      db
        .prepare(
          `INSERT INTO embedding_index_meta
           (kind,provider_id,endpoint_id,model_id,dim,format_revision,created_at,updated_at)
           VALUES ('knowledge','local','local','gte',768,'cls',0,0)`,
        )
        .run(),
    ).toThrow(/CHECK/);
  });

  it('7: a build that bundles only up to 103 refuses a 104 database and changes nothing', async () => {
    const { MIGRATIONS } = require('./index') as {
      MIGRATIONS: readonly Migration[];
    };
    await new SqliteMigrationRunner(
      db,
      createMockLogger(),
      undefined,
      root,
    ).applyAll(MIGRATIONS, { vecExtensionLoaded: true });
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();

    const digest = (): string =>
      crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const before = digest();

    // The older build: the same runner, with the migrations it bundles.
    db = open();
    const logicalBefore = snapshot(db);
    await expect(
      new SqliteMigrationRunner(
        db,
        createMockLogger(),
        undefined,
        root,
      ).applyAll(
        MIGRATIONS.filter((m) => m.version < KNOWLEDGE_VERSION),
        { vecExtensionLoaded: true },
      ),
    ).rejects.toThrow(/Refusing to downgrade/);
    expect(snapshot(db)).toEqual(logicalBefore);
    expect(
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='knowledge_chunk'")
        .get(),
    ).toBeDefined();
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    expect(digest()).toBe(before);
    db = open();
  });

  it('keeps the memory lifecycle blind to knowledge rows', async () => {
    const { MIGRATIONS } = require('./index') as {
      MIGRATIONS: readonly Migration[];
    };
    const runner = new SqliteMigrationRunner(
      db,
      createMockLogger(),
      undefined,
      root,
    );
    await runner.applyAll(MIGRATIONS, { vecExtensionLoaded: true });

    // Stored documents must never expire (U5). The lifecycle statements read
    // `memories` only, so a knowledge row cannot be selected by any of them.
    db.exec(`
      INSERT INTO knowledge_base(id,name,created_at,updated_at) VALUES ('b','base',1,1);
      INSERT INTO knowledge_source(id,base_id,kind,title,root_path,captured_date,created_at,updated_at)
        VALUES ('s','b','markdown-folder','docs','/docs','2026-12-21',1,1);
      INSERT INTO knowledge_document(id,source_id,relative_path,title,content_hash,extracted_text,quality_status,extracted_at,updated_at)
        VALUES ('d','s','a.md','A','hash','body','pass',1,1);
      INSERT INTO knowledge_chunk(id,document_id,source_id,base_id,ord,section_path,heading,anchor,text,token_count,created_at)
        VALUES ('kc','d','s','b',0,'A','A','a','knowledge needle',1,1);
    `);
    expect(
      db
        .prepare("SELECT count(*) AS n FROM memories WHERE tier='knowledge'")
        .get(),
    ).toEqual({ n: 0 });
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM memory_chunks WHERE text LIKE '%knowledge needle%'",
        )
        .get(),
    ).toEqual({ n: 0 });
    // The knowledge BM25 corpus is separate, so memory ranking statistics
    // cannot shift when a base is populated.
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM knowledge_chunk_fts WHERE knowledge_chunk_fts MATCH 'needle'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });
});
