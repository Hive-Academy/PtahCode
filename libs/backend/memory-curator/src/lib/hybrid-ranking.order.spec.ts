/**
 * Behavior-neutrality gates for the hybrid ranking extraction (batch B2,
 * decision D16-EXTRACTION gates 2 and 3).
 *
 * Gate 1 is the shipped `memory-search.service.spec.ts` and
 * `memory-search.budget.spec.ts` passing with ZERO edits; it needs no file of
 * its own. The two gates here catch what a passing suite can still miss:
 *
 *  - **SQL byte identity.** The extraction replaced the literal `memory_chunks`
 *    and the literal FTS table names with map lookups. A map that resolved to a
 *    different string, or a template that lost a space, would change the plan
 *    SQLite builds. The expected strings below are transcribed verbatim from
 *    the pre-extraction source (`git show` the commit before this one), so a
 *    single changed byte fails the test.
 *  - **Ordered ranking parity.** Set equality is not enough: a fusion change
 *    can keep every hit and still reorder them. These cases pin the exact
 *    order, the exact score, and the exact `bm25Rank` / `vecRank` of a fixed
 *    dataset.
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type { MemoryPartition } from '@ptah-extension/memory-contracts';
import type {
  IEmbedder,
  SqliteConnectionService,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import type { MemoryStore } from './memory.store';
import type { ObservationQueueStore } from './observation-queue.store';
import { MemorySearchService } from './memory-search.service';
import { rrfFuseRows, computeHybridWeights } from './hybrid-ranking';

// ---------------------------------------------------------------------------
// The pre-extraction SQL, transcribed verbatim.
// ---------------------------------------------------------------------------

/**
 * `bm25Search` built this for every partition kind, with `${fts}` substituted
 * and `memory_chunks` inlined. `${scope.sql}` is the partition predicate and is
 * compared separately, because it never passed through the extraction.
 */
function expectedBm25Sql(fts: string, scopeSql: string): string {
  return `
      SELECT mc.rowid AS rowid, mc.id AS chunk_id, mc.memory_id AS memory_id,
             mc.ord AS ord, mc.text AS text, mc.token_count AS token_count,
             mc.created_at AS created_at
      FROM ${fts} fts
      JOIN memory_chunks mc ON mc.rowid = fts.rowid
      JOIN memories m ON m.id = mc.memory_id
      WHERE ${fts} MATCH ?
      AND m.quarantined_at IS NULL
      ${scopeSql}
      ORDER BY bm25(${fts}) ASC
      LIMIT ?
    `;
}

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function makeVecStatus(available = false): VecStatusService {
  return {
    available,
    reason: available ? 'ok' : 'binary-missing',
    getStatus: () => ({ available, reason: 'ok' }),
    on: () => ({ dispose: () => undefined }),
    refresh: () => undefined,
  } as unknown as VecStatusService;
}

/** A service whose only job is to record the SQL it prepares. */
function makeRecordingService(): {
  service: MemorySearchService;
  prepared: string[];
  params: unknown[][];
} {
  const prepared: string[] = [];
  const params: unknown[][] = [];
  const connection = {
    vecExtensionLoaded: false,
    db: {
      prepare: jest.fn((sql: string) => {
        prepared.push(sql);
        return {
          all: jest.fn((...args: unknown[]) => {
            params.push(args);
            return [];
          }),
          get: jest.fn(() => undefined),
        };
      }),
      transaction: (fn: () => unknown) => fn,
    },
  } as unknown as SqliteConnectionService;
  const store = {
    getById: jest.fn(() => undefined),
    recordUse: jest.fn(),
    getPartitionRevision: jest.fn(() => 0),
  } as unknown as MemoryStore;
  const observationQueue = {
    enqueue: jest.fn(),
    flush: jest.fn(),
    drainForSession: jest.fn(() => []),
    peekForSession: jest.fn(() => []),
    markProcessed: jest.fn(),
    countUnprocessed: jest.fn(() => 0),
  } as unknown as ObservationQueueStore;
  const service = new MemorySearchService(
    makeLogger(),
    connection,
    { embed: jest.fn(async () => []), dim: 384 } as unknown as IEmbedder,
    store,
    observationQueue,
    makeVecStatus(false),
  );
  return { service, prepared, params };
}

function bm25SqlFor(prepared: readonly string[], fts: string): string {
  const match = prepared.find(
    (sql) => sql.includes(`ORDER BY bm25(${fts}) ASC`),
  );
  if (!match) throw new Error(`No BM25 statement prepared against ${fts}`);
  return match;
}

describe('gate 3: BM25 SQL is byte-identical to the pre-extraction text', () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly partition: MemoryPartition | undefined;
    readonly workspaceRoot?: string | null;
    readonly fts: string;
    readonly scopeSql: string;
  }> = [
    {
      name: 'unowned, every workspace',
      partition: undefined,
      workspaceRoot: undefined,
      fts: 'memory_chunks_fts',
      scopeSql: 'AND m.owner_bot_id IS NULL',
    },
    {
      name: 'workspace-scoped',
      partition: undefined,
      workspaceRoot: '/workspace/project',
      fts: 'memory_chunks_fts',
      scopeSql: 'AND m.owner_bot_id IS NULL AND m.workspace_root IS ?',
    },
    {
      name: 'owned by a bot',
      partition: {
        kind: 'owned',
        ownerBotId: '00000000-0000-4000-8000-00000000000a',
        root: '/workspace/project',
      } as MemoryPartition,
      fts: 'memory_chunks_owned_fts',
      // `partitionPredicate` uses `=` for an owned partition (both values are
      // non-null and admission refuses a blank one) and `IS` only where the
      // bound value can be NULL. The distinction is part of the pinned text.
      scopeSql: 'AND m.owner_bot_id = ? AND m.workspace_root = ?',
    },
  ];

  it.each(cases)('$name', async (testCase) => {
    const { service, prepared } = makeRecordingService();
    await service.searchRich(
      'needle',
      10,
      testCase.workspaceRoot,
      undefined,
      testCase.partition,
    );
    const sql = bm25SqlFor(prepared, testCase.fts);
    expect(sql).toBe(expectedBm25Sql(testCase.fts, testCase.scopeSql));
  });

  it('never reads the owned corpus from an unowned search, or the reverse', async () => {
    const unowned = makeRecordingService();
    await unowned.service.searchRich('needle', 10);
    expect(unowned.prepared.join('\n')).not.toContain(
      'memory_chunks_owned_fts',
    );

    const owned = makeRecordingService();
    await owned.service.searchRich('needle', 10, undefined, undefined, {
      kind: 'owned',
      ownerBotId: '00000000-0000-4000-8000-00000000000a',
      root: '/workspace/project',
    } as MemoryPartition);
    const ownedSql = bm25SqlFor(owned.prepared, 'memory_chunks_owned_fts');
    expect(ownedSql).not.toContain('memory_chunks_fts ');
  });

  it('never names a knowledge table from a memory search', async () => {
    const { service, prepared } = makeRecordingService();
    await service.searchRich('needle', 10, '/workspace/project');
    expect(prepared.join('\n')).not.toContain('knowledge_chunk');
  });
});

describe('gate 2: ordered ranking parity on a fixed dataset', () => {
  // A fixed dataset: five BM25 hits and three vector hits, two of which also
  // appear in the BM25 list. Scores below are the RRF definition evaluated by
  // hand, so they pin the formula, not just the order.
  const bm25 = [10, 11, 12, 13, 14].map((rowid) => ({
    rowid,
    text: `bm25-${rowid}`,
  }));
  const vec = [
    { rowid: 14, text: 'bm25-14', distance: 0.05 },
    { rowid: 20, text: 'vec-20', distance: 0.1 },
    { rowid: 11, text: 'bm25-11', distance: 0.4 },
  ];

  it('short query: weights 0.6/0.4 give this exact order and these exact scores', () => {
    const weights = computeHybridWeights(2);
    expect(weights).toEqual({ bm25: 0.6, vec: 0.4 });
    const fused = rrfFuseRows(bm25, vec, 40, { k: 25, weights });

    const k = 25;
    // 11: 0.6/27 + 0.4/28 = 0.036508   14: 0.6/30 + 0.4/26 = 0.035385
    // 10: 0.6/26 = 0.023077             12: 0.6/28 = 0.021429
    // 13: 0.6/29 = 0.020690             20: 0.4/27 = 0.014815
    const expected = [
      { rowid: 11, score: 0.6 / (k + 2) + 0.4 / (k + 3), bm25Rank: 2, vecRank: 3 },
      { rowid: 14, score: 0.6 / (k + 5) + 0.4 / (k + 1), bm25Rank: 5, vecRank: 1 },
      { rowid: 10, score: 0.6 / (k + 1), bm25Rank: 1, vecRank: null },
      { rowid: 12, score: 0.6 / (k + 3), bm25Rank: 3, vecRank: null },
      { rowid: 13, score: 0.6 / (k + 4), bm25Rank: 4, vecRank: null },
      { rowid: 20, score: 0.4 / (k + 2), bm25Rank: null, vecRank: 2 },
    ];
    expect(fused.map((e) => e.row.rowid)).toEqual(
      expected.map((e) => e.rowid),
    );
    fused.forEach((entry, index) => {
      expect(entry.score).toBeCloseTo(expected[index].score, 12);
      expect(entry.bm25Rank).toBe(expected[index].bm25Rank);
      expect(entry.vecRank).toBe(expected[index].vecRank);
    });
  });

  it('long query: weights 0.3/0.7 reorder the same hits, and the order is pinned too', () => {
    const weights = computeHybridWeights(6);
    expect(weights).toEqual({ bm25: 0.3, vec: 0.7 });
    const fused = rrfFuseRows(bm25, vec, 40, { k: 25, weights });

    const k = 25;
    // 14: 0.3/30 + 0.7/26 = 0.036923   11: 0.3/27 + 0.7/28 = 0.036111
    // 20: 0.7/27 = 0.025926             10: 0.3/26 = 0.011538
    // 12: 0.3/28 = 0.010714             13: 0.3/29 = 0.010345
    //
    // The heavier vector weight lifts 20 (vector-only) above 10 (BM25 rank 1),
    // which is exactly the reordering the token-count weights exist to produce.
    const expected = [
      { rowid: 14, score: 0.3 / (k + 5) + 0.7 / (k + 1), bm25Rank: 5, vecRank: 1 },
      { rowid: 11, score: 0.3 / (k + 2) + 0.7 / (k + 3), bm25Rank: 2, vecRank: 3 },
      { rowid: 20, score: 0.7 / (k + 2), bm25Rank: null, vecRank: 2 },
      { rowid: 10, score: 0.3 / (k + 1), bm25Rank: 1, vecRank: null },
      { rowid: 12, score: 0.3 / (k + 3), bm25Rank: 3, vecRank: null },
      { rowid: 13, score: 0.3 / (k + 4), bm25Rank: 4, vecRank: null },
    ];
    expect(fused.map((e) => e.row.rowid)).toEqual(
      expected.map((e) => e.rowid),
    );
    fused.forEach((entry, index) => {
      expect(entry.score).toBeCloseTo(expected[index].score, 12);
      expect(entry.bm25Rank).toBe(expected[index].bm25Rank);
      expect(entry.vecRank).toBe(expected[index].vecRank);
    });
  });

  it('is stable across repeated runs on the same input', () => {
    const weights = computeHybridWeights(2);
    const first = rrfFuseRows(bm25, vec, 40, { k: 25, weights });
    const second = rrfFuseRows(bm25, vec, 40, { k: 25, weights });
    expect(second.map((e) => [e.row.rowid, e.score])).toEqual(
      first.map((e) => [e.row.rowid, e.score]),
    );
  });

  it('BM25-only ranking is the BM25 order itself', () => {
    const fused = rrfFuseRows(bm25, [], 40, {
      k: 25,
      weights: computeHybridWeights(2),
    });
    expect(fused.map((e) => e.row.rowid)).toEqual([10, 11, 12, 13, 14]);
    expect(fused.every((e) => e.vecRank === null)).toBe(true);
  });
});
