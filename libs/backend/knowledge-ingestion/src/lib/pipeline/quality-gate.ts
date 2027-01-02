/**
 * The extraction quality gate and the secret scan (batch B5a).
 *
 * The gate runs BEFORE review, so the review screen can put the damaged and
 * the doubtful first instead of making the user read everything. Its verdicts
 * are deliberately coarse:
 *
 *  - `rejected` — there is nothing worth storing, or the text cannot be
 *    trusted. No chunks, no embedding. Recorded with a reason, never dropped
 *    silently, because "my file is missing" must always have an answer.
 *  - `flagged` — storable and searchable, but the review screen shows it
 *    first: a near-duplicate, or a file that carried credentials.
 *  - `pass` — nothing to say about it.
 *
 * Every threshold is named and commented. The plan's "what is still
 * unverified" lists exactly these numbers, so they are meant to be tuned after
 * the synthetic evaluation, and a tuned constant must not require reading the
 * code around it.
 */
import { redactSecrets, REDACTED } from '@ptah-extension/shared';
import {
  KNOWLEDGE_SUPPORTED_LANGUAGE,
  type KnowledgeQualityStatus,
} from '@ptah-extension/knowledge-contracts';
import type { ExtractedDocument } from './extractors';

/** Below this, a document has no usable prose. */
export const MIN_DOCUMENT_CHARACTERS = 40;

/**
 * A capture with more than this share of control characters among its first
 * bytes is treated as damaged rather than merely untidy.
 */
export const MAX_CONTROL_CHARACTER_RATIO = 0.01;

export type QualityReasonCode =
  | 'empty'
  | 'too-short'
  | 'damaged-encoding'
  | 'non-english'
  | 'secrets-redacted';

export interface QualityVerdict {
  readonly status: KnowledgeQualityStatus;
  readonly reason: QualityReasonCode | null;
  /** One plain sentence for the review screen. `null` when it passed. */
  readonly message: string | null;
}

/**
 * Detects English without a model or a dependency.
 *
 * Two deterministic signals: the share of Latin letters carrying diacritics,
 * and how many very common English function words appear. Version 1 ingests
 * English only, and the honest failure direction is to REJECT a document this
 * cannot confirm rather than embed text the chunker and the ranker were not
 * built for. The check is reported with its own reason code so a user who
 * disagrees can see exactly why.
 */
export function looksEnglish(text: string): boolean {
  const sample = text.slice(0, 4000).toLowerCase();
  const letters = sample.match(/[a-z\u00c0-\u024f]/gi) ?? [];
  if (letters.length === 0) return false;
  const accented = sample.match(/[\u00c0-\u024f]/gi) ?? [];
  if (accented.length / letters.length > 0.02) return false;
  const words = sample.match(/[a-z']+/g) ?? [];
  if (words.length < 12) {
    // Too little prose to judge. Not a reason to reject on its own: the length
    // gate already covers a document with nothing in it.
    return true;
  }
  const common = new Set([
    'the',
    'and',
    'that',
    'with',
    'this',
    'from',
    'does',
    'not',
    'for',
    'are',
    'its',
    'what',
    'when',
    'which',
  ]);
  const hits = words.filter((word) => common.has(word)).length;
  return hits / words.length >= 0.02;
}

/** Credentials found and removed, with the count the review screen shows. */
export interface SecretScanResult {
  readonly text: string;
  readonly redactedCount: number;
}

/**
 * A PEM block. The shared `redactSecrets` also covers it and keeps its fence
 * lines. It is matched here first to count the blocks and to close a block that
 * has no END line.
 */
const PEM_BLOCK =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;

/**
 * Redacts credential-shaped text before anything is stored or embedded.
 *
 * Reuses the shipped `redactSecrets` rather than writing a second matcher —
 * two redactors would drift, and the weaker one would be the one that ran on
 * the private corpus. The count is derived by comparing the two texts, so it
 * reports how many redactions happened, not how many patterns exist.
 */
export function scanSecrets(text: string): SecretScanResult {
  let pemCount = 0;
  const withoutPem = text.replace(PEM_BLOCK, () => {
    pemCount += 1;
    return `-----BEGIN PRIVATE KEY-----\n${REDACTED}\n-----END PRIVATE KEY-----`;
  });
  const redacted = redactSecrets(withoutPem);
  const markers = (
    redacted.match(new RegExp(escapeRegExp(REDACTED), 'g')) ?? []
  ).length;
  const already = (text.match(new RegExp(escapeRegExp(REDACTED), 'g')) ?? [])
    .length;
  return {
    text: redacted,
    redactedCount: Math.max(markers - already, pemCount),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Judges one extracted document.
 *
 * `secretCount` comes from {@link scanSecrets}, which the caller runs first so
 * the stored text is already redacted when the verdict is taken.
 */
export function judgeQuality(
  document: ExtractedDocument,
  secretCount: number,
): QualityVerdict {
  if (document.text.length === 0) {
    return {
      status: 'rejected',
      reason: 'empty',
      message: 'The file is empty, so there is nothing to store.',
    };
  }

  const controlRatio =
    document.removedControlCharacters /
    Math.max(document.text.length + document.removedControlCharacters, 1);
  if (document.hadInvalidBytes || controlRatio > MAX_CONTROL_CHARACTER_RATIO) {
    return {
      status: 'rejected',
      reason: 'damaged-encoding',
      message:
        'The capture is damaged: it holds bytes that are not valid text, so the extracted ' +
        'content cannot be trusted. Re-save the page or file and add it again.',
    };
  }

  if (document.text.length < MIN_DOCUMENT_CHARACTERS) {
    return {
      status: 'rejected',
      reason: 'too-short',
      message: `Only ${document.text.length} characters of text were extracted, which is too little to be useful.`,
    };
  }

  if (!looksEnglish(document.text)) {
    return {
      status: 'rejected',
      reason: 'non-english',
      message: `Version 1 prepares ${KNOWLEDGE_SUPPORTED_LANGUAGE} documents only, and this one looks like another language.`,
    };
  }

  if (secretCount > 0) {
    return {
      status: 'flagged',
      reason: 'secrets-redacted',
      message: `${secretCount} credential-shaped value${secretCount === 1 ? ' was' : 's were'} found and redacted before storage. Check that this document belongs in a knowledge base.`,
    };
  }

  // An unterminated code fence is untidy, not damaged: the text is intact and
  // the chunker closes the section at the next heading.
  return { status: 'pass', reason: null, message: null };
}
