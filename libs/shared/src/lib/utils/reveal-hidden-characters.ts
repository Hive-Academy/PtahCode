/**
 * Reveal invisible, control, and bidirectional formatting characters in text so
 * users reviewing agent-proposed content see them explicitly instead of raw
 * invisible bytes.
 */

export interface HiddenCharacterOccurrence {
  readonly codePoint: string;
  readonly count: number;
}

export interface RevealHiddenCharactersResult {
  readonly text: string;
  readonly hidden: HiddenCharacterOccurrence[];
}

const FORMAT_CHARACTER_RE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const SPACE_SEPARATOR_RE = /\p{Zs}/u;

function isHiddenCodePoint(char: string, cp: number): boolean {
  // Never rewrite \t (0x09), \n (0x0A), or ordinary ASCII space (0x20).
  if (cp === 0x09 || cp === 0x0a || cp === 0x20) {
    return false;
  }
  // Printable ASCII is never hidden.
  if (cp >= 0x21 && cp <= 0x7e) {
    return false;
  }
  // C0 controls (including \r 0x0D).
  if (cp <= 0x1f) {
    return true;
  }
  // DEL (0x7F) and C1 controls (0x80-0x9F).
  if (cp >= 0x7f && cp <= 0x9f) {
    return true;
  }
  // Lone UTF-16 surrogates (valid surrogate pairs iterate with cp >= 0x10000).
  if (cp >= 0xd800 && cp <= 0xdfff) {
    return true;
  }
  if (
    cp === 0x00ad ||
    cp === 0x034f ||
    cp === 0x061c ||
    cp === 0x115f ||
    cp === 0x1160 ||
    cp === 0x2800 ||
    cp === 0x3164 ||
    cp === 0xfeff ||
    cp === 0xffa0 ||
    cp === 0xfffc
  ) {
    return true;
  }
  if (
    (cp >= 0x17b4 && cp <= 0x17b5) ||
    (cp >= 0x180b && cp <= 0x180f) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x2028 && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x206f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfff9 && cp <= 0xfffb) ||
    (cp >= 0x1d173 && cp <= 0x1d17a) ||
    (cp >= 0xe0000 && cp <= 0xe007f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return true;
  }
  return FORMAT_CHARACTER_RE.test(char) || SPACE_SEPARATOR_RE.test(char);
}

function formatCodePoint(codePoint: number): string {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

const HIDDEN_CHARACTER_MARKER_RE = /⟦U\+[0-9A-F]{4,6}⟧/;

/**
 * True when `text` holds a marker that `revealHiddenCharacters` writes in
 * place of a hidden character. Display text carries these markers, so stored
 * or submitted content must never contain one by accident.
 */
export function containsHiddenCharacterMarker(text: string): boolean {
  return HIDDEN_CHARACTER_MARKER_RE.test(text);
}

export function revealHiddenCharacters(
  text: string,
): RevealHiddenCharactersResult {
  const counts = new Map<string, number>();
  let out = '';
  let changed = false;

  for (const char of text) {
    const cp = char.codePointAt(0);
    if (cp !== undefined && isHiddenCodePoint(char, cp)) {
      const formatted = formatCodePoint(cp);
      counts.set(formatted, (counts.get(formatted) ?? 0) + 1);
      out += `⟦${formatted}⟧`;
      changed = true;
    } else {
      out += char;
    }
  }

  const hidden: HiddenCharacterOccurrence[] = [];
  for (const [codePoint, count] of counts.entries()) {
    hidden.push({ codePoint, count });
  }

  return { text: changed ? out : text, hidden };
}

/**
 * What can be hidden, found by the regex engine: anything that is not a
 * letter, a number or punctuation, or a plain tab, newline or space. The
 * four Hangul fillers are letters by category but are hidden, so they are
 * listed on their own.
 */
const HIDDEN_CANDIDATE_RE =
  /[^\p{L}\p{N}\p{P}\t\n ]|[\u115f\u1160\u3164\uffa0]/gu;

/**
 * How many characters `revealHiddenCharacters` would reveal, without building
 * the text. The regex engine skips letters, numbers and punctuation, so a
 * large document costs little; use it where only the count is needed.
 */
export function countHiddenCharacters(text: string): number {
  let count = 0;
  for (const match of text.matchAll(HIDDEN_CANDIDATE_RE)) {
    const char = match[0];
    const cp = char.codePointAt(0);
    if (cp !== undefined && isHiddenCodePoint(char, cp)) count++;
  }
  return count;
}
