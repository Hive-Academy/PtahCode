/**
 * Concept cards and their citations (batch B4).
 *
 * A card is what retrieval returns: one concept, what the base actually knows
 * about it, and where every claim came from. Two rules of the plan are encoded
 * in the types rather than left to a reviewer:
 *
 *  - **No claim without a citation.** A card carries at least one citation
 *    unless its coverage is `neither`, and `neither` means the card states the
 *    base has no evidence and stops. `KnowledgeConceptCard` therefore pairs
 *    `coverage` with the citation arrays, and `assertCardCitations` makes the
 *    pairing checkable at a boundary.
 *  - **Code citations are not document citations.** A code citation must carry
 *    the repository, path, line range, commit SHA, language and extraction
 *    date; a document citation carries a URL or local path, a title and a
 *    section anchor. One loose "source string" would have let either degrade
 *    to the other.
 */
import type {
  KnowledgeBinding,
  KnowledgeCoverageState,
  KnowledgeOrigin,
} from './knowledge-domain.types';

/** A citation into a prepared document. Opens at the cited section. */
export interface KnowledgeDocumentCitation {
  readonly kind: 'document';
  readonly documentId: string;
  readonly chunkId: string;
  readonly sourceId: string;
  readonly title: string;
  /** The source URL when the document had one, else `null`. */
  readonly url: string | null;
  /** Path relative to the source root. Never an absolute host path. */
  readonly relativePath: string;
  /** Heading anchor inside the document, so the citation opens at the text. */
  readonly anchor: string;
  readonly sectionPath: string;
  /** The document's own date, when it stated one. */
  readonly docDate: string | null;
  readonly docVersion: string | null;
  readonly origin: KnowledgeOrigin;
  /** When Ptah extracted it, epoch milliseconds. */
  readonly extractedAt: number;
}

/** A citation into a local repository. */
export interface KnowledgeCodeCitation {
  readonly kind: 'code';
  readonly documentId: string;
  readonly chunkId: string;
  readonly sourceId: string;
  /** Repository name as registered, never a host path. */
  readonly repository: string;
  /** Path relative to the repository root. */
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  /** The commit the text was read at. Without it a line range is meaningless. */
  readonly commitSha: string;
  readonly language: string;
  readonly extractedAt: number;
}

export type KnowledgeCitation =
  | KnowledgeDocumentCitation
  | KnowledgeCodeCitation;

/** One retrieved passage, with the citation that proves where it came from. */
export interface KnowledgePassage {
  readonly chunkId: string;
  readonly heading: string;
  /** The excerpt as it will be shown or injected, already capped. */
  readonly excerpt: string;
  /** Fused retrieval score. Higher is better. */
  readonly score: number;
  readonly binding: KnowledgeBinding;
  /**
   * Vendors named in the passage, as preparation tagged them.
   *
   * Two or more is what makes a passage `mixed`, and they are carried here so
   * the reader can be told WHICH options it compares (see `comparisonLabel`)
   * rather than only that it compares something.
   */
  readonly vendors: readonly string[];
  /**
   * Option classes named in the passage, as preparation tagged them.
   *
   * A `class-bound` passage is released under an OPEN choice, so it has to say
   * what it is scoped to or it reads as general advice. These feed
   * `classLabel`, which turns them into `applies to: managed auth`.
   */
  readonly classes: readonly string[];
  readonly citation: KnowledgeCitation;
}

/**
 * One concept, what the base knows about it, and the evidence.
 *
 * `conflicts` exists because version 1 stores `origin` without ranking on it:
 * when two retrieved items disagree, both are shown with their origin labels
 * and the user is asked, never resolved silently in favour of an AI-generated
 * note (criterion 14, origin precedence).
 */
export interface KnowledgeConceptCard {
  readonly conceptId: string;
  readonly slug: string;
  readonly concept: string;
  readonly summary: string;
  readonly coverage: KnowledgeCoverageState;
  readonly binding: KnowledgeBinding;
  readonly documentCitations: readonly KnowledgeDocumentCitation[];
  readonly codeCitations: readonly KnowledgeCodeCitation[];
  readonly passages: readonly KnowledgePassage[];
  /** Pairs of passages that disagree. Shown to the user, never auto-resolved. */
  readonly conflicts: readonly KnowledgeCardConflict[];
}

export interface KnowledgeCardConflict {
  readonly leftChunkId: string;
  readonly rightChunkId: string;
  readonly leftOrigin: KnowledgeOrigin;
  readonly rightOrigin: KnowledgeOrigin;
  /** What disagrees, in one plain sentence, for the user's decision. */
  readonly note: string;
}

/**
 * Checks the coverage/citation pairing the plan requires.
 *
 * Throws rather than returning a boolean: a card that claims `both` while
 * carrying no code citation is a bug in the producer, and letting it reach a
 * prompt or the UI would print an uncited claim, which criterion 19a forbids.
 */
export function assertCardCitations(
  card: KnowledgeConceptCard,
  site: string,
): void {
  const hasDocument = card.documentCitations.length > 0;
  const hasCode = card.codeCitations.length > 0;
  const expected: KnowledgeCoverageState = hasDocument
    ? hasCode
      ? 'both'
      : 'document-only'
    : hasCode
      ? 'code-only'
      : 'neither';
  if (card.coverage !== expected) {
    throw new RangeError(
      `${site}: concept card '${card.slug}' reports coverage '${card.coverage}' but carries ` +
        `${card.documentCitations.length} document and ${card.codeCitations.length} code citations ` +
        `(expected '${expected}')`,
    );
  }
  if (expected === 'neither' && card.passages.length > 0) {
    throw new RangeError(
      `${site}: concept card '${card.slug}' reports no evidence but carries ${card.passages.length} passages`,
    );
  }
}
