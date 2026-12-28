/**
 * The knowledge vector adapter on real sqlite-vec.
 *
 * The distance tests must run against the real extension: they prove that the
 * index reports L2 and that the adapter converts it to the cosine distance the
 * refusal floor is defined on. A fake would only repeat the assumption.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type Space,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { KnowledgeStore } from '../store/knowledge.store';
import {
  KnowledgeVectorIndexUnavailableError,
  KnowledgeVectorStoreAdapter,
} from './knowledge-vector.adapter';
import {
  LocalKnowledgeEmbedderAdapter,
  type LocalEmbeddingSource,
} from './local-embedder.adapter';

const Database = require('better-sqlite3') as new (
  file: string,
) => SqliteDatabase;
const vec = require('sqlite-vec') as { getLoadablePath(): string };

const DIM = 32;
const space: Space = {
  providerId: 'local',
  endpointId: 'local',
  modelId: 'fake',
  dim: DIM,
  formatRevision: 'v1',
};

/** A unit vector at `degrees` from the first axis, in the first two axes. */
function at(degrees: number): Float32Array {
  const vector = new Float32Array(DIM);
  vector[0] = Math.cos((degrees * Math.PI) / 180);
  vector[1] = Math.sin((degrees * Math.PI) / 180);
  return vector;
}

describe('KnowledgeVectorStoreAdapter', () => {
  let bases = 0;
  let root: string;
  let db: SqliteDatabase;
  let local: LocalEmbeddingSource & { embed: jest.Mock };
  let logger: { debug: jest.Mock; warn: jest.Mock };
  let adapter: KnowledgeVectorStoreAdapter;

  async function open(withVec: boolean): Promise<void> {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-adapter-'));
    db = new Database(path.join(root, 'test.db'));
    db.pragma('foreign_keys = ON');
    if (withVec) db.loadExtension?.(vec.getLoadablePath());
    const quiet = {
      info: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
      error: jest.fn(),
    };
    await new SqliteMigrationRunner(db, quiet as never, undefined, root).applyAll(
      MIGRATIONS,
      { vecExtensionLoaded: withVec },
    );
    local = { space, available: true, embed: jest.fn(async () => [at(0)]) };
    logger = { debug: jest.fn(), warn: jest.fn() };
    adapter = new KnowledgeVectorStoreAdapter(
      { db },
      new LocalKnowledgeEmbedderAdapter(() => local),
      logger,
    );
  }

  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** One base with `count` chunks; returns the base id and the chunk rowids. */
  function seedBase(count: number): { baseId: string; rowids: number[] } {
    const store = new KnowledgeStore({ db });
    const baseId = store.createBase({ name: `Handbook ${++bases}` }).id;
    const sourceId = store.addSource({
      baseId,
      kind: 'markdown-folder',
      title: 'Docs',
      rootPath: 'docs',
      capturedDate: '2026-01-01',
    }).id;
    db.prepare(
      `INSERT INTO knowledge_document(id,source_id,relative_path,title,content_hash,extracted_text,quality_status,extracted_at,updated_at)
       VALUES (?,?,'a.md','A',?,'body','pass',1,1)`,
    ).run(`doc-${baseId}`, sourceId, `hash-${baseId}`);
    const rowids = Array.from({ length: count }, (_unused, ord) => {
      const id = `${baseId}-${ord}`;
      db.prepare(
        `INSERT INTO knowledge_chunk(id,document_id,source_id,base_id,ord,section_path,heading,anchor,text,token_count,created_at)
         VALUES (?,?,?,?,?,'A','A','a','needle',1,1)`,
      ).run(id, `doc-${baseId}`, sourceId, baseId, ord);
      return (
        db.prepare('SELECT rowid FROM knowledge_chunk WHERE id = ?').get(id) as {
          rowid: number;
        }
      ).rowid;
    });
    return { baseId, rowids };
  }

  function query(baseId: string, deadlineMs?: number, limit = 10) {
    return adapter.candidates({ baseId, query: 'question', limit, deadlineMs });
  }

  describe('with sqlite-vec', () => {
    beforeEach(() => open(true));

    it('reports cosine distance, not L2', async () => {
      const { baseId, rowids } = seedBase(4);
      await adapter.write(
        [0, 60, 90, 180].map((degrees, index) => ({
          rowid: rowids[index],
          vector: at(degrees),
        })),
      );
      const result = await query(baseId);
      expect(result).toMatchObject({ available: true, degraded: false });
      expect(result.candidates.map(({ rowid }) => rowid)).toEqual(rowids);
      // 1 - cos: the L2 values would be 0, 1, 1.414 and 2.
      [0, 0.5, 1, 2].forEach((expected, index) =>
        expect(result.candidates[index].distance).toBeCloseTo(expected, 5),
      );
    });

    it('restricts the KNN to the base, even when another base is nearer', async () => {
      const mine = seedBase(1);
      const other = seedBase(3);
      await adapter.write([
        { rowid: mine.rowids[0], vector: at(90) },
        ...other.rowids.map((rowid) => ({ rowid, vector: at(0) })),
      ]);
      const { candidates } = await query(mine.baseId, undefined, 1);
      expect(candidates.map(({ rowid }) => rowid)).toEqual(mine.rowids);
    });

    it('applies the release predicate inside the KNN, so a withheld passage takes no slot', async () => {
      const { baseId, rowids } = seedBase(3);
      // The two nearest passages are single-vendor and withheld; the only
      // releasable one is the furthest. A post-filter over limit 2 would
      // return nothing.
      db.prepare(
        "UPDATE knowledge_chunk SET binding = 'vendor-specific' WHERE rowid IN (?, ?)",
      ).run(rowids[0], rowids[1]);
      await adapter.write(
        [0, 30, 90].map((degrees, index) => ({
          rowid: rowids[index],
          vector: at(degrees),
        })),
      );
      const result = await adapter.candidates({
        baseId,
        query: 'question',
        limit: 2,
        deadlineMs: undefined,
        eligible: { sql: 'kc.binding IN (?)', params: ['neutral'] },
      });
      expect(result.candidates.map(({ rowid }) => rowid)).toEqual([rowids[2]]);
    });

    it('omits a chunk that is not searchable', async () => {
      const { baseId, rowids } = seedBase(2);
      await adapter.write(rowids.map((rowid) => ({ rowid, vector: at(0) })));
      db.prepare(
        'UPDATE knowledge_chunk SET is_searchable = 0 WHERE rowid = ?',
      ).run(rowids[0]);
      const { candidates } = await query(baseId);
      expect(candidates.map(({ rowid }) => rowid)).toEqual([rowids[1]]);
    });

    it('replaces the vector of a rowid written twice', async () => {
      const { baseId, rowids } = seedBase(1);
      await adapter.write([{ rowid: rowids[0], vector: at(180) }]);
      await adapter.write([{ rowid: rowids[0], vector: at(0) }]);
      const { candidates } = await query(baseId);
      expect(candidates).toHaveLength(1);
      expect(candidates[0].distance).toBeCloseTo(0, 5);
    });

    it('skips the KNN once the deadline has passed', async () => {
      const { baseId, rowids } = seedBase(1);
      await adapter.write([{ rowid: rowids[0], vector: at(0) }]);
      expect(await query(baseId, performance.now() - 1)).toEqual({
        candidates: [],
        degraded: true,
        localFallback: false,
        available: true,
      });
    });

    it('writes no vector for a chunk that no longer exists', async () => {
      const { baseId, rowids } = seedBase(2);
      db.prepare('DELETE FROM knowledge_chunk WHERE rowid = ?').run(rowids[0]);
      await adapter.write(rowids.map((rowid) => ({ rowid, vector: at(0) })));
      // A vector for the deleted rowid would be an orphan that a later chunk
      // reusing the rowid inherits.
      const shadow = db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name GLOB 'knowledge_chunks_vec_*_rowids'",
        )
        .get() as { name: string };
      const stored = db.prepare(`SELECT rowid FROM ${shadow.name}`).all();
      expect(stored).toHaveLength(1);
      const { candidates } = await query(baseId);
      expect(candidates.map(({ rowid }) => rowid)).toEqual([rowids[1]]);
    });

    it('reports a failure that arrives after the deadline instead of hiding it as slowness', async () => {
      const { baseId, rowids } = seedBase(1);
      await adapter.write([{ rowid: rowids[0], vector: at(0) }]);
      local.embed.mockRejectedValue(new Error('worker exited on question'));
      const result = await query(baseId, performance.now() - 1);
      expect(result).toMatchObject({ degraded: true, available: true });
      expect(logger.warn).toHaveBeenCalledWith(
        '[knowledge] Vector search unavailable',
        expect.objectContaining({ cause: 'deadline-exceeded' }),
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('question');
    });

    it('answers unavailable, warns once and logs no text when the model fails', async () => {
      const { baseId, rowids } = seedBase(1);
      await adapter.write([{ rowid: rowids[0], vector: at(0) }]);
      local.embed.mockRejectedValue(new Error('failed on question'));
      for (let run = 0; run < 2; run++) {
        expect(await query(baseId)).toEqual({
          candidates: [],
          degraded: false,
          localFallback: false,
          available: false,
        });
      }
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('question');
    });

    it('answers unavailable before anything was embedded', async () => {
      const { baseId } = seedBase(1);
      expect(await query(baseId)).toMatchObject({ available: false });
      expect(local.embed).not.toHaveBeenCalled();
    });
  });

  describe('without sqlite-vec', () => {
    beforeEach(() => open(false));

    it('fails a write closed and answers a search as unavailable', async () => {
      const { baseId, rowids } = seedBase(1);
      await expect(
        adapter.write([{ rowid: rowids[0], vector: at(0) }]),
      ).rejects.toThrow(KnowledgeVectorIndexUnavailableError);
      expect(await query(baseId)).toMatchObject({
        candidates: [],
        available: false,
      });
    });

    it('does not throw out of a search when the database is closed', async () => {
      const { baseId } = seedBase(1);
      db.close();
      expect(await query(baseId)).toMatchObject({ available: false });
    });
  });
});
