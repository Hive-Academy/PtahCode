/**
 * The reranker score surfaced out of the shared ranking pipeline
 * (TASK_2026_2577_b7a3, the refusal decision, condition a and b).
 *
 * The score exists so a caller can threshold on an ABSOLUTE relevance signal.
 * RRF cannot provide one: it scores rank POSITION, so the worst candidate in a
 * list is still rank 1 of that list, which is exactly why the knowledge eval
 * could not refuse an unanswerable question.
 *
 * The invariant every test here defends is a biconditional:
 *
 *   `rerankStatus === 'reranked'`  ⟺  `rerankScores` is non-empty
 *
 * It has to be a biconditional rather than "best effort" because the caller
 * FAILS CLOSED. If a shed, timed-out or partial pass could leave a stale or
 * absent score behind, a caller reading "no score" as "score 0" would silently
 * withhold everything, and one reading it as "score missing, allow" would
 * silently inject un-scored passages. Both are wrong in a way no threshold can
 * detect, so the two states are made inseparable here.
 *
 * This file is new rather than an edit to `hybrid-ranking.spec.ts` or
 * `memory-rerank.spec.ts`: D16-EXTRACTION gate 1 requires the shipped specs to
 * pass unedited, and they do.
 */
import 'reflect-metadata';
import type { IReranker } from '@ptah-extension/persistence-sqlite';
import type { CuratorLogger } from './sqlite-reader-deps.types';
import {
  runHybridRanking,
  type RankableRow,
  type VectorSearchOutcome,
} from './hybrid-ranking';
import { rerankFused } from './memory-rerank';
import { HostCallSkippedError } from './search-worker-host-embedder';

interface Row extends RankableRow {
  readonly rowid: number;
  readonly text: string;
}

const row = (rowid: number): Row => ({ rowid, text: `row-${rowid}` });

function makeLogger(): CuratorLogger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as CuratorLogger;
}

/** Six rows, because the pipeline only reranks a head of five or more. */
const BM25_ROWS = [row(1), row(2), row(3), row(4), row(5), row(6)];

const vectorOutcome = (
  over: Partial<VectorSearchOutcome<Row>> = {},
): VectorSearchOutcome<Row> => ({
  rows: [],
  localFallback: false,
  partial: false,
  degraded: false,
  ...over,
});

/** A reranker that keeps the given order and hands back the given scores. */
function rerankerReturning(
  entries: ReadonlyArray<{ id: string; score: number }>,
  over: Partial<IReranker> = {},
): IReranker {
  return {
    rerank: jest.fn(async () => entries),
    ...over,
  } as unknown as IReranker;
}

function runWith(
  reranker: IReranker | null,
  bm25Rows: readonly Row[] = BM25_ROWS,
) {
  return runHybridRanking<Row>({
    query: 'how do we bill annual plans',
    limit: 6,
    bm25Rows,
    vectorAvailable: false,
    vectorSearch: async () => vectorOutcome(),
    reranker: () => reranker,
    logger: makeLogger(),
    deadlineMs: undefined,
  });
}

describe('runHybridRanking surfaces the reranker score', () => {
  it('reports every score by rowid when the full head was reranked', async () => {
    const result = await runWith(
      rerankerReturning([
        { id: '3', score: 8.5 },
        { id: '1', score: 4.25 },
        { id: '2', score: -1.5 },
        { id: '4', score: -3 },
        { id: '5', score: -4 },
        { id: '6', score: -5 },
      ]),
    );

    expect(result.rerankStatus).toBe('reranked');
    expect([...result.rerankScores.entries()].sort((a, b) => a[0] - b[0])).toEqual(
      [
        [1, 4.25],
        [2, -1.5],
        [3, 8.5],
        [4, -3],
        [5, -4],
        [6, -5],
      ],
    );
    // The reranker's order wins, which is what makes its score meaningful.
    expect(result.fused.map((e) => e.row.rowid)).toEqual([3, 1, 2, 4, 5, 6]);
  });

  it('keeps a negative score rather than clamping it', async () => {
    // A cross-encoder logit is signed, and "confidently irrelevant" is the
    // whole point of the signal. Clamping to zero would erase the distance
    // between a weak match and a clear non-match.
    const result = await runWith(
      rerankerReturning([
        { id: '1', score: -9.75 },
        { id: '2', score: -9.8 },
        { id: '3', score: -9.9 },
        { id: '4', score: -10 },
        { id: '5', score: -10.1 },
        { id: '6', score: -10.2 },
      ]),
    );
    expect(result.rerankScores.get(1)).toBe(-9.75);
    expect(result.rerankScores.get(6)).toBe(-10.2);
  });

  describe('fails closed: no score unless the model really scored the head', () => {
    it('reports `skipped` with no scores when there is no reranker', async () => {
      const result = await runWith(null);
      expect(result.rerankStatus).toBe('skipped');
      expect(result.rerankScores.size).toBe(0);
    });

    it('reports `skipped` with no scores when the head is under the rerank gate', async () => {
      // Four rows is below the shipped `fused.length >= 5` gate, so the pass is
      // never attempted and there is nothing to threshold on.
      const reranker = rerankerReturning([{ id: '1', score: 9 }]);
      const result = await runWith(reranker, [row(1), row(2), row(3), row(4)]);
      expect(result.rerankStatus).toBe('skipped');
      expect(result.rerankScores.size).toBe(0);
      expect(reranker.rerank).not.toHaveBeenCalled();
    });

    it('reports `failed` with no scores when the reranker throws', async () => {
      const reranker = {
        rerank: jest.fn(async () => {
          throw new Error('onnx session crashed');
        }),
      } as unknown as IReranker;
      const result = await runWith(reranker);
      expect(result.rerankStatus).toBe('failed');
      expect(result.rerankScores.size).toBe(0);
      expect(result.degraded).toBe(true);
    });

    it('reports `partial` with no scores when the host sheds the pass', async () => {
      const reranker = {
        rerank: jest.fn(async () => {
          throw new HostCallSkippedError('rerank');
        }),
      } as unknown as IReranker;
      const result = await runWith(reranker);
      expect(result.rerankStatus).toBe('partial');
      expect(result.rerankScores.size).toBe(0);
    });

    it('reports `partial` with no scores when the deadline leaves too little time', async () => {
      const reranker = rerankerReturning([{ id: '1', score: 9 }]);
      const result = await runHybridRanking<Row>({
        query: 'how do we bill annual plans',
        limit: 6,
        bm25Rows: BM25_ROWS,
        vectorAvailable: false,
        vectorSearch: async () => vectorOutcome(),
        reranker: () => reranker,
        logger: makeLogger(),
        // Under RERANK_MIN_BUDGET_MS, so the pass is skipped inside rerankFused.
        deadlineMs: performance.now() + 50,
      });
      expect(result.rerankStatus).toBe('partial');
      expect(result.rerankScores.size).toBe(0);
      expect(reranker.rerank).not.toHaveBeenCalled();
    });

    it('reports `partial` with no scores when a degraded reranker answers', async () => {
      // It ranked, so the ORDER is usable and still applied; its scores are
      // not, because a degraded model is exactly the case a threshold must not
      // trust.
      const result = await runWith(
        rerankerReturning(
          [
            { id: '3', score: 8.5 },
            { id: '1', score: 4.25 },
            { id: '2', score: -1.5 },
            { id: '4', score: -3 },
            { id: '5', score: -4 },
            { id: '6', score: -5 },
          ],
          { degraded: true } as Partial<IReranker>,
        ),
      );
      expect(result.rerankStatus).toBe('partial');
      expect(result.rerankScores.size).toBe(0);
      expect(result.fused.map((e) => e.row.rowid)).toEqual([3, 1, 2, 4, 5, 6]);
    });

    it('reports `partial` with no scores when only part of the head came back', async () => {
      // The reranker returned fewer entries than `topK`. The shipped behaviour
      // keeps the RRF order; the addition is that no partial score escapes.
      const result = await runWith(
        rerankerReturning([
          { id: '1', score: 9 },
          { id: '2', score: 8 },
        ]),
      );
      expect(result.rerankStatus).toBe('partial');
      expect(result.rerankScores.size).toBe(0);
    });
  });
});

describe('rerankFused omits the score property entirely when it has none', () => {
  // Not an empty map: `memory-rerank.spec.ts` asserts these return shapes with
  // `toEqual` and must keep passing unedited under D16-EXTRACTION gate 1.
  it('returns exactly { fused, outcome } on a shed pass', async () => {
    const fused = BM25_ROWS.map((r) => ({ row: r }));
    const reranker = {
      rerank: jest.fn(async () => {
        throw new HostCallSkippedError('rerank');
      }),
    } as unknown as IReranker;
    const out = await rerankFused(reranker, 'q', fused, 6, undefined, makeLogger());
    expect(out).toEqual({ fused, outcome: 'partial' });
    expect('scores' in out).toBe(false);
  });

  it('includes scores only on the reranked path', async () => {
    const fused = BM25_ROWS.map((r) => ({ row: r }));
    const reranker = rerankerReturning(
      BM25_ROWS.map((r, i) => ({ id: String(r.rowid), score: 10 - i })),
    );
    const out = await rerankFused(reranker, 'q', fused, 6, undefined, makeLogger());
    expect(out.outcome).toBe('reranked');
    expect(out.scores?.get(1)).toBe(10);
  });
});
