import type { GroupNode } from './group.types';

const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    'the and for are but not you your with this that these those from have has had was were will ' +
    'would should could can may might must shall into onto over under out off than then them they ' +
    'their there here what when where which while who whom whose why how all any each few more ' +
    'most other some such only own same too very just also use used using uses via per etc about ' +
    'after again against because before being between both does doing done during further itself ' +
    'its once until upon within without been did get got our ours new old one two let like make ' +
    'made need needs see set sets show note notes memory memories'
  ).split(' '),
);

export const MAX_NAME_TERMS = 3;
export const SHORT_LABEL_CHARS = 24;
/** Subject words count more than preview words: the subject is the author's own summary. */
export const SUBJECT_WEIGHT = 2;

/** Lowercase words of 3 or more characters, no stop words, no pure numbers. */
export function tokenize(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? [];
  return words.filter(
    (word) =>
      word.length >= 3 && !STOP_WORDS.has(word) && !/^[\p{N}_-]+$/u.test(word),
  );
}

/** A label cut to `max` characters with an ellipsis. The full name stays in the tooltip. */
export function shortGroupLabel(
  label: string,
  max = SHORT_LABEL_CHARS,
): string {
  const chars = [...label];
  return chars.length <= max
    ? label
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

/**
 * Names groups by their top TF-IDF terms. Each group is one document, so a term that appears in
 * every group does not name any of them. Result: group id to name. Same input, same names.
 *
 * `members` must be ordered (the caller sorts groups by rank); a group without usable words is
 * named "Topic N" with N from its position.
 */
export function nameTopics(
  members: ReadonlyMap<string, readonly GroupNode[]>,
  fallbackPrefix = 'Topic',
): Map<string, string> {
  const termCounts = new Map<string, Map<string, number>>();
  const documentFrequency = new Map<string, number>();
  for (const [groupId, nodes] of members) {
    const counts = new Map<string, number>();
    for (const node of nodes) {
      for (const word of tokenize(node.subject ?? '')) {
        counts.set(word, (counts.get(word) ?? 0) + SUBJECT_WEIGHT);
      }
      for (const word of tokenize(node.preview))
        counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    termCounts.set(groupId, counts);
    for (const word of counts.keys()) {
      documentFrequency.set(word, (documentFrequency.get(word) ?? 0) + 1);
    }
  }
  const groupCount = members.size;
  const names = new Map<string, string>();
  const used = new Map<string, number>();
  let position = 0;
  for (const groupId of members.keys()) {
    position += 1;
    const counts = termCounts.get(groupId) ?? new Map<string, number>();
    const scored = [...counts.entries()].map(([word, count]) => {
      const idf =
        Math.log((groupCount + 1) / ((documentFrequency.get(word) ?? 0) + 1)) +
        1;
      return { word, score: count * idf };
    });
    scored.sort(
      (a, b) =>
        b.score - a.score || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0),
    );
    const terms = scored.slice(0, MAX_NAME_TERMS).map((entry) => entry.word);
    let name =
      terms.length > 0 ? terms.join(' · ') : `${fallbackPrefix} ${position}`;
    const seen = used.get(name) ?? 0;
    used.set(name, seen + 1);
    if (seen > 0) name = `${name} (${seen + 1})`;
    names.set(groupId, name);
  }
  return names;
}
