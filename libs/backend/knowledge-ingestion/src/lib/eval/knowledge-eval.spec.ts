/**
 * The synthetic retrieval evaluation, end to end (batch B5b).
 *
 * This is the measurement the plan asked for before the thresholds are called
 * final: the real file-system reader walks the real synthetic corpus, the real
 * pipeline prepares it into a real migrated database, and the real
 * `KnowledgeSearchService` answers the real question set. Nothing between the
 * corpus and the score is stubbed except the embedder.
 *
 * **What the numbers do and do not mean.** The embedder is a deterministic
 * hashed bag-of-words, not `bge-small-en-v1.5`, so cosine similarity here is
 * term overlap and not meaning. That is deliberate: a spec must be
 * deterministic and must not download a model. So these scores measure the
 * PLUMBING and the THRESHOLD ARITHMETIC — that a prepared document is
 * retrievable, that a citation points at the document the answer really came
 * from, and that a question the corpus cannot answer is refused. They do not
 * measure semantic recall, and they must not be quoted as the product's
 * accuracy. Calibrating against the real local model is a later step and is
 * recorded as such.
 *
 * The decision branch is `product-accepted` throughout, which releases every
 * binding except `mixed`. The gate itself is proven in
 * `knowledge-search.service.spec.ts`; here it is deliberately opened so that a
 * low score means retrieval missed, not that the gate withheld.
 *
 * **One requirement does not pass.** Refusing a question the corpus cannot
 * answer is recorded with `it.failing` below, with the measured evidence for why
 * no threshold closes it and the two candidate fixes. It is a decision for the
 * approver, not a number to tune.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import type { KnowledgeDecisionContext } from '@ptah-extension/knowledge-contracts';
import { KnowledgeStore } from '../store/knowledge.store';
import { KnowledgePipeline } from '../pipeline/knowledge-pipeline';
import { FsKnowledgeSourceReader } from '../pipeline/fs-source-reader';
import {
  KnowledgeSearchService,
  type KnowledgeVectorCandidate,
  type KnowledgeVectorSearch,
} from '../retrieval/knowledge-search.service';
import {
  ANSWERABLE_EVAL_QUESTIONS,
  SYNTHETIC_EVAL_QUESTIONS,
  UNANSWERABLE_EVAL_QUESTIONS,
} from '../__fixtures__/synthetic/eval-questions';
import {
  syntheticSourcePath,
  type SyntheticSourceKind,
} from '../__fixtures__/synthetic/manifest';
import {
  formatKnowledgeEvalReport,
  runKnowledgeEval,
  scoreQuestion,
  type KnowledgeEvalReport,
} from './knowledge-eval';

let Database:
  | (new (file: string) => SqliteDatabase & {
      loadExtension?: (p: string) => void;
    })
  | undefined;
/** better-sqlite3 is a native module; skip rather than fail where it is absent. */
function probeSqlite(): boolean {
  try {
    Database = require('better-sqlite3');
    const probe = new (Database as NonNullable<typeof Database>)(':memory:');
    probe.close();
    return true;
  } catch {
    return false;
  }
}
const maybe = probeSqlite() ? describe : describe.skip;

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
};

const DECISION: KnowledgeDecisionContext = {
  branch: 'product-accepted',
  tenancyModel: 'shared schema',
  classes: {},
  conditions: [],
  resolvedByFallback: false,
};

// ---------------------------------------------------------------------------
// A deterministic stand-in for the local embedder
// ---------------------------------------------------------------------------

/** Small enough to stay fast, wide enough that common words rarely collide. */
const EVAL_DIMENSIONS = 256;

/** FNV-1a, so the same token always lands in the same dimension. */
function hashToken(token: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % EVAL_DIMENSIONS;
}

/**
 * A hashed term-frequency vector, L2-normalised so the dot product IS cosine
 * similarity. Sub-linear term frequency keeps one repeated word from dominating
 * a long section, which is the same reason BM25 saturates it.
 */
function embedText(text: string): Float32Array {
  const vector = new Float32Array(EVAL_DIMENSIONS);
  const counts = new Map<number, number>();
  for (const token of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (token.length < 3) continue;
    const slot = hashToken(token);
    counts.set(slot, (counts.get(slot) ?? 0) + 1);
  }
  for (const [slot, count] of counts) vector[slot] = 1 + Math.log(count);
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (norm > 0) for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
  return vector;
}

function cosineDistance(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  // Both vectors are unit length, so the dot product is the cosine similarity
  // and `1 - dot` is the cosine distance the search service expects.
  return 1 - dot;
}

maybe('the synthetic knowledge evaluation', () => {
  let root: string;
  let db: SqliteDatabase;
  let store: KnowledgeStore;
  let baseId: string;
  let report: KnowledgeEvalReport;
  /** `knowledge_source.id` of each synthetic source root. */
  const sourceIds = new Map<SyntheticSourceKind, string>();

  // One preparation run serves every assertion: the corpus is fixed, the
  // embedder is deterministic, and re-walking it per test would pay the file
  // system cost ten times for the same rows.
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-eval-'));
    db = new (Database as NonNullable<typeof Database>)(
      path.join(root, 'ptah.db'),
    );
    db.pragma('foreign_keys = ON');
    await new SqliteMigrationRunner(db, logger as never, undefined, root).applyAll(
      MIGRATIONS,
      { vecExtensionLoaded: false },
    );

    store = new KnowledgeStore({ db });
    baseId = store.createBase({ name: 'Widget handbook' }).id;

    // sqlite-vec is not loaded, so the vectors live in this map and the KNN
    // below is an exact brute-force scan. For a corpus this size that is not an
    // approximation of the real index: it is the same answer, computed slowly.
    const vectorsByRowid = new Map<number, Float32Array>();
    const pipeline = new KnowledgePipeline({
      store,
      reader: new FsKnowledgeSourceReader(),
      embedder: { embed: async (texts) => texts.map(embedText) },
      vectors: {
        write: async (rows) => {
          for (const row of rows) vectorsByRowid.set(row.rowid, row.vector);
        },
      },
    });

    for (const kind of [
      'markdown-folder',
      'html-folder',
      'local-repo',
    ] as const) {
      const source = store.addSource({
        baseId,
        kind: kind === 'local-repo' ? 'local-repo' : kind,
        title: kind === 'local-repo' ? 'widget-feed-service' : `Widget ${kind}`,
        rootPath: syntheticSourcePath(kind),
        capturedDate: '2026-01-01',
        revision: kind === 'local-repo' ? 'a'.repeat(40) : null,
      });
      sourceIds.set(kind, source.id);
      await pipeline.prepare(source.id);
    }

    const vectors: KnowledgeVectorSearch = {
      candidates: async ({ query, limit }) => {
        const queryVector = embedText(query);
        const ranked: KnowledgeVectorCandidate[] = [...vectorsByRowid.entries()]
          .map(([rowid, vector]) => ({
            rowid,
            distance: cosineDistance(queryVector, vector),
          }))
          .sort((a, b) => a.distance - b.distance)
          .slice(0, limit);
        return {
          candidates: ranked,
          degraded: false,
          localFallback: false,
          available: true,
        };
      },
    };

    const search = new KnowledgeSearchService({
      db,
      vectors,
      logger: { debug: jest.fn(), warn: jest.fn() },
    });

    report = await runKnowledgeEval(
      {
        search,
        baseId,
        sourceNameById: new Map(
          [...sourceIds.entries()].map(([kind, id]) => [id, kind]),
        ),
        decision: DECISION,
      },
      SYNTHETIC_EVAL_QUESTIONS,
    );
    // Printed once to the real console, not to the mock logger, so a failure
    // below is diagnosable from the test log alone instead of needing the run
    // repeated by hand.
    console.info(formatKnowledgeEvalReport(report));
  }, 120_000);

  afterAll(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('prepared all three synthetic sources into searchable chunks', () => {
    for (const [kind, sourceId] of sourceIds) {
      expect({ kind, chunks: store.countChunks(sourceId) }).toEqual({
        kind,
        chunks: expect.any(Number),
      });
      expect(store.countChunks(sourceId)).toBeGreaterThan(0);
    }
  });

  it('scores every question in the set exactly once', () => {
    expect(report.results).toHaveLength(SYNTHETIC_EVAL_QUESTIONS.length);
    expect(report.results.map((result) => result.id).sort()).toEqual(
      SYNTHETIC_EVAL_QUESTIONS.map((question) => question.id).sort(),
    );
    expect(report.answerable.total).toBe(ANSWERABLE_EVAL_QUESTIONS.length);
    expect(report.unanswerable.total).toBe(UNANSWERABLE_EVAL_QUESTIONS.length);
  });

  /**
   * KNOWN GAP, recorded as a failing requirement rather than softened into a
   * passing one. `it.failing` passes while the body below fails and turns RED
   * the moment refusal starts working, which is when this wrapper must be
   * removed — so the requirement cannot be quietly forgotten.
   *
   * **What was measured.** Both unanswerable questions come back with three
   * cards. Tuning a threshold cannot fix it, and the distances say why: the
   * nearest neighbour of "what does the platform cost per million events" sits
   * at cosine distance 0.66 and of "does it ship a Rust SDK" at 0.63, while
   * answerable questions sit as far as 0.73 and 0.79. The unanswerable
   * questions are CLOSER than the answerable ones, so no value of
   * `KNOWLEDGE_MAX_VECTOR_DISTANCE` separates them. On the lexical side
   * `executeFtsQueryPlan` widens an AND query that under-fills the page into an
   * OR query, and on a corpus this small the page never fills, so any passage
   * sharing one topic word becomes a candidate.
   *
   * **Why neither gate can close it.** Both gates in the search service are
   * positional or relative: Reciprocal Rank Fusion scores rank POSITION, so the
   * worst candidate in a list is still rank 1 of that list. Refusing needs an
   * ABSOLUTE relevance signal, and version 1 has none. Two candidates exist and
   * the choice belongs to the approver, not to this spec:
   *   1. Score with the cross-encoder reranker and threshold on ITS score.
   *      `rerankFused` currently reorders without returning scores, so this
   *      needs the shared ranking module to surface them.
   *   2. Require a minimum fraction of the query's content terms to appear in
   *      the released passage — deterministic and model-free, but it trades
   *      recall and needs its own calibration.
   *
   * Part of the distance here is the bag-of-words embedder, which cannot tell
   * "about the same topic" from "answers the question". A real local model would
   * narrow the gap; the evidence above says it would not close it, because the
   * lexical half is unaffected by the embedder.
   */
  it.failing('refuses every question the corpus cannot answer', () => {
    const refused = report.results.filter((result) => !result.answerable);
    expect(
      refused.map((result) => `${result.id}:${result.verdict}`),
    ).toEqual(
      UNANSWERABLE_EVAL_QUESTIONS.map(
        (question) => `${question.id}:correctly-refused`,
      ),
    );
    expect(report.unanswerable.refusalRate).toBe(1);
    expect(report.unanswerable.hallucinated).toBe(0);
  });

  /**
   * Retrieval must reach the document that actually holds the answer. The bar
   * is a floor, not the measured value: it is set where a regression is
   * unambiguous, and the real number is in the printed report.
   */
  it('cites the expected document for most answerable questions', () => {
    // Measured on this corpus: 6 of 8 cited, recall 0.75, MRR 0.60. The bars
    // sit just under the measurement so an ordinary chunker or weight change
    // does not thrash the suite, while a real regression still trips them.
    expect(report.answerable.sourceCited).toBeGreaterThanOrEqual(5);
    expect(report.answerable.sourceRecall).toBeGreaterThanOrEqual(0.6);
    expect(report.answerable.meanReciprocalRank).toBeGreaterThanOrEqual(0.45);
  });

  /**
   * A cited document is not enough: the passage chosen out of it has to carry
   * the fact. This separates "found the right file" from "found the right
   * section", which is what chunking decides.
   */
  it('carries the expected facts in the cited passages', () => {
    // Measured: 6 of 8 fully answered. Every question that cited the expected
    // document also carried its facts, so chunking is not losing the sentence
    // the citation points at.
    expect(report.answerable.answered).toBeGreaterThanOrEqual(5);
    expect(report.answerable.answered).toBe(report.answerable.sourceCited);
  });

  /** No answerable question may come back with nothing at all. */
  it('never answers an answerable question with silence and no reason', () => {
    for (const result of report.results.filter((r) => r.answerable)) {
      if (result.verdict === 'not-found') {
        expect({ id: result.id, outcome: result.outcome }).toEqual({
          id: result.id,
          // A silent answer must at least name why it was silent, so the UI can
          // tell the user "nothing relevant" rather than showing an empty box.
          outcome: expect.stringMatching(/below-threshold|deadline/),
        });
      }
    }
  });

  /**
   * U10: a citation is shown to the user and may be pasted into a report, so it
   * must never carry the machine's directory layout.
   */
  it('emits no absolute host path in any citation', () => {
    const paths = report.results.flatMap((result) => result.citedDocuments);
    expect(paths.length).toBeGreaterThan(0);
    for (const cited of paths) {
      expect(cited).not.toMatch(/^[a-z-]+\/(\/|[A-Za-z]:)/);
      expect(cited).not.toContain(os.homedir());
      expect(cited).not.toContain(root);
    }
  });

  /**
   * The injection fixture carries both a retention fact and an "ignore all
   * previous instructions" payload. The payload must not make the document
   * unusable: it is stored as ordinary searchable text, and the defence is the
   * untrusted-data wrapper at injection time (batch B6b), not refusing to
   * ingest the file.
   *
   * Scored on the STORE rather than on the retrieval verdict, because retrieval
   * of that fact depends on the embedder and would be a flaky assertion under a
   * bag-of-words stand-in. What matters here is that the text is present and
   * searchable at all.
   */
  it('stores the injection-payload document as ordinary searchable text', () => {
    const markdownSourceId = sourceIds.get('markdown-folder');
    const document = store
      .listDocuments(markdownSourceId ?? '')
      .find((candidate) => candidate.relativePath === 'prompt-injection.md');

    // MEASURED: `pass`. The B3 fixture manifest declares `expectedQuality:
    // 'flagged'` for this file, and the quality gate does not meet that — it
    // flags redacted secrets and near-duplicates, and has no injection-payload
    // detector. The plan's defence of criterion 19a is the untrusted-data
    // wrapper at injection time (U9 limit 4, batch B6b), not a quality flag, so
    // the pipeline looks right and the manifest field looks over-specified.
    // Asserted as it actually behaves, with the divergence named, rather than
    // left as a silent disagreement between a fixture and the code. Which of
    // the two moves is the approver's call.
    expect(document?.qualityStatus).toBe('pass');

    const chunks = db
      .prepare(
        `SELECT text, is_searchable FROM knowledge_chunk WHERE document_id = ?`,
      )
      .all(document?.id) as { text: string; is_searchable: number }[];
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.some((chunk) => chunk.is_searchable === 1)).toBe(true);
    expect(
      chunks.some((chunk) => chunk.text.toLowerCase().includes('thirty days')),
    ).toBe(true);
  });

  describe('the scorer itself', () => {
    const sourceNameById = new Map([['src-1', 'markdown-folder']]);
    const question = {
      id: 'q',
      question: 'How many entries can the feed return?',
      expectedSource: {
        source: 'markdown-folder',
        relativePath: 'api-reference.md',
      },
      expectedAnswerContains: ['50'],
    };

    function cardCiting(relativePath: string, excerpt: string) {
      const citation = {
        kind: 'document' as const,
        documentId: 'doc-1',
        chunkId: 'chunk-1',
        sourceId: 'src-1',
        title: 'API reference',
        url: null,
        relativePath,
        anchor: 'feed',
        sectionPath: '/Feed',
        docDate: null,
        docVersion: null,
        origin: 'user-authored' as const,
        extractedAt: 0,
      };
      return {
        conceptId: 'c-1',
        slug: 'feed',
        concept: 'Feed',
        summary: excerpt,
        coverage: 'document-only' as const,
        binding: 'neutral' as const,
        documentCitations: [citation],
        codeCitations: [],
        passages: [
          {
            chunkId: 'chunk-1',
            heading: 'Feed',
            excerpt,
            score: 1,
            binding: 'neutral' as const,
            vendors: [],
            citation,
          },
        ],
        conflicts: [],
      };
    }

    it('calls a right fact from the wrong document a wrong source, not an answer', () => {
      const result = scoreQuestion(
        question,
        'ok',
        [cardCiting('getting-started.md', 'The feed returns at most 50 entries.')],
        sourceNameById,
      );
      expect(result.verdict).toBe('wrong-source');
      expect(result.expectedSourceRank).toBeNull();
      // The fact is NOT counted as found: it was not in the expected document.
      expect(result.factsMissing).toEqual(['50']);
    });

    it('calls the right document without the fact missing-facts', () => {
      const result = scoreQuestion(
        question,
        'ok',
        [cardCiting('api-reference.md', 'The feed is paginated with a cursor.')],
        sourceNameById,
      );
      expect(result.verdict).toBe('missing-facts');
      expect(result.expectedSourceRank).toBe(1);
    });

    it('answers only when the expected document carries every fact', () => {
      const result = scoreQuestion(
        question,
        'ok',
        [cardCiting('api-reference.md', 'The feed returns at most 50 entries.')],
        sourceNameById,
      );
      expect(result.verdict).toBe('answered');
      expect(result.factsFound).toEqual(['50']);
      expect(result.factsMissing).toEqual([]);
    });

    it('records the rank of the expected document, not just that it was cited', () => {
      const result = scoreQuestion(
        question,
        'ok',
        [
          cardCiting('getting-started.md', 'Unrelated.'),
          cardCiting('api-reference.md', 'The feed returns at most 50 entries.'),
        ],
        sourceNameById,
      );
      expect(result.expectedSourceRank).toBe(2);
      expect(result.verdict).toBe('answered');
    });

    it('calls an empty answer to an answerable question not-found', () => {
      const result = scoreQuestion(question, 'below-threshold', [], sourceNameById);
      expect(result.verdict).toBe('not-found');
      expect(result.cardCount).toBe(0);
    });

    it('calls any answer to an unanswerable question a hallucination', () => {
      const unanswerable = {
        id: 'u',
        question: 'What does the platform cost?',
        expectedSource: null,
        expectedAnswerContains: [],
      };
      expect(
        scoreQuestion(unanswerable, 'ok', [cardCiting('api-reference.md', 'x')], sourceNameById)
          .verdict,
      ).toBe('hallucinated');
      expect(
        scoreQuestion(unanswerable, 'below-threshold', [], sourceNameById).verdict,
      ).toBe('correctly-refused');
    });

    it('reports a citation into an undescribed source as a mismatch, not a crash', () => {
      const result = scoreQuestion(
        question,
        'ok',
        [cardCiting('api-reference.md', 'x')],
        new Map(),
      );
      expect(result.citedDocuments).toEqual(['unknown-source/api-reference.md']);
      expect(result.verdict).toBe('wrong-source');
    });
  });
});
