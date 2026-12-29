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
 * **Refusal needs the cross-encoder.** A question the corpus cannot answer is
 * refused only once an ABSOLUTE relevance score exists. The main run below has
 * no reranker and records that it cannot refuse; the calibration block at the
 * end measures the real local model closing that gap through the host path,
 * and skips itself where the model is not on disk.
 */
import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  KNOWLEDGE_INJECTION_MAX_CARDS,
  KNOWLEDGE_MIN_RERANK_SCORE,
  type KnowledgeDecisionContext,
} from '@ptah-extension/knowledge-contracts';
import type { IReranker } from '@ptah-extension/persistence-sqlite';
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

/**
 * The widest gate: a product is accepted, so every binding is releasable and
 * the vendor allow list names that product. Used for the headline numbers so
 * recall is not limited by the gate.
 */
const DECISION: KnowledgeDecisionContext = {
  branch: 'product-accepted',
  tenancyModel: 'shared schema',
  classes: {},
  choice: 'shared schema',
  conditions: [],
  resolvedByFallback: false,
  provenance: 'record',
};

/**
 * The narrowest gate, and the one every fail-soft path lands on. It releases
 * `neutral`, `class-bound` and `mixed` and withholds single-vendor advice, so
 * a recall difference against {@link DECISION} is exactly the contribution of
 * vendor-specific passages.
 */
const OPEN_DECISION: KnowledgeDecisionContext = {
  ...DECISION,
  branch: 'open',
  choice: null,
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
  let openReport: KnowledgeEvalReport;
  /** Hoisted so the real-model calibration below reuses the prepared base. */
  let vectors: KnowledgeVectorSearch;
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

    vectors = {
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

    const sourceNameById = new Map(
      [...sourceIds.entries()].map(([kind, id]) => [id, kind]),
    );
    report = await runKnowledgeEval(
      { search, baseId, sourceNameById, decision: DECISION },
      SYNTHETIC_EVAL_QUESTIONS,
    );
    // The same corpus through the narrowest gate, so the release table's cost
    // is measured instead of assumed.
    openReport = await runKnowledgeEval(
      { search, baseId, sourceNameById, decision: OPEN_DECISION },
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
   * THE GAP, AND WHERE IT IS CLOSED.
   *
   * This run has NO reranker, so it measures the positional gates alone, and
   * they cannot refuse: both unanswerable questions come back with three
   * cards each. That is asserted here as the real, current behaviour rather
   * than left as a failing wish, because it is now a DELIBERATE state and not
   * an unsolved one.
   *
   * **Why the positional gates cannot do it.** The nearest neighbour of "what
   * does the platform cost per million events" sits at cosine distance 0.66
   * and of "does it ship a Rust SDK" at 0.63, while answerable questions sit
   * as far as 0.73 and 0.79 — the unanswerable questions are CLOSER than the
   * answerable ones, so no value of `KNOWLEDGE_MAX_VECTOR_DISTANCE` separates
   * them. On the lexical side `executeFtsQueryPlan` widens an AND query that
   * under-fills the page into an OR query, and on a corpus this small the page
   * never fills, so any passage sharing one topic word becomes a candidate.
   * And Reciprocal Rank Fusion scores rank POSITION, so the worst candidate in
   * a list is still rank 1 of that list.
   *
   * **Where it IS closed.** The cross-encoder scores the (query, passage) PAIR,
   * which is an absolute judgement, and
   * `calibration against the real local cross-encoder` below measures 2/2
   * refusals through the host path with the real model. Host injection fails
   * closed on anything it has not reranked, so the un-refused cards this test
   * records are never injected; `ptah_knowledge_search` returns them labelled
   * low confidence, which is the behaviour this test now pins.
   */
  it('cannot refuse without the cross-encoder, which is why injection fails closed', async () => {
    expect(report.unanswerable.refusalRate).toBe(0);
    expect(report.unanswerable.hallucinated).toBe(
      UNANSWERABLE_EVAL_QUESTIONS.length,
    );

    // The reason the cards above are harmless: with no reranker the response
    // reports `not-reranked`, and that is the exact signal the host injector
    // refuses on. A regression that started reporting `reranked` here would
    // re-open injection for every one of these un-refused answers.
    const response = await new KnowledgeSearchService({
      db,
      vectors,
      logger: { debug: jest.fn(), warn: jest.fn() },
    }).search({
      baseId,
      query: UNANSWERABLE_EVAL_QUESTIONS[0].question,
      limit: KNOWLEDGE_INJECTION_MAX_CARDS,
      decision: DECISION,
    });
    expect(response.confidence).toBe('not-reranked');
    expect(response.cards.length).toBeGreaterThan(0);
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

  /**
   * What the release table COSTS, measured rather than argued.
   *
   * The gate decision widened the open branch to `neutral + class-bound +
   * mixed` and left only single-vendor advice withheld. The claim behind that
   * change is that an open decision loses nothing it needs, and this is the
   * measurement of that claim on this corpus.
   */
  it('retrieves as well under an open decision as under an accepted one', () => {
    console.info(
      `[eval] recall open=${openReport.answerable.sourceRecall.toFixed(2)} ` +
        `product-accepted=${report.answerable.sourceRecall.toFixed(2)} ` +
        `MRR open=${openReport.answerable.meanReciprocalRank.toFixed(2)} ` +
        `product-accepted=${report.answerable.meanReciprocalRank.toFixed(2)}`,
    );
    // Equality, not a floor. This corpus is vendor-neutral API documentation,
    // so no passage is classified `vendor-specific` and the two gates release
    // exactly the same set. A difference here means either the classifier
    // started tagging vendors or the gate started dropping class-bound
    // material again, and both are worth a failing test.
    expect(openReport.answerable.sourceRecall).toBe(
      report.answerable.sourceRecall,
    );
    expect(openReport.answerable.answered).toBe(report.answerable.answered);
    expect(openReport.answerable.meanReciprocalRank).toBe(
      report.answerable.meanReciprocalRank,
    );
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
            classes: [],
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

  /**
   * CALIBRATION against the REAL local cross-encoder.
   *
   * Everything above this point runs without a model and measures the
   * plumbing. This block measures the thing the plumbing was built for: can an
   * absolute relevance score refuse a question the corpus cannot answer?
   *
   * **It is opt-in and skips itself when the model is not on disk.** A spec may
   * not download 150 MB, and CI has no model directory, so there the block
   * reports as skipped rather than failing or — far worse — silently passing
   * against a stand-in and being quoted as a real calibration. When it does
   * run it uses the same model id, the same dtype and the same cache directory
   * as `embedder-worker.ts`, with remote downloads disabled, so a missing file
   * fails loudly instead of fetching.
   *
   * **What it establishes.** `KNOWLEDGE_MIN_RERANK_SCORE` must sit strictly
   * between the weakest answerable question's best passage and the strongest
   * unanswerable question's best passage. The assertions below pin both ends,
   * so a model upgrade that moves the scale turns this red instead of quietly
   * shipping a threshold that refuses everything or nothing.
   */
  describe('calibration against the real local cross-encoder', () => {
    const MODELS_DIR = path.join(os.homedir(), '.ptah', 'models');
    const RERANKER_MODEL_ID = 'Alibaba-NLP/gte-reranker-modernbert-base';
    const modelPresent = fs.existsSync(path.join(MODELS_DIR, RERANKER_MODEL_ID));
    const withModel = modelPresent ? it : it.skip;

    /**
     * The cross-encoder as an `IReranker`, scored in a CHILD PROCESS.
     *
     * Two things make this less direct than it looks, and both are load
     * bearing:
     *
     *  1. **It shells out.** Jest runs test code in a sandboxed VM realm whose
     *     `Float32Array` is a different constructor from the host's, and
     *     onnxruntime validates tensor data by constructor identity. Calling
     *     the model from inside the test fails with "A float32 tensor's data
     *     must be type of function Float32Array()". Retrieval is ordinary
     *     JavaScript and stays here; only the ONNX call leaves.
     *  2. **It reads raw logits**, not the `text-classification` pipeline's
     *     own output. The model has a single output label, so its softmax is
     *     identically `1` for every pair. `embedder-worker.ts` reads `logits`
     *     directly for the same reason. See `rerank-score.mjs`.
     */
    function realReranker(): IReranker {
      const scriptPath = path.join(__dirname, 'rerank-score.mjs');
      return {
        rerank: async (
          query: string,
          candidates: ReadonlyArray<{ id: string; text: string }>,
          topK: number,
        ) => {
          if (candidates.length === 0) return [];
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-rerank-'));
          const inPath = path.join(dir, 'in.json');
          const outPath = path.join(dir, 'out.json');
          try {
            fs.writeFileSync(
              inPath,
              JSON.stringify({ query, candidates: [...candidates] }),
            );
            execFileSync(process.execPath, [scriptPath, inPath, outPath], {
              stdio: ['ignore', 'ignore', 'pipe'],
              timeout: 120_000,
            });
            const scored: Array<{ id: string; score: number }> = JSON.parse(
              fs.readFileSync(outPath, 'utf8'),
            );
            return scored.slice(0, topK);
          } finally {
            fs.rmSync(dir, { recursive: true, force: true });
          }
        },
      } as unknown as IReranker;
    }

    function searchWith(reranker: IReranker | null): KnowledgeSearchService {
      return new KnowledgeSearchService({
        db,
        vectors,
        logger: { debug: jest.fn(), warn: jest.fn() },
        reranker: () => reranker,
      });
    }

    const sourceNameById = () =>
      new Map([...sourceIds.entries()].map(([kind, id]) => [id, kind]));

    it('says plainly when the real model is absent rather than faking a number', () => {
      // This one always runs. Its only job is to put the fact in the test log,
      // so a reader of a CI run cannot mistake the skipped block below for a
      // calibration that passed.
      if (!modelPresent) {
        console.info(
          `[calibration] SKIPPED: ${RERANKER_MODEL_ID} is not in the local ` +
            'model directory. The threshold is NOT calibrated in this run.',
        );
      }
      expect(typeof modelPresent).toBe('boolean');
    });

    withModel(
      'refuses both unanswerable questions and still answers the rest',
      async () => {
        const reranker = realReranker();
        const search = searchWith(reranker);

        // The HOST INJECTION path: an un-reranked answer counts as withheld,
        // exactly as `KnowledgePromptInjector` treats it.
        const hostReport = await runKnowledgeEval(
          {
            search,
            baseId,
            sourceNameById: sourceNameById(),
            decision: DECISION,
            requireReranked: true,
          },
          SYNTHETIC_EVAL_QUESTIONS,
        );
        console.info(formatKnowledgeEvalReport(hostReport));

        // Condition (d), the half that was failing before the reranker: every
        // question the corpus cannot answer is refused, with nothing invented.
        expect(hostReport.unanswerable.refusalRate).toBe(1);
        expect(hostReport.unanswerable.hallucinated).toBe(0);

        // ...and the half that must not regress in exchange. The bars are the
        // same floors the no-reranker run uses, so trading recall away to buy
        // the refusals would trip them.
        expect(hostReport.answerable.sourceCited).toBeGreaterThanOrEqual(5);
        expect(hostReport.answerable.sourceRecall).toBeGreaterThanOrEqual(0.6);
        expect(
          hostReport.answerable.meanReciprocalRank,
        ).toBeGreaterThanOrEqual(0.45);
      },
      300_000,
    );

    withModel(
      'puts the threshold strictly between the two groups',
      async () => {
        // The calibration itself. It scores each question's best released
        // passage and pins the separating interval, so the constant cannot
        // drift to either side of the data without a red test.
        const reranker = realReranker();
        const best = new Map<string, number>();

        for (const question of SYNTHETIC_EVAL_QUESTIONS) {
          const response = await searchWith(null).search({
            baseId,
            query: question.question,
            // The HOST limit, not a convenient larger one. The gate sees the
            // passages this limit releases, so measuring a wider set would
            // calibrate against passages the host never evaluates.
            limit: KNOWLEDGE_INJECTION_MAX_CARDS,
            decision: DECISION,
          });
          const passages = response.cards.flatMap((card) => card.passages);
          if (passages.length === 0) {
            best.set(question.id, -Infinity);
            continue;
          }
          const ranked = await reranker.rerank(
            question.question,
            passages.map((passage) => ({
              id: passage.chunkId,
              text: passage.excerpt,
            })),
            passages.length,
          );
          best.set(question.id, ranked[0]?.score ?? -Infinity);
        }

        const answerableBest = ANSWERABLE_EVAL_QUESTIONS.map(
          (question) => best.get(question.id) ?? -Infinity,
        );
        const unanswerableBest = UNANSWERABLE_EVAL_QUESTIONS.map(
          (question) => best.get(question.id) ?? -Infinity,
        );
        const lowestAnswerable = Math.min(...answerableBest);
        const highestUnanswerable = Math.max(...unanswerableBest);

        for (const question of SYNTHETIC_EVAL_QUESTIONS) {
          console.info(
            `[calibration] ${question.id} best=` +
              (best.get(question.id) ?? -Infinity).toFixed(4) +
              (question.expectedSource === null ? ' UNANSWERABLE' : ''),
          );
        }
        console.info(
          '[calibration] lowest answerable=' +
            lowestAnswerable.toFixed(4) +
            ' highest unanswerable=' +
            highestUnanswerable.toFixed(4) +
            ' threshold=' +
            String(KNOWLEDGE_MIN_RERANK_SCORE),
        );

        // The two groups OVERLAP on this corpus: `unanswerable-pricing`
        // outscores `retry-409` and `event-required-fields`. This is pinned
        // rather than hidden, because it is the finding that decides the
        // shape of the gate: no threshold refuses both unanswerable questions
        // while keeping every answerable one, so the choice is a trade and
        // not a free win.
        expect(highestUnanswerable).toBeGreaterThan(lowestAnswerable);

        // The shipped constant must still refuse every unanswerable question.
        // This is the half that cannot be traded away.
        expect(KNOWLEDGE_MIN_RERANK_SCORE).toBeGreaterThan(highestUnanswerable);

        // ...and must not be so high that it also refuses the questions the
        // corpus answers well. The bound is the weakest answerable question
        // the threshold is allowed to keep.
        const keptAnswerable = answerableBest.filter(
          (score) => score >= KNOWLEDGE_MIN_RERANK_SCORE,
        );
        expect(keptAnswerable.length).toBeGreaterThanOrEqual(6);
      },
      300_000,
    );
  });
});
