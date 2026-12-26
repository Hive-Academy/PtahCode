/**
 * Unit coverage for the extracted hybrid ranking pipeline (batch B2, gate 4).
 *
 * These are pure-function and control-flow tests with no database. The ordered
 * parity and SQL byte-identity gates live in `hybrid-ranking.order.spec.ts`.
 */
import 'reflect-metadata';
import type { IReranker } from '@ptah-extension/persistence-sqlite';
import type { CuratorLogger } from './sqlite-reader-deps.types';
import {
  HYBRID_TABLES,
  RRF_K_DEFAULT,
  computeHybridWeights,
  countQueryTokens,
  hydrateVectorRows,
  rrfFuseRows,
  runFtsQueryPlan,
  runHybridRanking,
  type RankableRow,
  type VectorSearchOutcome,
} from './hybrid-ranking';

interface Row extends RankableRow {
  readonly rowid: number;
  readonly text: string;
}

const row = (rowid: number, text = `row-${rowid}`): Row => ({ rowid, text });
const withDistance = (r: Row, distance: number) => ({ ...r, distance });

function makeLogger(): CuratorLogger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as CuratorLogger;
}

describe('computeHybridWeights', () => {
  it('favours BM25 below four tokens and the vector at four or more', () => {
    for (const tokens of [0, 1, 2, 3]) {
      expect(computeHybridWeights(tokens)).toEqual({ bm25: 0.6, vec: 0.4 });
    }
    for (const tokens of [4, 5, 20]) {
      expect(computeHybridWeights(tokens)).toEqual({ bm25: 0.3, vec: 0.7 });
    }
  });

  it('always returns weights summing to one', () => {
    for (const tokens of [0, 3, 4, 99]) {
      const w = computeHybridWeights(tokens);
      expect(w.bm25 + w.vec).toBeCloseTo(1, 10);
    }
  });
});

describe('countQueryTokens', () => {
  it('counts whitespace-separated tokens and ignores empty runs', () => {
    expect(countQueryTokens('one')).toBe(1);
    expect(countQueryTokens('one   two')).toBe(2);
    expect(countQueryTokens('a b c d')).toBe(4);
    expect(countQueryTokens('')).toBe(0);
  });
});

describe('rrfFuseRows', () => {
  it('scores a BM25-only hit as weight / (k + rank)', () => {
    const fused = rrfFuseRows([row(1), row(2)], [], 10, {
      k: 25,
      weights: { bm25: 0.6, vec: 0.4 },
    });
    expect(fused[0]).toMatchObject({ bm25Rank: 1, vecRank: null });
    expect(fused[0].score).toBeCloseTo(0.6 / 26, 12);
    expect(fused[1].score).toBeCloseTo(0.6 / 27, 12);
  });

  it('adds both contributions for a row in both lists', () => {
    const shared = row(7);
    const fused = rrfFuseRows([shared], [withDistance(shared, 0.1)], 10, {
      k: 25,
      weights: { bm25: 0.3, vec: 0.7 },
    });
    expect(fused).toHaveLength(1);
    expect(fused[0]).toMatchObject({ bm25Rank: 1, vecRank: 1 });
    expect(fused[0].score).toBeCloseTo(0.3 / 26 + 0.7 / 26, 12);
  });

  it('defaults to k=25 and even weights', () => {
    const fused = rrfFuseRows([row(1)], [], 10);
    expect(RRF_K_DEFAULT).toBe(25);
    expect(fused[0].score).toBeCloseTo(0.5 / 26, 12);
  });

  it('sorts by score descending and applies the limit', () => {
    const fused = rrfFuseRows(
      [row(1), row(2), row(3)],
      [withDistance(row(3), 0.1)],
      2,
      { k: 25, weights: { bm25: 0.3, vec: 0.7 } },
    );
    // Row 3 is rank 3 on BM25 but rank 1 on the vector list, so the heavier
    // vector weight must lift it above rows 1 and 2.
    expect(fused.map((e) => e.row.rowid)).toEqual([3, 1]);
  });

  it('keeps a vector-only hit with a null bm25Rank', () => {
    const fused = rrfFuseRows([], [withDistance(row(9), 0.2)], 10);
    expect(fused[0]).toMatchObject({ bm25Rank: null, vecRank: 1 });
  });

  it('returns an empty list when both inputs are empty', () => {
    expect(rrfFuseRows([], [], 10)).toEqual([]);
  });

  it('gives a larger top-two gap at k=25 than at k=60', () => {
    const gap = (k: number) => {
      const fused = rrfFuseRows([row(1), row(2)], [], 10, { k });
      return fused[0].score - fused[1].score;
    };
    expect(gap(25)).toBeGreaterThan(gap(60));
  });
});

describe('hydrateVectorRows', () => {
  it('preserves the candidate distance order, not the hydrated order', () => {
    const out = hydrateVectorRows(
      [
        { rowid: 3, distance: 0.1 },
        { rowid: 1, distance: 0.2 },
        { rowid: 2, distance: 0.3 },
      ],
      [row(1), row(2), row(3)],
    );
    expect(out.map((r) => r.rowid)).toEqual([3, 1, 2]);
    expect(out.map((r) => r.distance)).toEqual([0.1, 0.2, 0.3]);
  });

  it('drops a candidate the scope predicate filtered out, without reordering', () => {
    const out = hydrateVectorRows(
      [
        { rowid: 3, distance: 0.1 },
        { rowid: 99, distance: 0.15 },
        { rowid: 1, distance: 0.2 },
      ],
      [row(1), row(3)],
    );
    expect(out.map((r) => r.rowid)).toEqual([3, 1]);
  });
});

describe('runFtsQueryPlan', () => {
  it('returns the rows the statement produced', () => {
    const rows = runFtsQueryPlan('hello', 10, makeLogger(), 'label', () => [
      row(1),
    ]);
    expect(rows.map((r) => r.rowid)).toEqual([1]);
  });

  it('warns and returns an empty list when the statement throws', () => {
    const logger = makeLogger();
    const rows = runFtsQueryPlan<Row>('hello', 10, logger, 'label', () => {
      throw new Error('fts exploded');
    });
    expect(rows).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      '[memory-curator] BM25 search failed',
      { error: 'fts exploded' },
    );
  });

  it('warns about a slow statement under its given label', () => {
    const logger = makeLogger();
    const now = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(500);
    try {
      runFtsQueryPlan('hello', 10, logger, 'my_table.bm25', () => [row(1)]);
    } finally {
      now.mockRestore();
    }
    expect(logger.warn).toHaveBeenCalledWith('[memory-curator] slow query', {
      statement: 'my_table.bm25',
      elapsedMs: 500,
    });
  });
});

describe('runHybridRanking', () => {
  const baseInput = {
    query: 'alpha beta',
    limit: 10,
    bm25Rows: [row(1), row(2)],
    reranker: () => null,
    deadlineMs: undefined as number | undefined,
  };

  const outcome = (
    over: Partial<VectorSearchOutcome<Row>> = {},
  ): VectorSearchOutcome<Row> => ({
    rows: [withDistance(row(2), 0.1)],
    localFallback: false,
    partial: false,
    degraded: false,
    ...over,
  });

  it('answers BM25-only and never calls the vector search when vec is unavailable', async () => {
    const vectorSearch = jest.fn(async () => outcome());
    const result = await runHybridRanking<Row>({
      ...baseInput,
      vectorAvailable: false,
      vectorSearch,
      logger: makeLogger(),
    });
    expect(vectorSearch).not.toHaveBeenCalled();
    expect(result.bm25Only).toBe(true);
    expect(result.degraded).toBe(false);
    expect(result.fused.map((e) => e.row.rowid)).toEqual([1, 2]);
  });

  it('fuses BM25 and vector hits when both are available', async () => {
    const result = await runHybridRanking<Row>({
      ...baseInput,
      vectorAvailable: true,
      vectorSearch: async () => outcome(),
      logger: makeLogger(),
    });
    expect(result.bm25Only).toBe(false);
    const fusedTwo = result.fused.find((e) => e.row.rowid === 2);
    expect(fusedTwo).toMatchObject({ bm25Rank: 2, vecRank: 1 });
  });

  it('falls back to BM25 and marks degraded when the vector search throws', async () => {
    const logger = makeLogger();
    const result = await runHybridRanking<Row>({
      ...baseInput,
      vectorAvailable: true,
      vectorSearch: async () => {
        throw new Error('embed failed');
      },
      logger,
    });
    expect(result.bm25Only).toBe(true);
    expect(result.degraded).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      '[memory-curator] vec search failed; falling back to BM25',
      { error: 'embed failed' },
    );
  });

  it('skips the vector search when under 250 ms of budget remain', async () => {
    const vectorSearch = jest.fn(async () => outcome());
    const result = await runHybridRanking<Row>({
      ...baseInput,
      // Deadlines are performance.now()-based, not Date.now()-based.
      deadlineMs: performance.now() + 100,
      vectorAvailable: true,
      vectorSearch,
      logger: makeLogger(),
    });
    expect(vectorSearch).not.toHaveBeenCalled();
    expect(result.bm25Only).toBe(true);
    expect(result.degraded).toBe(true);
  });

  it('treats a local fallback as partial, not degraded', async () => {
    const result = await runHybridRanking<Row>({
      ...baseInput,
      vectorAvailable: true,
      vectorSearch: async () =>
        outcome({ localFallback: true, degraded: true }),
      logger: makeLogger(),
    });
    expect(result.degraded).toBe(false);
    expect(result.partial).toBe(true);
  });

  it('propagates a dirty-coverage partial flag', async () => {
    const result = await runHybridRanking<Row>({
      ...baseInput,
      vectorAvailable: true,
      vectorSearch: async () => outcome({ partial: true }),
      logger: makeLogger(),
    });
    expect(result.partial).toBe(true);
    expect(result.degraded).toBe(false);
  });

  it('does not rerank under five fused candidates', async () => {
    const rerank = jest.fn(async () => []);
    await runHybridRanking<Row>({
      ...baseInput,
      vectorAvailable: false,
      vectorSearch: async () => outcome(),
      reranker: () => ({ rerank } as unknown as IReranker),
      logger: makeLogger(),
    });
    expect(rerank).not.toHaveBeenCalled();
  });

  it('reranks at five or more fused candidates and reorders by the result', async () => {
    // rerankFused requires a full ranking of its head; a short list is
    // treated as a partial pass and the RRF order stands.
    const rerank = jest.fn(async () => [
      { id: '5', score: 0.9 },
      { id: '1', score: 0.8 },
      { id: '4', score: 0.7 },
      { id: '3', score: 0.6 },
      { id: '2', score: 0.5 },
    ]);
    const result = await runHybridRanking<Row>({
      ...baseInput,
      bm25Rows: [row(1), row(2), row(3), row(4), row(5)],
      vectorAvailable: false,
      vectorSearch: async () => outcome(),
      reranker: () => ({ rerank } as unknown as IReranker),
      logger: makeLogger(),
    });
    expect(rerank).toHaveBeenCalledTimes(1);
    expect(result.fused.slice(0, 2).map((e) => e.row.rowid)).toEqual([5, 1]);
  });

  it('does not rerank a degraded answer', async () => {
    const rerank = jest.fn(async () => []);
    await runHybridRanking<Row>({
      ...baseInput,
      bm25Rows: [row(1), row(2), row(3), row(4), row(5)],
      vectorAvailable: true,
      vectorSearch: async () => {
        throw new Error('embed failed');
      },
      reranker: () => ({ rerank } as unknown as IReranker),
      logger: makeLogger(),
    });
    expect(rerank).not.toHaveBeenCalled();
  });

  it('tells the reranker factory whether the answer came from a local fallback', async () => {
    const reranker = jest.fn(() => null);
    await runHybridRanking<Row>({
      ...baseInput,
      vectorAvailable: true,
      vectorSearch: async () => outcome({ localFallback: true }),
      reranker,
      logger: makeLogger(),
    });
    expect(reranker).toHaveBeenCalledWith(true);
  });

  it('applies the final limit after the rerank', async () => {
    const result = await runHybridRanking<Row>({
      ...baseInput,
      limit: 2,
      bm25Rows: [row(1), row(2), row(3), row(4), row(5)],
      vectorAvailable: false,
      vectorSearch: async () => outcome(),
      logger: makeLogger(),
    });
    expect(result.fused).toHaveLength(2);
  });
});

describe('HYBRID_TABLES', () => {
  it('keeps the shipped memory table names exactly', () => {
    // Byte-level guard on the extraction: these four strings are the whole
    // surface the refactor parameterized.
    expect(HYBRID_TABLES.unowned).toEqual({
      chunkTable: 'memory_chunks',
      ftsTable: 'memory_chunks_fts',
    });
    expect(HYBRID_TABLES.workspace).toEqual({
      chunkTable: 'memory_chunks',
      ftsTable: 'memory_chunks_fts',
    });
    expect(HYBRID_TABLES.owned).toEqual({
      chunkTable: 'memory_chunks',
      ftsTable: 'memory_chunks_owned_fts',
    });
  });

  it('gives knowledge its own corpus so memory BM25 statistics cannot shift', () => {
    expect(HYBRID_TABLES.knowledge).toEqual({
      chunkTable: 'knowledge_chunk',
      ftsTable: 'knowledge_chunk_fts',
    });
    for (const kind of ['unowned', 'workspace', 'owned'] as const) {
      expect(HYBRID_TABLES.knowledge.ftsTable).not.toBe(
        HYBRID_TABLES[kind].ftsTable,
      );
      expect(HYBRID_TABLES.knowledge.chunkTable).not.toBe(
        HYBRID_TABLES[kind].chunkTable,
      );
    }
  });
});
