import type {
  SqliteDatabase,
  SqliteStatement,
} from '@ptah-extension/persistence-sqlite';
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type { MemoryPartition } from '@ptah-extension/memory-contracts';
import { eligibleChunkRowidsSql } from './memory-partition';
import {
  codeVectorCandidates,
  prefilteredVectorCandidates,
} from './scoped-vector-search';
import type { VectorIndexHandle } from '@ptah-extension/persistence-sqlite';
const handle: VectorIndexHandle = {
  kind: 'memory',
  table: 'memory_chunks_vec',
  namespaceId: 1,
  generation: 1,
  selectionRevision: 0,
  dim: 384,
  space: {
    providerId: 'local',
    endpointId: 'local',
    modelId: 'fixture',
    dim: 384,
    formatRevision: 'test',
  },
};
import {
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
  type OwnershipCorpus,
} from './testing/memory-ownership.fixture';

let nativeAvailable = false;
try {
  const Database = require('better-sqlite3');
  const sqliteVec = require('sqlite-vec');
  const probe = new Database(':memory:');
  sqliteVec.load(probe);
  probe.close();
  nativeAvailable = true;
} catch {
  // degradation-audit: optional-capability - Electron ABI may differ from Jest's Node ABI.
}

type AllFn = (...params: unknown[]) => unknown[];

/** A connection whose every statement answers with `all`, recording its SQL. */
function fakeConnection(
  all: AllFn,
  sql: string[] = [],
): { db: SqliteDatabase } {
  const statement: SqliteStatement = {
    all,
    get: () => undefined,
    run: () => ({ changes: 0, lastInsertRowid: 0 }),
    iterate: () => [][Symbol.iterator](),
  };
  const db: SqliteDatabase = {
    exec: () => undefined,
    prepare: (text: string) => {
      sql.push(text);
      return statement;
    },
    pragma: () => undefined,
    close: () => undefined,
    open: true,
    inTransaction: false,
    transaction: (fn) => fn,
  };
  return { db };
}

(nativeAvailable ? it : it.skip)(
  'expands only eligible symbols and breaks boundary ties by id',
  () => {
    const db: SqliteDatabase = new (require('better-sqlite3'))(':memory:');
    try {
      require('sqlite-vec').load(db);
      db.exec(`CREATE TABLE code_symbols(id TEXT, workspace_root TEXT, text_hash TEXT);
      CREATE TABLE code_vector_keys(vector_id INTEGER PRIMARY KEY, namespace_id INTEGER, text_hash TEXT);
      CREATE VIRTUAL TABLE code_symbols_vec USING vec0(embedding FLOAT[384]);
      INSERT INTO code_vector_keys VALUES (1,1,'a'),(2,1,'b'),(3,1,'c');
      INSERT INTO code_symbols VALUES ('z','r','a'),('a','r','a'),('b','r','b'),('c','x','c'),('d','x','a');`);
      for (const id of [1, 2, 3]) {
        const buf = Buffer.alloc(1536);
        buf.writeFloatLE(id === 3 ? 0 : 1);
        db.prepare(
          'INSERT INTO code_symbols_vec(rowid,embedding) VALUES (?,?)',
        ).run(BigInt(id), buf);
      }
      const code = {
        ...handle,
        kind: 'code',
        table: 'code_symbols_vec',
      } as const;
      const search = (k: number, root?: string) =>
        codeVectorCandidates({ db }, code, Buffer.alloc(1536), k, root).map(
          (r) => r.rowid,
        );
      expect(search(1, 'r')).toEqual([2]);
      expect(search(3, 'r')).toEqual([2, 3, 1]);
      expect(search(5)).toEqual([4, 2, 3, 5, 1]);
      expect(codeVectorCandidates({ db }, code, Buffer.alloc(4), 1)).toEqual(
        [],
      );
    } finally {
      db.close();
    }
  },
);
describe('prefilteredVectorCandidates', () => {
  it('puts the eligible subquery inside the vec0 query, params in order', () => {
    const sql: string[] = [];
    const received: unknown[][] = [];
    const connection = fakeConnection((...params) => {
      received.push(params);
      return [
        { rowid: BigInt(3), distance: 0.1 },
        { rowid: 5, distance: 0.2 },
        { rowid: 'bad', distance: 0.3 },
        null,
      ];
    }, sql);
    const embedding = Buffer.alloc(1536);
    const rows = prefilteredVectorCandidates(
      connection,
      embedding,
      7,
      {
        sql: 'SELECT mc.rowid FROM memory_chunks mc WHERE mc.memory_id = ? AND mc.ord = ?',
        params: ['m1', 0],
      },
      handle,
    );
    expect(rows).toEqual([
      { rowid: 3, distance: 0.1 },
      { rowid: 5, distance: 0.2 },
    ]);
    expect(sql).toHaveLength(1);
    expect(sql[0]).toContain('FROM memory_chunks_vec');
    expect(sql[0]).toContain(
      'embedding MATCH ? AND k = ? AND rowid IN (SELECT mc.rowid FROM memory_chunks mc WHERE mc.memory_id = ? AND mc.ord = ?)',
    );
    expect(sql[0]).toContain('ORDER BY distance');
    expect(received).toEqual([[embedding, 7, 'm1', 0]]);
  });

  it('clamps k to 1..100', () => {
    const ks: unknown[] = [];
    const connection = fakeConnection((...params) => {
      ks.push(params[1]);
      return [];
    });
    const eligible = { sql: 'SELECT 1', params: [] };
    prefilteredVectorCandidates(
      connection,
      Buffer.alloc(1536),
      0,
      eligible,
      handle,
    );
    prefilteredVectorCandidates(
      connection,
      Buffer.alloc(1536),
      500,
      eligible,
      handle,
    );
    expect(ks).toEqual([1, 100]);
  });
});

(nativeAvailable ? describe : describe.skip)(
  'prefilteredVectorCandidates native',
  () => {
    let fixture: MemoryOwnershipFixture;
    let corpus: OwnershipCorpus;
    const rowidOf = new Map<string, number>();
    const DIMENSIONS = 384;
    const vectorAt = (x: number): Buffer => {
      const buffer = Buffer.alloc(DIMENSIONS * 4);
      buffer.writeFloatLE(x, 0);
      return buffer;
    };
    const query = vectorAt(0);

    beforeAll(async () => {
      fixture = await createMemoryOwnershipFixture({
        logger: {
          debug: jest.fn(),
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
        } as unknown as Logger,
        prefix: 'ptah-prefiltered-vector-',
      });
      corpus = fixture.seedOwnershipCorpus();
      // Six more eligible chunks for bot A at W1 (distance 7 - ord), so k = 5
      // has to choose.
      for (let ord = 1; ord <= 6; ord++) {
        fixture.seedChunk({
          id: `chunk-aW1-${ord}`,
          memoryId: corpus.memories.aW1,
          text: `extra ${ord}`,
          ord,
        });
      }
      if (!fixture.connection.vecExtensionLoaded) return;
      // Foreign and quarantined rows sit closest to the query; bot A's rows are
      // further away, so a post-filtered global top-k would return none of them.
      const distances: Record<string, number> = {
        [corpus.chunks.aW1Quarantined]: 0.01,
        [corpus.chunks.aW2]: 0.02,
        [corpus.chunks.cW1]: 0.03,
        [corpus.chunks.cW1Quarantined]: 0.04,
        [corpus.chunks.ordinaryW2]: 0.05,
        [corpus.chunks.ordinaryNullRoot]: 0.06,
        [corpus.chunks.ordinaryEmptyRoot]: 0.07,
        [corpus.chunks.aW1]: 3.5,
      };
      for (let ord = 1; ord <= 6; ord++)
        distances[`chunk-aW1-${ord}`] = 7 - ord;
      for (const [chunkId, x] of Object.entries(distances)) {
        const row = fixture.db
          .prepare('SELECT rowid FROM memory_chunks WHERE id = ?')
          .get(chunkId) as { rowid: number | bigint };
        rowidOf.set(chunkId, Number(row.rowid));
        fixture.db
          .prepare(
            'INSERT INTO memory_chunks_vec(rowid, embedding) VALUES (CAST(? AS INTEGER), ?)',
          )
          .run(BigInt(row.rowid), vectorAt(x));
      }
    });

    afterAll(() => fixture.close());

    /** Exact top-k of the eligible rows by brute-force distance. */
    const bruteForce = (partition: MemoryPartition, k: number): number[] => {
      const eligible = eligibleChunkRowidsSql(partition, 'search');
      return (
        fixture.db
          .prepare(
            `SELECT v.rowid AS rowid FROM memory_chunks_vec v
            WHERE v.rowid IN (${eligible.sql})
            ORDER BY vec_distance_l2(v.embedding, ?) LIMIT ?`,
          )
          .all(...eligible.params, query, k) as Array<{
          rowid: number | bigint;
        }>
      ).map((row) => Number(row.rowid));
    };

    it('returns the exact top-k of the eligible chunks only', () => {
      expect(fixture.connection.vecExtensionLoaded).toBe(true);
      const partition = corpus.partitions.aW1;
      const rows = prefilteredVectorCandidates(
        fixture,
        query,
        5,
        eligibleChunkRowidsSql(partition, 'search'),
        handle,
      );
      // Distances: ord 6 = 1, ord 5 = 2, ord 4 = 3, base chunk = 3.5, ord 3 = 4.
      const expected = [
        rowidOf.get('chunk-aW1-6'),
        rowidOf.get('chunk-aW1-5'),
        rowidOf.get('chunk-aW1-4'),
        rowidOf.get(corpus.chunks.aW1),
        rowidOf.get('chunk-aW1-3'),
      ];
      expect(rows.map((row) => row.rowid)).toEqual(expected);
      expect(rows.map((row) => row.rowid)).toEqual(bruteForce(partition, 5));
      expect(rows.map((row) => row.rowid)).not.toContain(
        rowidOf.get(corpus.chunks.aW1Quarantined),
      );
      expect(rows[0].distance).toBeCloseTo(1, 5);
    });

    it('keeps owned rows out of the ordinary partition', () => {
      const partition: MemoryPartition = { kind: 'unowned', root: undefined };
      const rows = prefilteredVectorCandidates(
        fixture,
        query,
        100,
        eligibleChunkRowidsSql(partition, 'search'),
        handle,
      );
      const found = rows.map((row) => row.rowid);
      expect(found).toEqual(bruteForce(partition, 100));
      expect(new Set(found)).toEqual(
        new Set(
          [
            corpus.chunks.cW1,
            corpus.chunks.ordinaryW2,
            corpus.chunks.ordinaryNullRoot,
            corpus.chunks.ordinaryEmptyRoot,
          ].map((id) => rowidOf.get(id)),
        ),
      );
    });
  },
);
