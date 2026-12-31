/**
 * The knowledge store (batch B5a).
 *
 * Every read and write of the twelve tables migration 0104 creates goes
 * through here. Three rules shape the whole file:
 *
 *  - **Write-once extraction, repeatable review.** `upsertDocument` replaces a
 *    document's extracted text when its content hash changed and leaves it
 *    alone when it did not, so a re-run neither duplicates rows nor discards
 *    the user's verdict. Verdicts live in `knowledge_review_decision` and are
 *    never touched by a re-extraction.
 *  - **Delete means delete.** `deleteSource` counts first, then deletes the one
 *    source row. Everything else goes with it through `ON DELETE CASCADE`, and
 *    the vectors go through the `AFTER DELETE ON knowledge_chunk` trigger that
 *    `VectorIndexSchemaService` installs. The counts are returned so the UI can
 *    show the user what will disappear BEFORE confirming, which is what makes
 *    "delete everything derived from a source" a checkable promise.
 *  - **Nothing here reaches the network.** The store is pure SQLite. U8's
 *    local-only guarantee is structural: there is no client to call.
 */
import { ulid } from 'ulid';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import { redactUrl } from '../pipeline/display-redaction';
import {
  isKnowledgeDecisionArea,
  type KnowledgeDecisionArea,
  type KnowledgeDecisionState,
} from '@ptah-extension/knowledge-contracts';
import type {
  KnowledgeLinkConfirmation,
  KnowledgeOrigin,
  KnowledgePipelineStage,
  KnowledgeQualityStatus,
  KnowledgeReleaseBranch,
  KnowledgeReviewDecision,
  KnowledgeSourceKind,
  KnowledgeStageState,
  KnowledgeSyncState,
} from '@ptah-extension/knowledge-contracts';
import {
  count,
  num,
  releaseBranchOf,
  toBase,
  toConcept,
  toCursor,
  toDocument,
  toLink,
  toPassage,
  toSource,
  type KnowledgeBaseRow,
  type KnowledgeChunkInsert,
  type KnowledgeConceptInsert,
  type KnowledgeConceptRow,
  type KnowledgeDeletionCounts,
  type KnowledgeDocumentRow,
  type KnowledgeLinkInsert,
  type KnowledgeLinkRow,
  type KnowledgePassageRow,
  type KnowledgeSourceRow,
  type KnowledgeStageCursorRow,
  type Row,
} from './knowledge-rows';

export * from './knowledge-rows';

/** The connection surface the store needs. Narrow on purpose, as the memory
 * stores are, so a spec can pass a plain better-sqlite3 handle. */
export interface KnowledgeDbProvider {
  readonly db: SqliteDatabase;
}

/**
 * Reads and writes the knowledge tables.
 *
 * Not decorated with `@injectable`: the host wiring (batch B6a) registers it,
 * and keeping the library free of container decoration lets a pipeline spec
 * construct it with a bare database handle.
 */
export class KnowledgeStore {
  constructor(
    private readonly connection: KnowledgeDbProvider,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private get db(): SqliteDatabase {
    return this.connection.db;
  }

  /** Runs synchronous writes as one transaction. A throw rolls all of them back. */
  inTransaction(write: () => void): void {
    this.db.transaction(write)();
  }

  // -- bases ---------------------------------------------------------------

  createBase(input: {
    readonly name: string;
    readonly description?: string;
    readonly workspaceRoot?: string | null;
  }): KnowledgeBaseRow {
    const at = this.now();
    const id = ulid();
    this.db
      .prepare(
        `INSERT INTO knowledge_base(id, name, description, workspace_root, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? null,
        input.workspaceRoot ?? null,
        at,
        at,
      );
    const base = this.getBase(id);
    if (!base) throw new Error(`knowledge base ${id} vanished after insert`);
    return base;
  }

  getBase(id: string): KnowledgeBaseRow | null {
    const row = this.db
      .prepare(`SELECT * FROM knowledge_base WHERE id = ?`)
      .get(id) as Row | undefined;
    return row ? toBase(row) : null;
  }

  listBases(): readonly KnowledgeBaseRow[] {
    return (
      this.db
        .prepare(`SELECT * FROM knowledge_base ORDER BY name`)
        .all() as Row[]
    ).map(toBase);
  }

  renameBase(baseId: string, name: string): void {
    this.db
      .prepare(
        `UPDATE knowledge_base SET name = ?, updated_at = ? WHERE id = ?`,
      )
      .run(name, this.now(), baseId);
  }

  /** Binds a base to an embedding namespace of the KNOWLEDGE registry. */
  setBaseNamespace(baseId: string, namespaceId: number): void {
    this.db
      .prepare(
        `UPDATE knowledge_base SET embedding_namespace_id = ?, updated_at = ? WHERE id = ?`,
      )
      .run(namespaceId, this.now(), baseId);
  }

  /**
   * Deletes a base. Its sources, documents, chunks, concepts, links, verdicts,
   * cursors and project bindings go with it through `ON DELETE CASCADE`.
   */
  deleteBase(baseId: string): boolean {
    return (
      this.db.prepare(`DELETE FROM knowledge_base WHERE id = ?`).run(baseId)
        .changes > 0
    );
  }

  // -- sources -------------------------------------------------------------

  addSource(input: {
    readonly baseId: string;
    readonly kind: KnowledgeSourceKind;
    readonly title: string;
    readonly rootPath: string;
    readonly sourceUrl?: string | null;
    readonly capturedDate: string;
    readonly revision?: string | null;
    readonly workspaceRoot?: string | null;
  }): KnowledgeSourceRow {
    const at = this.now();
    const id = ulid();
    this.db
      .prepare(
        `INSERT INTO knowledge_source(
           id, base_id, workspace_root, kind, title, root_path, source_url,
           captured_date, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.baseId,
        input.workspaceRoot ?? null,
        input.kind,
        input.title,
        input.rootPath,
        // A URL the user typed can carry a credential in its userinfo, query
        // or fragment. It is never stored: only scheme, host and path remain.
        input.sourceUrl ? redactUrl(input.sourceUrl) : null,
        input.capturedDate,
        input.revision ?? null,
        at,
        at,
      );
    const source = this.getSource(id);
    if (!source)
      throw new Error(`knowledge source ${id} vanished after insert`);
    return source;
  }

  getSource(id: string): KnowledgeSourceRow | null {
    const row = this.db
      .prepare(`SELECT * FROM knowledge_source WHERE id = ?`)
      .get(id) as Row | undefined;
    return row ? toSource(row) : null;
  }

  listSources(baseId: string): readonly KnowledgeSourceRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM knowledge_source WHERE base_id = ? ORDER BY created_at`,
        )
        .all(baseId) as Row[]
    ).map(toSource);
  }

  /** The workspace roots recorded on the sources of a base. */
  listSourceWorkspaceRoots(baseId: string): readonly string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT workspace_root FROM knowledge_source
          WHERE base_id = ? AND workspace_root IS NOT NULL`,
      )
      .all(baseId) as Row[];
    return rows.map((row) => String(row['workspace_root']));
  }

  setSourceState(
    sourceId: string,
    state: KnowledgeSyncState,
    lastError?: string | null,
  ): void {
    const at = this.now();
    this.db
      .prepare(
        `UPDATE knowledge_source
            SET sync_state = ?, last_error = ?, updated_at = ?,
                last_synced_at = CASE WHEN ? = 'ready' THEN ? ELSE last_synced_at END
          WHERE id = ?`,
      )
      .run(state, lastError ?? null, at, state, at, sourceId);
  }

  // -- documents -----------------------------------------------------------

  /**
   * Writes one extracted document, or returns the stored one unchanged when
   * its content hash still matches.
   *
   * The `unchanged` flag is what makes a re-sync cheap AND safe: an unchanged
   * document keeps its id, so its chunks, its concept links and the user's
   * review verdict all stay valid, and the caller skips re-chunking and
   * re-embedding it.
   */
  upsertDocument(input: {
    readonly sourceId: string;
    readonly relativePath: string;
    readonly title: string;
    readonly sourceUrl?: string | null;
    readonly contentHash: string;
    readonly extractedText: string;
    readonly language: string;
    readonly origin: KnowledgeOrigin;
    readonly docDate?: string | null;
    readonly docVersion?: string | null;
    readonly qualityStatus: KnowledgeQualityStatus;
    readonly qualityReason?: string | null;
  }): { readonly document: KnowledgeDocumentRow; readonly unchanged: boolean } {
    const existing = this.db
      .prepare(
        `SELECT * FROM knowledge_document WHERE source_id = ? AND relative_path = ?`,
      )
      .get(input.sourceId, input.relativePath) as Row | undefined;
    const at = this.now();

    if (existing && existing['content_hash'] === input.contentHash) {
      return { document: toDocument(existing), unchanged: true };
    }

    if (existing) {
      this.db
        .prepare(
          `UPDATE knowledge_document
              SET title = ?, source_url = ?, content_hash = ?, extracted_text = ?,
                  language = ?, origin = ?, doc_date = ?, doc_version = ?,
                  quality_status = ?, quality_reason = ?, extracted_at = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(
          input.title,
          input.sourceUrl ?? null,
          input.contentHash,
          input.extractedText,
          input.language,
          input.origin,
          input.docDate ?? null,
          input.docVersion ?? null,
          input.qualityStatus,
          input.qualityReason ?? null,
          at,
          at,
          existing['id'],
        );
      // The old chunks describe text that no longer exists.
      this.deleteChunksOfDocument(String(existing['id']));
      const updated = this.getDocument(String(existing['id']));
      if (!updated) throw new Error('document vanished after update');
      return { document: updated, unchanged: false };
    }

    const id = ulid();
    this.db
      .prepare(
        `INSERT INTO knowledge_document(
           id, source_id, relative_path, title, source_url, content_hash,
           extracted_text, language, origin, doc_date, doc_version,
           quality_status, quality_reason, extracted_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sourceId,
        input.relativePath,
        input.title,
        input.sourceUrl ?? null,
        input.contentHash,
        input.extractedText,
        input.language,
        input.origin,
        input.docDate ?? null,
        input.docVersion ?? null,
        input.qualityStatus,
        input.qualityReason ?? null,
        at,
        at,
      );
    const created = this.getDocument(id);
    if (!created) throw new Error('document vanished after insert');
    return { document: created, unchanged: false };
  }

  getDocument(id: string): KnowledgeDocumentRow | null {
    const row = this.db
      .prepare(`SELECT * FROM knowledge_document WHERE id = ?`)
      .get(id) as Row | undefined;
    return row ? toDocument(row) : null;
  }

  listDocuments(sourceId: string): readonly KnowledgeDocumentRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM knowledge_document WHERE source_id = ? ORDER BY relative_path`,
        )
        .all(sourceId) as Row[]
    ).map(toDocument);
  }

  /** Removes documents whose file disappeared from the source. */
  deleteDocumentsNotIn(
    sourceId: string,
    keptRelativePaths: readonly string[],
  ): number {
    const kept = new Set(keptRelativePaths);
    const rows = this.db
      .prepare(
        `SELECT id, relative_path FROM knowledge_document WHERE source_id = ?`,
      )
      .all(sourceId) as Row[];
    const remove = rows.filter((r) => !kept.has(String(r['relative_path'])));
    const stmt = this.db.prepare(`DELETE FROM knowledge_document WHERE id = ?`);
    for (const row of remove) stmt.run(row['id']);
    return remove.length;
  }

  markDedup(input: {
    readonly documentId: string;
    readonly dedupGroupId: string;
    readonly canonicalDocumentId: string | null;
    readonly containmentRatio: number | null;
    readonly qualityStatus: KnowledgeQualityStatus;
    readonly qualityReason: string | null;
  }): void {
    this.db
      .prepare(
        `UPDATE knowledge_document
            SET dedup_group_id = ?, canonical_document_id = ?, containment_ratio = ?,
                quality_status = ?, quality_reason = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        input.dedupGroupId,
        input.canonicalDocumentId,
        input.containmentRatio,
        input.qualityStatus,
        input.qualityReason,
        this.now(),
        input.documentId,
      );
  }

  // -- chunks --------------------------------------------------------------

  insertChunks(chunks: readonly KnowledgeChunkInsert[]): readonly string[] {
    const stmt = this.db.prepare(
      `INSERT INTO knowledge_chunk(
         id, document_id, source_id, base_id, ord, section_path, heading, anchor,
         text, token_count, language, capability, binding, classes_json,
         vendors_json, origin, doc_date, doc_version, is_searchable, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'en', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const at = this.now();
    const ids: string[] = [];
    for (const chunk of chunks) {
      const id = ulid();
      stmt.run(
        id,
        chunk.documentId,
        chunk.sourceId,
        chunk.baseId,
        chunk.ord,
        chunk.sectionPath,
        chunk.heading,
        chunk.anchor,
        chunk.text,
        chunk.tokenCount,
        chunk.capability ?? 'unclassified',
        chunk.binding ?? 'neutral',
        JSON.stringify(chunk.classes ?? {}),
        JSON.stringify(chunk.vendors ?? []),
        chunk.origin ?? 'unknown',
        chunk.docDate ?? null,
        chunk.docVersion ?? null,
        chunk.isSearchable === false ? 0 : 1,
        at,
      );
      ids.push(id);
    }
    return ids;
  }

  /** How many chunks a source currently has, searchable or not. */
  countChunks(sourceId: string): number {
    return count(
      this.db,
      `SELECT COUNT(*) AS n FROM knowledge_chunk WHERE source_id = ?`,
      sourceId,
    );
  }

  /**
   * How many of a source's documents the next commit leaves out.
   *
   * The same rule as `KnowledgePipeline.keptDocuments`, in one query so a
   * library listing does not load every document's text: the user's verdict
   * wins (a document's own, else the source-wide one), and without a verdict a
   * rejected document stays out.
   */
  countExcludedDocuments(sourceId: string): number {
    return count(
      this.db,
      `SELECT COUNT(*) AS n FROM (
         SELECT d.quality_status AS quality,
                COALESCE(
                  (SELECT r.decision FROM knowledge_review_decision r
                    WHERE r.source_id = d.source_id AND r.document_id = d.id),
                  (SELECT w.decision FROM knowledge_review_decision w
                    WHERE w.source_id = d.source_id AND w.document_id IS NULL)
                ) AS decision
           FROM knowledge_document d WHERE d.source_id = ?
       ) WHERE decision = 'exclude' OR (decision IS NULL AND quality = 'rejected')`,
      sourceId,
    );
  }

  deleteChunksOfDocument(documentId: string): number {
    return this.db
      .prepare(`DELETE FROM knowledge_chunk WHERE document_id = ?`)
      .run(documentId).changes;
  }

  /**
   * Replaces the chunks of one document and keeps the embed cursor honest.
   *
   * `knowledge_chunk` has no AUTOINCREMENT, so SQLite gives a new row
   * `MAX(rowid) + 1` and hands out the rowids of deleted chunks again. A new
   * chunk can therefore land at or below the embed cursor, where the embed
   * stage would never look. Every insert is above the highest rowid left after
   * the delete, so lowering the cursor to that rowid is exactly enough: all
   * new chunks are selected and no surviving, already embedded chunk is.
   *
   * One transaction, so a failure cannot leave a document half chunked or new
   * chunks behind an old cursor. Both would look complete to the next run.
   */
  replaceChunksOfDocument(
    sourceId: string,
    documentId: string,
    chunks: readonly KnowledgeChunkInsert[],
  ): void {
    const run = this.db.transaction(() => {
      this.deleteChunksOfDocument(documentId);
      const highest = count(
        this.db,
        `SELECT COALESCE(MAX(rowid), 0) AS n FROM knowledge_chunk`,
      );
      this.insertChunks(chunks);
      const embed = this.getStageCursor(sourceId, 'embed');
      if (chunks.length > 0 && Number(embed?.cursor ?? 0) > highest) {
        this.setStageCursor({
          sourceId,
          stage: 'embed',
          cursor: String(highest),
          state: 'pending',
        });
      }
    });
    run();
  }

  /** How many chunks each document of a source has. Documents without one are absent. */
  documentChunkCounts(sourceId: string): ReadonlyMap<string, number> {
    const rows = this.db
      .prepare(
        `SELECT document_id, COUNT(*) AS n FROM knowledge_chunk
          WHERE source_id = ? GROUP BY document_id`,
      )
      .all(sourceId) as Row[];
    return new Map(
      rows.map((row) => [String(row['document_id']), Number(row['n'])]),
    );
  }

  /** The documents of a source that have at least one chunk. */
  documentIdsWithChunks(sourceId: string): ReadonlySet<string> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT document_id FROM knowledge_chunk WHERE source_id = ?`,
      )
      .all(sourceId) as Row[];
    return new Set(rows.map((row) => String(row['document_id'])));
  }

  /** Chunks that may be searched, with their rowid, for embedding. */
  searchableChunks(
    sourceId: string,
    limit = 500,
    afterRowid = 0,
  ): readonly {
    readonly rowid: number;
    readonly id: string;
    readonly text: string;
  }[] {
    return (
      this.db
        .prepare(
          `SELECT rowid AS rowid, id, text FROM knowledge_chunk
            WHERE source_id = ? AND is_searchable = 1 AND rowid > ?
            ORDER BY rowid LIMIT ?`,
        )
        .all(sourceId, afterRowid, limit) as Row[]
    ).map((row) => ({
      rowid: num(row['rowid']),
      id: String(row['id']),
      text: String(row['text']),
    }));
  }

  /** Every chunk of a document in reading order. */
  listPassages(documentId: string): readonly KnowledgePassageRow[] {
    return (
      this.db
        .prepare(
          `SELECT id, ord, anchor, text FROM knowledge_chunk
            WHERE document_id = ? ORDER BY ord`,
        )
        .all(documentId) as Row[]
    ).map(toPassage);
  }

  getPassage(chunkId: string): KnowledgePassageRow | null {
    const row = this.db
      .prepare(`SELECT id, ord, anchor, text FROM knowledge_chunk WHERE id = ?`)
      .get(chunkId) as Row | undefined;
    return row ? toPassage(row) : null;
  }

  // -- concepts and links --------------------------------------------------

  insertConcept(input: KnowledgeConceptInsert): string {
    const at = this.now();
    const id = ulid();
    this.db
      .prepare(
        `INSERT INTO knowledge_concept(
           id, base_id, slug, concept, capability, binding,
           classes_json, vendors_json, when_not_to_use, agreement,
           agreement_note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', '[]', ?, ?, ?, ?, ?)
         ON CONFLICT(base_id, slug) DO UPDATE SET
           concept = excluded.concept,
           capability = excluded.capability,
           binding = excluded.binding,
           when_not_to_use = excluded.when_not_to_use,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.baseId,
        input.slug,
        input.concept,
        input.capability ?? 'unclassified',
        input.binding ?? 'neutral',
        input.whenNotToUse ?? null,
        // Version 1 never computes agreement: claim comparison needs a model,
        // which U8 forbids during preparation. The user may set it by hand.
        input.agreement ?? 'unknown',
        input.agreementNote ?? null,
        at,
        at,
      );
    // `ON CONFLICT` keeps the FIRST id, so read it back rather than assuming
    // the one generated here. A concept seen in two sources must stay one row.
    const row = this.db
      .prepare(
        `SELECT id FROM knowledge_concept WHERE base_id = ? AND slug = ?`,
      )
      .get(input.baseId, input.slug) as Row | undefined;
    return row ? String(row['id']) : id;
  }

  listConcepts(baseId: string): readonly KnowledgeConceptRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM knowledge_concept WHERE base_id = ? ORDER BY slug`,
        )
        .all(baseId) as Row[]
    ).map(toConcept);
  }

  /** Every link of a concept, whatever its confirmation status. */
  listLinks(conceptId: string): readonly KnowledgeLinkRow[] {
    return (
      this.db
        .prepare(
          `SELECT l.*, c.heading AS chunk_heading
             FROM knowledge_concept_link l
             LEFT JOIN knowledge_chunk c ON c.id = l.chunk_id
            WHERE l.concept_id = ? ORDER BY l.created_at, l.rowid`,
        )
        .all(conceptId) as Row[]
    ).map(toLink);
  }

  insertLink(input: KnowledgeLinkInsert): string {
    const at = this.now();
    const id = ulid();
    this.db
      .prepare(
        `INSERT INTO knowledge_concept_link(
           id, concept_id, source_id, role, document_id, chunk_id, file_path,
           line_start, line_end, commit_sha, code_language, extracted_at,
           conditions, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.conceptId,
        input.sourceId,
        input.role,
        input.documentId ?? null,
        input.chunkId ?? null,
        input.filePath ?? null,
        input.lineStart ?? null,
        input.lineEnd ?? null,
        input.commitSha ?? null,
        input.codeLanguage ?? null,
        input.extractedAt ?? at,
        input.conditions ?? null,
        at,
        at,
      );
    return id;
  }

  setLinkConfirmation(
    linkId: string,
    status: KnowledgeLinkConfirmation,
    confirmedBy = 'user',
  ): void {
    const at = this.now();
    this.db
      .prepare(
        `UPDATE knowledge_concept_link
            SET confirmation_status = ?, confirmed_by = ?, confirmed_at = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(status, confirmedBy, at, at, linkId);
  }

  /**
   * Marks every `implements` link of a source stale after its commit advanced.
   *
   * Stale is reported separately from `conflict` (criterion 17): the link may
   * still be right, but the line range was read at another commit and nobody
   * has checked it since.
   */
  staleLinksForCommit(sourceId: string, commitSha: string): number {
    const at = this.now();
    return this.db
      .prepare(
        `UPDATE knowledge_concept_link
            SET confirmation_status = 'stale', updated_at = ?
          WHERE source_id = ? AND role = 'implements'
            AND commit_sha IS NOT ? AND confirmation_status != 'stale'`,
      )
      .run(at, sourceId, commitSha).changes;
  }

  // -- review decisions ----------------------------------------------------

  /**
   * Records a keep/exclude verdict. A verdict on the source as a whole has
   * `documentId` absent, which the partial unique index keeps to one row.
   */
  setReviewDecision(input: {
    readonly sourceId: string;
    readonly documentId?: string | null;
    readonly decision: KnowledgeReviewDecision;
    readonly reason?: string | null;
    readonly decidedBy?: string;
  }): void {
    const at = this.now();
    const documentId = input.documentId ?? null;
    const existing = this.db
      .prepare(
        documentId === null
          ? `SELECT id FROM knowledge_review_decision WHERE source_id = ? AND document_id IS NULL`
          : `SELECT id FROM knowledge_review_decision WHERE source_id = ? AND document_id = ?`,
      )
      .get(
        ...(documentId === null
          ? [input.sourceId]
          : [input.sourceId, documentId]),
      ) as Row | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE knowledge_review_decision
              SET decision = ?, reason = ?, decided_by = ?, decided_at = ?
            WHERE id = ?`,
        )
        .run(
          input.decision,
          input.reason ?? null,
          input.decidedBy ?? 'user',
          at,
          existing['id'],
        );
      return;
    }

    this.db
      .prepare(
        `INSERT INTO knowledge_review_decision(
           id, source_id, document_id, decision, reason, decided_by, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ulid(),
        input.sourceId,
        documentId,
        input.decision,
        input.reason ?? null,
        input.decidedBy ?? 'user',
        at,
      );
  }

  /**
   * The effective verdict for one document: its own if it has one, else the
   * source-wide one, else `null` ("no verdict yet").
   *
   * `null` is NOT "keep". The pipeline's exclusion gate decides what an absent
   * verdict means for a given stage, and it must do so explicitly.
   */
  effectiveDecision(
    sourceId: string,
    documentId: string,
  ): KnowledgeReviewDecision | null {
    const own = this.db
      .prepare(
        `SELECT decision FROM knowledge_review_decision
          WHERE source_id = ? AND document_id = ?`,
      )
      .get(sourceId, documentId) as Row | undefined;
    if (own) return String(own['decision']) as KnowledgeReviewDecision;
    const wide = this.db
      .prepare(
        `SELECT decision FROM knowledge_review_decision
          WHERE source_id = ? AND document_id IS NULL`,
      )
      .get(sourceId) as Row | undefined;
    return wide ? (String(wide['decision']) as KnowledgeReviewDecision) : null;
  }

  /** The reason stored with the verdict that {@link effectiveDecision} returns. */
  effectiveReviewReason(sourceId: string, documentId: string): string | null {
    const row = this.db
      .prepare(
        `SELECT reason FROM knowledge_review_decision
          WHERE source_id = ? AND (document_id = ? OR document_id IS NULL)
          ORDER BY document_id IS NULL LIMIT 1`,
      )
      .get(sourceId, documentId) as Row | undefined;
    return typeof row?.['reason'] === 'string' ? row['reason'] : null;
  }

  // -- stage cursor --------------------------------------------------------

  /** Records progress of one stage. Idempotent per `(source, stage)`. */
  setStageCursor(input: {
    readonly sourceId: string;
    readonly stage: KnowledgePipelineStage;
    readonly cursor?: string | null;
    readonly completed?: number;
    readonly total?: number;
    readonly state: KnowledgeStageState;
    readonly errorCode?: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO knowledge_stage_cursor(
           source_id, stage, cursor, completed, total, state, error_code, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, stage) DO UPDATE SET
           cursor = excluded.cursor,
           completed = excluded.completed,
           total = excluded.total,
           state = excluded.state,
           error_code = excluded.error_code,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.sourceId,
        input.stage,
        input.cursor ?? null,
        input.completed ?? 0,
        input.total ?? 0,
        input.state,
        input.errorCode ?? null,
        this.now(),
      );
  }

  getStageCursor(
    sourceId: string,
    stage: KnowledgePipelineStage,
  ): KnowledgeStageCursorRow | null {
    const row = this.db
      .prepare(
        `SELECT * FROM knowledge_stage_cursor WHERE source_id = ? AND stage = ?`,
      )
      .get(sourceId, stage) as Row | undefined;
    return row ? toCursor(row) : null;
  }

  listStageCursors(sourceId: string): readonly KnowledgeStageCursorRow[] {
    return (
      this.db
        .prepare(`SELECT * FROM knowledge_stage_cursor WHERE source_id = ?`)
        .all(sourceId) as Row[]
    ).map(toCursor);
  }

  // -- project binding -----------------------------------------------------

  /**
   * The base enabled for one scope, or `null`.
   *
   * The scope key is the workspace root in version 1. U11 deferred
   * pre-workspace binding, so there is always a root to key on and the table
   * carries one `scope_key` column rather than a workspace/session pair.
   */
  enabledBinding(scopeKey: string): {
    readonly baseId: string;
    readonly disclosureAckAt: number | null;
    readonly decisionBranch: KnowledgeReleaseBranch | null;
  } | null {
    const row = this.db
      .prepare(
        `SELECT base_id, disclosure_ack_at, decision_branch
           FROM knowledge_project_binding
          WHERE scope_key = ? AND enabled = 1
          ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(scopeKey) as Row | undefined;
    if (!row) return null;
    return {
      baseId: String(row['base_id']),
      disclosureAckAt:
        row['disclosure_ack_at'] === null
          ? null
          : num(row['disclosure_ack_at']),
      decisionBranch: releaseBranchOf(row['decision_branch']),
    };
  }

  /**
   * What a project has recorded, enabled or not.
   *
   * `enabledBinding` answers only for a base that is ON, which is what the
   * retrieval gate needs. A surface that shows the project's settings needs
   * more: the disclosure acknowledgement and the decision state survive a base
   * being turned off, and reading them back as "not set" would let the user
   * re-enable a base and silently reactivate a branch they thought was unset.
   */
  projectBinding(scopeKey: string): {
    readonly baseId: string | null;
    readonly enabled: boolean;
    readonly disclosureAckAt: number | null;
    readonly decisionBranch: KnowledgeReleaseBranch | null;
  } {
    const row = this.db
      .prepare(
        `SELECT base_id, enabled, disclosure_ack_at, decision_branch
           FROM knowledge_project_binding
          WHERE scope_key = ?
          ORDER BY enabled DESC, updated_at DESC LIMIT 1`,
      )
      .get(scopeKey) as Row | undefined;
    if (!row) {
      return {
        baseId: null,
        enabled: false,
        disclosureAckAt: null,
        decisionBranch: null,
      };
    }
    const enabled = num(row['enabled']) === 1;
    return {
      // A base that is off is not bound to the project, so it is not named.
      baseId: enabled ? String(row['base_id']) : null,
      enabled,
      disclosureAckAt:
        row['disclosure_ack_at'] === null
          ? null
          : num(row['disclosure_ack_at']),
      decisionBranch: releaseBranchOf(row['decision_branch']),
    };
  }

  /**
   * Every per-area decision state the user set for a project.
   *
   * Returned as a list rather than a map so the caller decides the order; the
   * UI shows one row per area and an area with no row is simply absent, which
   * is the honest shape for "the user has not said".
   */
  decisionStates(scopeKey: string): readonly KnowledgeDecisionState[] {
    const rows = this.db
      .prepare(
        `SELECT area, branch, choice, class_name, updated_at
           FROM knowledge_decision_state
          WHERE scope_key = ?
          ORDER BY area`,
      )
      .all(scopeKey) as Row[];
    return rows.flatMap((row) => {
      const area = String(row['area']);
      const branch = releaseBranchOf(row['branch']);
      // A row whose area or branch no longer parses is DROPPED, not coerced.
      // Coercing it to `open` would be a lie in the safe direction, and
      // coercing it to anything else would be a lie in the unsafe one.
      if (branch === null || !isKnowledgeDecisionArea(area)) return [];
      return [
        {
          area,
          branch,
          choice: row['choice'] === null ? null : String(row['choice']),
          className:
            row['class_name'] === null ? null : String(row['class_name']),
          updatedAt: num(row['updated_at']),
        },
      ];
    });
  }

  /** The state for ONE area, or `null` when the user has not set it. */
  decisionState(
    scopeKey: string,
    area: KnowledgeDecisionArea,
  ): KnowledgeDecisionState | null {
    return (
      this.decisionStates(scopeKey).find((state) => state.area === area) ?? null
    );
  }

  /**
   * Records, replaces or clears the state for one area.
   *
   * `null` clears it, which is NOT the same as setting `open`: cleared means
   * "fall back to the decision record", and `open` means "the user says this
   * is still open". The gate releases the same bindings either way, but the
   * provenance the search reports differs, and that is what the user reads.
   */
  setDecisionState(
    scopeKey: string,
    area: KnowledgeDecisionArea,
    state: {
      readonly branch: KnowledgeReleaseBranch;
      readonly choice?: string | null;
      readonly className?: string | null;
    } | null,
    now = Date.now(),
  ): KnowledgeDecisionState | null {
    if (state === null) {
      this.db
        .prepare(
          `DELETE FROM knowledge_decision_state
            WHERE scope_key = ? AND area = ?`,
        )
        .run(scopeKey, area);
      return null;
    }
    // Only the branch that uses a field keeps it. A product left behind by an
    // earlier `product-accepted` must not silently license a vendor once the
    // user moves the area back to `open`.
    const choice =
      state.branch === 'product-accepted' ? trimmed(state.choice) : null;
    const className =
      state.branch === 'class-accepted' ? trimmed(state.className) : null;
    this.db
      .prepare(
        `INSERT INTO knowledge_decision_state
           (scope_key, area, branch, choice, class_name, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope_key, area) DO UPDATE SET
           branch = excluded.branch,
           choice = excluded.choice,
           class_name = excluded.class_name,
           updated_at = excluded.updated_at`,
      )
      .run(scopeKey, area, state.branch, choice, className, now);
    return { area, branch: state.branch, choice, className, updatedAt: now };
  }

  /**
   * Turns a base on or off for a project.
   *
   * Enabling REQUIRES the U8 acknowledgement. The refusal lives here rather
   * than only in the RPC handler because this is the write that U8 constrains:
   * a second caller added later would otherwise bypass the disclosure.
   */
  setBinding(input: {
    readonly baseId: string;
    readonly scopeKey: string;
    readonly enabled: boolean;
    readonly disclosureAcknowledged: boolean;
    /** Omit to keep the stored decision state. There is no way to clear one. */
    readonly decisionBranch?: KnowledgeReleaseBranch;
  }): {
    readonly enabled: boolean;
    readonly disclosureAckAt: number | null;
    readonly decisionBranch: KnowledgeReleaseBranch | null;
  } {
    const at = this.now();
    const existing = this.db
      .prepare(
        `SELECT disclosure_ack_at, decision_branch FROM knowledge_project_binding
          WHERE base_id = ? AND scope_key = ?`,
      )
      .get(input.baseId, input.scopeKey) as Row | undefined;
    const priorAck =
      existing && existing['disclosure_ack_at'] !== null
        ? num(existing['disclosure_ack_at'])
        : null;
    // The decision state describes the project, not one base, so it follows the
    // project to a different base. It comes from the row `projectBinding` reads:
    // the enabled base, or the most recent one when none is on. The row of this
    // base is the last resort. The acknowledgement stays per base: a user who
    // agreed to the disclosure for one base has not agreed for another.
    const projectRow = this.db
      .prepare(
        `SELECT decision_branch FROM knowledge_project_binding
          WHERE scope_key = ?
          ORDER BY enabled DESC, updated_at DESC LIMIT 1`,
      )
      .get(input.scopeKey) as Row | undefined;
    const branch =
      input.decisionBranch ??
      (projectRow ? releaseBranchOf(projectRow['decision_branch']) : null) ??
      (existing ? releaseBranchOf(existing['decision_branch']) : null);

    if (input.enabled && !input.disclosureAcknowledged && priorAck === null) {
      throw new Error(
        'Enabling a knowledge base requires the chat-model disclosure to be acknowledged (U8)',
      );
    }
    const ackAt = input.enabled
      ? (priorAck ?? (input.disclosureAcknowledged ? at : null))
      : priorAck;

    // One base at a time per project (U9 limit 1). `enabledBinding` reads the
    // most recently updated enabled row, so a second enabled row would not
    // break retrieval, but it would leave the Setup Hub and the gate disagreeing
    // about which base is on.
    if (input.enabled) {
      this.db
        .prepare(
          `UPDATE knowledge_project_binding
              SET enabled = 0, updated_at = ?
            WHERE scope_key = ? AND base_id <> ? AND enabled = 1`,
        )
        .run(at, input.scopeKey, input.baseId);
    }

    if (existing) {
      this.db
        .prepare(
          `UPDATE knowledge_project_binding
              SET enabled = ?, disclosure_ack_at = ?, decision_branch = ?,
                  updated_at = ?
            WHERE base_id = ? AND scope_key = ?`,
        )
        .run(
          input.enabled ? 1 : 0,
          ackAt,
          branch,
          at,
          input.baseId,
          input.scopeKey,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO knowledge_project_binding(
             base_id, scope_key, enabled, disclosure_ack_at, decision_branch,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.baseId,
          input.scopeKey,
          input.enabled ? 1 : 0,
          ackAt,
          branch,
          at,
          at,
        );
    }
    return {
      enabled: input.enabled,
      disclosureAckAt: ackAt,
      decisionBranch: branch,
    };
  }

  // -- deletion ------------------------------------------------------------

  /** What deleting this source would remove. Read-only. */
  countDerived(sourceId: string): KnowledgeDeletionCounts {
    const db = this.db;
    return {
      documentCount: count(
        db,
        `SELECT COUNT(*) AS n FROM knowledge_document WHERE source_id = ?`,
        sourceId,
      ),
      chunkCount: count(
        db,
        `SELECT COUNT(*) AS n FROM knowledge_chunk WHERE source_id = ?`,
        sourceId,
      ),
      conceptCount: count(
        db,
        `SELECT COUNT(DISTINCT concept_id) AS n FROM knowledge_concept_link WHERE source_id = ?`,
        sourceId,
      ),
      linkCount: count(
        db,
        `SELECT COUNT(*) AS n FROM knowledge_concept_link WHERE source_id = ?`,
        sourceId,
      ),
      reviewDecisionCount: count(
        db,
        `SELECT COUNT(*) AS n FROM knowledge_review_decision WHERE source_id = ?`,
        sourceId,
      ),
    };
  }

  /**
   * Deletes a source and everything derived from it.
   *
   * One `DELETE`: documents, chunks, links, review decisions and stage cursors
   * follow through `ON DELETE CASCADE`, the FTS rows follow through the
   * `knowledge_chunk_ad` trigger, and the vectors follow through the
   * `AFTER DELETE ON knowledge_chunk` trigger. Counting first means the
   * returned numbers describe what actually went away.
   *
   * A concept whose every link belonged to this source is deleted too: a
   * concept card with no evidence left would otherwise linger and report
   * coverage `neither` forever.
   */
  deleteSource(sourceId: string): KnowledgeDeletionCounts {
    const counts = this.countDerived(sourceId);
    const run = this.db.transaction(() => {
      this.db
        .prepare(`DELETE FROM knowledge_source WHERE id = ?`)
        .run(sourceId);
      this.db.exec(
        `DELETE FROM knowledge_concept
          WHERE id NOT IN (SELECT concept_id FROM knowledge_concept_link)`,
      );
      return null;
    });
    run();
    return counts;
  }
}

/**
 * A stored label, or `null` when the caller gave nothing usable.
 *
 * An empty or whitespace-only product name must become `null`, not `''`:
 * `vendorAllowList` lower-cases whatever it is given, and `['']` would be an
 * allow list that matches a vendor whose stored name is also empty.
 */
function trimmed(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  return text.length > 0 ? text : null;
}
