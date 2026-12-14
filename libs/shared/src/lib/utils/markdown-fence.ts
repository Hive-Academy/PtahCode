const FENCE_LINE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*(.*)$/;

/**
 * Start/end offsets (end-exclusive) of every fenced code block (``` or ~~~) in
 * `text`. A fence line must hold only its marker (plus an optional info
 * string); a stray run of fence characters inside ordinary prose, or inside a
 * string literal on a code line, never opens or closes a block. A backtick
 * fence's info string may not itself contain a backtick (CommonMark); a tilde
 * fence's info string has no such restriction. An opened block that is never
 * closed runs to the end of the text.
 */
function fenceSpans(text: string): Array<readonly [number, number]> {
  const spans: Array<[number, number]> = [];
  let open: { char: string; length: number; start: number } | null = null;
  let offset = 0;
  for (const line of text.split('\n')) {
    const lineEnd = offset + line.length;
    // A CRLF line keeps its trailing \r here; strip it only for the fence match so `$`
    // still reaches the end of the line instead of failing to match at all.
    const content = line.endsWith('\r') ? line.slice(0, -1) : line;
    const match = FENCE_LINE.exec(content);
    if (open) {
      if (
        match &&
        match[1][0] === open.char &&
        match[1].length >= open.length &&
        match[2] === ''
      ) {
        spans.push([open.start, lineEnd]);
        open = null;
      }
    } else if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
      open = { char: match[1][0], length: match[1].length, start: offset };
    }
    offset = lineEnd + 1;
  }
  if (open) spans.push([open.start, text.length]);
  return spans;
}

/** True when `index` sits inside a fenced code block (``` or ~~~, 3+ chars) of `text`. */
export function isInsideFence(text: string, index: number): boolean {
  return fenceSpans(text).some(([start, end]) => index >= start && index < end);
}
