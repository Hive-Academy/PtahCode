// A quote repeats its marker on each line. A list item instead continues at
// the indentation of its content, even when its fence starts on a later line.
type Container = 'quote' | { indent: number; empty: boolean };
const QUOTE = /^ {0,3}> ?/;
const LIST = /^ {0,3}([-+*]|\d{1,9}[.)])(?: {1,4}(?=\S|$)| |$)/;
const THEMATIC_BREAK = /^ {0,3}(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})$/;
const HEADING = /^ {0,3}(?:#{1,6}(?: |$)|[-=]+ *$)/;
const FENCE_LINE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*(.*)$/;

/** Expand tabs to column stops for matching only. Keep offsets in the original text. */
function expandTabs(line: string): string {
  if (!line.includes('\t')) return line;
  let columnStart = 0;
  return line.replace(/\t/g, (_, index: number) => {
    const width = 4 - ((index - columnStart) % 4);
    columnStart = index + 1;
    return ' '.repeat(width);
  });
}

/** Drop containers the line left and return the text inside the remaining ones. */
function continueContainers(line: string, containers: Container[]): string {
  let depth = 0;
  for (const container of containers) {
    if (container === 'quote') {
      const quote = QUOTE.exec(line);
      if (!quote) break;
      line = line.slice(quote[0].length);
    } else if (line.trim() === '') {
      // A blank line can continue an item only after its content starts.
      if (container.empty) break;
    } else {
      if (!line.startsWith(' '.repeat(container.indent))) break;
      container.empty = false;
      line = line.slice(container.indent);
    }
    depth++;
  }
  containers.length = depth;
  return line;
}

function enterContainers(
  line: string,
  containers: Container[],
  paragraph: boolean,
): string {
  for (;;) {
    const quote = QUOTE.exec(line);
    if (quote) {
      containers.push('quote');
      line = line.slice(quote[0].length);
    } else {
      const marker = LIST.exec(line);
      if (!marker || THEMATIC_BREAK.test(line)) return line;
      const rest = line.slice(marker[0].length);
      const empty = rest.trim() === '';
      // A bare dash after prose underlines a heading. Empty items and
      // ordered items starting above one cannot interrupt a paragraph.
      if (
        paragraph &&
        (empty || (/^\d/.test(marker[1]) && !/^1[.)]$/.test(marker[1])))
      )
        return line;
      const indent = empty ? marker[0].trimEnd().length + 1 : marker[0].length;
      containers.push({ indent, empty });
      line = rest;
    }
    paragraph = false;
  }
}

/**
 * Start/end offsets (end-exclusive) of every fenced code block (``` or ~~~) in
 * `text`. A fence line must hold only its marker (plus an optional info
 * string) after its quote or list prefixes, if any; a stray run of
 * fence characters inside ordinary prose, or inside a string literal on a
 * code line, never opens or closes a block. A closing fence must repeat the
 * same container nesting as its opener. A backtick
 * fence's info string may not itself contain a backtick (CommonMark); a
 * tilde fence's info string has no such restriction. An opened block that is
 * never closed runs to the end of its container or the text.
 */
export function fenceSpans(text: string): Array<readonly [number, number]> {
  const spans: Array<[number, number]> = [];
  if (!text.includes('```') && !text.includes('~~~')) return spans;
  const containers: Container[] = [];
  let open: { char: string; length: number; start: number } | null = null;
  let paragraph = false;
  let inComment = false;
  let offset = 0;
  for (const line of text.split('\n')) {
    const lineEnd = offset + line.length;
    // A CRLF line keeps its trailing \r here; strip it only for the fence match so `$`
    // still reaches the end of the line instead of failing to match at all.
    const raw = expandTabs(line.endsWith('\r') ? line.slice(0, -1) : line);
    const depth = containers.length;
    const content = continueContainers(raw, containers);
    if (containers.length < depth) {
      if (open) spans.push([open.start, offset]);
      open = null;
      inComment = false;
      paragraph = false;
    }
    // Markers inside fenced code are literal. On leaving a container, the
    // current line can itself open a new fence, including in a sibling item.
    const body: string =
      open || inComment
        ? content
        : enterContainers(content, containers, paragraph);
    // Standalone comments (including spoken blocks) and indented code
    // leave the next ordered item free to start at any number.
    if (!open && (inComment || /^ {0,3}<!--/.test(body))) {
      inComment = !body.includes('-->');
      paragraph = false;
      offset = lineEnd + 1;
      continue;
    }
    const match = FENCE_LINE.exec(body);
    paragraph =
      !open &&
      !match &&
      (paragraph || !body.startsWith('    ')) &&
      body.trim() !== '' &&
      !THEMATIC_BREAK.test(body) &&
      !HEADING.test(body);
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
