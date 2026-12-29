/**
 * Batch B2, D16-EXTRACTION gate 5: populating a knowledge base must not move
 * session-memory BM25 ranking by a single position or a single score bit.
 *
 * This is the test for the highest-ranked silent risk in the plan's risk table:
 * FTS5 `bm25()` is corpus-relative. It divides by the average document length
 * of the table and weights each term by how many documents of the table contain
 * it. Had knowledge chunks been indexed into `memory_chunks_fts`, ingesting one
 * documentation folder would have silently re-scored every session memory, with
 * no error, no failing suite and no user-visible cause. The defence is the
 * separate `knowledge_chunk_fts` table in migration 0104, following the
 * `memory_chunks_owned_fts` precedent.
 *
 * The test runs at the SQLite level on a real migrated file, because the claim
 * under test is a SQLite one: it is `bm25()` over a shared corpus that would
 * drift, not any TypeScript the service wraps around it. The query mirrors the
 * production BM25 statement (whose exact text gate 3 pins in
 * `hybrid-ranking.order.spec.ts`) and captures the raw score, not just the
 * order, so a drift too small to swap two rows still fails.
 *
 * The knowledge rows are deliberately hostile: every one of them repeats the
 * corpus's shared query term, and they outnumber the memory chunks, so a shared
 * corpus would shift both the average document length and the term's document
 * frequency hard enough to be obvious.
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMemoryOwnershipFixture,
  FIXTURE_SHARED_TERM,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
} as unknown as Logger;

const BASE_ID = 'kb-isolation';
const SOURCE_ID = 'src-isolation';
const DOCUMENT_ID = 'doc-isolation';
const NOW = 1_700_000_000_000;

/**
 * The production BM25 statement of `bm25Search`, unowned partition, reduced to
 * the columns this test compares. The `ORDER BY bm25(...) ASC` and the FTS
 * table are what matter here.
 */
const MEMORY_BM25_SQL = `
      SELECT mc.rowid AS rowid, mc.id AS chunk_id,
             bm25(memory_chunks_fts) AS score
      FROM memory_chunks_fts fts
      JOIN memory_chunks mc ON mc.rowid = fts.rowid
      JOIN memories m ON m.id = mc.memory_id
      WHERE memory_chunks_fts MATCH ?
      AND m.quarantined_at IS NULL
      AND m.owner_bot_id IS NULL
      ORDER BY bm25(memory_chunks_fts) ASC
      LIMIT ?
    `;

interface Bm25Row {
  rowid: number;
  chunk_id: string;
  score: number;
}

describe('populating a knowledge base leaves session-memory BM25 untouched', () => {
  let fixture: MemoryOwnershipFixture;

  beforeEach(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger,
      prefix: 'knowledge-bm25-isolation-',
    });
    fixture.seedOwnershipCorpus();
    // Memory chunks of deliberately uneven length: bm25() normalises by
    // document length, so an average-length shift would reorder these first.
    const lengths = [1, 3, 8, 20, 40];
    lengths.forEach((repeat, index) => {
      const id = `isolation-memory-${index}`;
      fixture.seedMemory({ id, workspaceRoot: null, content: 'isolation' });
      fixture.seedChunk({
        id: `${id}-chunk`,
        memoryId: id,
        text: `${FIXTURE_SHARED_TERM} ${'filler'.repeat(repeat)}`,
      });
    });
  });

  afterEach(() => {
    fixture.close();
  });

  function memoryRanking(): Bm25Row[] {
    return fixture.db
      .prepare(MEMORY_BM25_SQL)
      .all(FIXTURE_SHARED_TERM, 50) as unknown as Bm25Row[];
  }

  /**
   * Every chunk of the memory index that contains the term, with no partition
   * or quarantine filter: this is the corpus statistic `bm25()` reads, so it is
   * the number that must not move. It is larger than the ranking above, which
   * the unowned predicate and the quarantine filter narrow.
   */
  function memoryFtsCount(): number {
    const row = fixture.db
      .prepare(
        `SELECT COUNT(*) AS n FROM memory_chunks_fts
         WHERE memory_chunks_fts MATCH ?`,
      )
      .get(FIXTURE_SHARED_TERM) as unknown as { n: number };
    return row.n;
  }

  /** Inserts `count` knowledge chunks that all repeat the shared query term. */
  function populateKnowledge(count: number): void {
    const db = fixture.db;
    db.prepare(
      `INSERT INTO knowledge_base(id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run(BASE_ID, 'isolation base', NOW, NOW);
    db.prepare(
      `INSERT INTO knowledge_source(
         id, base_id, kind, title, root_path, captured_date, created_at, updated_at)
       VALUES (?, ?, 'markdown-folder', ?, ?, '2026-01-01', ?, ?)`,
    ).run(SOURCE_ID, BASE_ID, 'isolation source', '/fixture/docs', NOW, NOW);
    db.prepare(
      `INSERT INTO knowledge_document(
         id, source_id, relative_path, title, content_hash, extracted_text,
         quality_status, extracted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pass', ?, ?)`,
    ).run(
      DOCUMENT_ID,
      SOURCE_ID,
      'guide.md',
      'Isolation guide',
      'hash-isolation',
      'body',
      NOW,
      NOW,
    );
    const chunk = db.prepare(
      `INSERT INTO knowledge_chunk(
         id, document_id, source_id, base_id, ord, section_path, heading,
         anchor, text, token_count, created_at)
       VALUES (?, ?, ?, ?, ?, '/', 'Heading', 'anchor', ?, ?, ?)`,
    );
    for (let i = 0; i < count; i += 1) {
      chunk.run(
        `knowledge-chunk-${i}`,
        DOCUMENT_ID,
        SOURCE_ID,
        BASE_ID,
        i,
        `${FIXTURE_SHARED_TERM} knowledge passage ${i} ${'docfiller'.repeat(i % 7)}`,
        12,
        NOW,
      );
    }
  }

  it('keeps the exact order and the exact bm25 score of every memory hit', () => {
    const before = memoryRanking();
    // Guard against a vacuous pass: the query must really rank several rows.
    expect(before.length).toBeGreaterThanOrEqual(5);

    populateKnowledge(200);

    const after = memoryRanking();
    expect(after).toEqual(before);
    // toEqual compares the numbers; this pins their bits too, so a drift below
    // the printing precision cannot slip through.
    expect(after.map((r) => r.score.toString())).toEqual(
      before.map((r) => r.score.toString()),
    );
  });

  it('indexes the knowledge text in knowledge_chunk_fts and nowhere else', () => {
    const memoryFtsBefore = memoryFtsCount();
    expect(memoryFtsBefore).toBeGreaterThanOrEqual(5);

    populateKnowledge(200);

    const knowledgeHits = fixture.db
      .prepare(
        `SELECT COUNT(*) AS n FROM knowledge_chunk_fts
         WHERE knowledge_chunk_fts MATCH ?`,
      )
      .get(FIXTURE_SHARED_TERM) as unknown as { n: number };
    expect(knowledgeHits.n).toBe(200);

    // The memory corpus never saw them: its own index still holds exactly the
    // chunks it held before, so the term's document frequency there is fixed.
    expect(memoryFtsCount()).toBe(memoryFtsBefore);

    // And a knowledge BM25 query reaches no memory row: the FTS rowids resolve
    // against knowledge_chunk, which shares no id space with memory_chunks.
    const knowledgeRows = fixture.db
      .prepare(
        `SELECT kc.id AS id FROM knowledge_chunk_fts fts
         JOIN knowledge_chunk kc ON kc.rowid = fts.rowid
         WHERE knowledge_chunk_fts MATCH ?
         ORDER BY bm25(knowledge_chunk_fts) ASC LIMIT 5`,
      )
      .all(FIXTURE_SHARED_TERM) as unknown as Array<{ id: string }>;
    expect(knowledgeRows).toHaveLength(5);
    for (const row of knowledgeRows) {
      expect(row.id).toMatch(/^knowledge-chunk-\d+$/);
    }
  });

  it('restores the memory ranking after the knowledge rows are deleted', () => {
    const before = memoryRanking();
    populateKnowledge(200);
    // Deleting the base cascades to source, document and chunk, and the
    // knowledge_chunk_ad trigger must clear the FTS rows with them.
    fixture.db.prepare('DELETE FROM knowledge_base WHERE id = ?').run(BASE_ID);

    const remaining = fixture.db
      .prepare('SELECT COUNT(*) AS n FROM knowledge_chunk')
      .get() as unknown as { n: number };
    expect(remaining.n).toBe(0);
    const remainingFts = fixture.db
      .prepare(
        `SELECT COUNT(*) AS n FROM knowledge_chunk_fts
         WHERE knowledge_chunk_fts MATCH ?`,
      )
      .get(FIXTURE_SHARED_TERM) as unknown as { n: number };
    expect(remainingFts.n).toBe(0);
    expect(memoryRanking()).toEqual(before);
  });
});
