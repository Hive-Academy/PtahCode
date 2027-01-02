/**
 * Exercises decision predicates, score normalisation and cited cards with
 * the real hybrid ranker and recording database and vector fakes. The link
 * confirmation tests run the SQL itself on a real migrated database.
 */
import 'reflect-metadata';
import {
  assertCardCitations,
  comparisonLabel,
  KNOWLEDGE_MAX_VECTOR_DISTANCE,
  KNOWLEDGE_MIN_QUERY_LENGTH,
  KNOWLEDGE_MIN_RERANK_SCORE,
  KNOWLEDGE_MIN_SCORE,
  type KnowledgeSearchRequest,
} from '@ptah-extension/knowledge-contracts';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { KnowledgeStore } from '../store/knowledge.store';
import {
  CANDIDATE_LIMIT,
  KnowledgeSearchService,
  MAX_FUSED_SCORE,
  type KnowledgeRow,
  type KnowledgeSearchDeps,
  type KnowledgeVectorSearch,
} from './knowledge-search.service';

const request: KnowledgeSearchRequest = {
  baseId: 'base-demo',
  query: 'how to use pagination',
  limit: 3,
  decision: {
    branch: 'open',
    tenancyModel: null,
    classes: {},
    choice: null,
    conditions: [],
    resolvedByFallback: false,
    provenance: 'record',
  },
};

function makeRow(overrides: Partial<KnowledgeRow> = {}): KnowledgeRow {
  const id = overrides.rowid ?? 1;
  return {
    rowid: id,
    chunk_id: `chunk-${id}`,
    document_id: `doc-${id}`,
    source_id: `source-${id}`,
    concept_id: 'pagination',
    concept_slug: 'pagination',
    concept_name: 'Pagination',
    text: 'Read the next page using its cursor.',
    heading: 'Pages',
    anchor: 'pages',
    section_path: 'Guide > Pages',
    binding: 'neutral',
    vendors_json: null,
    classes_json: null,
    origin: 'third-party',
    doc_date: null,
    doc_version: null,
    title: 'Page guide',
    relative_path: 'docs/pages.md',
    source_url: null,
    source_kind: 'local-folder',
    source_title: 'Example guide',
    revision: null,
    extracted_at: 1700000000000,
    ...overrides,
  };
}

const codeRow = makeRow({
  rowid: 2,
  source_kind: 'local-repo',
  source_title: 'sample-pager',
  relative_path: 'src/pages.ts',
  revision: 'abc1234',
});

function setup(
  bm25Rows: KnowledgeRow[] = [],
  vectorRows: KnowledgeRow[] = [],
  degraded = false,
  reranker: KnowledgeSearchDeps['reranker'] = undefined,
) {
  const all = jest.fn((...args: unknown[]) =>
    typeof args[0] === 'string' ? bm25Rows : vectorRows,
  );
  const prepare = jest.fn((_sql: string) => ({ all }));
  const vectors: KnowledgeVectorSearch = {
    candidates: jest.fn().mockResolvedValue({
      // Distances must stay inside KNOWLEDGE_MAX_VECTOR_DISTANCE or the service
      // drops the candidate as "not evidence" before ranking, and a test meant
      // to exercise the vector half would quietly run with none of it.
      candidates: vectorRows.map(({ rowid }, index) => ({
        rowid,
        distance: index * 0.01,
      })),
      degraded,
      localFallback: false,
      available: true,
    }),
  };
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
  };
  const service = new KnowledgeSearchService({
    db: { prepare } as unknown as SqliteDatabase,
    vectors,
    logger,
    ...(reranker ? { reranker } : {}),
  });

  async function search(overrides: Partial<KnowledgeSearchRequest> = {}) {
    const result = await service.search({ ...request, ...overrides });
    for (const card of result.cards) {
      expect(() => assertCardCitations(card, 'search spec')).not.toThrow();
    }
    return result;
  }

  return { search, prepare, all, vectors, logger };
}

describe('KnowledgeSearchService', () => {
  // Padding cannot buy enough length to start either retrieval engine.
  it.each(['', '   '])('rejects a short query with padding %j', async (pad) => {
    const { search, prepare, vectors } = setup();
    const short = 'x'.repeat(KNOWLEDGE_MIN_QUERY_LENGTH - 1);
    expect(await search({ query: pad + short + pad })).toEqual({
      outcome: 'query-too-short',
      cards: [],
      branch: request.decision.branch,
      // No reranker in this harness, so no absolute score was established.
      confidence: 'not-reranked',
      decisionProvenance: 'record',
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(vectors.candidates).not.toHaveBeenCalled();
  });

  // Only searchable passages released by the branch can occupy a BM25 slot.
  it.each(['open', 'proposed', 'class-accepted', 'product-accepted'] as const)(
    'gates %s in SQL before ranking',
    async (branch) => {
      const { search, prepare, all } = setup();
      await search({ decision: { ...request.decision, branch } });
      const sql = prepare.mock.calls[0][0];
      expect(sql).toContain('kc.base_id = ?');
      expect(sql).toContain('kc.is_searchable = 1');
      // Non-vendor bindings go in as a plain `IN`. `vendor-specific` is NOT
      // among them: it needs the vendor allow list, and this request carries
      // no accepted choice, so the clause is dropped rather than widened.
      expect(sql).toContain('kc.binding IN (?, ?, ?)');
      expect(sql).not.toContain('json_each');
      const args = all.mock.calls[0];
      expect(args.slice(2, -1)).toEqual(['neutral', 'class-bound', 'mixed']);
      // `mixed` is released on EVERY branch: it marks a comparison, which
      // settles nothing and is most useful while the choice is still open.
      expect(args).toContain('mixed');
      // `class-bound` likewise, and that is the correction: an OPEN decision is
      // exactly when the agent has to compare classes.
      expect(args).toContain('class-bound');
      // Nothing here licenses a vendor, on any branch.
      expect(args).not.toContain('vendor-specific');
    },
  );

  /**
   * The vendor half of the predicate, which the binding list alone cannot
   * express: `vendor-specific` being listed says the branch MAY release some
   * vendor passage, and the allow list says which.
   */
  it('narrows vendor-specific passages to the accepted product', async () => {
    const { search, prepare, all } = setup();
    await search({
      decision: {
        ...request.decision,
        branch: 'product-accepted',
        choice: 'Stripe',
      },
    });

    const sql = prepare.mock.calls[0][0];
    expect(sql).toContain("kc.binding = 'vendor-specific'");
    expect(sql).toContain('FROM json_each(kc.vendors_json)');
    expect(sql).toContain('lower(v.value) IN (?)');
    // Lower-cased, because the stored vendor list is not case-normalised.
    expect(all.mock.calls[0]).toContain('stripe');
  });

  it('withholds every vendor passage when no product or class was accepted', async () => {
    // Fail closed, and this is the case that matters: `bindingsForBranch`
    // lists `vendor-specific` for an accepted branch, so only the empty allow
    // list keeps single-vendor advice out when the record names no choice.
    const { search, prepare } = setup();
    await search({
      decision: { ...request.decision, branch: 'product-accepted' },
    });

    const sql = prepare.mock.calls[0][0];
    expect(sql).not.toContain('vendor-specific');
    expect(sql).not.toContain('json_each');
  });

  // The decision the orchestrator reversed, pinned so it cannot drift back.
  it.each(['open', 'proposed', 'class-accepted', 'product-accepted'] as const)(
    'returns a two-vendor comparison for its decision area on %s',
    async (branch) => {
      const mixed = makeRow({
        rowid: 7,
        binding: 'mixed',
        vendors_json: JSON.stringify(['auth0', 'okta']),
        concept_id: 'authentication',
        concept_slug: 'authentication',
        concept_name: 'Authentication',
        text: 'Compare Auth0 and Okta before choosing an identity provider.',
      });
      const { search } = setup([mixed], [mixed]);

      const result = await search({
        query: 'which identity provider should we choose',
        decision: {
          ...request.decision,
          branch,
          classes: { capability: 'authentication' },
        },
      });

      expect(result.outcome).toBe('ok');
      const passage = result.cards[0]?.passages[0];
      expect(passage?.binding).toBe('mixed');
      // The label the reader gets instead of the passage being hidden.
      expect(comparisonLabel(passage?.vendors ?? [])).toBe(
        'compares auth0 and okta',
      );
    },
  );

  it('leaves vendors empty when the stored list is unreadable', async () => {
    const broken = makeRow({ binding: 'mixed', vendors_json: '{not json' });
    const { search } = setup([broken], []);
    const result = await search();
    // A lost label must not cost the search its result.
    expect(result.cards[0]?.passages[0]?.vendors).toEqual([]);
  });

  // A capability occupies exactly one position between the bindings and limit.
  it.each([undefined, 'paging'])(
    'binds capability %j only when supplied',
    async (capability) => {
      const { search, prepare, all } = setup();
      const decision = {
        ...request.decision,
        branch: 'product-accepted' as const,
      };
      await search(capability ? { decision, capability } : { decision });
      const sql = prepare.mock.calls[0][0];
      if (capability) expect(sql).toContain('AND kc.capability = ?');
      else expect(sql).not.toContain('kc.capability');
      const params = [
        request.baseId,
        // No accepted choice on this request, so the vendor clause is dropped
        // and only the three non-vendor bindings are bound.
        'neutral',
        'class-bound',
        'mixed',
        ...(capability ? [capability] : []),
        CANDIDATE_LIMIT,
      ];
      expect(all.mock.calls).toEqual([
        ['"use" AND "pagination"*', ...params],
        ['"use" OR "pagination"*', ...params],
      ]);
    },
  );

  /**
   * Both engines must carry every narrowing predicate. Applying `capability` to
   * BM25 alone let a passage from another decision area in through the vector
   * list, which makes the narrowing decoration rather than a filter.
   */
  // Nothing reaches retrieval before the user commits at review: a source that
  // is not `ready` is excluded by every engine, in SQL, before ranking.
  it('releases only chunks of a ready source in BM25, the KNN and hydration', async () => {
    const { search, prepare, vectors } = setup([], [makeRow()]);
    await search();
    const statements = prepare.mock.calls.map((call) => call[0]);
    const bm25 = statements.find((sql) => sql.includes('MATCH ?'));
    const hydration = statements.find((sql) => sql.includes('kc.rowid IN ('));
    expect(bm25).toContain("ks.sync_state = 'ready'");
    expect(hydration).toContain("ks.sync_state = 'ready'");
    const candidates = (vectors.candidates as jest.Mock).mock.calls[0][0];
    expect(candidates.eligible.sql).toContain(
      "SELECT id FROM knowledge_source WHERE sync_state = 'ready'",
    );
  });

  it('narrows the vector half by capability too, not only BM25', async () => {
    const { search, prepare, all } = setup([], [makeRow()]);
    await search({
      decision: { ...request.decision, branch: 'product-accepted' },
      capability: 'paging',
    });
    const hydration = prepare.mock.calls
      .map((call) => call[0])
      .find((sql) => sql.includes('kc.rowid IN ('));
    expect(hydration).toContain('AND kc.capability = ?');
    const hydrationArgs = all.mock.calls.find(
      (args) => typeof args[0] === 'number',
    );
    expect(hydrationArgs?.at(-1)).toBe('paging');
  });

  /**
   * A neighbour beyond the distance floor is not evidence, so it must never be
   * hydrated at all: the SQL asks for the near rowids only.
   */
  it('drops a vector candidate beyond the distance floor before hydration', async () => {
    const { prepare } = setup();
    const vectors: KnowledgeVectorSearch = {
      candidates: jest.fn().mockResolvedValue({
        candidates: [
          { rowid: 7, distance: KNOWLEDGE_MAX_VECTOR_DISTANCE + 0.01 },
        ],
        degraded: false,
        localFallback: false,
        available: true,
      }),
    };
    const far = new KnowledgeSearchService({
      db: { prepare } as unknown as SqliteDatabase,
      vectors,
      logger: { debug: jest.fn(), warn: jest.fn() },
    });
    const result = await far.search({
      ...request,
      decision: { ...request.decision, branch: 'product-accepted' },
    });
    expect(result.cards).toEqual([]);
    expect(
      prepare.mock.calls
        .map((call) => call[0])
        .some((sql) => sql.includes('kc.rowid IN (')),
    ).toBe(false);
  });

  // Repeated join hits collapse by rowid to the last BM25 rank, leaving no higher hit.
  it('returns no filler card when the only fused row falls below the floor', async () => {
    const { search } = setup(Array<KnowledgeRow>(40).fill(makeRow()));
    // Four tokens, BM25 alone at rank 40 gives (0.3 / (25 + 40)) * 26 = 0.12.
    expect(0.3 / 65 / MAX_FUSED_SCORE).toBeLessThan(KNOWLEDGE_MIN_SCORE);
    expect(await search()).toEqual({
      outcome: 'below-threshold',
      cards: [],
      branch: 'open',
      confidence: 'not-reranked',
      decisionProvenance: 'record',
    });
  });

  // A degraded vector search distinguishes a deadline from an ordinary empty result.
  it('reports deadline when ranking degrades without a qualifying hit', async () => {
    const { search, vectors } = setup([], [], true);
    expect(await search()).toEqual({
      outcome: 'deadline',
      cards: [],
      branch: 'open',
      confidence: 'not-reranked',
      decisionProvenance: 'record',
    });
    expect(vectors.candidates).toHaveBeenCalledTimes(1);
  });

  /**
   * `budgetMs` is a duration, but the ranker takes an absolute deadline.
   * Passing it through skipped the vector search and the rerank as soon as the
   * process was older than the budget, so injection always withheld.
   */
  it('runs the vector search and the rerank within a budget in an old process', async () => {
    const now = 10_000_000;
    const clock = jest.spyOn(performance, 'now').mockReturnValue(now);
    try {
      const rows = [1, 2, 3, 4, 5].map((rowid) =>
        makeRow({ rowid, chunk_id: `chunk-${rowid}` }),
      );
      const rerank = jest.fn(
        async (_query: string, candidates: readonly { id: string }[]) =>
          candidates.map(({ id }) => ({
            id,
            score: KNOWLEDGE_MIN_RERANK_SCORE,
          })),
      );
      const { search, vectors } = setup(rows, rows, false, () => ({ rerank }));

      const result = await search({ budgetMs: 1_500 });

      expect(vectors.candidates).toHaveBeenCalledWith(
        expect.objectContaining({ deadlineMs: now + 1_500 }),
      );
      expect(rerank).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ outcome: 'ok', confidence: 'reranked' });
    } finally {
      clock.mockRestore();
    }
  });

  it('does not report reranked when the vector half could not run', async () => {
    const rows = [1, 2, 3, 4, 5].map((rowid) =>
      makeRow({ rowid, chunk_id: `chunk-${rowid}` }),
    );
    const rerank = jest.fn(
      async (_query: string, candidates: readonly { id: string }[]) =>
        candidates.map(({ id }) => ({ id, score: KNOWLEDGE_MIN_RERANK_SCORE })),
    );
    const { search, vectors } = setup(rows, [], false, () => ({ rerank }));
    (vectors.candidates as jest.Mock).mockResolvedValue({
      candidates: [],
      degraded: false,
      localFallback: false,
      available: false,
    });

    const result = await search();

    // The cross-encoder did run over the lexical rows, and host injection must
    // still withhold: a base with an index that is not built is not ready.
    expect(rerank).toHaveBeenCalledTimes(1);
    expect(result.confidence).toBe('not-reranked');
  });

  // A perfect hit must reach the injection path even though raw RRF scores are tiny.
  it('returns ok and a unit score for first place in both engines', async () => {
    const row = makeRow();
    const { search } = setup([row], [row]);
    const { outcome, cards } = await search();
    expect(outcome).toBe('ok');
    expect(cards).toHaveLength(1);
    const score = cards[0].passages[0].score;
    // Both ranks are 1, so (0.3 / 26 + 0.7 / 26) * 26 = 1.
    expect(score).toBeCloseTo(1);
    expect(score).toBeGreaterThanOrEqual(KNOWLEDGE_MIN_SCORE);
  });

  // The best passage orders each group even when its other passage comes last.
  it('groups concepts, retains unlinked documents and pairs all three coverages', async () => {
    const unlinked = makeRow({
      rowid: 3,
      concept_id: null,
      concept_slug: null,
      concept_name: null,
    });
    const implementation = makeRow({
      ...codeRow,
      rowid: 4,
      chunk_id: 'chunk-4',
      concept_id: 'cursor',
      document_id: 'doc-4',
    });
    const rows = [makeRow(), unlinked, implementation, codeRow];
    const { search } = setup(rows, rows);
    const { cards } = await search();
    expect(cards).toMatchObject([
      {
        conceptId: 'pagination',
        coverage: 'both',
        passages: [{ chunkId: 'chunk-1' }, { chunkId: 'chunk-2' }],
        documentCitations: [{ chunkId: 'chunk-1' }],
        codeCitations: [{ chunkId: 'chunk-2' }],
      },
      {
        conceptId: unlinked.document_id,
        coverage: 'document-only',
        documentCitations: [{ chunkId: 'chunk-3' }],
        codeCitations: [],
      },
      {
        conceptId: 'cursor',
        coverage: 'code-only',
        documentCitations: [],
        codeCitations: [{ chunkId: 'chunk-4' }],
      },
    ]);
  });

  // The cap applies to groups, and even a zero request keeps the best group.
  it.each([2, 0])('slices cards in score order for limit %i', async (limit) => {
    const rows = [
      makeRow(),
      codeRow,
      makeRow({ rowid: 3, concept_id: 'cursor' }),
      makeRow({ rowid: 4, concept_id: 'offset' }),
    ];
    const { search } = setup(rows, rows);
    const { cards } = await search({ limit });
    expect(cards.map((card) => card.conceptId)).toEqual(
      limit === 0 ? ['pagination'] : ['pagination', 'cursor'],
    );
  });

  // Repository Markdown cites a document while source files retain their revision.
  it.each(['abc1234', null])(
    'assembles repository citations for revision %j',
    async (revision) => {
      const rows = [
        makeRow({ ...codeRow, revision }),
        makeRow({
          rowid: 3,
          source_kind: 'local-repo',
          relative_path: 'guide.md',
        }),
      ];
      const { search } = setup(rows, rows);
      const { cards } = await search();
      expect(cards[0].codeCitations).toMatchObject([
        {
          kind: 'code',
          repository: 'sample-pager',
          relativePath: 'src/pages.ts',
          commitSha: revision ?? 'unknown',
          language: 'ts',
        },
      ]);
      expect(cards[0].documentCitations).toMatchObject([
        { kind: 'document', relativePath: 'guide.md' },
      ]);
    },
  );

  // The stored origin on a code row cannot override its user-authored attribution.
  it('names both chunks and origins when a document conflicts with code', async () => {
    const rows = [makeRow(), codeRow];
    const { search } = setup(rows, rows);
    const { cards } = await search();
    expect(cards[0].conflicts).toMatchObject([
      {
        leftChunkId: 'chunk-1',
        leftOrigin: 'third-party',
        rightChunkId: 'chunk-2',
        rightOrigin: 'user-authored',
      },
    ]);
  });

  // Different citation kinds alone do not imply disagreement.
  it('leaves conflicts empty for matching origins', async () => {
    const rows = [makeRow({ origin: 'user-authored' }), codeRow];
    const { search } = setup(rows, rows);
    const { cards } = await search();
    expect(cards[0].passages).toHaveLength(2);
    expect(cards[0].conflicts).toEqual([]);
  });

  // Only the FTS execution fails, leaving vector hydration available.
  it('warns and serves vector evidence after a BM25 failure', async () => {
    const { search, all, logger } = setup([], [codeRow]);
    all.mockImplementationOnce(() => {
      throw new Error('Synthetic FTS failure');
    });
    const { outcome, cards } = await search();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('BM25'),
      expect.objectContaining({ error: 'Synthetic FTS failure' }),
    );
    expect(outcome).toBe('ok');
    expect(cards[0].passages[0].chunkId).toBe(codeRow.chunk_id);
    // Four tokens, vector alone at rank 1 gives (0.7 / 26) * 26 = 0.7.
    expect(cards[0].passages[0].score).toBeCloseTo(0.7);
  });

  // Check every field in both the card collections and the passage citations.
  it('keeps host paths out of document and code citations', async () => {
    const rows = [makeRow(), codeRow];
    const { search } = setup(rows, rows);
    const { cards } = await search();
    expect(cards).toHaveLength(1);
    const citations = [
      ...cards[0].documentCitations,
      ...cards[0].codeCitations,
      ...cards[0].passages.map((passage) => passage.citation),
    ];
    expect(citations).toHaveLength(4);
    for (const citation of citations) {
      expect(citation.relativePath).not.toMatch(/^(?:[\\/]|[a-z]:)/i);
      for (const value of Object.values(citation)) {
        if (typeof value === 'string')
          expect(value).not.toMatch(/\/home\b|[a-z]:\\/i);
      }
    }
  });
});

type DatabaseConstructor = new (file: string) => SqliteDatabase;

/** better-sqlite3 is a native module; skip rather than fail where it is absent. */
function loadSqlite(): DatabaseConstructor | null {
  try {
    const Database: DatabaseConstructor = require('better-sqlite3');
    new Database(':memory:').close();
    return Database;
  } catch {
    return null;
  }
}
const Database = loadSqlite();
const maybe = Database ? describe : describe.skip;

maybe('KnowledgeSearchService link confirmation', () => {
  let folder: string;
  let db: SqliteDatabase;
  let store: KnowledgeStore;
  let service: KnowledgeSearchService;
  let baseId: string;
  let sourceId: string;
  let documentId: string;
  let chunkId: string;

  beforeEach(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-search-'));
    db = new (Database as DatabaseConstructor)(':memory:');
    db.pragma('foreign_keys = ON');
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
      error: jest.fn(),
    };
    await new SqliteMigrationRunner(
      db,
      logger as never,
      undefined,
      folder,
    ).applyAll(MIGRATIONS, { vecExtensionLoaded: false });
    store = new KnowledgeStore({ db });
    baseId = store.createBase({ name: 'Docs' }).id;
    sourceId = store.addSource({
      baseId,
      kind: 'markdown-folder',
      title: 'Docs',
      rootPath: '/srv/dev/docs',
      capturedDate: '2026-01-02',
    }).id;
    documentId = store.upsertDocument({
      sourceId,
      relativePath: 'guide.md',
      title: 'Page guide',
      contentHash: 'hash-guide',
      extractedText: 'Use pagination with a cursor.',
      language: 'en',
      origin: 'user-authored',
      qualityStatus: 'pass',
    }).document.id;
    [chunkId] = store.insertChunks([
      {
        documentId,
        sourceId,
        baseId,
        ord: 0,
        sectionPath: 'Guide > Pages',
        heading: 'Pages',
        anchor: 'pages',
        text: 'Use pagination with a cursor.',
        tokenCount: 6,
      },
    ]);
    store.setSourceState(sourceId, 'ready');
    const candidates = store
      .searchableChunks(sourceId)
      .map(({ rowid }) => ({ rowid, distance: 0 }));
    service = new KnowledgeSearchService({
      db,
      vectors: {
        candidates: async () => ({
          candidates,
          degraded: false,
          localFallback: false,
          available: true,
        }),
      },
      logger,
    });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  /** The store calls the importer makes; a new link starts `pending`. */
  function insertPendingLink(slug = 'cursor-rules'): {
    readonly conceptId: string;
    readonly linkId: string;
  } {
    const conceptId = store.insertConcept({
      baseId,
      slug,
      concept: `Concept ${slug}`,
    });
    const linkId = store.insertLink({
      conceptId,
      sourceId,
      role: 'explains',
      documentId,
      chunkId,
    });
    return { conceptId, linkId };
  }

  async function searchCards(query = request.query) {
    return (await service.search({ ...request, baseId, query })).cards;
  }

  /** The passage is released exactly as one with no link at all. */
  function unlinkedCard() {
    return expect.objectContaining({
      conceptId: documentId,
      slug: 'page-guide',
      concept: 'Page guide',
      coverage: 'document-only',
      passages: [expect.objectContaining({ chunkId })],
    });
  }

  // The second query matches no text, so only the vector half can find it.
  it.each([request.query, 'zzz yyy xxx www'])(
    'keeps the passage and hides the concept of a pending link for %j',
    async (query) => {
      insertPendingLink();
      expect(await searchCards(query)).toEqual([unlinkedCard()]);
    },
  );

  it.each(['rejected', 'stale'] as const)(
    'keeps the passage and hides the concept of a %s link',
    async (status) => {
      const { linkId } = insertPendingLink();
      store.setLinkConfirmation(linkId, status);
      expect(await searchCards()).toEqual([unlinkedCard()]);
    },
  );

  it('shows the concept of an imported link only after it is confirmed', async () => {
    const { conceptId, linkId } = insertPendingLink();
    expect(store.listLinks(conceptId)[0].confirmationStatus).toBe('pending');
    expect(await searchCards()).toEqual([unlinkedCard()]);

    store.setLinkConfirmation(linkId, 'confirmed');
    expect(await searchCards()).toEqual([
      expect.objectContaining({
        conceptId,
        slug: 'cursor-rules',
        concept: 'Concept cursor-rules',
        coverage: 'document-only',
        passages: [expect.objectContaining({ chunkId })],
      }),
    ]);
  });

  it('shows only the confirmed concept of a passage with two links', async () => {
    insertPendingLink('imported');
    const { conceptId, linkId } = insertPendingLink('checked');
    store.setLinkConfirmation(linkId, 'confirmed');
    const cards = await searchCards();
    expect(cards.map((card) => card.conceptId)).toEqual([conceptId]);
    expect(cards[0].passages).toHaveLength(1);
  });
});
