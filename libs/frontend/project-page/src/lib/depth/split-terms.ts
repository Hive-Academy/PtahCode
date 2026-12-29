import type { ProjectTerm } from '@ptah-extension/shared';

export type TextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'term'; text: string; term: ProjectTerm };

function normalise(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Cut `text` into plain pieces and glossary words. Whole words only, any
 * case, a plural `s` or `es` still counts (same rule as the term check in
 * `@ptah-extension/shared`). The longest term wins. Nothing is parsed as
 * markup: the pieces are plain strings.
 */
export function splitTerms(
  text: string,
  terms: readonly ProjectTerm[],
): TextSegment[] {
  const usable = terms.filter((t) => t.term.trim().length > 0);
  if (usable.length === 0 || text.length === 0) {
    return text.length === 0 ? [] : [{ kind: 'text', text }];
  }
  const byName = new Map(usable.map((t) => [normalise(t.term), t] as const));
  const alternatives = [...byName.keys()]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.split(' ').map(escapeRegExp).join('\\s+'));
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(${alternatives.join('|')})(?:e?s)?(?![\\p{L}\\p{N}])`,
    'giu',
  );
  const segments: TextSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const term = byName.get(normalise(match[1]));
    if (!term) continue;
    if (match.index > last) {
      segments.push({ kind: 'text', text: text.slice(last, match.index) });
    }
    segments.push({ kind: 'term', text: match[0], term });
    last = match.index + match[0].length;
  }
  if (last < text.length)
    segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}
