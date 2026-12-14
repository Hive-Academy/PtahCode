// A run of blockquote markers (each ">" with up to 3 leading spaces and an
// optional single space after it) is a container prefix, not indentation —
// only a literal ">" counts, so ordinary indented code never matches this.
// The leading indentation budget counts only spaces: a tab advances to the
// next 4-column stop (CommonMark), so a single leading tab already exceeds
// it and never opens a fence, even though the raw character count is 1.
const CONTAINER_PREFIX = /^(?:[ ]{0,3}>[ \t]?)*/;
const FENCE_LINE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*(.*)$/;

/**
 * Start/end offsets (end-exclusive) of every fenced code block (``` or ~~~) in
 * `text`. A fence line must hold only its marker (plus an optional info
 * string) after its blockquote container prefix, if any; a stray run of
 * fence characters inside ordinary prose, or inside a string literal on a
 * code line, never opens or closes a block. A closing fence must repeat the
 * same container prefix as its opener (so a fence quoted one level deep
 * cannot be closed by a line outside that quote, or vice versa). A backtick
 * fence's info string may not itself contain a backtick (CommonMark); a
 * tilde fence's info string has no such restriction. An opened block that is
 * never closed runs to the end of the text.
 */
export function fenceSpans(text: string): Array<readonly [number, number]> {
  const spans: Array<[number, number]> = [];
  let open: { char: string; length: number; start: number; prefix: string } | null = null;
  let offset = 0;
  for (const line of text.split('\n')) {
    const lineEnd = offset + line.length;
    // A CRLF line keeps its trailing \r here; strip it only for the fence match so `$`
    // still reaches the end of the line instead of failing to match at all.
    const raw = line.endsWith('\r') ? line.slice(0, -1) : line;
    const prefix = CONTAINER_PREFIX.exec(raw)![0];
    const match = FENCE_LINE.exec(raw.slice(prefix.length));
    if (open) {
      if (
        match &&
        prefix === open.prefix &&
        match[1][0] === open.char &&
        match[1].length >= open.length &&
        match[2] === ''
      ) {
        spans.push([open.start, lineEnd]);
        open = null;
      }
    } else if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
      open = { char: match[1][0], length: match[1].length, start: offset, prefix };
    }
    offset = lineEnd + 1;
  }
  if (open) spans.push([open.start, text.length]);
  return spans;
}

/**
 * True when the whole `[start, end)` range sits inside a single fenced code
 * block (``` or ~~~, 3+ chars) of `text`. `end` defaults to a one-character
 * range at `start`. A range that only starts inside a fence but reaches past
 * its close (for example an unterminated `<!-- spoken` comment that merges
 * into real content after the fence ends) is never treated as fenced: a
 * fence only ever hides a match that it fully contains.
 */
export function isInsideFence(
  text: string,
  start: number,
  end: number = start + 1,
): boolean {
  return fenceSpans(text).some(([s, e]) => start >= s && end <= e);
}
