import type {
  SqliteDatabase,
  SqliteStatement,
} from '@ptah-extension/persistence-sqlite';
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type { MemoryPartition } from '@ptah-extension/memory-contracts';
import { eligibleChunkRowidsSql } from './memory-partition';
import {
  MAX_SCOPED_VECTOR_CANDIDATES,
  prefilteredVectorCandidates,
  scopedVectorCandidates,
} from './scoped-vector-search';
import type { CuratorLogger } from './sqlite-reader-deps.types';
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

function makeLogger(): jest.Mocked<Pick<CuratorLogger, 'debug'>> {
  return { debug: jest.fn() };
}

/** One answer row as the single-pass statement returns it. */
function answerRows(
  inspected: number,
  hits: ReadonlyArray<{ rowid: number; distance: number }>,
): unknown[] {
  if (hits.length === 0) return [{ inspected, rowid: null, distance: null }];
  return hits.map((hit) => ({ inspected, ...hit }));
}

describe('scopedVectorCandidates', () => {
  it('runs exactly one KNN pass, at the cap, per search', () => {
    const requested: number[] = [];
    const sql: string[] = [];
    const connection = fakeConnection((...params) => {
      requested.push(Number(params[1]));
      const target = Number(params.at(-1));
      const hits = Array.from(
        { length: Math.floor(MAX_SCOPED_VECTOR_CANDIDATES * 0.05) },
        (_, i) => ({ rowid: i + 1, distance: i }),
      );
      return answerRows(MAX_SCOPED_VECTOR_CANDIDATES, hits.slice(0, target));
    }, sql);
    const logger = makeLogger();
    const rows = scopedVectorCandidates(
      connection,
      'code_symbols_vec',
      Buffer.alloc(16),
      20,
      'JOIN code_symbols cs ON cs.rowid = candidates.rowid',
      'cs.workspace_root = ?',
      ['/small'],
      logger,
    );
    expect(rows).toHaveLength(20);
    expect(rows[0]).toEqual({ rowid: 1, distance: 0 });
    expect(requested).toEqual([MAX_SCOPED_VECTOR_CANDIDATES]);
    expect(sql).toHaveLength(1);
    expect(sql[0]).toContain('embedding MATCH ? AND k = ?');
    expect(sql[0]).not.toContain('vec_distance_l2');
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('does not widen or re-query when the scope is rare', () => {
    const requested: number[] = [];
    const connection = fakeConnection((...params) => {
      requested.push(Number(params[1]));
      return answerRows(MAX_SCOPED_VECTOR_CANDIDATES, []);
    });
    expect(
      scopedVectorCandidates(
        connection,
        'memory_chunks_vec',
        Buffer.alloc(16),
        100,
        'JOIN memories m ON m.rowid = candidates.rowid',
        'm.workspace_root = ?',
        ['/rare'],
        makeLogger(),
      ),
    ).toEqual([]);
    expect(requested).toEqual([MAX_SCOPED_VECTOR_CANDIDATES]);
  });

  it('treats a KNN shorter than the cap as an exhausted table: exact, nothing logged', () => {
    const connection = fakeConnection(() =>
      answerRows(300, [{ rowid: 4, distance: 0.2 }]),
    );
    const logger = makeLogger();
    expect(
      scopedVectorCandidates(
        connection,
        'memory_chunks_vec',
        Buffer.alloc(16),
        20,
        'JOIN memories m ON m.rowid = candidates.rowid',
        'm.workspace_root IS ?',
        ['/exhausted'],
        logger,
      ),
    ).toEqual([{ rowid: 4, distance: 0.2 }]);
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('returns partial hits at the cap and logs the shortfall once per scope', () => {
    const connection = fakeConnection(() =>
      answerRows(MAX_SCOPED_VECTOR_CANDIDATES, [
        { rowid: 7, distance: 0.1 },
        { rowid: 9, distance: 0.4 },
      ]),
    );
    const logger = makeLogger();
    const search = (scope: string) =>
      scopedVectorCandidates(
        connection,
        'memory_chunks_vec',
        Buffer.alloc(16),
        20,
        'JOIN memories m ON m.rowid = candidates.rowid',
        'm.workspace_root IS ?',
        [scope],
        logger,
      );

    expect(search('/tiny-share')).toEqual([
      { rowid: 7, distance: 0.1 },
      { rowid: 9, distance: 0.4 },
    ]);
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('candidate cap'),
      {
        table: 'memory_chunks_vec',
        scopedHits: 2,
        requested: 20,
        candidatesInspected: MAX_SCOPED_VECTOR_CANDIDATES,
      },
    );

    search('/tiny-share');
    expect(logger.debug).toHaveBeenCalledTimes(1);

    search('/another-tiny-share');
    expect(logger.debug).toHaveBeenCalledTimes(2);
  });
});

(nativeAvailable ? describe : describe.skip)(
  'scopedVectorCandidates native recall',
  () => {
    it('keeps 50k-row, 5% workspace recall within the candidate cap', () => {
      const Database = require('better-sqlite3');
      const sqliteVec = require('sqlite-vec');
      const db = new Database(':memory:');
      try {
        sqliteVec.load(db);
        db.exec(
          'CREATE TABLE code_symbols (workspace_root TEXT NOT NULL); CREATE VIRTUAL TABLE code_symbols_vec USING vec0(embedding float[1])',
        );
        const insert = db.prepare(
          'INSERT INTO code_symbols (workspace_root) VALUES (?)',
        );
        const insertVec = db.prepare(
          'INSERT INTO code_symbols_vec (rowid, embedding) VALUES (?, ?)',
        );
        db.transaction(() => {
          for (let i = 0; i < 50_000; i++) {
            const rowid = insert.run(
              i % 20 === 0 ? '/target' : '/other',
            ).lastInsertRowid;
            // vec0 rejects a REAL rowid; bind it as an integer.
            insertVec.run(
              BigInt(rowid),
              Buffer.from(new Float32Array([i]).buffer),
            );
          }
        })();
        const embedding = Buffer.from(new Float32Array([0]).buffer);
        const actual = scopedVectorCandidates(
          { db },
          'code_symbols_vec',
          embedding,
          20,
          'JOIN code_symbols cs ON cs.rowid = candidates.rowid',
          'cs.workspace_root = ?',
          ['/target'],
          makeLogger(),
        );
        const exact = db
          .prepare(
            `SELECT v.rowid AS rowid FROM code_symbols_vec v
        JOIN code_symbols cs ON cs.rowid = v.rowid WHERE cs.workspace_root = ?
        ORDER BY vec_distance_l2(v.embedding, ?) LIMIT 20`,
          )
          .all('/target', embedding) as Array<{ rowid: number }>;
        expect(actual.map((row) => row.rowid)).toEqual(
          exact.map((row) => row.rowid),
        );
      } finally {
        db.close();
      }
    });

    it('answers an empty scope with no rows and a small table exactly', () => {
      const Database = require('better-sqlite3');
      const sqliteVec = require('sqlite-vec');
      const db = new Database(':memory:');
      try {
        sqliteVec.load(db);
        db.exec(
          'CREATE TABLE code_symbols (workspace_root TEXT NOT NULL); CREATE VIRTUAL TABLE code_symbols_vec USING vec0(embedding float[1])',
        );
        const insert = db.prepare(
          'INSERT INTO code_symbols (workspace_root) VALUES (?)',
        );
        const insertVec = db.prepare(
          'INSERT INTO code_symbols_vec (rowid, embedding) VALUES (?, ?)',
        );
        for (let i = 0; i < 50; i++) {
          const rowid = insert.run(
            i % 2 === 0 ? '/even' : '/odd',
          ).lastInsertRowid;
          insertVec.run(
            BigInt(rowid),
            Buffer.from(new Float32Array([i]).buffer),
          );
        }
        const embedding = Buffer.from(new Float32Array([0]).buffer);
        const logger = makeLogger();
        const search = (scope: string) =>
          scopedVectorCandidates(
            { db },
            'code_symbols_vec',
            embedding,
            100,
            'JOIN code_symbols cs ON cs.rowid = candidates.rowid',
            'cs.workspace_root = ?',
            [scope],
            logger,
          );
        expect(search('/none')).toEqual([]);
        const even = search('/even');
        expect(even).toHaveLength(25);
        expect(even[0]).toEqual({ rowid: 1, distance: 0 });
        // 50 vectors < the cap: the table was exhausted, so no shortfall is logged.
        expect(logger.debug).not.toHaveBeenCalled();
      } finally {
        db.close();
      }
    });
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
    const embedding = Buffer.alloc(16);
    const rows = prefilteredVectorCandidates(connection, embedding, 7, {
      sql: 'SELECT mc.rowid FROM memory_chunks mc WHERE mc.memory_id = ? AND mc.ord = ?',
      params: ['m1', 0],
    });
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
    prefilteredVectorCandidates(connection, Buffer.alloc(4), 0, eligible);
    prefilteredVectorCandidates(connection, Buffer.alloc(4), 500, eligible);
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
