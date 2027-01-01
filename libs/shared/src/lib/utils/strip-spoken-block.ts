import {
  scanSpokenDirectives,
  type SpokenDirectiveMatch,
} from './spoken-directive-scanner';

/**
 * Hide voice metadata, including the unfinished tail of a streamed reply.
 *
 * A match outside any fenced code block is always stripped. A match inside a
 * fence is stripped only when every match in the text is fenced — a decoy
 * inside a fence stays in place when a genuine marker exists outside one.
 */
export function stripSpokenBlock(text: string): string {
  if (!text.includes('<!--')) return text;
  const matches = scanSpokenDirectives(text, { allowUnboundedTail: true });
  if (matches.length === 0) return text;

  const hasUnfenced = matches.some((match) => !match.fenced);
  return removeSpokenMatches(
    text,
    hasUnfenced ? matches.filter((match) => !match.fenced) : matches,
  );
}

/** Remove the caller's selected, ordered directives and normalize their joins. */
export function removeSpokenMatches(
  text: string,
  matches: readonly SpokenDirectiveMatch[],
): string {
  if (matches.length === 0) return text;
  const parts: string[] = [];
  let cursor = 0;
  for (const match of matches) {
    parts.push(text.slice(cursor, match.start));
    cursor = match.end;
  }
  parts.push(text.slice(cursor));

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
