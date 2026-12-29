function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      // Strip Arabic diacritics (combining marks) and tatweel without inserting a space.
      .replace(/[\p{Mn}\u0640]/gu, '')
      // Normalize Arabic alef forms and curly apostrophes so STT spelling variants match.
      .replace(/[أإآٱ]/gu, 'ا')
      .replace(/’/g, "'")
      .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean)
  );
}

/** A run this long, or this share of one sentence, is the agent speaking, not a coincidence. */
const MIN_ECHO_WORDS = 5;
const MIN_ECHO_SHARE = 0.7;

export interface EchoCheckOptions {
  /** True when the clip began while agent playback was active. */
  readonly overPlayback?: boolean;
}

const ARABIC_WORD = /^[\u0621-\u064A]+$/u;
const ARABIC_PROCLITICS = ['و', 'ف', 'ب', 'ك', 'ل'] as const;

function wordOccursInSpoken(
  word: string,
  spokenWords: ReadonlySet<string>,
): boolean {
  if (spokenWords.has(word)) return true;
  if (!ARABIC_WORD.test(word) || word.length < 3) return false;
  for (const prefix of ARABIC_PROCLITICS) {
    if (spokenWords.has(`${prefix}${word}`)) return true;
  }
  return spokenWords.has(`ال${word}`);
}

/**
 * True when the transcript is the agent's own speech heard again through the microphone:
 * - For 1–2 word clips heard over active playback (`overPlayback: true`), when every
 *   normalized word appears in the spoken sentences.
 * - Otherwise (3+ words, or clips after playback ended), when its words are one run
 *   inside a recent spoken sentence (or two joined neighbours) and the run is long, or
 *   covers most of that sentence. A short repeat such as "run the tests" after
 *   "Should I run the tests now?" is the user, so it is not echo.
 */
export function isEchoOfSpeech(
  transcript: string,
  recentSpoken: readonly string[],
  options: EchoCheckOptions = {},
): boolean {
  const heard = words(transcript);
  if (heard.length === 0) return false;
  const sentences = recentSpoken.map(words);
  if (heard.length < 3) {
    if (!options.overPlayback) return false;
    const spokenWords = new Set(sentences.flat());
    return heard.every((word) => wordOccursInSpoken(word, spokenWords));
  }
  const needle = ` ${heard.join(' ')} `;
  const candidates = sentences.flatMap((sentence, index) => [
    sentence,
    ...(index + 1 < sentences.length
      ? [[...sentence, ...sentences[index + 1]]]
      : []),
  ]);
  return candidates.some(
    (sentence) =>
      sentence.length > 0 &&
      ` ${sentence.join(' ')} `.includes(needle) &&
      (heard.length >= MIN_ECHO_WORDS ||
        heard.length / sentence.length >= MIN_ECHO_SHARE),
  );
}
