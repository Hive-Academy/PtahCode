/**
 * Knowledge vector namespace regressions (TASK_2026_2577_b7a3, batch B1).
 *
 * A separate file on purpose. Decision D16-EXTRACTION requires the shipped
 * `vector-index-schema.service.spec.ts` to keep passing with zero edits, so the
 * knowledge cases are added beside it instead of inside it.
 *
 * These cover the two defects that fail SILENTLY when `IndexKind` is widened:
 *  - `handleFor` naming a knowledge namespace `code_symbols_vec_<id>`;
 *  - `needsDeleteTrigger` installing no trigger for local knowledge, leaving an
 *    orphan vector behind a cascaded chunk delete (acceptance criterion 18).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SqliteDatabase } from './sqlite-connection.service';
import { sql as memory } from './migrations/0002_memory';
import { vecSql as local } from './migrations/0007_fix_vec0_rowid';
import { sql as symbols, vecSql as code } from './migrations/0013_code_symbols';
import { vecSql as cleanup } from './migrations/0019_memory_chunks_vec_cleanup';
import { sql as fingerprints } from './migrations/0077_code_symbol_files';
import { sql as registry } from './migrations/0098_embedding_index_meta';
import { sql as knowledgeStore } from './migrations/0104_knowledge_store';
import {
  VectorIndexReader,
  VectorIndexSchemaService,
} from './vector-index-schema.service';
import {
  VECTOR_BASE_TABLE_BY_KIND,
  assertWorkspaceIndexKind,
} from './embedding-index.types';

const Database = require('better-sqlite3') as new (
  file: string,
) => SqliteDatabase;
const vec = require('sqlite-vec') as { getLoadablePath(): string };

const space = {
  providerId: 'local',
  endpointId: 'local',
  modelId: 'gte',
  dim: 768,
  formatRevision: 'cls',
};

function required<T>(value: T | null): T {
  if (value === null) throw new Error('Expected a vector index handle');
  return value;
}

describe('knowledge vector namespaces', () => {
  let root: string;
  let db: SqliteDatabase;
  let shared: VectorIndexSchemaService;
  let knowledge: VectorIndexSchemaService;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-vector-'));
    db = new Database(path.join(root, 'test.db'));
    db.loadExtension?.(vec.getLoadablePath());
    db.exec(
      memory +
        symbols +
        fingerprints +
        registry +
        local +
        code +
        cleanup +
        knowledgeStore,
    );
    db.exec(`
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
      CREATE TABLE schema_migrations_vec_pending(version INTEGER PRIMARY KEY);
      INSERT INTO schema_migrations VALUES (7),(13),(19),(98),(104);
      INSERT INTO knowledge_base(id,name,created_at,updated_at)
        VALUES ('b','base',1,1);
      INSERT INTO knowledge_source(id,base_id,kind,title,root_path,captured_date,created_at,updated_at)
        VALUES ('s','b','markdown-folder','docs','/docs','2026-12-21',1,1);
      INSERT INTO knowledge_document(id,source_id,relative_path,title,content_hash,extracted_text,quality_status,extracted_at,updated_at)
        VALUES ('d','s','a.md','A','hash','body','pass',1,1);
      INSERT INTO knowledge_chunk(id,document_id,source_id,base_id,ord,section_path,heading,anchor,text,token_count,created_at)
        VALUES ('c','d','s','b',0,'A','A','a','needle',1,1);
    `);
    shared = new VectorIndexSchemaService(db);
    knowledge = new VectorIndexSchemaService(db, 'knowledge');
  });

  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('gives all three kinds a distinct vector base name', () => {
    expect(new Set(Object.values(VECTOR_BASE_TABLE_BY_KIND)).size).toBe(3);
    expect(VECTOR_BASE_TABLE_BY_KIND.knowledge).toBe('knowledge_chunks_vec');
    expect(VECTOR_BASE_TABLE_BY_KIND.knowledge).not.toBe(
      VECTOR_BASE_TABLE_BY_KIND.code,
    );
  });

  it('keeps knowledge namespace 1 apart from memory namespace 1', () => {
    // Both registries have their own AUTOINCREMENT sequence, so both hand out
    // namespace_id 1. Only the per-kind base name keeps their tables apart.
    const memoryRoute = shared.register(space, 'memory');
    const knowledgeRoute = knowledge.register(space, 'knowledge');
    expect(memoryRoute.namespaceId).toBe(1);
    expect(knowledgeRoute.namespaceId).toBe(1);

    const memoryHandle = required(shared.ensure(space, 'memory'));
    const knowledgeHandle = required(knowledge.ensure(space, 'knowledge'));
    expect(memoryHandle.table).toBe('memory_chunks_vec_1');
    expect(knowledgeHandle.table).toBe('knowledge_chunks_vec_1');
    expect(knowledgeHandle.table).not.toBe(memoryHandle.table);

    // No namespaced code vector table may appear. The pre-namespace
    // `code_symbols_vec` shadow from migration 0013 is part of the fixture.
    const created = db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'code_symbols_vec_[0-9]*'",
      )
      .all();
    expect(created).toEqual([]);
  });

  it('installs a delete trigger for local knowledge and clears the vector', () => {
    const handle = required(knowledge.ensure(space, 'knowledge'));
    const trigger = db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=?")
      .get(`${handle.table}_ad`) as { sql: string } | undefined;
    expect(trigger?.sql).toContain('AFTER DELETE ON knowledge_chunk');
    expect(trigger?.sql).not.toContain('code_vector_keys');

    const rowid = (
      db
        .prepare('SELECT rowid AS id FROM knowledge_chunk WHERE id=?')
        .get('c') as { id: number }
    ).id;
    db.prepare(
      `INSERT INTO ${handle.table}(rowid, embedding) VALUES (?, ?)`,
    ).run(BigInt(rowid), Buffer.alloc(space.dim * 4));
    expect(
      db.prepare(`SELECT count(*) AS n FROM ${handle.table}_rowids`).get(),
    ).toEqual({ n: 1 });

    // Deleting the source cascades to the chunk; the trigger must clear the
    // vector. Without it the orphan survives (0013_code_symbols.ts:48-49).
    db.pragma('foreign_keys = ON');
    db.prepare('DELETE FROM knowledge_source WHERE id=?').run('s');
    expect(
      db.prepare('SELECT count(*) AS n FROM knowledge_chunk').get(),
    ).toEqual({ n: 0 });
    expect(
      db.prepare(`SELECT count(*) AS n FROM ${handle.table}_rowids`).get(),
    ).toEqual({ n: 0 });
  });

  it('refuses a kind that belongs to the other registry', () => {
    expect(() => shared.lookup(space, 'knowledge')).toThrow(
      /does not belong to the 'memory' registry/,
    );
    expect(() => knowledge.lookup(space, 'memory')).toThrow(
      /does not belong to the 'knowledge' registry/,
    );
    expect(() => knowledge.ensure(space, 'code')).toThrow(
      /does not belong to the 'knowledge' registry/,
    );
  });

  it('writes knowledge jobs and dirty keys into the knowledge registry only', () => {
    knowledge.register(space, 'knowledge');
    shared.register(space, 'memory');
    expect(
      db.prepare('SELECT count(*) AS n FROM knowledge_index_meta').get(),
    ).toEqual({ n: 1 });
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM embedding_index_meta WHERE kind='knowledge'",
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  it('never retires a knowledge namespace', () => {
    knowledge.ensure(space, 'knowledge');
    expect(knowledge.hasRetiredTables()).toBe(false);
    expect(knowledge.retireBatch()).toBe(false);
    // A second local space for the same kind would otherwise retire the first.
    expect(() =>
      knowledge.ensure({ ...space, modelId: 'other' }, 'knowledge'),
    ).toThrow(/retirement is not supported/);
  });

  it('fails closed at a workspace vector boundary', () => {
    expect(() => assertWorkspaceIndexKind('knowledge', 'siteName')).toThrow(
      /siteName covers memory and code namespaces only/,
    );
    expect(() => assertWorkspaceIndexKind('memory', 'siteName')).not.toThrow();
    expect(() => assertWorkspaceIndexKind('code', 'siteName')).not.toThrow();
  });

  it('keeps a default reader on the shared registry', () => {
    // A default instance must behave exactly as before this change.
    const reader = new VectorIndexReader(db);
    expect(reader.lookup(space, 'memory')).toBeNull();
    shared.register(space, 'memory');
    expect(reader.lookup(space, 'memory')?.namespaceId).toBe(1);
  });
});
