const spokenBlock = /<!--\s*spoken\b[\s\S]*?(?:-->|$)/gi;

/** Hide voice metadata, including the unfinished tail of a streamed reply. */
export function stripSpokenBlock(text: string): string {
  if (!text.includes('<!--')) return text;
  const parts = text.split(spokenBlock);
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
