/**
 * Quote-to-value matching for the New Project facts step.
 *
 * The model reports a value and the words of the user text that support it.
 * `quoteMatchesValue` decides whether the quote really holds the value. The
 * rule is a guard against an invented value hung on a real quote, not a
 * paraphrase checker: a value that restates its quote in other words is
 * dropped to "unknown".
 *
 * Both texts are folded the same way first (case, accents, number forms), then
 * compared by whole words, never by raw substring.
 *
 * Known limits, kept on purpose (a miss only asks the user again):
 * - Stems cover English inflection only. Other inflected languages ("пользователи"
 *   vs "пользователей"), attached prefixes (Arabic) and "straße"/"strasse" fall
 *   back to "unknown".
 * - Negation has a scope: a few words (NEGATION_WINDOW_TOKENS) on either side of
 *   it, never across a comma, full stop or similar. A negation in the quote that
 *   reaches a content word of the value rejects a value without a negation, and
 *   a negated value needs a negation that reaches its content words in the
 *   quote. Contractions ("doesn't") count; "no-code" and "non-profit" do not.
 *   The window is a heuristic, in both directions. Languages outside the set
 *   below (Korean, for one) are not covered. Portuguese "no" ("in the") cannot be
 *   told from English "no", so "app no Brasil para 500 professores" misses the
 *   value "500 professores": a false reject, accepted. The same for French
 *   "dont" ("whose"), which folds to "not" like the English "dont".
 * - Words are compared as a bag: "5 users" is accepted by "5 sites and 3 users",
 *   because the number and the noun are not required to be adjacent. A "%" is
 *   not part of a number, "5m" folds to five million even for five metres, and
 *   "one hundred and fifty" is not folded.
 * - A two-letter acronym is required only when the value writes it in capitals
 *   ("VR game", "AI tutor").
 */

/** A negation reaches a content word this many tokens away, within one clause. */
const NEGATION_WINDOW_TOKENS = 8;
/** The same, in characters, for scripts written without spaces. */
const NEGATION_WINDOW_CHARS = 8;
/** Ends a clause: a negation does not reach a word on the other side of it. */
const CLAUSE_BREAK = /[,.;:!?()[\]\u2013\u2014\u2026，。；：！？（）、]| - /u;

/** A value word shorter than this is too common to prove anything; digits always count. */
const MIN_SIGNIFICANT_WORD_CHARS = 4;
/** A word this short is matched exactly, with no stem or prefix leeway. */
const MIN_STEM_CHARS = 4;
/** A prefix match needs a root of at least this length ("month" in "monthly"). */
const MIN_PREFIX_ROOT_CHARS = 5;
const MAX_PREFIX_TAIL_CHARS = 3;

/**
 * Short words that flip a claim. A negation in the value must come from the
 * quote even though it is short, and a negation in the quote must be in the value.
 */
const NEGATIONS = new Set([
  // English
  'no',
  'not',
  'non',
  'without',
  'never',
  'none',
  'nothing',
  'nobody',
  'nowhere',
  'neither',
  'nor',
  'cannot',
  'unable',
  'lack',
  'lacks',
  'lacking',
  // German, Dutch
  'kein',
  'keine',
  'keinen',
  'keinem',
  'keiner',
  'nicht',
  'ohne',
  'nie',
  'niemals',
  'geen',
  'niet',
  'zonder',
  // Spanish, Portuguese, Italian, French
  'sin',
  'nunca',
  'sem',
  'nao',
  'senza',
  'nessun',
  'nessuno',
  'nessuna',
  'sans',
  'pas',
  'jamais',
  'aucun',
  'aucune',
  // Russian, Polish, Turkish
  'не',
  'нет',
  'без',
  'никогда',
  'bez',
  'yok',
  'degil',
  // Arabic, Hindi
  'لا',
  'بدون',
  'غير',
  'ليس',
  'नहीं',
  'बिना',
]);

/**
 * Negations written inside a run of an unspaced script (Chinese, Japanese).
 * "不过" (however), "不同" (different), "无线" (wireless) and the like are words.
 */
const UNSPACED_NEGATION =
  /不(?![过同但仅管然])|[没沒]|无(?![线人限])|無|ない|なし|ません/gu;

/** "doesn't", "can't", and the same without an apostrophe: one negation word. */
const CONTRACTION =
  /(?<![\p{L}\p{N}])(?:\p{L}+n['’ʼ`]t|dont|doesnt|didnt|isnt|arent|wasnt|werent|havent|hasnt|hadnt|cant|wont|couldnt|wouldnt|shouldnt|mustnt|neednt)(?![\p{L}\p{N}])/gu;

/** Three-letter words that carry no claim, even when the value is short. */
const FILLER_WORDS = new Set([
  'the',
  'and',
  'for',
  'are',
  'but',
  'any',
  'all',
  'can',
  'its',
  'our',
  'you',
  'has',
  'was',
  'per',
  'via',
]);

/** Longest first. A suffix is cut only when a root of MIN_STEM_CHARS or more remains. */
const SUFFIXES = [
  'ations',
  'ation',
  'ings',
  'ers',
  'ies',
  'ing',
  'ed',
  'es',
  'er',
  'ly',
  's',
];

const NUMBER_WORDS = new Map<string, string>(
  Object.entries({
    zero: '0',
    one: '1',
    two: '2',
    three: '3',
    four: '4',
    five: '5',
    six: '6',
    seven: '7',
    eight: '8',
    nine: '9',
    ten: '10',
    eleven: '11',
    twelve: '12',
    thirteen: '13',
    fourteen: '14',
    fifteen: '15',
    sixteen: '16',
    seventeen: '17',
    eighteen: '18',
    nineteen: '19',
    twenty: '20',
    thirty: '30',
    forty: '40',
    fifty: '50',
    sixty: '60',
    seventy: '70',
    eighty: '80',
    ninety: '90',
  }),
);

/** Magnitudes that follow a number: "10k", "5 million", "3 hundred". */
const MULTIPLIERS: Record<string, number> = {
  k: 1_000,
  hundred: 100,
  thousand: 1_000,
  m: 1_000_000,
  million: 1_000_000,
  b: 1_000_000_000,
  billion: 1_000_000_000,
};
const SPELLED_MAGNITUDES: Record<string, number> = {
  thousand: 1_000,
  million: 1_000_000,
  billion: 1_000_000_000,
};
const SPELLED_WORD = [
  ...NUMBER_WORDS.keys(),
  'hundred',
  ...Object.keys(SPELLED_MAGNITUDES),
].join('|');
/** A run of spelled numbers: "five", "twenty one", "three hundred". A magnitude after digits ("5 billion") is left to DIGITS_WITH_MAGNITUDE. */
const SPELLED_RUN = new RegExp(
  `(?<![\\p{L}\\p{N}])(?<!\\d ?|(?:hundred|thousand|million|billion) )(?:${SPELLED_WORD})(?:[ -](?:${SPELLED_WORD}))*(?![\\p{L}\\p{N}])`,
  'gu',
);
/** A number with a magnitude: "10k", "1.5 million", "3 hundred", "5m". */
const DIGITS_WITH_MAGNITUDE =
  /(?<![\p{L}\p{N}.,])([-+]?\d+(?:\.\d+)?)(?: ?(k|hundred|thousand|million|billion)|(m|b))(?![\p{L}\p{N}])/gu;
/** A number is one word: a sign, a decimal or a comma decimal stays inside it. */
const WORD_PATTERN =
  /(?<![\p{L}\p{N}])[-+]?\d+(?:[.,]\d+)*(?![\p{L}\p{N}])|[\p{L}\p{N}]+/gu;

/** Scripts that put no spaces between words: a run of letters is a phrase, not a word. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** A run of spelled numbers as digits: "twenty one" is "21", "three hundred" is "300". */
function spelledRunToDigits(run: string): string {
  const out: string[] = [];
  let total = 0;
  let current = 0;
  let started = false;
  const flush = (): void => {
    if (started) out.push(String(total + current));
    total = 0;
    current = 0;
    started = false;
  };
  for (const word of run.split(/[ -]/)) {
    const magnitude = SPELLED_MAGNITUDES[word];
    if (magnitude !== undefined) {
      total += (current || 1) * magnitude;
      current = 0;
      started = true;
    } else if (word === 'hundred') {
      if (current >= 100) flush();
      current = (current || 1) * 100;
      started = true;
    } else {
      const value = Number(NUMBER_WORDS.get(word));
      const low = current % 100;
      const fits =
        value === 0
          ? !started
          : value >= 10
            ? low === 0
            : low === 0 || (low >= 20 && low % 10 === 0);
      if (!fits) flush();
      current += value;
      started = true;
    }
  }
  flush();
  return out.join(' ');
}

/** Fold case, whitespace, accents and number forms ("10k", "1,000", "five"). */
export function foldForMatch(text: string): string {
  let folded = text
    .normalize('NFKC')
    .toLowerCase()
    // Accents on Latin letters only: marks in other scripts carry vowels.
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(CONTRACTION, 'not')
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '')
    .replace(SPELLED_RUN, spelledRunToDigits);
  // Repeated, so "3 hundred thousand" folds to 300, then to 300000.
  for (let pass = 0; pass < 3; pass++) {
    const next = folded.replace(
      DIGITS_WITH_MAGNITUDE,
      (_all, amount: string, word: string | undefined, letter: string) =>
        String(Math.round(Number(amount) * MULTIPLIERS[word ?? letter])),
    );
    if (next === folded) break;
    folded = next;
  }
  return folded;
}

function wordsOf(folded: string): string[] {
  return folded.match(WORD_PATTERN) ?? [];
}

interface Token {
  text: string;
  /** A negation word that stands alone ("no-code" and "non-profit" do not). */
  negation: boolean;
  /** A comma, full stop or similar follows: a negation does not cross it. */
  breakAfter: boolean;
}

function tokenize(folded: string): Token[] {
  const matches = [...folded.matchAll(WORD_PATTERN)];
  return matches.map((match, at) => {
    const text = match[0];
    const next = matches[at + 1];
    const gap = folded.slice(
      (match.index ?? 0) + text.length,
      next?.index ?? folded.length,
    );
    const joinsNext = gap === '-' && next !== undefined;
    const beforeNumber =
      text === 'no' && next !== undefined && hasDigit(next[0]) && gap === ' ';
    return {
      text,
      negation: NEGATIONS.has(text) && !joinsNext && !beforeNumber,
      breakAfter: CLAUSE_BREAK.test(gap),
    };
  });
}

function hasNegation(tokens: readonly Token[], folded: string): boolean {
  return (
    tokens.some((token) => token.negation) ||
    new RegExp(UNSPACED_NEGATION).test(folded)
  );
}

/** A negation of `tokens` stands within the window of a word for which `isContent` holds. */
function tokenNegationReaches(
  tokens: readonly Token[],
  isContent: (text: string) => boolean,
): boolean {
  return tokens.some((token, at) => {
    if (!token.negation) return false;
    for (
      let k = at - 1;
      k >= Math.max(0, at - NEGATION_WINDOW_TOKENS) && !tokens[k].breakAfter;
      k -= 1
    ) {
      if (!tokens[k].negation && isContent(tokens[k].text)) return true;
    }
    for (
      let k = at + 1;
      k <= Math.min(tokens.length - 1, at + NEGATION_WINDOW_TOKENS) &&
      !tokens[k - 1].breakAfter;
      k += 1
    ) {
      if (!tokens[k].negation && isContent(tokens[k].text)) return true;
    }
    return false;
  });
}

/**
 * The same for unspaced scripts: the run of the value lies in the clause window
 * around a negation. Every index is a code point index (an emoji is one), and
 * the clause bounds are computed once, so the cost is linear in the quote.
 */
function unspacedNegationReaches(
  foldedQuote: string,
  runs: readonly string[],
): boolean {
  if (runs.length === 0) return false;
  const matches = [...foldedQuote.matchAll(UNSPACED_NEGATION)];
  if (matches.length === 0) return false;
  const chars = Array.from(foldedQuote);
  const count = chars.length;
  // UTF-16 offset of a match to its code point index.
  const pointAt = new Int32Array(foldedQuote.length + 1);
  let unit = 0;
  chars.forEach((char, point) => {
    for (let part = 0; part < char.length; part += 1) {
      pointAt[unit + part] = point;
    }
    unit += char.length;
  });
  pointAt[unit] = count;
  // The last break before a point, and the first break from a point on.
  const breakBefore = new Int32Array(count);
  const breakFrom = new Int32Array(count + 1);
  let lastBreak = -1;
  chars.forEach((char, point) => {
    breakBefore[point] = lastBreak;
    if (CLAUSE_BREAK.test(char)) lastBreak = point;
  });
  let nextBreak = count;
  breakFrom[count] = count;
  for (let point = count - 1; point >= 0; point -= 1) {
    if (CLAUSE_BREAK.test(chars[point])) nextBreak = point;
    breakFrom[point] = nextBreak;
  }
  return matches.some((match) => {
    const start = pointAt[match.index ?? 0];
    const end = pointAt[(match.index ?? 0) + match[0].length];
    const window = new Set(
      chars.slice(
        Math.max(breakBefore[start] + 1, start - NEGATION_WINDOW_CHARS),
        Math.min(breakFrom[end], end + NEGATION_WINDOW_CHARS),
      ),
    );
    return runs.some((run) =>
      Array.from(run).every((char) => window.has(char)),
    );
  });
}

function hasDigit(word: string): boolean {
  return /\p{N}/u.test(word);
}

const DIGIT = /\d/;

/**
 * A digit edge that touches a number sign or a decimal mark is part of a longer
 * number: the "5" of "-5" or "1,5", the "10" of "10.5". `neighbor` is the char
 * next to the edge, `outer` the one beyond it.
 */
function insideNumber(
  outer: string | undefined,
  neighbor: string,
  leading: boolean,
): boolean {
  if (leading && (neighbor === '-' || neighbor === '+')) {
    return outer === undefined || !WORD_CHAR.test(outer);
  }
  return (
    (neighbor === '.' || neighbor === ',') &&
    outer !== undefined &&
    DIGIT.test(outer)
  );
}

/** `needle` appears in `haystack` and is not cut out of the middle of a longer word or number. */
function containsAtWordBoundaries(haystack: string, needle: string): boolean {
  const first = Array.from(needle)[0] ?? '';
  const last = Array.from(needle).pop() ?? '';
  let from = haystack.indexOf(needle);
  while (from !== -1) {
    const beforeChars = Array.from(haystack.slice(0, from));
    const afterChars = Array.from(haystack.slice(from + needle.length));
    const before = beforeChars.at(-1) ?? '';
    const after = afterChars[0] ?? '';
    const startOk =
      (!WORD_CHAR.test(before) ||
        UNSPACED.test(first) ||
        UNSPACED.test(before)) &&
      !(DIGIT.test(first) && insideNumber(beforeChars.at(-2), before, true));
    const endOk =
      (!WORD_CHAR.test(after) || UNSPACED.test(last) || UNSPACED.test(after)) &&
      !(DIGIT.test(last) && insideNumber(afterChars[1], after, false));
    if (startOk && endOk) return true;
    from = haystack.indexOf(needle, from + 1);
  }
  return false;
}

function stem(word: string): string {
  for (const suffix of SUFFIXES) {
    if (
      word.endsWith(suffix) &&
      word.length - suffix.length >= MIN_STEM_CHARS
    ) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
}

/** "shopp" and "shop" are one stem: a doubled final consonant is folded away. */
function collapseDoubled(root: string): string {
  return /([^aeiou\d])\1$/u.test(root) ? root.slice(0, -1) : root;
}

/** Candidate stems of a word, including "bakeries" -> "bakery" and "shopping" -> "shop". */
function stemForms(word: string): Set<string> {
  const roots = [stem(word)];
  if (word.endsWith('ies') && word.length - 3 >= 3) {
    roots.push(`${word.slice(0, -3)}y`);
  }
  return new Set(roots.flatMap((root) => [root, collapseDoubled(root)]));
}

function shareStem(a: string, b: string): boolean {
  const formsOfB = stemForms(b);
  return [...stemForms(a)].some((form) => formsOfB.has(form));
}

/** Same word, or the same word inflected ("teacher"/"teachers", "month"/"monthly"). */
function sameWord(valueWord: string, quoteWord: string): boolean {
  if (valueWord === quoteWord) return true;
  // Digits and short words ("ai" in "email", "no" in "now") match only exactly.
  if (hasDigit(valueWord) || hasDigit(quoteWord)) return false;
  if (valueWord.length < MIN_STEM_CHARS || quoteWord.length < MIN_STEM_CHARS) {
    // A plural of a three-letter noun ("gym"/"gyms", "pet"/"pets").
    return (
      (valueWord === `${quoteWord}s` && quoteWord.length >= 3) ||
      (quoteWord === `${valueWord}s` && valueWord.length >= 3)
    );
  }
  if (shareStem(valueWord, quoteWord)) return true;
  const [short, long] =
    valueWord.length <= quoteWord.length
      ? [valueWord, quoteWord]
      : [quoteWord, valueWord];
  return (
    short.length >= MIN_PREFIX_ROOT_CHARS &&
    long.startsWith(short) &&
    long.length - short.length <= MAX_PREFIX_TAIL_CHARS
  );
}

/** A run of an unspaced script is supported when every one of its characters is in the quote. */
function unspacedRunSupported(run: string, foldedQuote: string): boolean {
  return Array.from(run).every((char) => foldedQuote.includes(char));
}

function wordSupported(
  word: string,
  quoteWords: readonly string[],
  foldedQuote: string,
): boolean {
  if (UNSPACED.test(word)) return unspacedRunSupported(word, foldedQuote);
  return quoteWords.some((quoteWord) => sameWord(word, quoteWord));
}

/**
 * The value must come from its quote: the quote holds the whole value as whole
 * words, or every significant word of the value is a word of the quote (an
 * inflection counts). A negation is always significant, and it has a scope: one
 * that reaches the value in the quote must be in the value too, and one in the
 * value must reach its words in the quote. One shared word is not enough, so a
 * model cannot hang an invented value on a real quote. The quote itself is
 * checked against the user text by the caller.
 */
export function quoteMatchesValue(value: string, quote: string): boolean {
  const foldedValue = foldForMatch(value);
  const foldedQuote = foldForMatch(quote);
  if (foldedValue === '' || foldedQuote === '') return false;
  const words = wordsOf(foldedValue);
  // Two capital letters ("VR", "AI") name a thing, unlike "to" or "it".
  const acronyms = new Set(
    [...value.matchAll(/(?<![\p{L}\p{N}])\p{Lu}{2}(?![\p{L}\p{N}])/gu)].map(
      (match) => foldForMatch(match[0]),
    ),
  );
  const isSignificant = (word: string): boolean =>
    word.length >= MIN_SIGNIFICANT_WORD_CHARS ||
    hasDigit(word) ||
    NEGATIONS.has(word) ||
    UNSPACED.test(word) ||
    acronyms.has(word);
  const significant = words.filter(isSignificant);
  // A value of one or two real words ("Cat walkers") keeps its three-letter
  // words: a short noun is the head of such a value and cannot be swapped.
  // A value made only of shorter words ("ads and art") must have all of them.
  const required =
    significant.length === 0
      ? words
      : significant.length <= 2
        ? words.filter(
            (word) =>
              isSignificant(word) ||
              (word.length >= 3 && !FILLER_WORDS.has(word)),
          )
        : significant;
  if (required.length === 0) return false;
  const quoteTokens = tokenize(foldedQuote);
  const content = required.filter((word) => !NEGATIONS.has(word));
  const spacedContent = content.filter((word) => !UNSPACED.test(word));
  const reaches =
    tokenNegationReaches(quoteTokens, (text) =>
      spacedContent.some((word) => sameWord(word, text)),
    ) ||
    unspacedNegationReaches(
      foldedQuote,
      content.filter((word) => UNSPACED.test(word)),
    );
  if (hasNegation(tokenize(foldedValue), foldedValue)) {
    if (content.length > 0 && !reaches) return false;
  } else if (reaches) {
    return false;
  }
  if (containsAtWordBoundaries(foldedQuote, foldedValue)) return true;
  const quoteWords = wordsOf(foldedQuote);
  return required.every((word) => wordSupported(word, quoteWords, foldedQuote));
}
