/**
 * Row shapes and row mappers for the knowledge tables (batch B5a).
 *
 * Split out of `knowledge.store.ts` so the store file holds statements and
 * decisions rather than field-by-field translation. The mappers are the only
 * place that knows a column name maps to a camel-case field, so a schema
 * rename shows up here and nowhere else.
 */
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import { KNOWLEDGE_RELEASE_BRANCHES } from '@ptah-extension/knowledge-contracts';
import type {
  KnowledgeAgreement,
  KnowledgeBinding,
  KnowledgeLinkConfirmation,
  KnowledgeLinkRole,
  KnowledgeOrigin,
  KnowledgePipelineStage,
  KnowledgeQualityStatus,
  KnowledgeReleaseBranch,
  KnowledgeSourceKind,
  KnowledgeStageState,
  KnowledgeSyncState,
} from '@ptah-extension/knowledge-contracts';

export interface KnowledgeBaseRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly workspaceRoot: string | null;
  readonly embeddingNamespaceId: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface KnowledgeSourceRow {
  readonly id: string;
  readonly baseId: string;
  readonly kind: KnowledgeSourceKind;
  readonly title: string;
  readonly rootPath: string;
  readonly sourceUrl: string | null;
  readonly capturedDate: string;
  readonly revision: string | null;
  readonly enabled: boolean;
  readonly syncState: KnowledgeSyncState;
  readonly lastError: string | null;
  readonly lastSyncedAt: number | null;
}

export interface KnowledgeDocumentRow {
  readonly id: string;
  readonly sourceId: string;
  readonly relativePath: string;
  readonly title: string;
  readonly sourceUrl: string | null;
  readonly contentHash: string;
  readonly extractedText: string;
  readonly language: string;
  readonly origin: KnowledgeOrigin;
  readonly docDate: string | null;
  readonly docVersion: string | null;
  readonly qualityStatus: KnowledgeQualityStatus;
  readonly qualityReason: string | null;
  readonly dedupGroupId: string | null;
  readonly canonicalDocumentId: string | null;
  readonly containmentRatio: number | null;
  readonly extractedAt: number;
}

export interface KnowledgeChunkInsert {
  readonly documentId: string;
  readonly sourceId: string;
  readonly baseId: string;
  readonly ord: number;
  readonly sectionPath: string;
  readonly heading: string;
  readonly anchor: string;
  readonly text: string;
  readonly tokenCount: number;
  readonly capability?: string;
  readonly binding?: KnowledgeBinding;
  readonly classes?: Readonly<Record<string, string>>;
  readonly vendors?: readonly string[];
  readonly origin?: KnowledgeOrigin;
  readonly docDate?: string | null;
  readonly docVersion?: string | null;
  readonly isSearchable?: boolean;
}

export interface KnowledgeChunkRow extends KnowledgeChunkInsert {
  readonly id: string;
  /** The SQLite rowid, which the vector tables key on. */
  readonly rowid: number;
}

export interface KnowledgeConceptInsert {
  readonly baseId: string;
  readonly slug: string;
  readonly concept: string;
  readonly capability?: string;
  readonly binding?: KnowledgeBinding;
  /**
   * There is no `summary` column: migration 0104 stores the concept, its
   * labels and `when_not_to_use`, and a card's summary is composed at
   * retrieval time from the passages that back it. Storing a second prose
   * field would be a claim with no citation attached to it.
   */
  readonly whenNotToUse?: string | null;
  readonly agreement?: KnowledgeAgreement;
  readonly agreementNote?: string | null;
}

export interface KnowledgeLinkInsert {
  readonly conceptId: string;
  readonly sourceId: string;
  readonly role: KnowledgeLinkRole;
  /** `explains` carries these two. */
  readonly documentId?: string;
  readonly chunkId?: string;
  /** `implements` carries these four. */
  readonly filePath?: string;
  readonly lineStart?: number;
  readonly lineEnd?: number;
  readonly commitSha?: string;
  readonly codeLanguage?: string;
  readonly extractedAt?: number;
  readonly conditions?: string | null;
}

export interface KnowledgeConceptRow {
  readonly id: string;
  readonly baseId: string;
  readonly slug: string;
  readonly concept: string;
  readonly capability: string;
  readonly binding: KnowledgeBinding;
  readonly whenNotToUse: string | null;
  readonly agreement: KnowledgeAgreement;
  readonly agreementNote: string | null;
}

/** The part of a chunk that identifies it inside its document. */
export interface KnowledgePassageRow {
  readonly id: string;
  /** Position in the document, from 0. */
  readonly ord: number;
  readonly anchor: string;
  readonly text: string;
}

export interface KnowledgeLinkRow {
  readonly id: string;
  readonly conceptId: string;
  readonly sourceId: string;
  readonly role: KnowledgeLinkRole;
  readonly documentId: string | null;
  readonly chunkId: string | null;
  /** The heading of the linked chunk. `null` for an `implements` link. */
  readonly chunkHeading: string | null;
  readonly filePath: string | null;
  readonly lineStart: number | null;
  readonly lineEnd: number | null;
  readonly commitSha: string | null;
  readonly codeLanguage: string | null;
  readonly conditions: string | null;
  readonly confirmationStatus: KnowledgeLinkConfirmation;
}

/** What a cascade removed, counted before the delete. */
export interface KnowledgeDeletionCounts {
  readonly documentCount: number;
  readonly chunkCount: number;
  readonly conceptCount: number;
  readonly linkCount: number;
  readonly reviewDecisionCount: number;
}

export interface KnowledgeStageCursorRow {
  readonly stage: KnowledgePipelineStage;
  readonly cursor: string | null;
  readonly completed: number;
  readonly total: number;
  readonly state: KnowledgeStageState;
  readonly errorCode: string | null;
  readonly updatedAt: number;
}

/** A raw SQLite row. */
export type Row = Record<string, unknown>;

export function num(value: unknown): number {
  return typeof value === 'bigint' ? Number(value) : (value as number);
}

/**
 * Narrows a stored `decision_branch` to a release branch.
 *
 * The column has a CHECK constraint, so an unknown value means the row came
 * from somewhere else. It reads as "not set" rather than being trusted: the
 * fail-safe direction is the narrow branch, never a wider one.
 */
export function releaseBranchOf(value: unknown): KnowledgeReleaseBranch | null {
  if (typeof value !== 'string') return null;
  return (KNOWLEDGE_RELEASE_BRANCHES as readonly string[]).includes(value)
    ? (value as KnowledgeReleaseBranch)
    : null;
}

export function count(
  db: SqliteDatabase,
  sql: string,
  ...params: unknown[]
): number {
  const row = db.prepare(sql).get(...params) as Row | undefined;
  return row ? num(row['n']) : 0;
}

export function toBase(row: Row): KnowledgeBaseRow {
  return {
    id: String(row['id']),
    name: String(row['name']),
    description:
      row['description'] === null ? null : String(row['description']),
    workspaceRoot:
      row['workspace_root'] === null ? null : String(row['workspace_root']),
    embeddingNamespaceId:
      row['embedding_namespace_id'] === null
        ? null
        : num(row['embedding_namespace_id']),
    createdAt: num(row['created_at']),
    updatedAt: num(row['updated_at']),
  };
}

export function toSource(row: Row): KnowledgeSourceRow {
  return {
    id: String(row['id']),
    baseId: String(row['base_id']),
    kind: String(row['kind']) as KnowledgeSourceKind,
    title: String(row['title']),
    rootPath: String(row['root_path']),
    sourceUrl: row['source_url'] === null ? null : String(row['source_url']),
    capturedDate: String(row['captured_date']),
    revision: row['revision'] === null ? null : String(row['revision']),
    enabled: num(row['enabled']) === 1,
    syncState: String(row['sync_state']) as KnowledgeSyncState,
    lastError: row['last_error'] === null ? null : String(row['last_error']),
    lastSyncedAt:
      row['last_synced_at'] === null ? null : num(row['last_synced_at']),
  };
}

export function toDocument(row: Row): KnowledgeDocumentRow {
  return {
    id: String(row['id']),
    sourceId: String(row['source_id']),
    relativePath: String(row['relative_path']),
    title: String(row['title']),
    sourceUrl: row['source_url'] === null ? null : String(row['source_url']),
    contentHash: String(row['content_hash']),
    extractedText: String(row['extracted_text']),
    language: String(row['language']),
    origin: String(row['origin']) as KnowledgeOrigin,
    docDate: row['doc_date'] === null ? null : String(row['doc_date']),
    docVersion: row['doc_version'] === null ? null : String(row['doc_version']),
    qualityStatus: String(row['quality_status']) as KnowledgeQualityStatus,
    qualityReason:
      row['quality_reason'] === null ? null : String(row['quality_reason']),
    dedupGroupId:
      row['dedup_group_id'] === null ? null : String(row['dedup_group_id']),
    canonicalDocumentId:
      row['canonical_document_id'] === null
        ? null
        : String(row['canonical_document_id']),
    containmentRatio:
      row['containment_ratio'] === null
        ? null
        : Number(row['containment_ratio']),
    extractedAt: num(row['extracted_at']),
  };
}

function textOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function numOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : num(value);
}

export function toConcept(row: Row): KnowledgeConceptRow {
  return {
    id: String(row['id']),
    baseId: String(row['base_id']),
    slug: String(row['slug']),
    concept: String(row['concept']),
    capability: String(row['capability']),
    binding: String(row['binding']) as KnowledgeBinding,
    whenNotToUse: textOrNull(row['when_not_to_use']),
    agreement: String(row['agreement']) as KnowledgeAgreement,
    agreementNote: textOrNull(row['agreement_note']),
  };
}

export function toPassage(row: Row): KnowledgePassageRow {
  return {
    id: String(row['id']),
    ord: num(row['ord']),
    anchor: String(row['anchor']),
    text: String(row['text']),
  };
}

export function toLink(row: Row): KnowledgeLinkRow {
  return {
    id: String(row['id']),
    conceptId: String(row['concept_id']),
    sourceId: String(row['source_id']),
    role: String(row['role']) as KnowledgeLinkRole,
    documentId: textOrNull(row['document_id']),
    chunkId: textOrNull(row['chunk_id']),
    chunkHeading: textOrNull(row['chunk_heading']),
    filePath: textOrNull(row['file_path']),
    lineStart: numOrNull(row['line_start']),
    lineEnd: numOrNull(row['line_end']),
    commitSha: textOrNull(row['commit_sha']),
    codeLanguage: textOrNull(row['code_language']),
    conditions: textOrNull(row['conditions']),
    confirmationStatus: String(
      row['confirmation_status'],
    ) as KnowledgeLinkConfirmation,
  };
}

export function toCursor(row: Row): KnowledgeStageCursorRow {
  return {
    stage: String(row['stage']) as KnowledgePipelineStage,
    cursor: row['cursor'] === null ? null : String(row['cursor']),
    completed: num(row['completed']),
    total: num(row['total']),
    state: String(row['state']) as KnowledgeStageState,
    errorCode: row['error_code'] === null ? null : String(row['error_code']),
    updatedAt: num(row['updated_at']),
  };
}
