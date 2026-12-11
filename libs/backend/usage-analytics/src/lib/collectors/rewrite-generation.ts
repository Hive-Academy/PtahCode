import type { JsonlChunk, JsonlCursorPosition } from './jsonl-chunk-reader';

/**
 * Rewrite generations of a JSONL cursor, for collectors whose event revision is
 * the line offset.
 *
 * The ledger keeps a row unless a new contribution carries a higher revision
 * (an equal one is dropped), so an offset alone cannot replace usage after the
 * file is rewritten: the rewritten step may sit at the same or a lower offset.
 * Each reset of the reader therefore starts a new generation, stored in the
 * cursor fingerprint as a `#g<N>` suffix, and the revision orders by generation
 * first and offset second. A retry from an unchanged cursor keeps its
 * generation, so it re-emits the same revisions and the ledger ignores them.
 * A cursor written before generations existed reads as generation 0, whose
 * revisions equal the plain offsets.
 */

const SUFFIX = /#g(\d+)$/;
/** Offsets per generation: 64 GiB, far past any transcript. */
const OFFSET_SPAN = 2 ** 36;
/** The highest generation whose revisions stay safe integers. */
const MAX_GENERATION = Math.floor((Number.MAX_SAFE_INTEGER - (OFFSET_SPAN - 1)) / OFFSET_SPAN);

export interface GenerationCursor<T extends JsonlCursorPosition> {
  /** The stored cursor with the generation removed from its fingerprint, for `readJsonlChunk`. */
  position: T | null;
  generation: number;
}

/** Splits the generation off a stored cursor. */
export function splitGeneration<T extends JsonlCursorPosition>(cursor: T | null): GenerationCursor<T> {
  if (cursor === null) return { position: null, generation: 0 };
  const match = SUFFIX.exec(cursor.fingerprint);
  if (!match) return { position: cursor, generation: 0 };
  return {
    position: { ...cursor, fingerprint: cursor.fingerprint.slice(0, match.index) },
    generation: Math.min(Number(match[1]), MAX_GENERATION),
  };
}

/**
 * The generation of a chunk read from `stored`: one past the stored generation
 * when the reader did not resume at the stored position (the file was rewritten,
 * truncated or replaced), else the stored generation.
 */
export function chunkGeneration(stored: GenerationCursor<JsonlCursorPosition>, chunk: Pick<JsonlChunk, 'startOffset' | 'startFingerprint'>): number {
  const { position, generation } = stored;
  if (position === null) return generation;
  const resumed = chunk.startOffset === position.byteOffset && chunk.startFingerprint === position.fingerprint;
  return resumed ? generation : Math.min(generation + 1, MAX_GENERATION);
}

/** A reader fingerprint with its generation, for the cursor the collector stores. */
export function withGeneration(fingerprint: string, generation: number): string {
  return generation === 0 ? fingerprint : `${fingerprint}#g${generation}`;
}

/** Event revision: a later generation wins, and within one generation a later line wins. */
export function generationRevision(generation: number, offset: number): number {
  return generation * OFFSET_SPAN + Math.min(offset, OFFSET_SPAN - 1);
}
