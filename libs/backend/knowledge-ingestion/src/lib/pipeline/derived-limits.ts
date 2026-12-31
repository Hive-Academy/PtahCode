/**
 * Limits on what the chunker derives from a text.
 *
 * Every section repeats the headings above it in its path, so a small file can
 * ask for far more storage than its own size. Headings and paths are shortened
 * for every document. The counts and sizes refuse only imported material: a
 * shared file is untrusted, while a local folder is the user's own.
 */
import { KnowledgeExchangeError } from '../exchange/exchange-format';

export const DERIVED_LIMITS = {
  headingChars: 1_000,
  sectionPathChars: 4_000,
  /** A reference manual of the maximum file size has about a tenth of this. */
  chunksPerDocument: 50_000,
  /**
   * Headings, paths and anchors may take this much, plus a multiple of the
   * document's own size. Real documents stay below one time their size.
   */
  freeLabelBytes: 1024 * 1024,
  labelBytesPerTextByte: 16,
  /** Everything derived in one import, over all its sources. */
  importBytes: 512 * 1024 * 1024,
  /** What a stored chunk costs apart from its text: ids, indexes, metadata. */
  chunkOverheadBytes: 512,
} as const;

const TOO_LARGE_MESSAGE =
  'This knowledge base file cannot be imported, because its documents have too ' +
  'many sections or headings that are too long.';

/** Shortens a display text and marks the cut. The same input gives the same text. */
export function shorten(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  // A cut inside a surrogate pair would leave half a character.
  return `${text.slice(0, maxChars - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/** Records one chunk before it is kept. Throws when a limit is passed. */
export type ChargeChunk = (labelBytes: number, textBytes: number) => void;

/** Counts what one import derives. Shared by all sources of the import. */
export class DerivedBudget {
  private bytes = 0;

  /** The counter of one document with `documentBytes` of text. */
  forDocument(documentBytes: number): ChargeChunk {
    const maxLabelBytes =
      DERIVED_LIMITS.freeLabelBytes +
      DERIVED_LIMITS.labelBytesPerTextByte * documentBytes;
    let chunks = 0;
    let labels = 0;
    return (labelBytes, textBytes) => {
      chunks += 1;
      labels += labelBytes;
      this.bytes += labelBytes + textBytes + DERIVED_LIMITS.chunkOverheadBytes;
      if (
        chunks > DERIVED_LIMITS.chunksPerDocument ||
        labels > maxLabelBytes ||
        this.bytes > DERIVED_LIMITS.importBytes
      ) {
        throw new KnowledgeExchangeError('too-large', TOO_LARGE_MESSAGE);
      }
    };
  }
}
