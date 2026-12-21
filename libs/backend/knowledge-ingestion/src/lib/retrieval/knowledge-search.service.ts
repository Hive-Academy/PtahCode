/**
 * Decision-gated knowledge retrieval (batch B5b).
 *
 * It REUSES the shipped ranking pipeline rather than growing a second one:
 * `runHybridRanking` from `memory-curator` does BM25 + vector + RRF + rerank
 * under a deadline, and this service supplies only what is knowledge-specific —
 * the tables, the decision filter and the card assembly. Extracting that
 * pipeline in batch B2 was for exactly this.
 *
 * Two rules the types alone cannot enforce, so they live here:
 *
 *  - **Filter before ranking.** A passage the decision state withholds must
 *    never occupy a slot a releasable passage could have taken, so the binding
 *    filter is a SQL predicate on the BM25 and vector queries, not a
 *    `.filter()` on the results.
 *  - **No card without a citation.** Cards are built from passages that each
 *    carry a citation, and `assertCardCitations` checks the coverage pairing
 *    before anything leaves this file. A card with no evidence reports
 *    `neither` and says so; it never invents a recommendation.
 */
import {
  assertCardCitations,
  bindingsForBranch,
  KNOWLEDGE_MIN_QUERY_LENGTH,
  KNOWLEDGE_MIN_SCORE,
  type IKnowledgeSearch,
  type KnowledgeBinding,
  type KnowledgeCardConflict,
  type KnowledgeCodeCitation,
  type KnowledgeConceptCard,
  type KnowledgeDocumentCitation,
  type KnowledgeOrigin,
  type KnowledgePassage,
  type KnowledgeSearchRequest,
  type KnowledgeSearchResponse,
} from '@ptah-extension/knowledge-contracts';
import {
  HYBRID_TABLES,
  hydrateVectorRows,
  runFtsQueryPlan,
  runHybridRanking,
  type RankableRow,
  type VectorSearchOutcome,
} from '@ptah-extension/memory-curator';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';

/** One knowledge chunk as the ranker sees it. */
export interface KnowledgeRow extends RankableRow {
  readonly rowid: number;
  readonly text: string;
  readonly chunk_id: string;
  readonly document_id: string;
  readonly source_id: string;
  readonly concept_id: string | null;
  readonly concept_slug: string | null;
  readonly concept_name: string | null;
  readonly heading: string;
  readonly anchor: string;
  readonly section_path: string;
  readonly binding: KnowledgeBinding;
  readonly origin: KnowledgeOrigin;
  readonly doc_date: string | null;
  readonly doc_version: string | null;
  readonly title: string;
  readonly relative_path: string;
  readonly source_url: string | null;
  readonly source_kind: string;
  readonly source_title: string;
  readonly revision: string | null;
  readonly extracted_at: number;
}

export interface KnowledgeVectorCandidate {
  readonly rowid: number;
  readonly distance: number;
}

/** Runs the knowledge KNN. Supplied by the host, which owns the embedder. */
export interface KnowledgeVectorSearch {
  candidates(input: {
    readonly baseId: string;
    readonly query: string;
    readonly limit: number;
    readonly deadlineMs: number | undefined;
  }): Promise<{
    readonly candidates: readonly KnowledgeVectorCandidate[];
    readonly degraded: boolean;
    readonly localFallback: boolean;
    readonly available: boolean;
  }>;
}

export type SearchLogger = {
  debug(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
};

export interface KnowledgeSearchDeps {
  readonly db: SqliteDatabase;
  readonly vectors: KnowledgeVectorSearch;
  readonly logger: SearchLogger;
  /** Reranker lookup, mirroring the memory search surface. `null` to skip. */
  readonly reranker?: Parameters<typeof runHybridRanking>[0]['reranker'];
}

/** Candidate rows fetched per engine before fusion. */
export const CANDIDATE_LIMIT = 50;

const { chunkTable, ftsTable } = HYBRID_TABLES.knowledge;

/**
 * The row projection both engines share.
 *
 * `LEFT JOIN` on the concept link: a chunk with no concept yet is still a
 * usable passage, and dropping it would make an un-linked base look empty.
 */
const ROW_COLUMNS = `
        kc.rowid AS rowid, kc.id AS chunk_id, kc.document_id AS document_id,
        kc.source_id AS source_id, kc.text AS text, kc.heading AS heading,
        kc.anchor AS anchor, kc.section_path AS section_path,
        kc.binding AS binding, kc.origin AS origin, kc.doc_date AS doc_date,
        kc.doc_version AS doc_version,
        kd.title AS title, kd.relative_path AS relative_path,
        kd.source_url AS source_url, kd.extracted_at AS extracted_at,
        ks.kind AS source_kind, ks.title AS source_title, ks.revision AS revision,
        kl.concept_id AS concept_id, kcp.slug AS concept_slug,
        kcp.concept AS concept_name`;

const ROW_JOINS = `
        JOIN knowledge_document kd ON kd.id = kc.document_id
        JOIN knowledge_source ks ON ks.id = kc.source_id
        LEFT JOIN knowledge_concept_link kl ON kl.chunk_id = kc.id
        LEFT JOIN knowledge_concept kcp ON kcp.id = kl.concept_id`;

export class KnowledgeSearchService implements IKnowledgeSearch {
  constructor(private readonly deps: KnowledgeSearchDeps) {}

  async search(request: KnowledgeSearchRequest): Promise<KnowledgeSearchResponse> {
    const branch = request.decision.branch;
    const query = request.query.trim();
    if (query.length < KNOWLEDGE_MIN_QUERY_LENGTH) {
      // Mirrors the memory injector's MIN_QUERY_LENGTH: a two-word query
      // retrieves noise, and noise with a citation is worse than nothing.
      return { outcome: 'query-too-short', cards: [], branch };
    }

    const bindings = bindingsForBranch(branch);
    const bm25Rows = this.bm25(query, bindings, request);

    const result = await runHybridRanking<KnowledgeRow>({
      query,
      limit: Math.max(request.limit, 1) * 3,
      bm25Rows,
      vectorAvailable: true,
      vectorSearch: () => this.vectorSearch(query, bindings, request),
      reranker: this.deps.reranker ?? (() => null),
      logger: this.deps.logger as never,
      deadlineMs: request.budgetMs,
    });

    const scored = result.fused.filter((entry) => entry.score >= KNOWLEDGE_MIN_SCORE);
    if (scored.length === 0) {
      // U9's "add nothing when no passage is relevant enough": an empty answer,
      // never a filler passage.
      return {
        outcome: result.degraded ? 'deadline' : 'below-threshold',
        cards: [],
        branch,
      };
    }

    const cards = this.buildCards(scored, request.limit);
    for (const card of cards) assertCardCitations(card, 'KnowledgeSearchService');
    return { outcome: 'ok', cards, branch };
  }

  /**
   * The BM25 half.
   *
   * `is_searchable = 1` and the binding list are SQL predicates, so a withheld
   * passage never competes for a slot. `capability` narrows to one decision
   * area when the caller named one.
   */
  private bm25(
    query: string,
    bindings: readonly KnowledgeBinding[],
    request: KnowledgeSearchRequest,
  ): KnowledgeRow[] {
    const placeholders = bindings.map(() => '?').join(', ');
    const capabilityClause = request.capability ? 'AND kc.capability = ?' : '';
    const sql = `
      SELECT ${ROW_COLUMNS}
      FROM ${ftsTable} fts
      JOIN ${chunkTable} kc ON kc.rowid = fts.rowid
      ${ROW_JOINS}
      WHERE ${ftsTable} MATCH ?
      AND kc.base_id = ?
      AND kc.is_searchable = 1
      AND kc.binding IN (${placeholders})
      ${capabilityClause}
      ORDER BY bm25(${ftsTable}) ASC
      LIMIT ?
    `;
    const statement = this.deps.db.prepare(sql);
    return runFtsQueryPlan<KnowledgeRow>(
      query,
      CANDIDATE_LIMIT,
      this.deps.logger,
      `${ftsTable}.bm25`,
      (match) =>
        statement.all(
          match,
          request.baseId,
          ...bindings,
          ...(request.capability ? [request.capability] : []),
          CANDIDATE_LIMIT,
        ) as KnowledgeRow[],
    );
  }

  /** The vector half, hydrated through the same projection and predicates. */
  private async vectorSearch(
    query: string,
    bindings: readonly KnowledgeBinding[],
    request: KnowledgeSearchRequest,
  ): Promise<VectorSearchOutcome<KnowledgeRow>> {
    const result = await this.deps.vectors.candidates({
      baseId: request.baseId,
      query,
      limit: CANDIDATE_LIMIT,
      deadlineMs: request.budgetMs,
    });
    if (!result.available || result.candidates.length === 0) {
      return {
        rows: [],
        localFallback: result.localFallback,
        partial: !result.available,
        degraded: result.degraded,
      };
    }

    const placeholders = bindings.map(() => '?').join(', ');
    const rowidPlaceholders = result.candidates.map(() => '?').join(', ');
    const hydrated = this.deps.db
      .prepare(
        `SELECT ${ROW_COLUMNS}
         FROM ${chunkTable} kc
         ${ROW_JOINS}
         WHERE kc.rowid IN (${rowidPlaceholders})
         AND kc.base_id = ?
         AND kc.is_searchable = 1
         AND kc.binding IN (${placeholders})`,
      )
      .all(
        ...result.candidates.map((candidate) => candidate.rowid),
        request.baseId,
        ...bindings,
      ) as KnowledgeRow[];

    return {
      rows: hydrateVectorRows(result.candidates, hydrated),
      localFallback: result.localFallback,
      partial: false,
      degraded: result.degraded,
    };
  }

  /**
   * Groups ranked passages into concept cards.
   *
   * A passage with no concept becomes its own card keyed on the document, so
   * the user still sees it with a citation instead of losing it to a grouping
   * rule. Coverage follows from the citations actually collected, never from a
   * stored field, which is what keeps it honest.
   */
  private buildCards(
    entries: readonly { readonly row: KnowledgeRow; readonly score: number }[],
    limit: number,
  ): readonly KnowledgeConceptCard[] {
    const byConcept = new Map<
      string,
      {
        row: KnowledgeRow;
        passages: KnowledgePassage[];
        documents: KnowledgeDocumentCitation[];
        code: KnowledgeCodeCitation[];
        best: number;
      }
    >();

    for (const entry of entries) {
      const key = entry.row.concept_id ?? `document:${entry.row.document_id}`;
      const existing = byConcept.get(key);
      const citation = toCitation(entry.row);
      const passage: KnowledgePassage = {
        chunkId: entry.row.chunk_id,
        heading: entry.row.heading,
        excerpt: entry.row.text,
        score: entry.score,
        binding: entry.row.binding,
        citation,
      };
      if (existing) {
        existing.passages.push(passage);
        if (citation.kind === 'document') existing.documents.push(citation);
        else existing.code.push(citation);
        existing.best = Math.max(existing.best, entry.score);
        continue;
      }
      byConcept.set(key, {
        row: entry.row,
        passages: [passage],
        documents: citation.kind === 'document' ? [citation] : [],
        code: citation.kind === 'code' ? [citation] : [],
        best: entry.score,
      });
    }

    return [...byConcept.values()]
      .sort((a, b) => b.best - a.best)
      .slice(0, Math.max(limit, 1))
      .map((group) => {
        const hasDocument = group.documents.length > 0;
        const hasCode = group.code.length > 0;
        return {
          conceptId: group.row.concept_id ?? group.row.document_id,
          slug: group.row.concept_slug ?? slugOf(group.row.title),
          concept: group.row.concept_name ?? group.row.title,
          // Composed from the highest-scoring passage, never a stored prose
          // field: a summary with no passage behind it is a claim with no
          // citation.
          summary: firstSentence(group.passages[0].excerpt),
          coverage: hasDocument
            ? hasCode
              ? 'both'
              : 'document-only'
            : hasCode
              ? 'code-only'
              : 'neither',
          binding: group.row.binding,
          documentCitations: group.documents,
          codeCitations: group.code,
          passages: group.passages,
          conflicts: findConflicts(group.passages),
        };
      });
  }
}

/** A repository chunk cites code; everything else cites a document. */
function toCitation(
  row: KnowledgeRow,
): KnowledgeDocumentCitation | KnowledgeCodeCitation {
  if (row.source_kind === 'local-repo' && !row.relative_path.endsWith('.md')) {
    return {
      kind: 'code',
      documentId: row.document_id,
      chunkId: row.chunk_id,
      sourceId: row.source_id,
      repository: row.source_title,
      relativePath: row.relative_path,
      // Version 1 cites the section, not a parsed line range: the chunker
      // splits on headings, and claiming exact lines it did not measure would
      // be a citation that does not open at the evidence.
      startLine: 1,
      endLine: 1,
      commitSha: row.revision ?? 'unknown',
      language: row.relative_path.split('.').pop() ?? 'text',
      extractedAt: row.extracted_at,
    };
  }
  return {
    kind: 'document',
    documentId: row.document_id,
    chunkId: row.chunk_id,
    sourceId: row.source_id,
    title: row.title,
    url: row.source_url,
    relativePath: row.relative_path,
    anchor: row.anchor,
    sectionPath: row.section_path,
    docDate: row.doc_date,
    docVersion: row.doc_version,
    origin: row.origin,
    extractedAt: row.extracted_at,
  };
}

function slugOf(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

function firstSentence(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  const stop = trimmed.indexOf('. ');
  return stop > 0 ? trimmed.slice(0, stop + 1) : trimmed.slice(0, 240);
}

/**
 * Passages of the same card that carry DIFFERENT origins.
 *
 * Version 1 stores `origin` without ranking on it, so a disagreement is
 * surfaced for the user to settle rather than resolved in favour of, say, an
 * AI-generated note (criterion 14).
 */
function findConflicts(
  passages: readonly KnowledgePassage[],
): readonly KnowledgeCardConflict[] {
  const conflicts: KnowledgeCardConflict[] = [];
  for (let i = 0; i < passages.length; i += 1) {
    for (let j = i + 1; j < passages.length; j += 1) {
      const left = passages[i].citation;
      const right = passages[j].citation;
      const leftOrigin = left.kind === 'document' ? left.origin : 'user-authored';
      const rightOrigin = right.kind === 'document' ? right.origin : 'user-authored';
      if (leftOrigin !== rightOrigin) {
        conflicts.push({
          leftChunkId: passages[i].chunkId,
          rightChunkId: passages[j].chunkId,
          leftOrigin,
          rightOrigin,
          note:
            'These passages come from sources with different origins. Version 1 shows both ' +
            'with their labels instead of preferring one.',
        });
      }
    }
  }
  return conflicts;
}
