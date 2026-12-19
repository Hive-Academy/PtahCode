/**
 * Words that cannot end a finished thought. A draft that ends in one of them
 * means the user is still talking, so a hands-free send waits a little longer.
 */
const OPEN_WORDS: ReadonlySet<string> = new Set([
  'and',
  'but',
  'or',
  'because',
  'if',
  'which',
  'the',
  'a',
  'an',
  'also',
  'plus',
]);

/**
 * Words that often end a complete short command ("do that", "fine, then"). They hold the
 * draft only when it is long enough to be a sentence in progress.
 */
const WEAK_OPEN_WORDS: ReadonlySet<string> = new Set([
  'so',
  'then',
  'that',
  'to',
  'with',
  'of',
]);
const WEAK_MIN_WORDS = 4;

/** True when the transcript stops inside a clause: a trailing joiner, comma, colon or dash. */
export function endsInOpenClause(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/[,:;\u2013\u2014-]$/.test(trimmed) || /(?:\.\.\.|\u2026)$/.test(trimmed))
    return true;
  // A full stop, question mark or exclamation mark ends the thought, even after "so".
  if (/[.?!]$/.test(trimmed)) return false;
  const words = trimmed
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const last = words.at(-1);
  if (last === undefined) return false;
  return (
    OPEN_WORDS.has(last) ||
    (WEAK_OPEN_WORDS.has(last) && words.length >= WEAK_MIN_WORDS)
  );
}
