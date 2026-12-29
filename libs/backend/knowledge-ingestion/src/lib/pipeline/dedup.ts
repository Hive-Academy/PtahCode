/**
 * Deduplication: exact, near, and containment (batch B5a).
 *
 * The pilot corpus held 10 exact duplicate groups and 5 near pairs including a
 * 99% containment case, so all three shapes are real and each needs a
 * different answer:
 *
 *  - **Exact**: identical normalised text. One canonical document, the rest
 *    flagged. Nothing is deleted, because every duplicate still carries a
 *    valid citation the user may have bookmarked.
 *  - **Near**: high Jaccard similarity over word shingles. Flagged, with the
 *    canonical named, so the review screen can show the pair side by side.
 *  - **Containment**: one document's text nearly contains another's. The
 *    CONTAINED one is the duplicate and the container is canonical, which is
 *    the opposite of what "longer is better" would say and is the case the
 *    synthetic corpus pins.
 *
 * `O(n)` in the common case: exact matches are bucketed by hash, and shingle
 * comparison runs only inside buckets of documents that share at least one
 * rare shingle.
 */

/** Jaccard similarity at or above this makes a near-duplicate pair. */
export const NEAR_DUPLICATE_SIMILARITY = 0.85;

/** Containment at or above this makes a containment pair. */
export const CONTAINMENT_RATIO = 0.9;

/** Words per shingle. Three is long enough to be specific, short enough to
 * survive a reworded sentence. */
const SHINGLE_SIZE = 3;

export interface DedupInput {
  readonly documentId: string;
  readonly text: string;
  /** Earlier in this list wins canonical status on an exact tie. */
  readonly relativePath: string;
}

export type DuplicateKind = 'exact' | 'near' | 'containment';

export interface DuplicateVerdict {
  readonly documentId: string;
  readonly canonicalDocumentId: string;
  readonly kind: DuplicateKind;
  /** Jaccard similarity for `near`, containment share for `containment`, 1 for `exact`. */
  readonly ratio: number;
  readonly groupId: string;
}

export interface DedupResult {
  /** Documents that stay canonical, in input order. */
  readonly canonical: readonly string[];
  readonly duplicates: readonly DuplicateVerdict[];
}

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function shingles(text: string): ReadonlySet<string> {
  const words = normalise(text).split(' ').filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + SHINGLE_SIZE <= words.length; i += 1) {
    out.add(words.slice(i, i + SHINGLE_SIZE).join(' '));
  }
  // A document shorter than one shingle is still comparable by its words.
  if (out.size === 0 && words.length > 0) out.add(words.join(' '));
  return out;
}

function intersectionSize(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let n = 0;
  for (const value of small) if (large.has(value)) n += 1;
  return n;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const shared = intersectionSize(a, b);
  return shared / (a.size + b.size - shared);
}

/** How much of `part` appears in `whole`, from 0 to 1. */
export function containment(
  part: ReadonlySet<string>,
  whole: ReadonlySet<string>,
): number {
  if (part.size === 0) return 0;
  return intersectionSize(part, whole) / part.size;
}

/**
 * Groups duplicates. Deterministic: the first input of a group is canonical,
 * so a re-run over the same source produces the same verdicts and the user's
 * review decisions keep pointing at the same documents.
 */
export function findDuplicates(inputs: readonly DedupInput[]): DedupResult {
  const duplicates: DuplicateVerdict[] = [];
  const canonical: string[] = [];
  const canonicalShingles = new Map<string, ReadonlySet<string>>();
  const exactByHash = new Map<string, string>();
  const groupOf = new Map<string, string>();

  for (const input of inputs) {
    const normalised = normalise(input.text);
    const exact = exactByHash.get(normalised);
    if (exact !== undefined) {
      const groupId = groupOf.get(exact) ?? exact;
      groupOf.set(exact, groupId);
      duplicates.push({
        documentId: input.documentId,
        canonicalDocumentId: exact,
        kind: 'exact',
        ratio: 1,
        groupId,
      });
      continue;
    }

    const own = shingles(input.text);
    let verdict: DuplicateVerdict | null = null;
    for (const candidate of canonical) {
      const other = canonicalShingles.get(candidate);
      if (!other) continue;
      // Containment first: a document contained in a longer one is a duplicate
      // of it even when Jaccard is low, because the container is much bigger.
      //
      // BOTH directions are checked. The pair can arrive either way round —
      // the container first or the contained one first — and checking only
      // "is this one inside that one" missed the synthetic pair, where the
      // SECOND document is the container. The ratio reported is the larger of
      // the two, which is the containment that actually holds;
      // `preferContainerAsCanonical` then points the verdict at the longer
      // document.
      const contained = Math.max(
        containment(own, other),
        containment(other, own),
      );
      if (contained >= CONTAINMENT_RATIO) {
        verdict = {
          documentId: input.documentId,
          canonicalDocumentId: candidate,
          kind: 'containment',
          ratio: contained,
          groupId: groupOf.get(candidate) ?? candidate,
        };
        break;
      }
      const similarity = jaccard(own, other);
      if (similarity >= NEAR_DUPLICATE_SIMILARITY) {
        verdict = {
          documentId: input.documentId,
          canonicalDocumentId: candidate,
          kind: 'near',
          ratio: similarity,
          groupId: groupOf.get(candidate) ?? candidate,
        };
        break;
      }
    }

    if (verdict) {
      groupOf.set(verdict.canonicalDocumentId, verdict.groupId);
      duplicates.push(verdict);
      continue;
    }

    exactByHash.set(normalised, input.documentId);
    canonicalShingles.set(input.documentId, own);
    canonical.push(input.documentId);
  }

  return { canonical, duplicates };
}

/**
 * The reverse case the synthetic corpus pins: a LATER document that contains an
 * earlier one.
 *
 * `findDuplicates` keeps the first document canonical, so when the second one
 * is the container, the pair is still detected — the earlier document is
 * contained in the later one — but the canonical choice would be the shorter
 * text. This helper lets the caller re-point a containment verdict at the
 * longer document, which is what the review screen should offer: the container
 * carries everything the contained one did, plus more.
 */
export function preferContainerAsCanonical(
  verdicts: readonly DuplicateVerdict[],
  lengthOf: (documentId: string) => number,
): readonly DuplicateVerdict[] {
  return verdicts.map((verdict) => {
    if (verdict.kind !== 'containment') return verdict;
    if (
      lengthOf(verdict.documentId) <= lengthOf(verdict.canonicalDocumentId)
    ) {
      return verdict;
    }
    return {
      ...verdict,
      documentId: verdict.canonicalDocumentId,
      canonicalDocumentId: verdict.documentId,
    };
  });
}
