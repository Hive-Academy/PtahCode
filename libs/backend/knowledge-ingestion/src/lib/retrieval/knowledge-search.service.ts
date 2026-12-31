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
 *  - **Three independent gates on relevance, and only the third is absolute.**
 *    `KNOWLEDGE_MAX_VECTOR_DISTANCE` decides whether a neighbour is evidence at
 *    all, applied to the candidates before ranking; `KNOWLEDGE_MIN_SCORE`
 *    decides whether the ranked result is strong enough to release, applied to
 *    a score normalised by {@link MAX_FUSED_SCORE}; `KNOWLEDGE_MIN_RERANK_SCORE`
 *    decides whether the passage actually ANSWERS the query, applied to the
 *    cross-encoder's score for the (query, passage) pair.
 *
 *    No two of them can do each other's job. The first two are positional or
 *    relative — RRF scores rank POSITION, so the furthest neighbour in the
 *    index is still rank 1 of its own list — which is why a question the corpus
 *    cannot answer still came back with three confident cards until the third
 *    gate existed. The third is only available when the cross-encoder really
 *    ran, so the response reports `confidence` and the host injection path
 *    fails closed on `not-reranked`. Each constant's own note gives the
 *    arithmetic and the scale.
 */
import {
  assertCardCitations,
  bindingsForBranch,
  vendorAllowList,
  KNOWLEDGE_MAX_VECTOR_DISTANCE,
  KNOWLEDGE_MIN_QUERY_LENGTH,
  KNOWLEDGE_MIN_RERANK_SCORE,
  KNOWLEDGE_MIN_SCORE,
  type IKnowledgeSearch,
  type KnowledgeSearchConfidence,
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
  RRF_K_DEFAULT,
  runFtsQueryPlan,
  runHybridRanking,
  type RankableRow,
  type VectorSearchOutcome,
} from '@ptah-extension/memory-curator';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import { redactPath, redactUrl } from '../pipeline/display-redaction';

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
  readonly vendors_json: string | null;
  readonly classes_json: string | null;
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

/**
 * Runs the knowledge KNN. Supplied by the host, which owns the embedder.
 *
 * `distance` MUST be cosine distance, because
 * {@link KNOWLEDGE_MAX_VECTOR_DISTANCE} is compared against it directly. An
 * index configured for squared L2 would be measured against the wrong scale and
 * would release or withhold everything.
 */
export interface KnowledgeVectorSearch {
  candidates(input: {
    readonly baseId: string;
    readonly query: string;
    readonly limit: number;
    readonly deadlineMs: number | undefined;
    /**
     * A SQL predicate over `knowledge_chunk` aliased `kc`, which the KNN must
     * apply INSIDE the neighbour search. A passage the decision state
     * withholds must never take one of the `limit` slots a releasable passage
     * could have taken; filtering afterwards would let a base full of
     * single-vendor text push every releasable passage out of the list.
     */
    readonly eligible?: {
      readonly sql: string;
      readonly params: readonly string[];
    };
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

/**
 * The highest score Reciprocal Rank Fusion can award a passage.
 *
 * It is reached only by a passage that places FIRST in both the lexical and the
 * vector list: the per-source weights sum to 1, so the score is
 * `w.bm25 / (k + 1) + w.vec / (k + 1)` = `1 / (k + 1)`. Deriving it from the
 * shipped `RRF_K_DEFAULT` rather than writing `0.038` keeps the normalisation
 * honest if the ranker's smoothing constant ever moves.
 */
export const MAX_FUSED_SCORE = 1 / (RRF_K_DEFAULT + 1);

/**
 * The fused score as a fraction of the achievable maximum, clamped to `1`.
 *
 * Clamping is defensive rather than expected: it keeps a future weight set that
 * does not sum to 1 from producing a "relevance" above a perfect hit, which
 * would read as a score the UI cannot explain.
 */
export function relevanceOf(fusedScore: number): number {
  return Math.min(fusedScore / MAX_FUSED_SCORE, 1);
}

const { chunkTable, ftsTable } = HYBRID_TABLES.knowledge;

/**
 * The SQL release predicate, and the bound values that go with it.
 *
 * It is SQL rather than a `.filter()` on the results for the reason stated at
 * the top of this file: a withheld passage must never occupy a slot that a
 * releasable one could have taken, so the gate runs before ranking on BOTH
 * engines.
 *
 * `vendor-specific` needs the second half. Its binding being listed only means
 * the branch may release SOME vendor passage; which ones is decided by the
 * vendor allow list, so the clause reads "any other releasable binding, OR a
 * vendor passage one of whose vendors is licensed". `json_each` walks
 * `vendors_json`, and an empty allow list drops the clause entirely rather
 * than emitting `IN ()`, which SQLite rejects.
 */
function releaseClause(
  bindings: readonly KnowledgeBinding[],
  allowedVendors: readonly string[],
): { sql: string; params: string[] } {
  const others = bindings.filter((binding) => binding !== 'vendor-specific');
  const canVendor =
    bindings.includes('vendor-specific') && allowedVendors.length > 0;
  const otherSql = others.length
    ? `kc.binding IN (${others.map(() => '?').join(', ')})`
    : '0';
  if (!canVendor) return { sql: `(${otherSql})`, params: [...others] };
  const vendorSql =
    `kc.binding = 'vendor-specific' AND EXISTS (` +
    `SELECT 1 FROM json_each(kc.vendors_json) AS v ` +
    `WHERE lower(v.value) IN (${allowedVendors.map(() => '?').join(', ')}))`;
  return {
    sql: `(${otherSql} OR (${vendorSql}))`,
    params: [...others, ...allowedVendors],
  };
}

/**
 * The row projection both engines share.
 *
 * `LEFT JOIN` on the concept link: a chunk with no concept yet is still a
 * usable passage, and dropping it would make an un-linked base look empty.
 *
 * Only a confirmed link names a concept. The status test is in the `ON` clause,
 * not in `WHERE`, so a passage whose link is pending (every imported link),
 * rejected or stale is still returned, as an un-linked one.
 */
const ROW_COLUMNS = `
        kc.rowid AS rowid, kc.id AS chunk_id, kc.document_id AS document_id,
        kc.source_id AS source_id, kc.text AS text, kc.heading AS heading,
        kc.anchor AS anchor, kc.section_path AS section_path,
        kc.binding AS binding, kc.vendors_json AS vendors_json,
        kc.classes_json AS classes_json,
        kc.origin AS origin, kc.doc_date AS doc_date,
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
          AND kl.confirmation_status = 'confirmed'
        LEFT JOIN knowledge_concept kcp ON kcp.id = kl.concept_id`;

/**
 * A source is searchable only when the user has committed it (`ready`).
 * Chunks of a source in `review`, `running`, `idle` or `error` are prepared but
 * not released: nothing reaches retrieval before the commit at review.
 */
const READY_SOURCE_JOINED = `ks.sync_state = 'ready'`;
/**
 * A document the user excluded is never searchable, whatever its chunks still
 * hold. The verdict is the pipeline's own rule (`keptDocuments`): the
 * document's own verdict, else the source-wide one, else the quality gate. The
 * pipeline deletes the chunks of an excluded document at the next run, but a
 * verdict can be set at any time, so the query enforces it as well. It uses
 * only `kc`, so it also runs inside the KNN's subquery.
 */
const NOT_EXCLUDED = `COALESCE(
  (SELECT r.decision FROM knowledge_review_decision r
    WHERE r.source_id = kc.source_id AND r.document_id = kc.document_id),
  (SELECT r.decision FROM knowledge_review_decision r
    WHERE r.source_id = kc.source_id AND r.document_id IS NULL),
  (SELECT CASE d.quality_status WHEN 'rejected' THEN 'exclude' ELSE 'keep' END
    FROM knowledge_document d WHERE d.id = kc.document_id),
  'keep'
) <> 'exclude'`;
const READY_SOURCE_SUBQUERY = `kc.source_id IN (SELECT id FROM knowledge_source WHERE sync_state = 'ready')`;

export class KnowledgeSearchService implements IKnowledgeSearch {
  constructor(private readonly deps: KnowledgeSearchDeps) {}

  async search(
    request: KnowledgeSearchRequest,
  ): Promise<KnowledgeSearchResponse> {
    const branch = request.decision.branch;
    // Reported on every return, including the refusals: a caller that is told
    // "nothing was relevant" needs to know whether the gate it was filtered
    // under came from the record, from the user's own setting, or from
    // neither.
    const decisionProvenance = request.decision.provenance;
    const query = request.query.trim();
    if (query.length < KNOWLEDGE_MIN_QUERY_LENGTH) {
      // Mirrors the memory injector's MIN_QUERY_LENGTH: a two-word query
      // retrieves noise, and noise with a citation is worse than nothing.
      return {
        outcome: 'query-too-short',
        cards: [],
        branch,
        confidence: 'not-reranked',
        decisionProvenance,
      };
    }

    // `budgetMs` is a duration, while the ranker and the vector port take an
    // absolute `performance.now()` deadline. Converted once, so both halves
    // share the same clock start.
    const deadlineMs =
      request.budgetMs === undefined
        ? undefined
        : performance.now() + request.budgetMs;

    const bindings = bindingsForBranch(branch);
    // Which vendors this decision licenses. Empty on an open or proposed
    // branch, which is what keeps single-vendor advice out while class-bound
    // comparison material flows.
    const allowedVendors = vendorAllowList(request.decision);
    const bm25Rows = this.bm25(query, bindings, allowedVendors, request);

    // Set when the vector half could not run at all (index not built, model
    // down). The ranker may still rerank the lexical rows, but a base that is
    // only half searchable is not a base to release from, so see below.
    let vectorHalfMissing = false;
    const result = await runHybridRanking<KnowledgeRow>({
      query,
      limit: Math.max(request.limit, 1) * 3,
      bm25Rows,
      vectorAvailable: true,
      vectorSearch: async () => {
        const outcome = await this.vectorSearch(
          query,
          bindings,
          allowedVendors,
          request,
          deadlineMs,
        );
        if (outcome.partial) vectorHalfMissing = true;
        return outcome;
      },
      reranker: this.deps.reranker ?? (() => null),
      logger: this.deps.logger as never,
      deadlineMs,
    });

    // The score is normalised BEFORE the comparison: `KNOWLEDGE_MIN_SCORE` is a
    // fraction of a perfect hit, not a raw RRF score.
    const positional = result.fused
      .map((entry) => ({ row: entry.row, score: relevanceOf(entry.score) }))
      .filter((entry) => entry.score >= KNOWLEDGE_MIN_SCORE);

    // The third gate, and the only absolute one. It applies ONLY when the
    // cross-encoder really scored the whole head: `rerankScores` is non-empty
    // exactly then, so a skipped, shed, timed-out, partial or failed pass
    // cannot be mistaken for a set of low scores. See `RerankResult.scores`.
    // A missing vector half withholds on its own: the cross-encoder scored
    // lexical candidates only, so "reranked" would overstate what was checked,
    // and a base still being embedded must not release from its first half.
    const reranked = result.rerankStatus === 'reranked' && !vectorHalfMissing;
    const scored = reranked
      ? positional.filter(
          (entry) =>
            (result.rerankScores.get(entry.row.rowid) ?? -Infinity) >=
            KNOWLEDGE_MIN_RERANK_SCORE,
        )
      : positional;
    const confidence: KnowledgeSearchConfidence = reranked
      ? 'reranked'
      : 'not-reranked';

    if (scored.length === 0) {
      // U9's "add nothing when no passage is relevant enough": an empty answer,
      // never a filler passage.
      return {
        outcome: result.degraded ? 'deadline' : 'below-threshold',
        cards: [],
        branch,
        confidence,
        decisionProvenance,
      };
    }

    const cards = this.buildCards(scored, request.limit);
    for (const card of cards)
      assertCardCitations(card, 'KnowledgeSearchService');
    return { outcome: 'ok', cards, branch, confidence, decisionProvenance };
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
    allowedVendors: readonly string[],
    request: KnowledgeSearchRequest,
  ): KnowledgeRow[] {
    const release = releaseClause(bindings, allowedVendors);
    const capabilityClause = request.capability ? 'AND kc.capability = ?' : '';
    const sql = `
      SELECT ${ROW_COLUMNS}
      FROM ${ftsTable} fts
      JOIN ${chunkTable} kc ON kc.rowid = fts.rowid
      ${ROW_JOINS}
      WHERE ${ftsTable} MATCH ?
      AND kc.base_id = ?
      AND kc.is_searchable = 1
      AND ${READY_SOURCE_JOINED}
      AND ${NOT_EXCLUDED}
      AND ${release.sql}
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
          ...release.params,
          ...(request.capability ? [request.capability] : []),
          CANDIDATE_LIMIT,
        ) as KnowledgeRow[],
    );
  }

  /**
   * The vector half, hydrated through the same projection and the same
   * predicates.
   *
   * "The same" is load-bearing and was briefly untrue: `capability` was applied
   * to the BM25 statement only, so a search narrowed to one decision area could
   * still be handed a passage from another through the vector list. Every
   * predicate that narrows one engine has to narrow both, or the narrowing is
   * decoration.
   */
  private async vectorSearch(
    query: string,
    bindings: readonly KnowledgeBinding[],
    allowedVendors: readonly string[],
    request: KnowledgeSearchRequest,
    deadlineMs: number | undefined,
  ): Promise<VectorSearchOutcome<KnowledgeRow>> {
    const release = releaseClause(bindings, allowedVendors);
    const result = await this.deps.vectors.candidates({
      baseId: request.baseId,
      query,
      limit: CANDIDATE_LIMIT,
      deadlineMs,
      eligible: {
        sql: request.capability
          ? `${READY_SOURCE_SUBQUERY} AND ${NOT_EXCLUDED} AND ${release.sql} AND kc.capability = ?`
          : `${READY_SOURCE_SUBQUERY} AND ${NOT_EXCLUDED} AND ${release.sql}`,
        params: request.capability
          ? [...release.params, request.capability]
          : release.params,
      },
    });

    // The distance floor is applied to the CANDIDATES, before they are ranked.
    // A nearest-neighbour index always returns neighbours, so without this a
    // question the base cannot answer comes back ranked first all the same —
    // RRF scores rank position, and the furthest neighbour in the index is
    // still rank 1 of the list it arrived in. See the constant's own note.
    const near = result.candidates.filter(
      (candidate) => candidate.distance <= KNOWLEDGE_MAX_VECTOR_DISTANCE,
    );
    if (!result.available || near.length === 0) {
      return {
        rows: [],
        localFallback: result.localFallback,
        partial: !result.available,
        degraded: result.degraded,
      };
    }

    const rowidPlaceholders = near.map(() => '?').join(', ');
    const hydrated = this.deps.db
      .prepare(
        `SELECT ${ROW_COLUMNS}
         FROM ${chunkTable} kc
         ${ROW_JOINS}
         WHERE kc.rowid IN (${rowidPlaceholders})
         AND kc.base_id = ?
         AND kc.is_searchable = 1
         AND ${READY_SOURCE_JOINED}
         AND ${NOT_EXCLUDED}
         AND ${release.sql}
         ${request.capability ? 'AND kc.capability = ?' : ''}`,
      )
      .all(
        ...near.map((candidate) => candidate.rowid),
        request.baseId,
        ...release.params,
        ...(request.capability ? [request.capability] : []),
      ) as KnowledgeRow[];

    return {
      rows: hydrateVectorRows(near, hydrated),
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
        vendors: vendorsOf(entry.row.vendors_json),
        classes: classesOf(entry.row.classes_json),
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

/**
 * The vendors preparation tagged, from `vendors_json`.
 *
 * Fail-soft to `[]`: a malformed or missing column costs the passage its
 * `compares X and Y` label, which is far better than costing the whole search
 * its result. Anything that is not an array of strings is discarded rather
 * than coerced, so a label can never name something that is not a vendor.
 */
/**
 * The option classes preparation tagged, from `classes_json`.
 *
 * The column holds an OBJECT whose keys are the class terms and whose values
 * record how the term appeared (`mentioned`), so the keys are the label. Same
 * fail-soft rule as {@link vendorsOf}: a passage with no class list keeps its
 * text and loses only its `applies to:` label.
 */
function classesOf(json: string | null): readonly string[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.keys(parsed)
      : [];
  } catch {
    // degradation-audit: optional-capability - the passage stays usable; only
    // the class label is lost.
    return [];
  }
}

function vendorsOf(json: string | null): readonly string[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    // degradation-audit: optional-capability - a passage without its vendor
    // list is still a usable passage; only the comparison label is lost.
    return [];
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
      relativePath: redactPath(row.relative_path),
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
    url: row.source_url === null ? null : redactUrl(row.source_url),
    relativePath: redactPath(row.relative_path),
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
      const leftOrigin =
        left.kind === 'document' ? left.origin : 'user-authored';
      const rightOrigin =
        right.kind === 'document' ? right.origin : 'user-authored';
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
