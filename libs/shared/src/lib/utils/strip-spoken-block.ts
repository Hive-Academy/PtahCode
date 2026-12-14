import { isInsideFence } from './markdown-fence';

const spokenBlock = /<!--\s*spoken\b[\s\S]*?(?:-->|$)/gi;

/** True when a match's whole span, not just its start, stays inside one fence. */
function isFenced(text: string, match: RegExpMatchArray): boolean {
  return (
    match.index !== undefined &&
    isInsideFence(text, match.index, match.index + match[0].length)
  );
}

/**
 * Hide voice metadata, including the unfinished tail of a streamed reply.
 *
 * A match outside any fenced code block is always stripped. A match inside a
 * fence is stripped only when every match in the text is fenced — a decoy
 * inside a fence stays in place when a genuine marker exists outside one. A
 * match that only starts inside a fence but reaches past its close (an
 * unterminated comment that merges into real content) is never treated as
 * fenced, so it is always stripped rather than leaked into display.
 */
export function stripSpokenBlock(text: string): string {
  if (!text.includes('<!--')) return text;
  const matches = [...text.matchAll(spokenBlock)];
  if (matches.length === 0) return text;

  const hasUnfenced = matches.some((match) => !isFenced(text, match));

  const parts: string[] = [];
  let cursor = 0;
  let current = '';
  for (const match of matches) {
    if (match.index === undefined) continue;
    current += text.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    const strip = hasUnfenced ? !isFenced(text, match) : true;
    if (strip) {
      parts.push(current);
      current = '';
    } else {
      current += match[0];
    }
  }
  current += text.slice(cursor);
  parts.push(current);
  if (parts.length === 1) return text;

  let result = parts[0];
  for (const part of parts.slice(1)) {
    // Normalize only blank lines at the join. Preserve body indentation.
    const before = result.length - result.trimEnd().length;
    const after = part.length - part.trimStart().length;
    const gap = result.slice(result.length - before) + part.slice(0, after);
    result =
      result.slice(0, result.length - before) +
      gap.replace(
        /^(?:[ \t]*\r?\n){3,}/,
        gap.includes('\r\n') ? '\r\n\r\n' : '\n\n',
      ) +
      part.slice(after);
  }
  return result.replace(/^(?:[ \t]*\r?\n)+/, '');
}
