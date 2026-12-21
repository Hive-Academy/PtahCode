/**
 * Words that cannot end a finished thought. A draft that ends in one of them
 * means the user is still talking, so a hands-free send waits a little longer.
 * Includes Egyptian Arabic joiners, relative pronouns and the definite article,
 * since the same rule has to work for Arabic, English and mixed speech.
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
  // Arabic: و (and), أو/او (or), لكن/بس (but), لأن/علشان/عشان (because),
  // لو/أن/إن/ان (if/that, with and without the hamza), اللي/الي (which/that),
  // إلى/الى (to), مع (with).
  'و',
  'أو',
  'او',
  'لكن',
  'بس',
  'لأن',
  'لان',
  'علشان',
  'عشان',
  'لو',
  'أن',
  'إن',
  'ان',
  'اللي',
  'الي',
  'إلى',
  'الى',
  'مع',
  'ال',
  // "يعني" ("meaning"/"like") almost always trails off into more speech, at any length.
  'يعني',
]);

/**
 * Words that often end a complete short command ("do that", "fine, then"). They hold the
 * draft only when it is long enough to be a sentence in progress. Includes common Egyptian
 * Arabic fillers and restart markers ("يعني", "اممم") that trail a thought still in progress.
 */
const WEAK_OPEN_WORDS: ReadonlySet<string> = new Set([
  'so',
  'then',
  'that',
  'to',
  'with',
  'of',
  'اممم',
  'امم',
  'ام',
  'اه',
  'آه',
  'يلا',
]);
const WEAK_MIN_WORDS = 4;

/** Separators that trail a clause still in progress: a joiner, comma, colon or dash. */
const TRAILING_SEPARATOR =
  /[,:;\u2013\u2014\u060C\u061B-]$|(?:\.\.\.|\u2026)$/;
/** Punctuation that ends a finished thought: a full stop, question or exclamation mark. */
const TRAILING_CLOSER = /[.?!\u061F]$/;
/** Arabic tatweel (\u0640): an elongation mark some transcribers append to a cut-off word. */
const TRAILING_TATWEEL = /\u0640+$/;

/**
 * True when the transcript stops inside a clause: a trailing joiner, a dangling Arabic
 * article, a cut-off word stretched with a tatweel, or separator punctuation in either
 * script. The word check runs before trusting a trailing full stop, because a transcriber
 * can append one to a phrase the speaker never finished.
 */
export function endsInOpenClause(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/(?:\.\.\.|\u2026)$/.test(trimmed)) return true;
  const words = trimmed
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const last = words.at(-1);
  if (last !== undefined) {
    if (
      TRAILING_TATWEEL.test(last) ||
      OPEN_WORDS.has(last) ||
      (WEAK_OPEN_WORDS.has(last) && words.length >= WEAK_MIN_WORDS)
    )
      return true;
  }
  // A full stop, question mark or exclamation mark ends the thought, unless the word
  // check above already held it (a dangling word with a stray trailing full stop).
  if (TRAILING_CLOSER.test(trimmed)) return false;
  return TRAILING_SEPARATOR.test(trimmed);
}
